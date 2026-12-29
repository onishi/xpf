import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import ip from "ipaddr.js";

export class Failure extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message);
	}
}
export function target(value: string, base?: URL) {
	let url: URL;
	try {
		url = new URL(value, base);
	} catch {
		throw new Failure("Invalid URL");
	}
	if (
		!["http:", "https:"].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.port ||
		url.href.length > 2048
	)
		throw new Failure("Forbidden URL");
	url.hash = "";
	return url;
}
export function allowed(s: string) {
	const a = ip.parse(s);
	return (
		a.range() === "unicast" &&
		(a.kind() === "ipv4"
			? s !== "168.63.129.16"
			: (a.toByteArray()[0] & 224) === 32)
	);
}
export type Page = {
	url: string;
	bytes: Buffer;
	type: string;
	time: number;
	status: number;
	etag?: string;
	modified?: string;
};
export type Fetcher = (url: URL, old?: Page) => Promise<Page>;
export async function resolve(
	host: string,
	lookupAll = async (name: string) => lookup(name, { all: true }),
) {
	const records = await lookupAll(host.replace(/^\[|\]$/g, ""));
	if (!records.length || records.some((r) => !allowed(r.address)))
		throw new Failure("Blocked address");
	return records[0];
}
export function request(
	url: URL,
	address: string,
	signal: AbortSignal,
	old?: Page,
) {
	return new Promise<Page | URL>((ok, fail) => {
		const headers: Record<string, string> = {
			"user-agent": "XPathFeed/1",
			"accept-encoding": "identity",
		};
		if (old?.url === url.href) {
			if (old.etag) headers["if-none-match"] = old.etag;
			if (old.modified) headers["if-modified-since"] = old.modified;
		}
		// Preserve Host and TLS verification while preventing a second DNS lookup.
		const req = (url.protocol === "https:" ? https : http).get(
			url,
			{
				signal,
				headers,
				agent: false,
				family: ip.parse(address).kind() === "ipv4" ? 4 : 6,
				lookup: (_name, _opts, cb) =>
					cb(null, address, ip.parse(address).kind() === "ipv4" ? 4 : 6),
			},
			(res) => {
				const status = res.statusCode ?? 0;
				const {
					location,
					etag,
					"last-modified": modified,
					"content-type": type = "",
				} = res.headers;
				if (status === 304 && old?.url === url.href) {
					res.destroy();
					return ok({ ...old, time: Date.now() });
				}
				if ([301, 302, 303, 307, 308].includes(status) && location) {
					res.destroy();
					try {
						ok(target(location, url));
					} catch (e) {
						fail(e);
					}
					return;
				}
				if (status < 200 || status >= 300) {
					res.destroy();
					return fail(new Failure(`Upstream HTTP ${status}`, 502));
				}
				if (
					!/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(type) ||
					(res.headers["content-encoding"] &&
						res.headers["content-encoding"] !== "identity")
				) {
					res.destroy();
					return fail(new Failure("Expected uncompressed HTML", 502));
				}
				const chunks: Buffer[] = [];
				let size = 0;
				res.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (size > 1024 * 1024) {
						fail(new Failure("HTML too large", 502));
						res.destroy();
					} else chunks.push(chunk);
				});
				res.on("error", fail);
				res.on("end", () =>
					ok({
						url: url.href,
						type,
						time: Date.now(),
						status,
						bytes: Buffer.concat(chunks),
						etag,
						modified,
					}),
				);
			},
		);
		req.on("error", fail);
	});
}
export function boundedFetch(
	hop?: (host: string, address?: string) => void,
): Fetcher {
	// OS lookups can outlive a timed-out request.
	let resolving = 0;
	return async (url, old) => {
		const signal = AbortSignal.timeout(10000);
		const timeout = new Promise<never>((_, fail) =>
			signal.addEventListener(
				"abort",
				() => fail(new Failure("Fetch timeout", 504)),
				{ once: true },
			),
		);
		try {
			for (let i = 0; i <= 4; i++) {
				const host = url.hostname;
				hop?.(host);
				if (hop && resolving >= 2) throw new Failure("DNS busy", 503);
				resolving++;
				const { address } = await Promise.race([
					resolve(host).finally(() => {
						resolving--;
					}),
					timeout,
				]);
				hop?.(host, address);
				const result = await Promise.race([
					request(url, address, signal, old),
					timeout,
				]);
				if (!(result instanceof URL)) return result;
				url = result;
			}
			throw new Failure("Too many redirects", 502);
		} catch (e) {
			if (e instanceof Failure) throw e;
			throw new Failure("Fetch failed", 502);
		}
	};
}
export const fetchPage = boundedFetch();
export function cache(
	fetcher: Fetcher,
	ttl = Number(process.env.CACHE_TTL ?? 600),
	capacity = 32,
) {
	const entries = new Map<string, Page>();
	const pending = new Map<string, Promise<Page>>();
	return async (url: URL) => {
		const key = url.href;
		const old = entries.get(key);
		if (old && Date.now() - old.time < ttl * 1000) return old;
		const current = pending.get(key);
		if (current) return current;
		const job = fetcher(url, old)
			.then((page) => {
				entries.set(key, page);
				if (entries.size > capacity)
					entries.delete(entries.keys().next().value as string);
				return page;
			})
			.finally(() => pending.delete(key));
		pending.set(key, job);
		return job;
	};
}
