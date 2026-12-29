import type { Outline } from "./outline.js";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { Failure, target, type Page, type Fetcher } from "./http.js";
export const defaults = {
	title: "//a",
	link: "//a/@href",
	image: "//img/@src",
	description: "//*",
};
export type Item = typeof defaults;
export type Feed = { title: string; url: string; items: Item[] };
export type Job = { page: Page; rules: Item; list: string };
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
	if (q.has("render") || !["rss", null].includes(q.get("format")))
		throw new Failure("Only static RSS is available");
	return { url, rules, list };
}
export async function preview(q: URLSearchParams, fetcher: Fetcher) {
	const { url, rules, list } = parse(q);
	const page = await fetcher(url);
	return run<Feed>({ page, rules, list });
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
export function rss(f: Feed) {
	const counts = new Map<string, number>();
	for (const { link } of f.items) counts.set(link, (counts.get(link) ?? 0) + 1);
	const items = f.items.map((i) => {
		const guid = createHash("sha256")
			.update(
				!i.link
					? JSON.stringify([f.url, i.title, i.description])
					: counts.get(i.link) === 1
						? i.link
						: JSON.stringify([i.link, i.title, i.description, i.image]),
			)
			.digest("hex");
		const description =
			(i.image ? `<img src="${xmlEscape(i.image)}" alt=""><br>` : "") +
			xmlEscape(i.description);
		return `<item><guid isPermaLink="false">${guid}</guid><title>${xmlEscape(i.title)}</title>${i.link ? `<link>${xmlEscape(i.link)}</link>` : ""}<description>${xmlEscape(description)}</description></item>`;
	});
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xmlEscape(f.title)}</title><link>${xmlEscape(f.url)}</link><description>${xmlEscape(f.url)}</description>${items.join("")}</channel></rss>`;
}
