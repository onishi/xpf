// Starts one program in its own namespaces with bubblewrap. It fails before the
// program runs if any part of the boundary cannot be set up.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	access,
	constants,
	mkdir,
	readdir,
	readFile,
	rmdir,
	writeFile,
} from "node:fs/promises";
import type { Server } from "node:net";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

export class Unavailable extends Error {}

export type Program = {
	path: string;
	args: string[];
	/** Read-only paths to show. Missing optional ones are skipped. */
	binds: string[];
};
export type Resources = { memory: number; cpu: number; pids: number };
export type SandboxOptions = {
	program: Program;
	proxy: Server;
	/** A cgroup v2 directory that this user may manage. null only in tests. */
	cgroup: string | null;
	resources: Resources;
	bwrap?: string;
	nsenter?: string;
	seccomp?: Buffer | null;
	/** Leaves out the network namespace. Tests only, to show what it prevents. */
	shareNetwork?: boolean;
};
export const PROXY_PORT = 3128;
const TMP = 64 * 1024 * 1024;
const listener = fileURLToPath(
	new URL(
		"../../../../experiments/browser-rendering/listener.mjs",
		import.meta.url,
	),
);

// Calls that a browser does not need and that widen the kernel's attack surface.
// Numbers are in the order x64, arm64.
const DENIED: Record<string, [number, number]> = {
	acct: [163, 89],
	add_key: [248, 217],
	bpf: [321, 280],
	clock_settime: [227, 112],
	delete_module: [176, 106],
	finit_module: [313, 273],
	fsconfig: [431, 431],
	fsmount: [432, 432],
	fsopen: [430, 430],
	fspick: [433, 433],
	init_module: [175, 105],
	io_uring_enter: [426, 426],
	io_uring_register: [427, 427],
	io_uring_setup: [425, 425],
	kexec_file_load: [320, 294],
	kexec_load: [246, 104],
	keyctl: [250, 219],
	mount: [165, 40],
	mount_setattr: [442, 442],
	move_mount: [429, 429],
	name_to_handle_at: [303, 264],
	open_by_handle_at: [304, 265],
	open_tree: [428, 428],
	perf_event_open: [298, 241],
	pivot_root: [155, 41],
	process_vm_readv: [310, 270],
	process_vm_writev: [311, 271],
	ptrace: [101, 117],
	quotactl: [179, 60],
	reboot: [169, 142],
	request_key: [249, 218],
	setns: [308, 268],
	settimeofday: [164, 170],
	swapoff: [168, 225],
	swapon: [167, 224],
	syslog: [103, 116],
	umount2: [166, 39],
	userfaultfd: [323, 282],
};
const EPERM = 1;
const EAFNOSUPPORT = 97;

/**
 * Builds the filter. A network namespace does not cover every socket family
 * (AF_VSOCK reaches the hypervisor), so only UNIX, IPv4, IPv6 and netlink remain.
 */
export function seccompFilter(
	arch: string = process.arch,
	extra: number[] = [],
) {
	const column = { x64: 0, arm64: 1 }[arch];
	if (column === undefined)
		throw new Unavailable(`No seccomp filter for ${arch}`);
	const audit = [0xc000003e, 0xc00000b7][column];
	const socket = [41, 198][column];
	const ops: [number, number, number, number][] = [];
	const LOAD = 0x20;
	const EQ = 0x15;
	const GE = 0x35;
	const RET = 0x06;
	const ALLOW = 0x7fff0000;
	const KILL = 0x80000000;
	const errno = (n: number) => 0x00050000 | n;
	ops.push([LOAD, 0, 0, 4], [EQ, 1, 0, audit], [RET, 0, 0, KILL]);
	ops.push([LOAD, 0, 0, 0]);
	// The x32 calls would pass under other numbers.
	if (column === 0) ops.push([GE, 0, 1, 0x40000000], [RET, 0, 0, KILL]);
	for (const n of [
		...Object.values(DENIED).map((pair) => pair[column]),
		...extra,
	])
		ops.push([EQ, 0, 1, n], [RET, 0, 0, errno(EPERM)]);
	ops.push([EQ, 1, 0, socket], [RET, 0, 0, ALLOW], [LOAD, 0, 0, 16]);
	for (const family of [1, 2, 10, 16])
		ops.push([EQ, 0, 1, family], [RET, 0, 0, ALLOW]);
	ops.push([RET, 0, 0, errno(EAFNOSUPPORT)]);
	const out = Buffer.alloc(ops.length * 8);
	ops.forEach(([code, yes, no, k], i) => {
		out.writeUInt16LE(code, i * 8);
		out.writeUInt8(yes, i * 8 + 2);
		out.writeUInt8(no, i * 8 + 3);
		out.writeUInt32LE(k >>> 0, i * 8 + 4);
	});
	return out;
}

