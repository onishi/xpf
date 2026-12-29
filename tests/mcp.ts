import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { app } from "../src/app.js";
import { Failure } from "../src/http.js";

test("stateless HTTP client to standalone subscription", async (t) => {
	let origin = "";
	const bytes = readFileSync("tests/list.html");
	const server = serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) => api.fetch(req),
	});
	t.after(() => server.close());
	const address = await new Promise<number>((resolve) =>
		server.once("listening", () => {
			const addr = server.address();
			assert(addr && typeof addr === "object");
			resolve(addr.port);
		}),
	);
	origin = `http://127.0.0.1:${address}`;
	const api = app(async (url) => {
		if (url.pathname === "/bad") throw new Failure("Upstream", 502);
		return {
			url: url.href,
			bytes:
				url.pathname === "/large"
					? Buffer.from(`<li>${"あ".repeat(4096)}</li>`.repeat(30))
					: url.pathname === "/metadata"
						? readFileSync("tests/metadata.html")
						: bytes,
			type: "text/html",
			time: Date.now(),
			status: 200,
		};
	}, origin);
	const endpoint = new URL("/mcp", origin);
	const client = new Client({ name: "test", version: "1" });
	t.after(() => client.close());
	await client.connect(new StreamableHTTPClientTransport(endpoint));
	const { tools } = await client.listTools();
	assert.equal(tools.length, 4);
	for (const tool of tools) {
		assert.equal(tool.inputSchema.type, "object");
		assert.equal(tool.outputSchema?.type, "object");
	}
	const url = "https://example.org/";
	const rules = { url, xpath_list: "li" };
	async function call(name: string, args: Record<string, unknown>) {
		const r = await client.callTool({ name, arguments: args });
		assert(!r.isError, JSON.stringify(r.content));
		assert(r.structuredContent);
		return r.structuredContent as Record<string, unknown>;
	}
	assert.deepEqual(
		(await call("fetch_page", { url, selector: "li", offset: 1 })).values,
		["li"],
	);
	assert.deepEqual(
		(await call("evaluate_xpath", { url, scope: "li", selector: "//a/@href" }))
			.values,
		[`${url}hoge`, `${url}fuga`],
	);
	assert.equal(
		(await call("evaluate_xpath", { url, selector: "article" })).total,
		0,
	);
	for (const [scope, offset, total] of [
		["li", 2, 2],
		["li", 3, 2],
		["article", 0, 0],
	] as const) {
		for (const selector of ["[", "//a["]) {
			const result = await client.callTool({
				name: "evaluate_xpath",
				arguments: { url, scope, offset, selector },
			});
			assert.equal(result.isError, true, JSON.stringify(result));
			assert.match(
				JSON.stringify(result.content),
				/422 Invalid selector or document/,
			);
		}
		for (const selector of ["a", "//a/@href"]) {
			const result = await call("evaluate_xpath", {
				url,
				scope,
				offset,
				selector,
			});
			assert.deepEqual(result.values, []);
			assert.equal(result.total, total);
			assert.equal(result.truncated, false);
		}
	}
	const partial = await call("fetch_page", {
		url: `${url}large`,
		selector: "li",
		mode: "html",
		limit: 1,
	});
	assert.equal(partial.truncated, true);
	assert.equal((partial.values as string[])[0].length, 1024);
	const oversized = await client.callTool({
		name: "preview_feed",
		arguments: { ...rules, url: `${url}large` },
	});
	assert.equal(oversized.isError, true);
	assert.match(JSON.stringify(oversized.content), /Output limit/);
	assert.deepEqual(
		(await call("preview_feed", { ...rules, limit: 1 })).warnings,
		["Preview truncated"],
	);
	const preview = await call("preview_feed", rules);
	const generated = await call("generate_feed_url", rules);
	const feed = `${origin}/feed?${new URLSearchParams(rules)}`;
	assert.equal(generated.url, feed);
	assert.equal(await (await fetch(feed)).text(), preview.rss);
	assert.deepEqual(
		(await (await fetch(feed.replace("/feed", "/api/preview"))).json()).items,
		preview.items,
	);
	for (const format of ["atom", "json"]) {
		const args = {
			...rules,
			url: `${url}metadata`,
			format,
			xpath_item_date: "//time/@datetime",
			xpath_item_author: "b",
		};
		const selected = await call("preview_feed", args);
		const link = String((await call("generate_feed_url", args)).url);
		assert.equal(await (await fetch(link)).text(), selected[format]);
		assert.deepEqual(
			(await (await fetch(link.replace("/feed", "/api/preview"))).json()).items,
			selected.items,
		);
	}
	for (const args of [
		{ selector: "[" },
		{ limit: 21 },
		{ url: "file:///etc" },
		{ url: `${url}bad` },
		{ selector: "a".repeat(513) },
	]) {
		assert.equal(
			(
				await client.callTool({
					name: "fetch_page",
					arguments: { url, ...args },
				})
			).isError,
			true,
		);
	}
	for (const headers of [
		{ origin: "https://evil.test" },
		{ host: "evil.test" },
	]) {
		assert.equal(
			(
				await api.request(endpoint.href, {
					method: "POST",
					headers: Object.entries(headers),
				})
			).status,
			403,
		);
	}
	assert.equal(
		(await fetch(endpoint, { method: "POST", body: "x".repeat(16385) })).status,
		413,
	);
	assert.equal((await app(undefined, "").request("/mcp")).status, 404);
});
