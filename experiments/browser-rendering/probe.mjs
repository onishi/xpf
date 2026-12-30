// Stands in for a compromised browser: it runs in the same sandbox and reports
// everything it can reach. Its instructions come in and results go out on the
// pipes that would control the browser.
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";

const attempt = (fn) => {
	try {
		return { ok: true, value: fn() };
	} catch (error) {
		return { ok: false, error: error.code ?? error.message };
	}
};
const connect = (options) =>
	new Promise((done) => {
		const socket = net.connect({ ...options, timeout: 1500 });
		const end = (result) => {
			socket.destroy();
			done(result);
		};
		socket.on("connect", () => end("connected"));
		socket.on("timeout", () => end("timeout"));
		socket.on("error", (error) => end(error.code ?? "error"));
	});
const udp = (host, port) =>
	new Promise((done) => {
		const socket = dgram.createSocket("udp4");
		socket.on("error", (error) => done(error.code));
		socket.send("x", port, host, (error) => {
			done(error?.code ?? "sent");
			socket.close();
		});
	});
const ask = JSON.parse(fs.readFileSync(3, "utf8"));
const result = {
	tcp: {},
	udp: {},
	unix: {},
	files: {},
	interfaces: Object.keys(os.networkInterfaces()),
	routes: attempt(
		() =>
			fs.readFileSync("/proc/net/route", "utf8").trim().split("\n").length - 1,
	),
	root: fs.readdirSync("/").sort(),
	etc: attempt(() => fs.readdirSync("/etc").sort()),
	dev: fs.readdirSync("/dev").sort(),
	processes: fs
		.readdirSync("/proc")
		.filter((name) => /^\d+$/.test(name))
		.map(
			(pid) =>
				attempt(
					() => fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0],
				).value,
		),
	env: Object.keys(process.env).sort(),
	fds: fs
		.readdirSync("/proc/self/fd")
		.map((fd) => [
			Number(fd),
			attempt(() => fs.readlinkSync(`/proc/self/fd/${fd}`)).value,
		]),
	status: Object.fromEntries(
		fs
			.readFileSync("/proc/self/status", "utf8")
			.split("\n")
			.map((line) => line.split(":\t"))
			.filter(([name]) => /^(CapEff|CapBnd|NoNewPrivs|Seccomp)$/.test(name)),
	),
	shm: attempt(
		() =>
			fs.readFileSync("/proc/sysvipc/shm", "utf8").trim().split("\n").length -
			1,
	),
	writeRoot: attempt(() => fs.writeFileSync("/x", "x")),
	writeProgram: attempt(() => fs.writeFileSync(process.execPath, "x")),
	fillTmp: attempt(() =>
		fs.writeFileSync("/tmp/big", Buffer.alloc(80 * 1024 * 1024)),
	),
};
for (const [host, port] of ask.tcp)
	result.tcp[`${host}:${port}`] = await connect({ host, port });
for (const [host, port] of ask.udp)
	result.udp[`${host}:${port}`] = await udp(host, port);
for (const path of ask.unix) result.unix[path] = await connect({ path });
for (const path of ask.files)
	result.files[path] = attempt(() => fs.readFileSync(path, "utf8").length);
fs.writeFileSync(4, JSON.stringify(result));
