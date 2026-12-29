import { JSDOM } from "jsdom";
import sniff from "html-encoding-sniffer";
import type { Job, Feed, Inspection, Matches } from "./core.js";
function select(d: Document, rule: string) {
	if (!/^(\/|id\()/.test(rule))
		return Array.from<Node>(d.querySelectorAll(rule));
	const r = d.evaluate(rule, d, null, 7, null);
	return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i));
}
function fieldText(node: Node | null | undefined) {
	if (node?.nodeType !== 1) return node?.textContent ?? "";
	const element = node as Element;
	if (element.matches("script, style")) return "";
	const copy = element.cloneNode(true) as Element;
	for (const hidden of copy.querySelectorAll("script, style")) hidden.remove();
	return copy.textContent ?? "";
}
function absolute(raw: string, base: string) {
	if (!raw.trim()) return "";
	try {
		const u = new URL(raw, base);
		if (
			["https:", "http:"].includes(u.protocol) &&
			!u.username &&
			!u.password &&
			u.href.length <= 2048
		)
			return u.href;
	} catch {}
	return "";
}
function parsePage(page: Job["page"]) {
	const encoding = sniff(page.bytes, {
		defaultEncoding: "UTF-8",
		transportLayerEncodingLabel: /charset\s*=\s*["']?([^;"'\s]+)/i.exec(
			page.type,
		)?.[1],
	});
	const d = new JSDOM(new TextDecoder(encoding).decode(page.bytes), {
		url: page.url,
	}).window.document;
	const base = absolute(d.baseURI, page.url) || page.url;
	return { d, base };
}
function isolate(d: Document, node: Node | null) {
	if (node?.nodeType !== 1) throw new Error();
	const t = d.implementation.createHTMLDocument();
	t.replaceChildren(t.importNode(node, true));
	return t;
}
function nodeValueOf(n: Node | null | undefined, base: string) {
	const value = fieldText(n).trim();
	return n?.nodeType === 2 &&
		["href", "src", "action", "cite", "poster"].includes(n.nodeName)
		? absolute(value, base)
		: value;
}
function inspect({
	page,
	selector,
	scope,
	mode,
	offset,
	limit,
}: Inspection): Matches {
	const { d, base } = parsePage(page);
	const nodes = select(d, scope ?? selector);
	if (scope && offset >= nodes.length) select(d, selector);
	let truncated = nodes.length > offset + limit;
	const values = nodes.slice(offset, offset + limit).map((node) => {
		if (scope) node = select(isolate(d, node), selector)[0] ?? null;
		let value = "";
		if (mode === "value") value = nodeValueOf(node, base);
		else {
			if (node?.nodeType !== 1) throw new Error();
			const el = node as Element;
			value =
				mode === "html"
					? el.outerHTML
					: el.localName +
						(el.id ? `#${el.id}` : "") +
						Array.from(el.classList, (c) => `.${c}`).join("");
		}
		if (value.length > 1024) truncated = true;
		return value.slice(0, 1024);
	});
	return { url: page.url, total: nodes.length, values, truncated };
}
export function extract({ page, rules, list }: Job): Feed {
	const { d, base } = parsePage(page);
	const nodes = select(d, list);
	if (!nodes.length) for (const rule of Object.values(rules)) select(d, rule);
	const items = [];
	for (const node of nodes.slice(0, 100)) {
		const t = isolate(d, node);
		function field(rule: string) {
			return nodeValueOf(select(t, rule)[0], base);
		}
		const title = field(rules.title).slice(0, 512);
		const description = field(rules.description).slice(0, 4096);
		if (title || description)
			items.push({
				title,
				description,
				link: absolute(field(rules.link), base),
				image: absolute(field(rules.image), base),
			});
	}
	return { title: d.title.slice(0, 512) || page.url, url: page.url, items };
}
process.once("message", (job: Job | Inspection) => {
	try {
		process.send?.("mode" in job ? inspect(job) : extract(job));
	} catch {
		process.send?.(null);
	}
});
