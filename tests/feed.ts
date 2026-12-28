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