const exists = (path: string, mode = constants.F_OK) =>
	access(path, mode).then(
		() => true,
		() => false,
	);

/**
 * Removes what a killed server left behind. Renders run one at a time and a
 * server has its own parent directory, so nothing there can still be in use.
 */
async function sweep(parent: string) {
	const names = await readdir(parent).catch(() => []);
	for (const name of names.filter((n) => n.startsWith("render-"))) {
		await writeFile(`${parent}/${name}/cgroup.kill`, "1").catch(
			() => undefined,
		);
		await remove(`${parent}/${name}`);
	}
}
async function remove(dir: string) {
	// The kernel empties a cgroup a moment after its last process dies.
	for (let i = 0; i < 100 && (await exists(dir)); i++)
		await rmdir(dir).catch(() => new Promise((ok) => setTimeout(ok, 20)));
}

async function createCgroup(parent: string, limits: Resources) {
	await sweep(parent);
	const dir = `${parent}/render-${randomUUID()}`;
	try {
		await mkdir(dir);
		await writeFile(`${dir}/memory.max`, String(limits.memory));
		await writeFile(`${dir}/memory.swap.max`, "0");
		await writeFile(`${dir}/memory.oom.group`, "1");
		await writeFile(
			`${dir}/cpu.max`,
			`${Math.round(limits.cpu * 100000)} 100000`,
		);
		await writeFile(`${dir}/pids.max`, String(limits.pids));
	} catch (error) {
		await rmdir(dir).catch(() => undefined);
		throw new Unavailable(`cgroup: ${(error as Error).message}`);
	}
	return dir;
}

function first(stream: Readable, child: ChildProcess, what: string) {
	return new Promise<string>((ok, fail) => {
		let text = "";
		stream.on("data", (data: Buffer) => {
			text += data;
			if (text.includes("}")) ok(text);
		});
		const failed = () => fail(new Unavailable(`${what} did not start`));
		child.once("error", failed);
		child.once("close", failed);
	});
}

export type Sandbox = {
	child: ChildProcess;
	/** The first process inside, as numbered outside. */
	pid: number;
	input: Writable;
	output: Readable;
	stderr: () => string;
	cgroup: string | null;
	usage: () => Promise<{
		peak: number;
		cpuMs: number;
		pids: number;
		oom: boolean;
	} | null>;
	/** Resolves when the program has ended, also if it already had. */
	closed: Promise<void>;
	stop: () => Promise<void>;
};

