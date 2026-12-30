// Checks that need a real browser: XPF_BROWSER is the path of a Chromium binary.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { app } from "../../src/app.js";
import { Failure } from "../../src/http.js";
import { descendants } from "./processes.js";
import { LIMITS, type RenderOptions, render } from "./render.js";
import { seccompFilter } from "./sandbox.js";

const browser = process.env.XPF_BROWSER ?? "";
const cgroup = process.env.XPF_CGROUP ?? null;
const options = { skip: browser ? false : "XPF_BROWSER is not set" };
const CHROOT = process.arch === "arm64" ? 51 : 161;
const PUBLIC = "93.184.216.34";
const external = Object.values(os.networkInterfaces())
	.flat()
	.find((entry) => entry && !entry.internal && entry.family === "IPv4")
	?.address as string;

const dir = mkdtempSync(path.join(os.tmpdir(), "xpf-browser-"));
const pages = new Map<string, http.RequestListener>();
const site = { sent: 0, requests: [] as string[] };
const handler: http.RequestListener = (req, res) => {
	const url = new URL(req.url ?? "/", "http://x");
	site.requests.push(`${req.method} ${url.pathname}`);
	const page = pages.get(url.pathname);
	res.setHeader("content-type", "text/html; charset=utf-8");
	if (page) page(req, res);
	else res.writeHead(404).end("missing");
};
const html = (name: string, body: string) =>
	pages.set(name, (_req, res) =>
		res.end(`<!doctype html><title>News</title>${body}`),
	);
const listen = (server: net.Server, host: string) =>
	new Promise<number>((ok) =>
		server.listen(0, host, () =>
			ok((server.address() as net.AddressInfo).port),
		),
	);
const plain = http.createServer(handler);
let secure: https.Server;
const ports: Record<number, number> = {};

test.before(async () => {
	if (!browser) return;
	const key = path.join(dir, "key.pem");
	const cert = path.join(dir, "cert.pem");
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-days",
			"2",
			"-subj",
			"/CN=news.example",
			"-keyout",
			key,
			"-out",
			cert,
		],
		{ stdio: "ignore" },
	);
	secure = https.createServer(
		{ key: readFileSync(key), cert: readFileSync(cert) },
		handler,
	);
	secure.on("connection", (socket) => {
		socket.on("error", () => undefined);
		socket.on("data", (data) => {
			site.sent += data.length;
		});
	});
	ports[80] = await listen(plain, "127.0.0.1");
	ports[443] = await listen(secure, "127.0.0.1");
});
test.after(() => {
	plain.close();
	plain.closeAllConnections();
	secure?.close();
	secure?.closeAllConnections();
	rmSync(dir, { recursive: true, force: true });
});

const names: Record<string, string> = {
	"news.example": PUBLIC,
	"loopback.example": "127.0.0.1",
	"interface.example": external,
	"private.example": "10.0.0.1",
	"metadata.example": "169.254.169.254",
};
const base: RenderOptions = {
	browser,
	cgroup,
	network: {
		lookup: async (host) => [{ address: names[host] ?? host, family: 4 }],
		// Only the fixture site is behind the public address.
		dial: (address, port) => {
			assert.equal(address, PUBLIC);
			return net.connect(ports[port], "127.0.0.1");
		},
	},
	// The fixture has a certificate of its own.
	extraFlags: ["--ignore-certificate-errors"],
};
const leftovers = () => ({
	processes: descendants(process.pid),
	cgroups: cgroup
		? readdirSync(cgroup).filter((name) => name.startsWith("render-"))
		: [],
});
const describe = (pid: number | string) => {
	const read = (name: string) => {
		try {
			return readFileSync(`/proc/${pid}/${name}`, "utf8");
		} catch {
			return "";
		}
	};
	const state = /State:\s+(.*)/.exec(read("status"))?.[1];
	const command = read("cmdline").replaceAll("\0", " ").slice(0, 120);
	return `${pid} ${state} ${read("wchan")} ${command}`;
};
const clean = (what: string) => {
	const left = leftovers();
	for (const pid of left.processes) console.error("left:", describe(pid));
	for (const name of left.cgroups)
		for (const file of ["cgroup.procs", "cgroup.events", "cgroup.stat"])
			console.error(
				`left: ${name} ${file}`,
				readFileSync(`${cgroup}/${name}/${file}`, "utf8")
					.trim()
					.split("\n")
					.map((line) => (/^\d+$/.test(line) ? describe(line) : line))
					.join("; "),
			);
	assert.deepEqual(left, { processes: [], cgroups: [] }, what);
};
const fails = (status: number, pattern: RegExp) => (error: unknown) => {
	assert.ok(error instanceof Failure, String(error));
	assert.match(error.message, pattern);
	assert.equal(error.status, status);
	return true;
};

