// Opens one page in a new sandboxed browser and returns its HTML. It speaks the
// DevTools protocol over two pipes, so the browser opens no debugging port.
import { Failure, resolve, target } from "../../src/http.js";
import { type Limits, type Network, RenderProxy } from "./proxy.js";
import {
	PROXY_PORT,
	type Resources,
	type Sandbox,
	type SandboxOptions,
	startSandbox,
	Unavailable,
} from "./sandbox.js";

export const LIMITS: Limits = {
	connections: 60,
	hosts: 20,
	received: 10 * 1024 * 1024,
	sent: 256 * 1024,
	receiveRate: 2 * 1024 * 1024,
	sendRate: 64 * 1024,
};
export const RESOURCES: Resources = {
	memory: 1024 * 1024 * 1024,
	cpu: 1,
	pids: 256,
};
const HTML = 1024 * 1024;
const PROTOCOL = 16 * 1024 * 1024;
const WINDOWS = 5;

export type RenderOptions = Pick<
	SandboxOptions,
	"cgroup" | "bwrap" | "nsenter" | "seccomp" | "shareNetwork"
> & {
	browser: string;
	network?: Network;
	limits?: Partial<Limits>;
	resources?: Partial<Resources>;
	timeout?: number;
	quiet?: number;
	/** Longest wait for quiet, for pages that never stop sending requests. */
	settle?: number;
	/** Replaces the flags that point the browser at the proxy. Tests only. */
	routeFlags?: string[];
	extraFlags?: string[];
	/** Skips the page-level blocks, to test the outer boundary alone. */
	unguarded?: boolean;
	onStart?: (sandbox: Sandbox) => void | Promise<void>;
};
export type Rendered = {
	html: string;
	url: string;
	dialed: string[];
	refused: string[];
	received: number;
	sent: number;
	ms: number;
	usage: Awaited<ReturnType<Sandbox["usage"]>>;
};

const ROUTE = [
	`--proxy-server=http://127.0.0.1:${PROXY_PORT}`,
	// Without this, loopback and link-local addresses skip the proxy.
	"--proxy-bypass-list=<-loopback>",
	"--disable-quic",
	"--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
];
const FLAGS = [
	"--headless",
	"--remote-debugging-pipe",
	"--user-data-dir=/tmp/profile",
	"--no-first-run",
	"--no-default-browser-check",
	"--no-pings",
	"--disable-background-networking",
	"--disable-breakpad",
	"--disable-component-update",
	"--disable-default-apps",
	"--disable-domain-reliability",
	"--disable-extensions",
	"--disable-gpu",
	"--disable-sync",
	"--deny-permission-prompts",
	"--mute-audio",
	"--password-store=basic",
];

type Message = {
	id?: number;
	method?: string;
	params?: Record<string, unknown>;
	result?: Record<string, unknown>;
	error?: { message: string };
	sessionId?: string;
};
class Protocol {
	private next = 0;
	private buffered: Buffer[] = [];
	private size = 0;
	private readonly waiting = new Map<
		number,
		{ ok: (value: Record<string, unknown>) => void; fail: (e: Error) => void }
	>();
	onEvent: (message: Message) => void = () => undefined;
	constructor(
		private readonly sandbox: Sandbox,
		broken: (error: Error) => void,
	) {
		sandbox.output.on("data", (data: Buffer) => {
			let start = 0;
			for (let end = data.indexOf(0); end >= 0; end = data.indexOf(0, start)) {
				this.buffered.push(data.subarray(start, end));
				const text = Buffer.concat(this.buffered).toString();
				this.buffered = [];
				this.size = 0;
				start = end + 1;
				this.receive(JSON.parse(text));
			}
			this.buffered.push(data.subarray(start));
			this.size += data.length - start;
			if (this.size > PROTOCOL) broken(new Failure("Page too large", 422));
		});
	}
	private receive(message: Message) {
		if (message.id === undefined) return this.onEvent(message);
		const waiter = this.waiting.get(message.id);
		this.waiting.delete(message.id);
		if (message.error) waiter?.fail(new Error(message.error.message));
		else waiter?.ok(message.result ?? {});
	}
	send(method: string, params: object = {}, sessionId?: string) {
		const id = ++this.next;
		const answer = new Promise<Record<string, unknown>>((ok, fail) =>
			this.waiting.set(id, { ok, fail }),
		);
		// A page may close while a command is on its way.
		answer.catch(() => undefined);
		this.sandbox.input.write(
			`${JSON.stringify({ id, method, params, sessionId })}\0`,
		);
		return answer;
	}
}

