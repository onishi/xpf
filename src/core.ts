import type { Outline } from "./outline.js";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { Failure, target, type Page, type Fetcher } from "./http.js";
export const defaults = {
	title: "//a",
	link: "//a/@href",
	image: "//img/@src",
	description: "//*",
	date: "",
	author: "",
};
type Rules = typeof defaults;
export type Item = Omit<Rules, "date" | "author"> & {
	date?: string;
	author?: string;
};
export type Feed = { title: string; url: string; items: Item[] };
export type Job = { page: Page; rules: Rules; list: string };
export function parse(q: URLSearchParams) {
	const source = q.get("url") || "";
	const url = target(/^[\w+.-]+:/.test(source) ? source : `http://${source}`);
	const list = q.get("xpath_list") || "";
	const rules = { ...defaults };
	for (const key of Object.keys(rules) as (keyof Item)[])
		rules[key] = q.get(`xpath_item_${key}`) || rules[key];
	if (
		!list.trim() ||
		[list, ...Object.values(rules)].some((s) => s.length > 512)
	)
		throw new Failure("Missing or oversized selector");
	if (
		q.has("render") ||
		!["rss", "atom", "json", null].includes(q.get("format"))
	)
		throw new Failure("Unsupported format or render mode");
	return { url, rules, list };
}
export async function preview(q: URLSearchParams, fetcher: Fetcher) {
	const { url, rules, list } = parse(q);
	const page = await fetcher(url);
	const feed = await run<Feed>({ page, rules, list });
	if (
		q.get("format") === "atom" &&
		(!feed.items.length || feed.items.some((i) => !i.date || !i.author))
	)
		throw new Failure("Atom requires items with dates and authors", 422);
	return feed;
}
export type Inspection = {
	page: Page;
	selector: string;
	scope?: string;
	mode: "summary" | "html" | "value";
	offset: number;
	limit: number;
};
export type Matches = {
	url: string;
	total: number;
	values: string[];
	truncated: boolean;
};
export function inspect(input: Inspection) {
	return run<Matches>(input);
}
export type Visual = Job & { field: keyof Item | ""; blank: boolean };
export async function outline(q: URLSearchParams, load: Fetcher) {
	const field = q.get("field") || "";
	if (field && !Object.hasOwn(defaults, field))
		throw new Failure("Invalid field");
	const blank = !q.get("xpath_list");
	if (blank) q.set("xpath_list", "*");
	const { url, list, rules } = parse(q);
	return run<Outline>({
		page: await load(url),
		list,
		rules,
		blank,
		field: field as Visual["field"],
	});
}
function run<T>(job: Job | Inspection | Visual) {
	return new Promise<T>((ok, fail) => {
		const child = fork(new URL("./extract.js", import.meta.url), [], {
			serialization: "advanced",
			silent: true,
			execArgv: ["--max-old-space-size=128"],
			env: {},
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
		const limit = () => {
			clearTimeout(timer);
			fail(new Failure("Extraction limit exceeded", 422));
		};
		child.once("error", limit);
		child.once("exit", limit);
		child.once("message", (result: T | null) => {
			clearTimeout(timer);
			child.kill();
			if (!result) fail(new Failure("Invalid selector or document", 422));
			else ok(result);
		});
		child.send(job);
	});
}
function xmlEscape(s: string) {
	return s
		.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}
// Repair truncated UTF-16 only after computing the legacy RSS GUID.
// Unicode mode matches isolated surrogates but leaves complete pairs intact.
function jsonText(value: string) {
	return value.replace(/[\ud800-\udfff]/gu, "");
}

function identified(f: Feed) {
	const counts = new Map<string, number>();
	for (const { link } of f.items) counts.set(link, (counts.get(link) ?? 0) + 1);
	return f.items.map((i) => {
		const guid = createHash("sha256")
			.update(
				!i.link
					? JSON.stringify([f.url, i.title, i.description])
					: counts.get(i.link) === 1
						? i.link
						: JSON.stringify([i.link, i.title, i.description, i.image]),
			)
			.digest("hex");
		return { ...i, guid };
	});
}
function html(i: Item) {
	return (
		(i.image ? `<img src="${xmlEscape(i.image)}" alt=""><br>` : "") +
		xmlEscape(i.description)
	);
}
export function rss(f: Feed) {
	const items = identified(f).map((i) => {
		const { guid, date, author } = i;
		const description = html(i);
		return `<item><guid isPermaLink="false">${guid}</guid><title>${xmlEscape(i.title)}</title>${i.link ? `<link>${xmlEscape(i.link)}</link>` : ""}<description>${xmlEscape(description)}</description>${date ? `<pubDate>${new Date(date).toUTCString()}</pubDate>` : ""}${author ? `<dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">${xmlEscape(author)}</dc:creator>` : ""}</item>`;
	});
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xmlEscape(f.title)}</title><link>${xmlEscape(f.url)}</link><description>${xmlEscape(f.url)}</description>${items.join("")}</channel></rss>`;
}

// RFC 6920 named information URI, using the same digest as the RSS GUID.
function ni(hex: string) {
	return `ni:///sha-256;${Buffer.from(hex, "hex").toString("base64url")}`;
}
export function serialize(f: Feed, q: URLSearchParams, limit = f.items.length) {
	const format = q.get("format");
	if (format !== "atom" && format !== "json")
		return { type: "application/rss+xml", body: rss(f) };
	// Count links before MCP truncation. Disambiguate repeated legacy GUIDs
	// only for formats requiring distinct item identities.
	const seen = new Map<string, number>();
	const items = identified(f)
		.slice(0, limit)
		.map((item) => {
			const n = seen.get(item.guid) ?? 0;
			seen.set(item.guid, n + 1);
			if (n)
				item.guid = createHash("sha256")
					.update(`${item.guid}:${n}`)
					.digest("hex");
			return item;
		});
	if (format === "json")
		return {
			type: "application/feed+json",
			body: JSON.stringify({
				version: "https://jsonfeed.org/version/1.1",
				title: jsonText(f.title),
				home_page_url: f.url,
				items: items.map((i) => ({
					id: i.guid,
					url: i.link || undefined,
					title: jsonText(i.title) || undefined,
					content_text: jsonText(i.description || i.title),
					image: i.image || undefined,
					date_published: i.date,
					authors: i.author ? [{ name: i.author }] : undefined,
				})),
			}),
		};

	const { url, list, rules } = parse(q);
	const id = ni(
		createHash("sha256")
			.update(JSON.stringify([url.href, list, rules]))
			.digest("hex"),
	);
	const updated = items
		.map((i) => i.date)
		.sort()
		.at(-1);
	const entries = items.map(
		(i) =>
			`<entry><id>${ni(i.guid)}</id><title>${xmlEscape(i.title)}</title><updated>${i.date}</updated><author><name>${xmlEscape(i.author ?? "")}</name></author>${i.link ? `<link href="${xmlEscape(i.link)}"/>` : ""}<content type="html">${xmlEscape(html(i))}</content></entry>`,
	);
	return {
		type: "application/atom+xml",
		body: `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>${id}</id><title>${xmlEscape(f.title)}</title><updated>${updated}</updated><link href="${xmlEscape(f.url)}"/>${entries.join("")}</feed>`,
	};
}
