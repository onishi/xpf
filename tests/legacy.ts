import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { app } from "../src/app.js";
import { parse } from "../src/core.js";
import { extract } from "../src/extract.js";
import type { Outline } from "../src/outline.js";

// "original" was recorded by tests/legacy/original.pl. "xpf" is present only
// where the new behavior is deliberate (null means an error). See docs.md.
type Row = [title: string, link: string, image: string, description: string];
type Case = {
	name: string;
	url: string;
	type: string;
	html?: string;
	base64?: string;
	rules: Record<string, string>;
	original: Row[];
	xpf?: Row[] | null;
};
const cases: Case[] = JSON.parse(
	readFileSync("tests/legacy/cases.json", "utf8"),
);
const page = (c: Pick<Case, "html" | "base64" | "type">, url: string) => ({
	url,
	type: c.type,
	time: Date.now(),
	status: 200,
	bytes: c.base64 ? Buffer.from(c.base64, "base64") : Buffer.from(c.html ?? ""),
});

test("extraction matches the original or a documented difference", () => {
	for (const c of cases) {
		const q = new URLSearchParams({ url: c.url, ...c.rules });
		const { url, rules, list } = parse(q);
		const run = () =>
			extract({ page: page(c, url.href), rules, list }).items.map((i) => [
				i.title,
				i.link,
				i.image,
				i.description,
			]);
		if (c.xpf === null) assert.throws(run, c.name);
		else assert.deepEqual(run(), c.xpf ?? c.original, c.name);
	}
});

test("rewritten rules leave the page and its outline intact", async () => {
	const html =
		'<table><tr><td>A</td><td><a href="1">One</a></td></tr></table><p class="2col">B</p>';
	const api = app(async (url) =>
		page({ html, type: "text/html; charset=utf-8" }, url.href),
	);
	const read = async (rules: Record<string, string>) => {
		const q = new URLSearchParams({ url: "https://example.org/", ...rules });
		const response = await api.request(`/api/outline?${q}`);
		assert.equal(response.status, 200);
		return (await response.json()) as Outline;
	};
	const plain = await read({});
	const tags = plain.rows.map((r) => [r.id, r.parent, r.tag]);
	for (const [list, field, hits] of [
		["//table/tr", "", ["tr"]],
		["table > tr", "link", ["a"]],
		[".2col", "", ["p"]],
		['td:contains("A")', "", ["td"]],
		['p[class!="x"]', "", ["p"]],
	] as const) {
		const seen = await read({ xpath_list: list, field });
		assert.deepEqual(
			seen.rows.map((r) => [r.id, r.parent, r.tag]),
			tags,
			list,
		);
		assert.deepEqual(
			seen.rows.filter((r) => r.hit).map((r) => r.tag),
			hits,
			list,
		);
	}
});