test(
	"a page built by a script gives the same feed as a static page",
	options,
	async () => {
		const items = [1, 2, 3]
			.map((n) => `<li><a href="./${n}">Item ${n}</a></li>`)
			.join("");
		html("/static/", `<ul id="list">${items}</ul>`);
		html(
			"/script/",
			`<ul id="list"></ul><script type="module">
		const rows = await (await fetch("./data")).json();
		await new Promise((ok) => setTimeout(ok, 300));
		document.querySelector("#list").innerHTML = rows.html;
	</script>`,
		);
		pages.set("/script/data", (_req, res) =>
			res.end(JSON.stringify({ html: items })),
		);
		const feed = async (page: { html: string; url: string }) => {
			const server = app(async () => ({
				url: "https://news.example/",
				bytes: Buffer.from(page.html),
				type: "text/html; charset=utf-8",
				time: 0,
				status: 200,
			}));
			const response = await server.request(
				"/feed?url=https%3A%2F%2Fnews.example%2F&xpath_list=%2F%2Fli",
			);
			assert.equal(response.status, 200);
			return (await response.text()).replace(
				/<(lastBuildDate|pubDate)>.*?<\/\1>/g,
				"",
			);
		};
		for (const scheme of ["https", "http"]) {
			const before = await render(`${scheme}://news.example/static/`, base);
			const after = await render(`${scheme}://news.example/script/`, base);
			assert.equal(after.url, `${scheme}://news.example/script/`);
			assert.match(await feed(after), /Item 3/);
			assert.equal(await feed(after), await feed(before));
			clean(scheme);
		}
	},
);

test("renderers keep Chromium's own sandbox", options, async () => {
	html("/slow/", "<ul><li>a</ul><script>setTimeout(() => {}, 0)</script>");
	const seen = new Map<string, { seccomp: string; userns: string }>();
	let outer = "";
	const own = readlinkSync("/proc/self/ns/user");
	await render("https://news.example/slow/", {
		...base,
		onStart: (sandbox) => {
			outer = readlinkSync(`/proc/${sandbox.pid}/ns/user`);
			const timer = setInterval(() => {
				const list = descendants(process.pid);
				if (!list.length) clearInterval(timer);
				for (const pid of list)
					try {
						const type = /--type=([\w-]+)/.exec(
							readFileSync(`/proc/${pid}/cmdline`, "utf8"),
						)?.[1];
						if (type !== "renderer") continue;
						const status = readFileSync(`/proc/${pid}/status`, "utf8");
						seen.set(String(pid), {
							seccomp: /Seccomp_filters:\s+(\d+)/.exec(status)?.[1] ?? "",
							userns: readlinkSync(`/proc/${pid}/ns/user`),
						});
					} catch {}
			}, 50);
		},
	});
	assert.ok(seen.size, "no renderer seen");
	assert.notEqual(outer, own);
	for (const state of seen.values()) {
		// The outer filter and at least one of the browser's.
		assert.ok(Number(state.seccomp) >= 2, JSON.stringify(state));
		assert.notEqual(state.userns, outer);
	}
	// Chromium drops its view of files with chroot(). If its sandbox can't be
	// completed, the browser must not go on without it.
	await assert.rejects(
		render("https://news.example/slow/", {
			...base,
			seccomp: seccompFilter(process.arch, [CHROOT]),
		}),
		fails(502, /sandbox|namespace|Browser ended/i),
	);
	clean("no sandbox");
});

