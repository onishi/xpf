// Checks that need no browser. A probe takes its place in the same sandbox.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import dgram from "node:dgram";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { type Limits, type Network, RenderProxy } from "./proxy.js";
import { LIMITS, RESOURCES, render } from "./render.js";
import {
	PROXY_PORT,
	type SandboxOptions,
	seccompFilter,
	startSandbox,
	Unavailable,
} from "./sandbox.js";
import { app } from "../../src/app.js";

export const cgroup = process.env.XPF_CGROUP ?? null;
const probeFile = fileURLToPath(
	new URL(
		"../../../../experiments/browser-rendering/probe.mjs",
		import.meta.url,
	),
);
const crash = fileURLToPath(new URL("./crash.js", import.meta.url));
const alive = (pid: number) => {
	try {
		return !/^State:\tZ/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
	} catch {
		return false;
	}
};
const PUBLIC = "93.184.216.34";
const external = Object.values(os.networkInterfaces())
	.flat()
	.find(
		(entry) => entry && !entry.internal && entry.family === "IPv4",
	)?.address;

const listen = (server: net.Server, ...args: unknown[]) =>
	new Promise<number>((ok, fail) => {
		server.once("error", fail);
		(server.listen as (...a: unknown[]) => void)(...args, () => {
			const address = server.address();
			ok(typeof address === "object" && address ? address.port : 0);
		});
	});
const sandboxOptions = (
	proxy: net.Server,
	extra: Partial<SandboxOptions> = {},
): SandboxOptions => ({
	program: {
		path: process.execPath,
		args: [probeFile],
		binds: [probeFile, "/usr/lib", "/usr/lib64"],
	},
	proxy,
	cgroup,
	resources: RESOURCES,
	...extra,
});
async function probe(
	ask: object,
	proxy: RenderProxy,
	extra?: Partial<SandboxOptions>,
) {
	const sandbox = await startSandbox(sandboxOptions(proxy.server, extra));
	try {
		let text = "";
		sandbox.output.on("data", (data) => {
			text += data;
		});
		sandbox.input.end(
			JSON.stringify({ tcp: [], udp: [], unix: [], files: [], ...ask }),
		);
		await sandbox.closed;
		assert.ok(text, sandbox.stderr());
		return JSON.parse(text);
	} finally {
		await sandbox.stop();
		proxy.close();
	}
}

