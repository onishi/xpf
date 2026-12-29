import { serve } from "@hono/node-server";
import { app } from "./app.js";
const published = process.env.PUBLIC_MODE === "1";
const server = serve({
	serverOptions: published
		? {
				headersTimeout: 5000,
				requestTimeout: 10000,
				connectionsCheckingInterval: 1000,
			}
		: undefined,
	fetch: app(
		undefined,
		process.env.MCP_ORIGIN,
		published,
		process.env.TRUST_TUNNEL === "1",
	).fetch,
	hostname: published ? "127.0.0.1" : undefined,
	port: Number(process.env.PORT ?? 8080),
});
if (published) {
	server.maxConnections = 16;
	server.setTimeout(20000);
}
