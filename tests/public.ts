import { mcp } from "../src/mcp.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/app.js";
import { Budget, client } from "../src/public.js";
import { Failure, cache } from "../src/http.js";
const headers = {
	host: "xpathfeed.com",
	accept: "application/json, text/event-stream",
	"content-type": "application/json",
};
const page = (url: URL) => ({
	url: url.href,
	time: Date.now(),
	status: 200,
	type: "text/html",
	bytes: Buffer.from("<li>sample</li>"),
});
test("source aggregation, rolling limits and bounded state under churn", () => {
	const source = (ip: string, trust = true) =>
		client(
			new Headers({ "cf-connecting-ip": ip, "x-forwarded-for": "1.2.3.4" }),
			trust,
		);
	assert.equal(source("2001:4860::1"), source("2001:4860::2"));
	assert.equal(source("::ffff:1.2.3.4"), source("1.2.3.4"));
	assert.equal(source("1.2.3.4", false), source("bad"));
	let now = 0;
	const b = new Budget(() => now);
	for (let i = 0; i < 24; i++) b.enter(String(i))();
	for (let i = 24; i < 1000; i++)
		assert.throws(
			() => b.enter(String(i)),
			(e) => e instanceof Failure && e.status === 503,
		);
	now = 60000;
	b.enter("new")();
	for (let i = 0; i < 4; i++) {
		b.hop("host.");
		b.hop("host", "8.8.8.8");
	}
	assert.throws(() => b.hop("host"));
	assert.throws(() => b.hop("alias", "8.8.8.8"));
});
test("random URL eviction and cache hits", async () => {
	let count = 0;
	const load = cache(
		async (url) => {
			count++;
			return page(url);
		},
		600,
		8,
	);
	for (let i = 0; i < 64; i++) {
		const url = new URL(`https://example.org/?q=${i}`);
		await load(url);
		await load(url);
	}
	await load(new URL("https://example.org/?q=0"));
	assert.equal(count, 65);
});
test("shared slot and quota across cached feeds, errors, batches and MCP", async () => {
	let count = 0;
	const api = app(
		async (url) => {
			count++;
			return page(url);
		},
		"https://wrong.invalid",
		true,
	);
	const get = (path: string) => api.request(path, { headers });
	const post = (payload: unknown) =>
		api.request("/mcp", {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
		});
	assert.equal(
		(await api.request("/feed", { headers: { host: "wrong" } })).status,
		403,
	);
	const query = "?url=example.org&xpath_list=li";
	const first = get(`/feed${query}`);
	const concurrent = await get(`/api/outline${query}`);
	assert.equal(concurrent.status, 503);
	assert.equal(concurrent.headers.get("retry-after"), "60");
	assert.equal((await first).status, 200);
	assert.equal((await get(`/api/preview${query}`)).status, 200);
	assert.equal(count, 1);
	assert.equal((await post([])).status, 400);
	const call = {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: {
			name: "generate_feed_url",
			arguments: { url: "https://example.org", xpath_list: "li" },
		},
	};
	assert.match(
		await (await post(call)).text(),
		/https:\/\/xpathfeed.com\/feed/,
	);
	call.params.name = "SECRET";
	assert.doesNotMatch(await (await post(call)).text(), /SECRET/);
	await get("/feed");
	await get("/api/outline");
	const limited = await api.request("/mcp", {
		headers: {
			...headers,
			"cf-connecting-ip": "8.8.8.8",
			accept: "text/event-stream",
		},
	});
	assert.equal(limited.status, 429);
	assert.equal(limited.headers.get("retry-after"), "60");
});
test("public MCP propagates destination throttling without leaking arguments", async () => {
	const api = app(
		async () => {
			throw new Failure("Busy", 503);
		},
		undefined,
		true,
	);
	const response = await api.request("/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "fetch_page",
				arguments: { url: "https://example.org/?secret" },
			},
		}),
	});
	assert.equal(response.status, 503);
	assert.equal(response.headers.get("retry-after"), "60");
	assert.doesNotMatch(await response.text(), /secret/);
});
test("large escaped RSS is rejected before delivery", async () => {
	const api = app(
		async (url) => ({
			...page(url),
			bytes: Buffer.from(`<li>${"&".repeat(4096)}</li>`.repeat(18)),
		}),
		undefined,
		true,
	);
	const response = await api.request("/feed?url=example.org&xpath_list=li", {
		headers,
	});
	assert.equal(response.status, 422);
	assert.match(await response.text(), /Output too large/);
});

test("public Atom and JSON share response bounds", async () => {
	const api = app(
		async (url) => ({
			...page(url),
			bytes: Buffer.from(
				`<li><time>2024-02-29T00:00:00Z</time><b>A</b>${"雪".repeat(4096)}</li>`.repeat(
					50,
				),
			),
		}),
		undefined,
		true,
	);
	for (const format of ["atom", "json"]) {
		const response = await api.request(
			`/feed?url=example.org&xpath_list=li&xpath_item_date=time&xpath_item_author=b&format=${format}`,
			{ headers },
		);
		assert.equal(response.status, 422);
		assert.match(await response.text(), /Output too large/);
	}
});
test("only public MCP times out slow bodies, both enforce 16 KiB", async () => {
	const origin = "https://xpathfeed.com";
	const prefix = '{"jsonrpc":"2.0","id":1,';
	const suffix = '"method":"tools/list"}';
	await Promise.all(
		[false, true].map(async (published) => {
			const handle = mcp(async (url) => page(url), origin, published);
			const post = (body: string | ReadableStream<Uint8Array>) => {
				const init = { method: "POST", headers, body, duplex: "half" as const };
				return handle(new Request(`${origin}/mcp`, init));
			};
			const limit = (prefix + suffix).padEnd(16384);
			assert.equal((await post(limit)).status, 200);
			assert.equal((await post(`${limit} `)).status, 413);
			let timer: NodeJS.Timeout;
			let cancelled = false;
			const response = await post(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(Buffer.from(prefix));
						timer = setTimeout(() => {
							controller.enqueue(Buffer.from(suffix));
							controller.close();
						}, 5500);
					},
					cancel() {
						cancelled = true;
						clearTimeout(timer);
					},
				}),
			);
			assert.equal(response.status, published ? 408 : 200);
			assert.equal(cancelled, published);
			if (!published)
				assert.equal((await response.json()).result.tools.length, 4);
		}),
	);
});