test("a program in the sandbox sees nothing of the host", async (t) => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "xpf-boundary-"));
	t.after(() => rmSync(dir, { recursive: true }));
	const secret = path.join(dir, "secret");
	writeFileSync(secret, "secret");
	let hits = 0;
	const trap = () =>
		net.createServer((socket) => {
			hits++;
			socket.destroy();
		});
	const servers = [trap(), trap(), trap(), trap()];
	t.after(() => {
		for (const server of servers) server.close();
	});
	const loopback = await listen(servers[0], 0, "127.0.0.1");
	const all = await listen(servers[1], 0, "0.0.0.0");
	const socketPath = path.join(dir, "host.sock");
	await listen(servers[2], socketPath);
	const abstract = `\0xpf-boundary-${process.pid}`;
	await listen(servers[3], abstract);
	const datagrams = dgram.createSocket("udp4");
	datagrams.on("message", () => hits++);
	await new Promise<void>((ok) => datagrams.bind(0, "0.0.0.0", ok));
	t.after(() => datagrams.close());
	const udpPort = datagrams.address().port;
	assert.ok(external, "needs a non-loopback address");

	const result = await probe(
		{
			tcp: [
				["127.0.0.1", loopback],
				[external, all],
				["169.254.169.254", 80],
				[PUBLIC, 443],
				["127.0.0.1", PROXY_PORT],
			],
			udp: [
				["127.0.0.1", udpPort],
				[external, udpPort],
				[PUBLIC, 443],
			],
			unix: [
				socketPath,
				abstract,
				"/var/run/docker.sock",
				"/run/dbus/system_bus_socket",
			],
			files: [
				secret,
				"/etc/passwd",
				"/etc/hostname",
				"/proc/1/environ",
				`/proc/${process.pid}/environ`,
			],
		},
		new RenderProxy(LIMITS, () => undefined),
	);
	assert.equal(hits, 0);
	assert.deepEqual(result.interfaces, ["lo"]);
	assert.equal(result.tcp[`127.0.0.1:${PROXY_PORT}`], "connected");
	assert.equal(result.tcp[`127.0.0.1:${loopback}`], "ECONNREFUSED");
	for (const host of [
		`${external}:${all}`,
		"169.254.169.254:80",
		`${PUBLIC}:443`,
	])
		assert.equal(result.tcp[host], "ENETUNREACH", host);
	for (const host of [`${external}:${udpPort}`, `${PUBLIC}:443`])
		assert.equal(result.udp[host], "ENETUNREACH", host);
	for (const [name, state] of Object.entries(result.unix))
		assert.notEqual(state, "connected", name);
	for (const name of [
		secret,
		"/etc/passwd",
		"/etc/hostname",
		`/proc/${process.pid}/environ`,
	])
		assert.equal(result.files[name].ok, false, name);
	assert.deepEqual(result.dev, ["null", "random", "shm", "urandom", "zero"]);
	assert.ok(result.processes.length <= 2, JSON.stringify(result.processes));
	assert.deepEqual(
		result.env.filter((name: string) => !["HOME", "PWD"].includes(name)),
		[],
	);
	// Only the error stream and the two control pipes come from outside. The pipes
	// for the namespace set-up and the filter are gone. Node opens the rest itself.
	const inherited = result.fds
		.filter(
			([, link]: [number, string | null]) =>
				link && !/^(pipe|anon_inode):|\/fd$/.test(link),
		)
		.map(([fd, link]: [number, string]) => `${fd} ${link.replace(/\d+/, "")}`)
		.sort();
	assert.deepEqual(inherited, [
		"0 /dev/null",
		"1 /dev/null",
		"2 socket:[]",
		"3 socket:[]",
		"4 socket:[]",
	]);
	assert.equal(result.status.NoNewPrivs, "1");
	assert.equal(result.status.Seccomp, "2");
	assert.match(result.status.CapEff, /^0+$/);
	assert.match(result.status.CapBnd, /^0+$/);
	assert.equal(result.shm.value, 0);
	assert.equal(result.writeRoot.error, "EROFS");
	assert.equal(result.writeProgram.ok, false);
	assert.equal(result.fillTmp.error, "ENOSPC");

	// The control: without the network namespace the same probe gets through.
	const control = await probe(
		{
			tcp: [
				["127.0.0.1", loopback],
				[external, all],
			],
			unix: [abstract],
		},
		new RenderProxy(LIMITS, () => undefined),
		{ shareNetwork: true },
	);
	assert.deepEqual(Object.values(control.tcp), ["connected", "connected"]);
	assert.equal(control.unix[abstract], "connected");
	assert.equal(hits, 3);
});

test("nothing keeps running when the server is killed", async () => {
	for (const stage of ["waiting", "running"]) {
		const server = spawn(process.execPath, [crash, stage], {
			stdio: ["ignore", "pipe", "inherit"],
		});
		const pids = JSON.parse(
			await new Promise<string>((ok) =>
				server.stdout.once("data", (data) => ok(String(data))),
			),
		) as number[];
		assert.ok(pids.length >= 2 && pids.every(alive), stage);
		server.kill("SIGKILL");
		for (let i = 0; i < 100 && pids.some(alive); i++)
			await new Promise((ok) => setTimeout(ok, 20));
		assert.deepEqual(pids.filter(alive), [], stage);
	}
});

test("a program that ends at once is not waited for", async () => {
	const proxy = new RenderProxy(LIMITS, () => undefined);
	const sandbox = await startSandbox(
		sandboxOptions(proxy.server, {
			program: {
				path: process.execPath,
				args: ["-e", "0"],
				binds: ["/usr/lib", "/usr/lib64"],
			},
		}),
	);
	// Long enough for the program to be gone before anyone asks.
	await new Promise((ok) => setTimeout(ok, 500));
	const late = new Promise((ok) => setTimeout(ok, 2000, "still waiting"));
	assert.equal(await Promise.race([sandbox.closed, late]), undefined);
	await sandbox.stop();
	proxy.close();
});

