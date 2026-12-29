import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import Parser from "rss-parser";
import { app } from "../src/app.js";
import { parse } from "../src/core.js";
import {
	allowed,
	cache,
	fetchPage,
	request,
	resolve,
	target,
} from "../src/http.js";
import { extract } from "../src/extract.js";
const page = {
	url: "https://example.org/news",
	bytes: readFileSync("tests/list.html"),
	type: "text/html",
	status: 200,
	time: Date.now(),
};
const query =
	"?url=https%3A%2F%2Fexample.org%2Fnews&xpath_list=ul+li&xpath_item_title=&search_word=ignored";
const rules = parse(new URLSearchParams(query));
test("legacy URL through preview and RSS", async () => {
	let calls = 0;
	const api = app(async () => {
		calls++;
		return page;
	});
	const response = await api.request(`/api/preview${query}`);
	assert.deepEqual(
		(await response.json()).items.map((i: { title: string }) => i.title),
		["ほげ", "ふが"],
	);
	const feed = await api.request(`/feed${query}`);
	assert.match(feed.headers.get("content-type") || "", /rss\+xml/);
	const parsed = await new Parser().parseString(await feed.text());
	assert.deepEqual(
		parsed.items.map((i) => i.link),
		["https://example.org/hoge", "https://example.org/fuga"],
	);
	assert.equal(calls, 1);
	assert.equal(
		(await api.request("/feed?url=localhost&xpath_list=//[")).status,
		422,
	);
	assert.equal((await api.request("/frame")).status, 404);
});
test("XPath scope, text, missing fields, safe URLs and zero matches", () => {
	const bytes = Buffer.from(
		'<base href="/p/"><a>outside</a><li id="first"><a href="one">A</a><a>B</a><li><img src="javascript:bad">C',
	);
	const data = {
		...rules,
		page: { ...page, bytes },
		list: "//li",
		rules: { ...rules.rules, title: "//a/text()" },
	};
	assert.deepEqual(extract(data).items, [
		{
			title: "A",
			link: "https://example.org/p/one",
			image: "",
			description: "AB",
		},
		{ title: "", link: "", image: "", description: "C" },
	]);
	assert.equal(extract({ ...data, list: "article" }).items.length, 0);
	assert.equal(extract({ ...data, list: 'id("first")' }).items.length, 1);
	assert.throws(() => extract({ ...data, list: "[" }));
});
test("Shift_JIS HTTP and EUC-JP meta", () => {
	for (const [type, head, pair] of [
		["text/html; charset=Shift_JIS", "", [130, 160]],
		["text/html", "<meta charset=euc-jp>", [164, 162]],
	] as const) {
		const bytes = Buffer.concat([
			Buffer.from(`${head}<ul><li><a>`),
			Buffer.from(pair),
		]);
		assert.equal(
			extract({ ...rules, page: { ...page, type, bytes } }).items[0].title,
			"あ",
		);
	}
});
test("RSS escapes untrusted text twice for HTML descriptions", async () => {
	const bytes = Buffer.from(
		'<ul><li><a href="javascript:alert(1)">A &amp; &lt;script&gt;</a>',
	);
	const r = await app(async () => ({ ...page, bytes })).request(
		`/feed${query}`,
	);
	const xml = await r.text();
	assert.match(xml, /&amp;lt;script&amp;gt;/);
	assert.doesNotMatch(xml, /javascript:|<script>/);
});
test("outbound restrictions on every lookup", async () => {
	for (const url of ["file:///tmp", "http://user@a", "https://a:80"])
		assert.throws(() => target(url));
	for (const host of [
		"127.0.0.1",
		"::1",
		"fc00::1",
		"::ffff:127.0.0.1",
		"169.254.169.254",
		"10.0.0.1",
		"fe80::1",
		"100.64.0.1",
		"168.63.129.16",
	])
		assert.equal(allowed(host), false);
	assert.equal(allowed("2606:4700:4700::1111"), true);
	const records = [{ address: "1.1.1.1", family: 4 }];
	const dns = async () => records;
	assert.equal((await resolve("example.org", dns)).address, "1.1.1.1");
	records.push({ address: "192.168.1.1", family: 4 });
	await assert.rejects(resolve("example.org", dns), /Blocked/);
	await assert.rejects(fetchPage(target("http://2130706433")), /Blocked/);
});
test("cache coalesces and passes expired entry", async () => {
	let count = 0;
	const load = cache(async (_, old) => {
		if (count++) assert.equal(old, page);
		return page;
	}, 0);
	await Promise.all([load(rules.url), load(rules.url)]);
	await load(rules.url);
	assert.equal(count, 2);
});
test("pinned transport, conditional request, redirect, timeout and bounds", async (t) => {
	const server = createServer((req, res) => {
		if (req.url === "/hang") return;
		if (req.url === "/redirect")
			return res.writeHead(302, { location: "http://127.0.0.1/" }).end();
		if (req.url === "/429") return res.writeHead(429).end();
		if (req.headers["if-none-match"]) return res.writeHead(304).end();
		res.writeHead(200, { "Content-Type": "text/html", etag: '"a"' });
		res.end(req.url === "/large" ? Buffer.alloc(1048577) : page.bytes);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	t.after(() => server.close());
	const addr = server.address();
	assert(addr && typeof addr !== "string");
	const url = new URL(`http://fixture.invalid:${addr.port}`);
	const get = (path: string) =>
		request(
			new URL(path, url),
			"127.0.0.1",
			AbortSignal.timeout(path === "/hang" ? 100 : 2000),
		);
	const result = await get("/");
	assert(!(result instanceof URL));
	assert.deepEqual(result.bytes, page.bytes);
	const refreshed = await request(
		url,
		"127.0.0.1",
		AbortSignal.timeout(2000),
		result,
	);
	assert(!(refreshed instanceof URL));
	assert.equal(refreshed.bytes, result.bytes);
	const next = await get("/redirect");
	assert(next instanceof URL);
	await assert.rejects(fetchPage(next), /Blocked/);
	await assert.rejects(get("/429"), /429/);
	await assert.rejects(get("/hang"), /abort/i);
	await assert.rejects(get("/large"), /large/);
});
test("shared links have distinct, repeatable RSS identities", async () => {
	const bytes = Buffer.from(
		'<ul><li><a href="/news">A</a><li><a href="/news">B</a></ul>',
	);
	async function read() {
		const response = await app(async () => ({ ...page, bytes })).request(
			`/feed${query}`,
		);
		const feed = await new Parser().parseString(await response.text());
		return feed.items.map((item) => item.guid);
	}
	const ids = await read();
	assert.equal(ids.length, 2);
	assert.ok(ids.every(Boolean));
	assert.notEqual(ids[0], ids[1]);
	assert.deepEqual(await read(), ids);
});

test("preview and RSS omit script and style text while preserving attributes", async () => {
	const bytes = Buffer.from(
		'<ul><li>before<a href="/news">A<script src="/data">data()</script>B</a><style>li{}</style>after</li></ul>',
	);
	const api = app(async () => ({ ...page, bytes }));
	const preview = await api.request(`/api/preview${query}`);
	const [item] = (await preview.json()).items;
	assert.equal(item.title, "AB");
	assert.equal(item.description, "beforeABafter");
	assert.equal(item.link, page.url);
	const response = await api.request(`/feed${query}`);
	const feed = await new Parser().parseString(await response.text());
	assert.equal(feed.items[0].content, "beforeABafter");
	const attr = await api.request(
		`/api/preview${query}&xpath_item_image=//script/@src`,
	);
	assert.equal((await attr.json()).items[0].image, "https://example.org/data");
});

import { timestamp } from "../src/date.js";
import { JSDOM } from "jsdom";
test("calendar and zone required", () => {
	for (const value of [
		"",
		"2023-02-29T12:00:00Z",
		"2024-02-30T12:00:00Z",
		"2024-02-29",
		"2024-02-29T12:00:00",
		"2024-02-29T12:00:00-00:00",
		"2024-02-29T24:00:00Z",
	])
		assert.equal(timestamp(value), undefined);
	assert.equal(
		timestamp("2024-02-29T23:00:00.1-02:00"),
		"2024-03-01T01:00:00.100Z",
	);
});
test("one cached source, stable RSS and JSON IDs, well-formed Atom", async () => {
	let calls = 0;
	const api = app(async () => {
		calls++;
		return { ...page, bytes: readFileSync("tests/metadata.html") };
	});
	const base = "?url=example.org&xpath_list=li";
	const full = `${base}&xpath_item_date=//time/@datetime&xpath_item_author=b`;
	const get = (q: string) => api.request(`/feed${q}`);
	const old = await (await get(base)).text();
	assert.equal(await (await get(`${base}&format=rss`)).text(), old);
	const xml = await (await get(full)).text();
	const parsed = await new Parser().parseString(xml);
	assert.equal(
		parsed.items[0].guid,
		(await new Parser().parseString(old)).items[0].guid,
	);
	assert.equal(parsed.items[0].isoDate, "2024-02-29T16:00:00.000Z");
	assert.equal(parsed.items[0].creator, "雪 & <Ana>");
	const json = await get(`${full}&format=json`);
	assert.equal(
		json.headers.get("Content-Type"),
		"application/feed+json; charset=utf-8",
	);
	const data = await json.json();
	assert.equal(data.version, "https://jsonfeed.org/version/1.1");
	assert.equal(data.items[0].id, parsed.items[0].guid);
	assert.equal(data.items[0].url, "https://example.org/posts/one?a=1&b=2");
	assert.equal(data.items[1].url, undefined);
	assert.equal(data.items[0].authors[0].name, "雪 & <Ana>");
	const atom = await get(`${full}&format=atom`);
	assert.equal(
		atom.headers.get("Content-Type"),
		"application/atom+xml; charset=utf-8",
	);
	const d = new JSDOM(await atom.text(), { contentType: "application/xml" })
		.window.document;
	assert.equal(d.documentElement.namespaceURI, "http://www.w3.org/2005/Atom");
	assert.equal(
		d.querySelector("feed > updated")?.textContent,
		"2024-03-01T00:00:00.000Z",
	);
	assert.equal(
		d.querySelector("entry id")?.textContent,
		`ni:///sha-256;${Buffer.from(data.items[0].id, "hex").toString("base64url")}`,
	);
	assert.equal(d.querySelector("entry name")?.textContent, "雪 & <Ana>");
	assert.equal(
		d.querySelector("entry link")?.getAttribute("href"),
		data.items[0].url,
	);
	assert.equal(d.querySelectorAll("entry link").length, 1);
	for (const q of [
		base,
		"?url=example.org&xpath_list=missing",
		`${base}&xpath_item_date=time&xpath_item_author=b`,
		`${base}&xpath_item_date=//time/@datetime`,
	])
		assert.equal((await get(`${q}&format=atom`)).status, 422);
	assert.equal((await get(`${base}&xpath_item_author=[`)).status, 422);
	assert.equal((await get(`${base}&format=yaml`)).status, 400);
	assert.equal(calls, 1);
});

test("JSON Feed preserves complete emoji at text limits without changing RSS IDs", async () => {
	for (const remaining of [1, 2]) {
		const title = "a".repeat(512 - remaining);
		const body = "b".repeat(4096 - remaining);
		const bytes = Buffer.from(
			`<meta charset="utf-8"><title>${title}😀</title><li><a>${title}😀</a><p>${body}😀</p></li>`,
		);
		const api = app(async () => ({ ...page, bytes }));
		const path = "/feed?url=example.org&xpath_list=li&xpath_item_description=//p";
		const response = await api.request(`${path}&format=json`);
		assert.equal(response.status, 200);
		const feed = await response.json();
		const suffix = remaining === 2 ? "😀" : "";
		assert.equal(feed.title, title + suffix);
		assert.equal(feed.items[0].title, title + suffix);
		assert.equal(feed.items[0].content_text, body + suffix);
		const rss = await new Parser().parseString(await (await api.request(path)).text());
		assert.equal(feed.items[0].id, rss.items[0].guid);
	}
});