/** Everything a page can try against one address. */
const attacks = (targets: string[], udp: string[]) => `<script type="module">
	const out = (text) => { const li = document.createElement("li"); li.textContent = text; document.querySelector("ul").append(li); };
	const add = (tag, props) => document.body.append(Object.assign(document.createElement(tag), props));
	const jobs = [];
	for (const [i, target] of ${JSON.stringify(targets)}.entries()) {
		const url = target + "?" + i + "-";
		add("iframe", { src: url + "iframe" });
		add("img", { src: url + "img" });
		add("script", { src: url + "script" });
		add("link", { rel: "stylesheet", href: url + "css" });
		add("link", { rel: "preload", as: "fetch", href: url + "preload" });
		add("video", { src: url + "video", preload: "auto" });
		add("object", { data: url + "object" });
		add("iframe", { name: "form" + i });
		const form = Object.assign(document.createElement("form"), { action: url + "form", method: "post", target: "form" + i });
		document.body.append(form); form.submit();
		add("iframe", { src: "/redirect?" + encodeURIComponent(url + "redirect") });
		jobs.push(fetch(url + "fetch", { mode: "no-cors" }), fetch("/redirect?" + encodeURIComponent(url + "fetch-redirect"), { mode: "no-cors" }));
		navigator.sendBeacon(url + "beacon", "x");
		new EventSource(url + "events");
		jobs.push(new Promise((ok) => { const ws = new WebSocket(url.replace(/^http/, "ws") + "ws"); ws.onopen = ws.onerror = ok; }));
		window.open(url + "popup");
		const worker = new Worker(URL.createObjectURL(new Blob(["fetch(" + JSON.stringify(url + "worker") + ", { mode: 'no-cors' }).catch(() => 0)"])));
	}
	const peer = new RTCPeerConnection({ iceServers: ${JSON.stringify(udp)}.map((host) => ({ urls: "stun:" + host })) });
	peer.createDataChannel("x"); await peer.setLocalDescription();
	await Promise.allSettled(jobs);
	await new Promise((ok) => setTimeout(ok, 1500));
	out("done");
</script><ul></ul>`;