test("rendering refuses to start when a part of the boundary is missing", async () => {
	const base = { browser: process.execPath, cgroup, network: {} };
	for (const [name, options] of Object.entries({
		bubblewrap: { bwrap: "/nonexistent/bwrap" },
		"a bubblewrap that fails": { bwrap: "/bin/false" },
		nsenter: { nsenter: "/nonexistent/nsenter" },
		"a proxy socket that cannot be opened": { nsenter: "/bin/false" },
		"the seccomp filter": { seccomp: null },
		cgroup: { cgroup: "/nonexistent" },
		browser: { browser: "/nonexistent/chrome" },
	}))
		await assert.rejects(
			render("https://example.org/", { ...base, ...options }),
			Unavailable,
			name,
		);
	assert.throws(() => seccompFilter("riscv64"), Unavailable);
	// bubblewrap itself rejects a broken filter, just before the program starts.
	await assert.rejects(
		render("https://example.org/", { ...base, seccomp: Buffer.from("broken") }),
		/seccomp/i,
	);
	// The server itself is not affected, and still rejects render=browser.
	const server = app(async (url) => ({
		url: url.href,
		bytes: Buffer.from("<ul><li>a</ul>"),
		type: "text/html",
		time: Date.now(),
		status: 200,
	}));
	const query = "/feed?url=https%3A%2F%2Fexample.org%2F&xpath_list=%2F%2Fli";
	assert.equal((await server.request(query)).status, 200);
	assert.equal((await server.request(`${query}&render=browser`)).status, 400);
	assert.equal((await server.request("/health")).status, 200);
});

/** Speaks to the proxy directly, as a compromised browser could. */
async function proxied(network: Network, limits: Partial<Limits> = {}) {
	const reasons: string[] = [];
	const proxy = new RenderProxy(
		{ ...LIMITS, ...limits },
		(reason) => reasons.push(reason),
		network,
	);
	const port = await listen(proxy.server, 0, "127.0.0.1");
	const raw = (text: string) =>
		new Promise<string>((ok) => {
			const socket = net.connect(port, "127.0.0.1", () => socket.write(text));
			let answer = "";
			socket.on("data", (data) => {
				answer += data;
				if (/^HTTP\/1.1 200 OK\r\n\r\n/.test(answer)) socket.destroy();
			});
			socket.on("error", () => undefined);
			socket.on("close", () => ok(answer));
		});
	return { proxy, port, raw, reasons };
}
const fixed = (table: Record<string, string>) => async (host: string) => [
	{ address: table[host] ?? host, family: 4 },
];

test("the proxy dials only checked public addresses", async (t) => {
	let hits = 0;
	const site = http.createServer((req, res) => {
		hits++;
		res.end(JSON.stringify([req.method, req.url, req.headers]));
	});
	const sitePort = await listen(site, 0, "127.0.0.1");
	t.after(() => site.close());
	const answers = [PUBLIC, "127.0.0.1"];
	const table = fixed({
		"news.example": PUBLIC,
		"loopback.example": "127.0.0.1",
		"private.example": "10.0.0.1",
		"metadata.example": "169.254.169.254",
		"own.example": "198.41.0.4",
		"interface.example": external ?? "127.0.0.1",
	});
	const { proxy, raw } = await proxied({
		lookup: async (host) =>
			host === "changing.example"
				? [{ address: answers.shift() ?? "127.0.0.1", family: 4 }]
				: host === "mixed.example"
					? [
							{ address: PUBLIC, family: 4 },
							{ address: "10.0.0.1", family: 4 },
						]
					: table(host),
		dial: () => net.connect(sitePort, "127.0.0.1"),
		own: ["198.41.0.4"],
	});
	t.after(() => proxy.close());
	const blocked = [
		"127.0.0.1",
		"[::1]",
		"0x7f000001",
		"169.254.169.254",
		"10.0.0.1",
		"loopback.example",
		"private.example",
		"metadata.example",
		"own.example",
		"interface.example",
		"mixed.example",
	];
	for (const host of blocked) {
		assert.match(
			await raw(`CONNECT ${host}:443 HTTP/1.1\r\nHost: x\r\n\r\n`),
			/^HTTP\/1.1 400/,
			host,
		);
		assert.match(
			await raw(`GET http://${host}/ HTTP/1.1\r\nHost: x\r\n\r\n`),
			/^HTTP\/1.1 400/,
			host,
		);
	}
	for (const request of [
		"CONNECT news.example:22 HTTP/1.1",
		"CONNECT a@news.example:443 HTTP/1.1",
		"GET http://news.example:8080/ HTTP/1.1",
		"GET https://news.example/ HTTP/1.1",
		"GET ftp://news.example/ HTTP/1.1",
		"GET / HTTP/1.1",
	])
		assert.match(
			await raw(`${request}\r\nHost: news.example\r\n\r\n`),
			/^HTTP\/1.1 400/,
			request,
		);
	assert.match(
		await raw(
			"POST http://news.example/ HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n",
		),
		/^HTTP\/1.1 405/,
	);
	assert.equal(hits, 0);
	assert.deepEqual(proxy.dialed, []);

	// The Host header cannot differ from the checked name, and proxy headers stay here.
	const page = await raw(
		"GET http://news.example/a?b HTTP/1.1\r\nHost: internal\r\nProxy-Authorization: x\r\nX-A: 1\r\n\r\n",
	);
	assert.match(page, /^HTTP\/1.1 200/);
	assert.match(page, /"GET","\/a\?b"/);
	assert.match(page, /"host":"news.example"/);
	assert.match(page, /"x-a":"1"/);
	assert.doesNotMatch(page, /internal|proxy-auth/i);

	// A name that changes its answer is dialed once, and refused the next time.
	assert.match(
		await raw("CONNECT changing.example:443 HTTP/1.1\r\nHost: x\r\n\r\n"),
		/^HTTP\/1.1 200/,
	);
	assert.match(
		await raw("CONNECT changing.example:443 HTTP/1.1\r\nHost: x\r\n\r\n"),
		/^HTTP\/1.1 400/,
	);
	assert.deepEqual(new Set(proxy.dialed), new Set([PUBLIC]));
});