let busy = false;

export async function render(
	address: string,
	options: RenderOptions,
): Promise<Rendered> {
	const url = target(address);
	if (busy) throw new Failure("Renderer busy", 503);
	busy = true;
	const started = performance.now();
	let end: (error: Error) => void = () => undefined;
	const ended = new Promise<never>((_ok, fail) => {
		end = fail;
	});
	ended.catch(() => undefined);
	const proxy = new RenderProxy(
		{ ...LIMITS, ...options.limits },
		(what) => end(new Failure(`Render limit reached: ${what}`, 422)),
		options.network,
	);
	let sandbox: Sandbox | undefined;
	const over = new AbortController();
	// The whole render counts, the start of the browser included.
	const timer = setTimeout(
		() => end(new Failure("Render timeout", 504)),
		options.timeout ?? 20000,
	);
	try {
		sandbox = await startSandbox({
			...options,
			proxy: proxy.server,
			resources: { ...RESOURCES, ...options.resources },
			program: {
				path: options.browser,
				args: [
					...FLAGS,
					...(options.routeFlags ?? ROUTE),
					...(options.extraFlags ?? []),
					"about:blank",
				],
				binds: [
					options.browser.replace(/\/[^/]*$/, ""),
					"/usr/lib",
					"/usr/lib64",
					"/usr/share/fonts",
					"/usr/share/fontconfig",
					"/etc/fonts",
				],
			},
		});
		const running = sandbox;
		running.child.once("close", () =>
			end(new Failure(`Browser ended: ${running.stderr().trim()}`, 502)),
		);
		await options.onStart?.(running);
		const page = await Promise.race([
			visit(running, url, options, (error) => end(error), over.signal),
			ended,
		]);
		// Extraction uses this address as its base, so check it like a fetched one.
		const final = target(page.url);
		await resolve(final.hostname, options.network?.lookup);
		if (Buffer.byteLength(page.html) > HTML)
			throw new Failure("HTML too large", 502);
		return {
			html: page.html,
			url: final.href,
			dialed: proxy.dialed,
			refused: proxy.refused,
			received: proxy.received.total,
			sent: proxy.sent.total,
			ms: performance.now() - started,
			usage: await running.usage(),
		};
	} catch (error) {
		if (error instanceof Failure || error instanceof Unavailable) throw error;
		throw new Failure(`Render failed: ${(error as Error).message}`, 502);
	} finally {
		clearTimeout(timer);
		over.abort();
		proxy.close();
		await sandbox?.stop();
		busy = false;
	}
}

