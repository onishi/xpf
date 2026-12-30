import { randomUUID } from "node:crypto";
import { timestamp } from "./date.js";
import type { Visual } from "./core.js";
import type { Outline, Row } from "./outline.js";
import { JSDOM } from "jsdom";
import sniff from "html-encoding-sniffer";
import type { Job, Feed, Inspection, Matches } from "./core.js";
function select(d: Document, rule: string) {
	if (!/^(\/|id\()/.test(rule)) return legacyCss(d, rule);
	const r = d.evaluate(rule, d, null, 7, null);
	return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i));
}
// The original converted CSS to XPath and accepted a few forms that are not
// valid CSS. Only rules that the CSS engine rejects are rewritten here.
function legacyCss(d: Document, rule: string) {
	try {
		return Array.from<Node>(d.querySelectorAll(rule));
	} catch (error) {
		const marks: [string, string][] = [];
		const css = rule.replace(
			/\[\s*([-\w]+)\s*!=\s*("[^"]*"|'[^']*'|[-\w]+)\s*\]|:contains\(\s*("[^"]*"|'[^']*')\s*\)|"[^"]*"|'[^']*'|([.#])(\d[-\w]*)|:selected\b/g,
			(all, attribute, value, text, kind, name) => {
				if (attribute) return `[${attribute}]:not([${attribute}=${value}])`;
				if (kind) return kind === "." ? `[class~="${name}"]` : `[id="${name}"]`;
				if (all === ":selected") return "[selected]";
				if (!text) return all;
				// Unguessable, so it cannot match an attribute in the page.
				const mark = `data-xpf-${randomUUID()}`;
				marks.push([mark, text.slice(1, -1)]);
				return `[${mark}]`;
			},
		);
		if (css === rule) throw error;
		const all = marks.length ? Array.from(d.querySelectorAll("*")) : [];
		try {
			// Like the original, :contains() looks only at an element's own text.
			for (const [mark, text] of marks)
				for (const el of all)
					if (
						Array.from(el.childNodes).some(
							(n) => n.nodeType === 3 && n.textContent?.includes(text),
						)
					)
						el.setAttribute(mark, "");
			return Array.from<Node>(d.querySelectorAll(css));
		} finally {
			for (const [mark] of marks)
				for (const el of all) el.removeAttribute(mark);
		}
	}
}
// HTML parsers add the tbody that a page omits, but the original kept rows
// directly under the table. Retry an unmatched list rule without plain tbodies,
// then put them back so that results still belong to the parsed page. Field rules
// are not retried: a newly filled field would change the GUIDs of existing feeds.
function selectList(d: Document, rule: string) {
	const nodes = select(d, rule);
	if (nodes.length || !/\btr\b/i.test(rule)) return nodes;
	const moved = Array.from(d.querySelectorAll("table > tbody"))
		.filter((body) => !body.attributes.length && body.firstChild)
		.map((body) => ({ body, children: Array.from(body.childNodes) }));
	if (!moved.length) return nodes;
	for (const { body, children } of moved) body.replaceWith(...children);
	try {
		return select(d, rule);
	} finally {
		for (const { body, children } of moved) {
			children[0].before(body);
			body.append(...children);
		}
	}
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
	const nodes = selectList(d, scope ?? selector);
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
	const nodes = selectList(d, list);
	if (!nodes.length)
		for (const rule of Object.values(rules)) if (rule) select(d, rule);
	const items = [];
	for (const node of nodes.slice(0, 100)) {
		const t = isolate(d, node);
		function field(rule: string) {
			return nodeValueOf(select(t, rule)[0], base);
		}
		const title = field(rules.title).slice(0, 512);
		const description = field(rules.description).slice(0, 4096);
		const date = rules.date ? timestamp(field(rules.date)) : undefined;
		const author = rules.author
			? field(rules.author)
					.slice(0, 512)
					.replace(
						/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,
						"",
					)
					.trim()
			: "";
		if (title || description)
			items.push({
				title,
				description,
				link: absolute(field(rules.link), base),
				...(date ? { date } : {}),
				...(author ? { author } : {}),
				image: absolute(field(rules.image), base),
			});
	}
	return { title: d.title.slice(0, 512) || page.url, url: page.url, items };
}
function visual({ page, list, rules, field, blank }: Visual): Outline {
	const { d } = parsePage(page);
	const items = blank ? [] : selectList(d, list);
	const hits = new Set<Node>();
	let total = 0;
	if (field && rules[field] && !items.length) select(d, rules[field]);
	for (const item of items.slice(0, 100)) {
		if (item?.nodeType !== 1) throw new Error();
		if (!field) {
			hits.add(item);
			continue;
		}
		if (!rules[field]) continue;
		const copy = isolate(d, item);
		const first = select(copy, rules[field])[0];
		if (!first) continue;
		// Walk the clone's child indexes back into the original tree.
		let n = first.nodeType === 2 ? (first as Attr).ownerElement : first;
		const path: number[] = [];
		while (n && n !== copy.documentElement) {
			if (!n.parentNode) throw new Error();
			path.push(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
			n = n.parentNode;
		}
		let original = item;
		for (const index of path.reverse()) original = original.childNodes[index];
		hits.add(
			original.nodeType === 1 ? original : (original.parentNode ?? original),
		);
		total++;
	}
	if (!field) total = items.length;
	const rows: Row[] = [];
	let truncated = items.length > 100;
	const ids = new Map<Element, number>();
	const elements = d.querySelectorAll("*");
	for (let id = 0; id < elements.length; id++) {
		const el = elements[id];
		if (el.matches("script,style,meta,link,base,head,title,noscript")) continue;
		if (rows.length >= 300) {
			truncated = true;
			break;
		}
		ids.set(el, id);
		const token =
			Array.from(el.classList).find((c) => /^[a-zA-Z_][\w-]{0,47}$/.test(c)) ||
			"";
		const label =
			Array.from(el.childNodes)
				.filter((n) => n.nodeType === 3)
				.map((n) => n.textContent)
				.join(" ")
				.trim() ||
			el.getAttribute("alt") ||
			"";
		if (label.length > 96 || el.localName.length > 48) truncated = true;
		rows.push({
			id,
			parent: ids.get(el.parentElement as Element) ?? -1,
			tag: el.localName.slice(0, 48),
			token,
			label: label.slice(0, 96),
			hit: hits.has(el),
			href: el.hasAttribute("href"),
			src: el.hasAttribute("src"),
		});
	}
	return {
		rows,
		total,
		truncated: truncated || hits.size > rows.filter((r) => r.hit).length,
	};
}
process.once("message", (job: Job | Inspection | Visual) => {
	try {
		process.send?.(
			"blank" in job
				? visual(job)
				: "mode" in job
					? inspect(job)
					: extract(job),
		);
	} catch {
		process.send?.(null);
	}
});