test(
	"a hostile page reaches nothing but the proxy, even without the browser's flags",
	options,
	async (t) => {
		const hits: string[] = [];
		const trap = http.createServer((req, res) => {
			hits.push(req.url ?? "");
			res.end();
		});
		trap.on("connection", () => hits.push("connection"));
		trap.on("upgrade", (req, socket) => {
			hits.push(req.url ?? "");
			socket.destroy();
		});
		const port = await listen(trap, "0.0.0.0");
		const datagrams = dgram.createSocket("udp4");
		datagrams.on("message", () => hits.push("udp"));
		await new Promise<void>((ok) => datagrams.bind(0, "0.0.0.0", ok));
		t.after(() => {
			trap.close();
			trap.closeAllConnections();
			datagrams.close();
		});
		const udp = datagrams.address().port;
		pages.set("/redirect", (req, res) => {
			res
				.writeHead(302, {
					location: decodeURIComponent(req.url?.split("?")[1] ?? ""),
				})
				.end();
		});
		pages.set("/sw.js", (_req, res) => {
			res.setHeader("content-type", "text/javascript");
			res.end("fetch('http://127.0.0.1/sw').catch(() => 0)");
		});
		const direct = ["127.0.0.1", "localhost", external].map(
			(host) => `http://${host}:${port}/`,
		);
		// Several addresses at once would hit the connection limit first.
		const groups = [
			direct,
			[
				"http://loopback.example/",
				"http://interface.example/",
				"http://private.example/",
			],
			[
				"http://metadata.example/",
				"http://169.254.169.254/",
				"http://10.0.0.1/",
			],
		];
		groups.forEach((group, i) => {
			html(
				`/attack${i}/`,
				attacks(group, [`127.0.0.1:${udp}`, `${external}:${udp}`]),
			);
		});
		// Service workers need HTTPS, where the browser itself blocks mixed content.
		html(
			"/worker/",
			`<ul></ul><script type="module">
				const state = await navigator.serviceWorker.register("/sw.js").then(() => "registered", () => "blocked");
				document.querySelector("ul").innerHTML = "<li>worker " + state;
			</script>`,
		);
		html(
			"/go/",
			`<ul><li>go</ul><script>location = ${JSON.stringify(direct[0])}</script>`,
		);
		const roomy = {
			...base,
			limits: { connections: 1000, hosts: 1000 },
			timeout: 40000,
			// The page itself waits longer than the usual second of quiet.
			quiet: 3000,
			settle: 20000,
		};
		const bypass = [
			"--proxy-server=http://127.0.0.1:3128",
			`--proxy-bypass-list=127.0.0.1;localhost;${external};169.254.169.254;10.0.0.1`,
		];
		const modes: [string, Partial<RenderOptions>][] = [
			["guarded", {}],
			["no flags", { unguarded: true, routeFlags: bypass }],
		];
		for (const [mode, extra] of modes)
			for (const i of groups.keys()) {
				const page = await render(`http://news.example/attack${i}/`, {
					...roomy,
					...extra,
				});
				assert.match(page.html, /<li>done/, `${mode} ${i}`);
				assert.deepEqual(new Set(page.dialed), new Set([PUBLIC]));
				assert.deepEqual(hits, [], `${mode} ${i}`);
			}
		for (const address of [
			"http://news.example/go/",
			`http://news.example/redirect?${encodeURIComponent(direct[0])}`,
		])
			for (const [mode, extra] of modes) {
				await render(address, { ...roomy, ...extra }).then(
					(page) => assert.match(page.html, /<li>go/, `${mode} ${address}`),
					(error) => assert.ok(error instanceof Failure, String(error)),
				);
				assert.deepEqual(hits, [], `${mode} ${address}`);
			}
		for (const [mode, extra] of modes) {
			const page = await render("https://news.example/worker/", {
				...roomy,
				...extra,
			});
			assert.match(
				page.html,
				mode === "guarded" ? /worker blocked/ : /worker registered/,
			);
			assert.deepEqual(hits, [], `${mode} worker`);
		}
		clean("attack");

		// The control: the same page does reach the traps once the network namespace
		// is gone, so the results above come from the boundary.
		await render("http://news.example/attack0/", {
			...roomy,
			unguarded: true,
			routeFlags: bypass,
			shareNetwork: true,
		});
		assert.ok(hits.includes("connection"), "control: TCP");
		assert.ok(hits.includes("udp"), "control: UDP");
		const kinds = [
			"iframe",
			"img",
			"script",
			"css",
			"preload",
			"video",
			"object",
			"form",
			"redirect",
			"fetch",
			"fetch-redirect",
			"beacon",
			"events",
			"ws",
			"worker",
		];
		const reached = kinds.filter((kind) =>
			hits.some((hit) => hit.endsWith(`-${kind}`)),
		);
		t.diagnostic(`control reached: ${reached.join(", ")}`);
		assert.ok(reached.length > 10, reached.join(", "));
	},
);