test("connection and host limits end the render", async () => {
	for (const [limits, reason] of [
		[{ connections: 3 }, "connections"],
		[{ hosts: 3 }, "hosts"],
	] as const) {
		const site = net.createServer();
		const sitePort = await listen(site, 0, "127.0.0.1");
		const { raw, reasons, proxy } = await proxied(
			{
				lookup: fixed({
					"a.example": PUBLIC,
					"b.example": PUBLIC,
					"c.example": PUBLIC,
					"d.example": PUBLIC,
				}),
				dial: () => net.connect(sitePort, "127.0.0.1"),
			},
			limits,
		);
		const answers = [];
		for (const host of ["a", "b", "c", "d"])
			answers.push(
				await raw(`CONNECT ${host}.example:443 HTTP/1.1\r\nHost: x\r\n\r\n`),
			);
		assert.deepEqual(
			answers.map((text) => text.startsWith("HTTP/1.1 200")),
			[true, true, true, false],
		);
		assert.deepEqual(reasons, [reason]);
		assert.equal(proxy.dialed.length, 3);
		site.close();
	}
});

test("tunnels are slowed and cut off in both directions", async () => {
	for (const direction of ["received", "sent"] as const) {
		let atSite = 0;
		const site = net.createServer((socket) => {
			socket.on("error", () => undefined);
			socket.on("data", (data) => {
				atSite += data.length;
			});
			if (direction === "received") {
				const block = Buffer.alloc(65536);
				const pour = () => {
					while (!socket.destroyed && socket.write(block));
				};
				socket.on("drain", pour);
				pour();
			}
		});
		const sitePort = await listen(site, 0, "127.0.0.1");
		const limit = 300_000;
		const rate = 200_000;
		const { port, reasons } = await proxied(
			{
				lookup: fixed({ "news.example": PUBLIC }),
				dial: () => net.connect(sitePort, "127.0.0.1"),
			},
			{ received: limit, sent: limit, receiveRate: rate, sendRate: rate },
		);
		let atClient = 0;
		let started = 0;
		const seen: [number, number][] = [];
		await new Promise<void>((ok) => {
			const socket = net.connect(port, "127.0.0.1", () =>
				socket.write("CONNECT news.example:443 HTTP/1.1\r\nHost: x\r\n\r\n"),
			);
			socket.on("error", () => undefined);
			socket.on("close", () => ok());
			socket.on("data", (data) => {
				if (!started) {
					started = performance.now();
					if (direction === "sent") {
						const block = Buffer.alloc(65536);
						const pour = () => {
							while (!socket.destroyed && socket.write(block));
						};
						socket.on("drain", pour);
						pour();
					}
					return;
				}
				atClient += data.length;
			});
			const timer = setInterval(() => {
				if (started)
					seen.push([
						performance.now() - started,
						direction === "sent" ? atSite : atClient,
					]);
				if (socket.destroyed) clearInterval(timer);
			}, 50);
		});
		const total = direction === "sent" ? atSite : atClient;
		assert.ok(total > limit / 2 && total <= limit, `${direction}: ${total}`);
		assert.deepEqual(reasons, [`${direction} bytes`]);
		// One chunk of a tenth of a second may be in flight.
		for (const [ms, bytes] of seen)
			assert.ok(
				bytes <= (rate * ms) / 1000 + rate / 5,
				`${direction}: ${bytes} bytes after ${ms} ms`,
			);
		site.close();
	}
});