export async function startSandbox(options: SandboxOptions): Promise<Sandbox> {
	const {
		program,
		cgroup: parent,
		bwrap = "/usr/bin/bwrap",
		nsenter = "/usr/bin/nsenter",
	} = options;
	const filter =
		options.seccomp === undefined ? seccompFilter() : options.seccomp;
	if (!filter?.length) throw new Unavailable("seccomp filter is missing");
	for (const path of [bwrap, nsenter, program.path])
		if (!(await exists(path, constants.X_OK)))
			throw new Unavailable(`${path} is missing`);
	const cgroup =
		parent === null ? null : await createCgroup(parent, options.resources);

	const binds: string[] = [];
	for (const path of new Set([...program.binds, program.path]))
		if (await exists(path)) binds.push("--ro-bind", path, path);
	const args = [
		"--unshare-user",
		...(options.shareNetwork ? [] : ["--unshare-net"]),
		"--unshare-pid",
		"--unshare-ipc",
		"--unshare-uts",
		"--unshare-cgroup",
		"--die-with-parent",
		"--new-session",
		"--cap-drop",
		"ALL",
		"--clearenv",
		"--setenv",
		"HOME",
		"/tmp",
		...binds,
		"--symlink",
		"usr/lib",
		"/lib",
		"--symlink",
		"usr/lib64",
		"/lib64",
		"--proc",
		"/proc",
		"--dir",
		"/dev",
		...["null", "zero", "random", "urandom"].flatMap((name) => [
			"--dev-bind",
			`/dev/${name}`,
			`/dev/${name}`,
		]),
		"--size",
		String(TMP),
		"--tmpfs",
		"/dev/shm",
		"--size",
		String(TMP),
		"--tmpfs",
		"/tmp",
		"--remount-ro",
		"/",
		"--chdir",
		"/tmp",
		"--info-fd",
		"5",
		"--block-fd",
		"6",
		"--seccomp",
		"7",
		"--",
		program.path,
		...program.args,
	];
	// The shell enters the cgroup before bubblewrap starts, so nothing escapes it.
	const child = spawn(
		"/bin/sh",
		[
			"-c",
			'if [ -n "$1" ]; then echo $$ > "$1/cgroup.procs" || exit 125; fi; shift; exec "$@"',
			"sh",
			cgroup ?? "",
			bwrap,
			...args,
		],
		{
			env: {},
			stdio: [
				"ignore",
				"ignore",
				"pipe",
				"pipe",
				"pipe",
				"pipe",
				"pipe",
				"pipe",
			],
		},
	);
	const stdio = child.stdio as unknown as (Readable & Writable)[];
	for (const stream of stdio) stream?.on("error", () => undefined);
	let log = "";
	stdio[2].on("data", (data: Buffer) => {
		log = (log + data).slice(-4096);
	});
	const closed = new Promise<void>((ok) => {
		child.once("close", () => ok());
		child.once("error", () => ok());
	});
	const number = async (name: string) =>
		(await readFile(`${cgroup}/${name}`, "utf8").catch(() => "")).trim();
	const usage = async () => {
		if (!cgroup) return null;
		const cpu = /usage_usec (\d+)/.exec(await number("cpu.stat"));
		const oom = /oom_kill (\d+)/.exec(await number("memory.events"));
		return {
			peak: Number(await number("memory.peak")),
			cpuMs: Number(cpu?.[1] ?? 0) / 1000,
			pids: Number(await number("pids.peak")),
			oom: Number(oom?.[1] ?? 0) > 0,
		};
	};
	let pid = 0;
	let stopping: Promise<void> | undefined;
	const stop = () => {
		stopping ??= (async () => {
			if (cgroup)
				await writeFile(`${cgroup}/cgroup.kill`, "1").catch(() => undefined);
			// While it waits for the proxy socket, the inner process does not yet
			// follow bubblewrap when that is killed.
			if (pid)
				try {
					process.kill(pid, "SIGKILL");
				} catch {}
			child.kill("SIGKILL");
			await closed;
			if (cgroup) await remove(cgroup);
		})();
		return stopping;
	};

	try {
		const info = JSON.parse(await first(stdio[5], child, "bubblewrap"));
		pid = Number(info["child-pid"]);
		if (options.shareNetwork)
			await new Promise<void>((ok) =>
				options.proxy.listen(PROXY_PORT, "127.0.0.1", ok),
			);
		else await listen(nsenter, pid, options.proxy);
		// bubblewrap also continues when fd 6 closes because the server died. It
		// reads the filter only after that and refuses an empty one, so the
		// program cannot start without this server.
		stdio[7].end(filter);
		stdio[6].end("1");
		return {
			child,
			pid,
			input: stdio[3],
			output: stdio[4],
			stderr: () => log,
			cgroup,
			usage,
			closed,
			stop,
		};
	} catch (error) {
		await stop();
		const reason = error instanceof Error ? error.message : String(error);
		throw new Unavailable(`${reason}${log ? `: ${log.trim()}` : ""}`);
	}
}

function listen(nsenter: string, pid: number, proxy: Server) {
	return new Promise<void>((ok, fail) => {
		const helper = spawn(
			nsenter,
			[
				"--preserve-credentials",
				"-t",
				String(pid),
				"-U",
				"-n",
				process.execPath,
				listener,
				String(PROXY_PORT),
			],
			{
				env: {},
				stdio: ["ignore", "ignore", "pipe", "ipc"],
				timeout: 5000,
				killSignal: "SIGKILL",
			},
		);
		let log = "";
		helper.stderr?.on("data", (data: Buffer) => {
			log += data;
		});
		helper.once("message", (_message, handle) => {
			if (!handle) return fail(new Unavailable("No proxy socket"));
			proxy.listen(handle as Server, () => ok());
		});
		helper.once("error", (error) => fail(new Unavailable(error.message)));
		helper.once("close", (code) => {
			if (code !== 0)
				fail(new Unavailable(`Proxy socket: ${log.trim() || code}`));
		});
	});
}
