// The browser's only way out. It runs outside the sandbox, accepts connections
// on a socket that lives inside it, and applies the checks of a static fetch.
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { lookup as dnsLookup } from "node:dns/promises";
import type { Socket } from "node:net";
import { Failure, resolve, target } from "../../src/http.js";

export type Limits = {
	connections: number;
	hosts: number;
	received: number;
	sent: number;
	receiveRate: number;
	sendRate: number;
};
export type Lookup = (
	host: string,
) => Promise<{ address: string; family: number }[]>;
export type Dial = (address: string, port: number) => Socket;
export type Network = {
	lookup?: Lookup;
	dial?: Dial;
	/** Addresses that reach this server from outside, such as one behind NAT. */
	own?: string[];
};

const used = new WeakSet<Socket>();

/** Counts bytes and delays them so that the rate is never exceeded. */
class Meter {
	total = 0;
	private free = 0;
	constructor(
		private readonly limit: number,
		private readonly rate: number,
		private readonly exceeded: () => void,
	) {}
	// At most a tenth of a second's worth passes at a time.
	get chunk() {
		return Math.max(1, Math.floor(this.rate / 10));
	}
	async take(size: number) {
		this.total += size;
		if (this.total > this.limit) {
			this.exceeded();
			throw new Failure("Render limit reached", 422);
		}
		const now = performance.now();
		const start = Math.max(now, this.free);
		this.free = start + (size / this.rate) * 1000;
		if (this.free > now)
			await new Promise((ok) => setTimeout(ok, this.free - now));
	}
}

export function ownAddresses(extra: string[] = []) {
	return new Set([
		...Object.values(os.networkInterfaces()).flatMap((list) =>
			(list ?? []).map((entry) => entry.address),
		),
		...extra,
	]);
}

export class RenderProxy {
	readonly server: http.Server;
	/** Addresses that were dialed, for the tests. */
	readonly dialed: string[] = [];
	readonly refused: string[] = [];
	readonly received: Meter;
	readonly sent: Meter;
	private readonly sockets = new Set<Socket>();
	private readonly hosts = new Set<string>();
	private readonly own: Set<string>;
	private readonly lookup: Lookup;
	private readonly dial: Dial;
	private connections = 0;
	private closed = false;

	constructor(
		private readonly limits: Limits,
		private readonly onLimit: (reason: string) => void,
		network: Network = {},
	) {
		this.own = ownAddresses(network.own);
		this.lookup = network.lookup ?? ((host) => dnsLookup(host, { all: true }));
		this.dial = network.dial ?? ((host, port) => net.connect({ host, port }));
		const over = (what: string) => () => this.stop(what);
		this.received = new Meter(
			limits.received,
			limits.receiveRate,
			over("received bytes"),
		);
		this.sent = new Meter(limits.sent, limits.sendRate, over("sent bytes"));
		this.server = http.createServer({ maxHeaderSize: 16384 });
		this.server.on("connection", (socket) => this.track(socket));
		this.server.on("clientError", (_error, socket) => socket.destroy());
		this.server.on("upgrade", (_req, socket) => socket.destroy());
		this.server.on("connect", (req, client, head) =>
			this.tunnel(req.url ?? "", client as Socket, head),
		);
		this.server.on("request", (req) => this.plain(req));
	}

	private track(socket: Socket) {
		if (this.closed) return void socket.destroy();
		this.sockets.add(socket);
		socket.on("error", () => socket.destroy());
		socket.on("close", () => this.sockets.delete(socket));
	}
	private stop(reason: string) {
		if (this.closed) return;
		this.close();
		this.onLimit(reason);
	}
	close() {
		this.closed = true;
		this.server.close();
		for (const socket of this.sockets) socket.destroy();
	}

	/** Checks the name once and connects to the address that was checked. */
	private async open(url: URL, port: number) {
		if (++this.connections > this.limits.connections) {
			this.stop("connections");
			throw new Failure("Render limit reached", 422);
		}
		this.hosts.add(url.hostname);
		if (this.hosts.size > this.limits.hosts) {
			this.stop("hosts");
			throw new Failure("Render limit reached", 422);
		}
		const { address } = await resolve(url.hostname, this.lookup);
		if (this.own.has(address)) throw new Failure("Blocked address");
		if (this.closed) throw new Failure("Render ended", 422);
		this.dialed.push(address);
		const upstream = this.dial(address, port);
		this.track(upstream);
		await new Promise<void>((ok, fail) => {
			upstream.once("connect", ok);
			upstream.once("close", () => fail(new Failure("Fetch failed", 502)));
		});
		return upstream;
	}

	private refuse(client: Socket, what: string, error: unknown) {
		this.refused.push(what);
		const status = error instanceof Failure ? error.status : 502;
		client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`);
	}

	private async tunnel(authority: string, client: Socket, head: Buffer) {
		try {
			const match = /^(.+):(443|80)$/.exec(authority);
			if (!match) throw new Failure("Forbidden URL");
			// Port 80 is for ws:// pages. target() rejects credentials and odd names.
			const url = target(`https://${match[1]}/`);
			const upstream = await this.open(url, Number(match[2]));
			client.write("HTTP/1.1 200 OK\r\n\r\n");
			this.relay(client, upstream, head);
		} catch (error) {
			this.refuse(client, authority, error);
		}
	}

	private async plain(req: http.IncomingMessage) {
		const client = req.socket;
		// One request per connection keeps the raw relay below simple.
		client.pause();
		try {
			if (used.has(client)) throw new Failure("One request only");
			used.add(client);
			if (!["GET", "HEAD"].includes(req.method ?? ""))
				throw new Failure("Method not allowed", 405);
			if (req.headers["content-length"] || req.headers["transfer-encoding"])
				throw new Failure("No request body", 400);
			const url = target(req.url ?? "");
			if (url.protocol !== "http:") throw new Failure("Forbidden URL");
			const upstream = await this.open(url, 80);
			const headers = [`Host: ${url.host}`, "Connection: close"];
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				const name = req.rawHeaders[i];
				if (
					!/^(host|connection|proxy-.*|keep-alive|upgrade|te|trailer)$/i.test(
						name,
					)
				)
					headers.push(`${name}: ${req.rawHeaders[i + 1]}`);
			}
			const head = Buffer.from(
				`${req.method} ${url.pathname}${url.search} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`,
				"latin1",
			);
			await this.sent.take(head.length);
			upstream.write(head);
			await this.pump(upstream, client, this.received);
			client.end();
			upstream.destroy();
		} catch (error) {
			if (!client.destroyed) this.refuse(client, req.url ?? "", error);
		}
	}

	private relay(client: Socket, upstream: Socket, head: Buffer) {
		const up = async () => {
			if (head.length) client.unshift(head);
			await this.pump(client, upstream, this.sent);
			upstream.end();
		};
		const down = async () => {
			await this.pump(upstream, client, this.received);
			client.end();
		};
		for (const job of [up(), down()])
			job.catch(() => {
				client.destroy();
				upstream.destroy();
			});
	}

	private async pump(from: Socket, to: Socket, meter: Meter) {
		for await (const data of from as AsyncIterable<Buffer>)
			for (let i = 0; i < data.length; i += meter.chunk) {
				const part = data.subarray(i, i + meter.chunk);
				await meter.take(part.length);
				if (to.destroyed) return;
				if (!to.write(part))
					await new Promise<void>((ok) => {
						const done = () => {
							to.off("drain", done);
							to.off("close", done);
							ok();
						};
						to.once("drain", done);
						to.once("close", done);
					});
			}
	}
}
