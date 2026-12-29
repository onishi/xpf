import { Budget, client, publicOrigin } from "./public.js";
import { boundedFetch } from "./http.js";
import { mcp } from "./mcp.js";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { cache, fetchPage, Failure } from "./http.js";
import { preview, serialize, outline } from "./core.js";
export function app(
	fetcher?: typeof fetchPage,
	origin = process.env.MCP_ORIGIN,
	published = false,
	trusted = false,
) {
	const budget = new Budget();
	if (published) origin = publicOrigin;
	const load = published
		? cache(fetcher ?? boundedFetch(budget.hop.bind(budget)), 600, 8)
		: cache(fetcher ?? fetchPage);
	const api = new Hono();
	let active = 0;
	api.use("*", async (c, next) => {
		if (published) {
			c.header("Cache-Control", "no-store");
			c.header("X-Xpf-Origin", publicOrigin);
			if (
				(c.req.header("host") !== "xpathfeed.com" &&
					!(
						c.req.path === "/health" &&
						c.req.header("host") === new URL(c.req.url).host &&
						new URL(c.req.url).hostname === "127.0.0.1"
					)) ||
				(c.req.header("origin") !== undefined &&
					c.req.header("origin") !== publicOrigin)
			)
				return c.text("Forbidden", 403);
		}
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
		if (published) {
			const leave = budget.enter(client(c.req.raw.headers, trusted));
			try {
				await next();
				if (c.res.body) {
					const bytes = await c.res.arrayBuffer();
					if (bytes.byteLength > 512 * 1024) {
						c.res = c.json({ error: "Output too large" }, 422);
						return;
					}
					c.res = new Response(bytes, {
						status: c.res.status,
						headers: c.res.headers,
					});
				}
				return;
			} finally {
				leave();
			}
		}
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
		const handle = mcp(load, origin, published);
		api.all("/mcp", (c) => handle(c.req.raw));
	}
	api.on("GET", ["/feed", "/api/preview"], async (c) => {
		const q = new URL(c.req.url).searchParams;
		const feed = await preview(q, load);
		if (c.req.path === "/feed") {
			const { body, type } = serialize(feed, q);
			return c.body(body, 200, {
				"Content-Type": `${type}; charset=utf-8`,
			});
		}
		return c.json(feed);
	});
	api.onError((e, c) => {
		if (published && e instanceof Failure && [429, 503].includes(e.status))
			c.header("Retry-After", "60");
		return e instanceof Failure
			? c.json({ error: e.message }, e.status as 400)
			: c.json({ error: "Request failed" }, 500);
	});
	return api;
}
