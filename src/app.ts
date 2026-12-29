import { mcp } from "./mcp.js";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { cache, fetchPage, Failure } from "./http.js";
import { preview, rss, outline } from "./core.js";
export function app(fetcher = fetchPage, origin = process.env.MCP_ORIGIN) {
	const load = cache(fetcher);
	const api = new Hono();
	let active = 0;
	api.use("*", async (c, next) => {
		c.header(
			"Content-Security-Policy",
			"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
		);
		c.header("Referrer-Policy", "no-referrer");
		c.header("X-Content-Type-Options", "nosniff");
		await next();
	});
	api.get("/health", (c) => c.text("ok"));
	api.get("/assets/*", serveStatic({ root: "./dist" }));
	api.get("/", serveStatic({ path: "./dist/index.html" }));
	api.use("*", async (c, next) => {
		if (!["/feed", "/api/preview", "/api/outline", "/mcp"].includes(c.req.path))
			return next();
		if (active >= 4) return c.json({ error: "Busy" }, 503);
		active++;
		try {
			await next();
		} finally {
			active--;
		}
	});
	api.get("/api/outline", async (c) =>
		c.json(await outline(new URL(c.req.url).searchParams, load)),
	);
	if (origin) {
		const handle = mcp(load, origin);
		api.all("/mcp", (c) => handle(c.req.raw));
	}
	api.on("GET", ["/feed", "/api/preview"], async (c) => {
		const feed = await preview(new URL(c.req.url).searchParams, load);
		if (c.req.path === "/feed")
			return c.body(rss(feed), 200, {
				"Content-Type": "application/rss+xml; charset=utf-8",
			});
		return c.json(feed);
	});
	api.onError((e, c) =>
		e instanceof Failure
			? c.json({ error: e.message }, e.status as 400)
			: c.json({ error: "Request failed" }, 500),
	);
	return api;
}