async function visit(
	sandbox: Sandbox,
	url: URL,
	options: RenderOptions,
	end: (error: Error) => void,
	signal: AbortSignal,
) {
	const protocol = new Protocol(sandbox, end);
	const guarded = !options.unguarded;
	const inFlight = new Set<string>();
	let loaded = 0;
	let session = "";
	let last = performance.now();
	let windows = 0;
	let main: string | undefined;

	const prepare = async (session: string, frame: boolean) => {
		const send = (method: string, params?: object) =>
			protocol.send(method, params, session);
		const jobs = [send("Network.enable"), send("Runtime.enable")];
		if (guarded) {
			jobs.push(send("Network.setBypassServiceWorker", { bypass: true }));
			if (frame)
				jobs.push(
					send("Page.enable"),
					send("Page.addScriptToEvaluateOnNewDocument", {
						source:
							"if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error('blocked'));",
					}),
					send("Fetch.enable", {
						patterns: ["Image", "Media", "Font"].map((resourceType) => ({
							resourceType,
						})),
					}),
				);
		} else if (frame) jobs.push(send("Page.enable"));
		jobs.push(
			send("Target.setAutoAttach", {
				autoAttach: true,
				waitForDebuggerOnStart: true,
				flatten: true,
			}),
		);
		await Promise.allSettled(jobs);
	};

	protocol.onEvent = ({ method, params = {}, sessionId }) => {
		// A frame in another process finishes in another session.
		const request = String(params.requestId);
		switch (method) {
			case "Target.attachedToTarget": {
				const info = params.targetInfo as { targetId: string; type: string };
				const session = params.sessionId as string;
				if (info.targetId === main) return;
				if (info.type === "page" && guarded) {
					protocol.send("Target.closeTarget", { targetId: info.targetId });
					if (++windows > WINDOWS)
						end(new Failure("Render limit reached: windows", 422));
					return;
				}
				const frame = ["iframe", "page"].includes(info.type);
				const prepared = prepare(session, frame);
				// A worker answers some commands only once it runs.
				(frame ? prepared : Promise.resolve()).then(() =>
					protocol.send("Runtime.runIfWaitingForDebugger", {}, session),
				);
				return;
			}
			case "Fetch.requestPaused":
				protocol.send(
					"Fetch.failRequest",
					{ requestId: params.requestId, errorReason: "BlockedByClient" },
					sessionId,
				);
				return;
			case "Inspector.targetCrashed":
			case "Target.targetCrashed":
				end(new Failure("Page crashed", 502));
				return;
			case "Page.javascriptDialogOpening":
				protocol.send(
					"Page.handleJavaScriptDialog",
					{ accept: false },
					sessionId,
				);
				return;
			case "Page.domContentEventFired":
				if (sessionId === session) loaded ||= performance.now();
				break;
			case "Network.requestWillBeSent":
				inFlight.add(request);
				break;
			case "Network.loadingFinished":
			case "Network.loadingFailed":
				inFlight.delete(request);
				break;
			default:
				return;
		}
		last = performance.now();
	};

	if (guarded)
		await protocol.send("Browser.setDownloadBehavior", { behavior: "deny" });
	const { targetInfos } = (await protocol.send("Target.getTargets")) as {
		targetInfos: { targetId: string; type: string }[];
	};
	main = targetInfos.find((info) => info.type === "page")?.targetId;
	if (!main) throw new Error("No page");
	const { sessionId } = await protocol.send("Target.attachToTarget", {
		targetId: main,
		flatten: true,
	});
	session = sessionId as string;
	await protocol.send("Target.setAutoAttach", {
		autoAttach: true,
		waitForDebuggerOnStart: true,
		flatten: true,
	});
	await prepare(session, true);
	loaded = 0;
	const { errorText } = await protocol.send(
		"Page.navigate",
		{ url: url.href },
		session,
	);
	if (errorText) throw new Failure(`Fetch failed: ${errorText}`, 502);
	const quiet = options.quiet ?? 1000;
	const settle = options.settle ?? 5000;
	const waiting = () => {
		if (!loaded) return true;
		const now = performance.now();
		return now - loaded < settle && (inFlight.size > 0 || now - last < quiet);
	};
	while (waiting()) {
		if (signal.aborted) throw new Error("Render ended");
		await new Promise((ok) => setTimeout(ok, 50));
	}
	// Read through the DOM domain, which page scripts cannot replace.
	const { root } = (await protocol.send(
		"DOM.getDocument",
		{ depth: 0 },
		session,
	)) as { root: { nodeId: number; documentURL: string } };
	const { outerHTML } = await protocol.send(
		"DOM.getOuterHTML",
		{ nodeId: root.nodeId },
		session,
	);
	return { html: outerHTML as string, url: root.documentURL };
}