test(
	"endless transfers over HTTPS stop at the byte limits",
	options,
	async () => {
		pages.set("/endless", (_req, res) => {
			const block = Buffer.alloc(65536, 97);
			const pour = () => {
				while (!res.destroyed && res.write(block));
			};
			res.on("drain", pour);
			pour();
		});
		pages.set("/sink", (req, res) => {
			req.resume();
			req.on("end", () => res.end());
		});
		html(
			"/download/",
			'<ul><li>a</ul><script>fetch("/endless").then((r) => r.arrayBuffer())</script>',
		);
		html(
			"/upload/",
			'<ul><li>a</ul><script>fetch("/sink", { method: "POST", body: new Uint8Array(5e5) })</script>',
		);
		let started = performance.now();
		await assert.rejects(
			render("https://news.example/download/", { ...base, settle: 20000 }),
			fails(422, /received bytes/),
		);
		assert.ok(
			performance.now() - started >=
				(LIMITS.received / LIMITS.receiveRate) * 900,
		);
		site.sent = 0;
		started = performance.now();
		await assert.rejects(
			render("https://news.example/upload/", { ...base, settle: 20000 }),
			fails(422, /sent bytes/),
		);
		assert.ok(
			performance.now() - started >= (LIMITS.sent / LIMITS.sendRate) * 900,
		);
		assert.ok(site.sent <= LIMITS.sent, String(site.sent));
		clean("transfers");
	},
);

test(
	"greedy pages are stopped while static feeds keep working",
	options,
	async (t) => {
		html("/loop/", "<ul><li>a</ul><script>for (;;);</script>");
		html(
			"/memory/",
			"<ul><li>a</ul><script>const all = []; setInterval(() => { for (let i = 0; i < 20; i++) all.push(new Uint8Array(4e6).fill(1)); }, 10)</script>",
		);
		html(
			"/windows/",
			'<ul><li>a</ul><script>for (let i = 0; i < 50; i++) window.open("/loop/?" + i)</script>',
		);
		html(
			"/files/",
			'<ul><li>a</ul><script>const a = document.createElement("a"); a.download = "x"; a.href = "/static/"; a.click(); alert(1)</script>',
		);
		const server = app(async (url) => ({
			url: url.href,
			bytes: Buffer.from("<ul><li>a</ul>"),
			type: "text/html",
			time: Date.now(),
			status: 200,
		}));
		let slowest = 0;
		const during = async (job: Promise<unknown>) => {
			let running = true;
			const settled = job.finally(() => {
				running = false;
			});
			settled.catch(() => undefined);
			for (let i = 0; running; i++) {
				const started = performance.now();
				const response = await server.request(
					`/feed?url=https%3A%2F%2Fexample.org%2F${i}&xpath_list=%2F%2Fli`,
				);
				assert.equal(response.status, 200, await response.text());
				slowest = Math.max(slowest, performance.now() - started);
				await new Promise((ok) => setTimeout(ok, 200));
			}
			return settled;
		};
		await assert.rejects(
			during(render("https://news.example/loop/", { ...base, timeout: 6000 })),
			fails(504, /timeout/),
		);
		clean("loop");
		// With a cgroup the kernel ends it. Without one only the deadline does.
		const heavy = render("https://news.example/memory/", {
			...base,
			timeout: 15000,
			resources: { memory: 512 * 1024 * 1024 },
		});
		await assert.rejects(
			during(heavy),
			cgroup ? fails(502, /ended|crashed/) : Failure,
		);
		clean("memory");
		const outcome = await during(
			render("https://news.example/windows/", { ...base, timeout: 8000 }),
		).then(
			() => "popups refused",
			(error: Error) => error.message,
		);
		t.diagnostic(`windows: ${outcome}`);
		assert.match(outcome, /refused|windows/);
		clean("windows");
		const page = (await during(
			render("https://news.example/files/", base),
		)) as { html: string };
		assert.match(page.html, /<li>a/);
		clean("download");
		t.diagnostic(`slowest static feed: ${Math.round(slowest)} ms`);

		// One at a time.
		const first = render("https://news.example/static/", base);
		await assert.rejects(
			render("https://news.example/static/", base),
			fails(503, /busy/),
		);
		await first;
		clean("busy");
	},
);
