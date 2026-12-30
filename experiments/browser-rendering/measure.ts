// Prints the cost of rendering a small and a large page, as Markdown.
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { type RenderOptions, render } from "./render.js";

const items = (count: number) =>
	Array.from(
		{ length: count },
		(_, i) =>
			`<li><a href="./${i}">Item ${i}</a><p>${"text ".repeat(20)}</p></li>`,
	).join("");
const script = (count: number) =>
	`<!doctype html><title>News</title><ul></ul><script>document.querySelector("ul").innerHTML = ${JSON.stringify(items(count))}.repeat(1)</script>`;
// The rendered page also holds the script, so 3000 items come near the 1 MiB limit.
const pages: Record<string, string> = {
	small: script(20),
	large: script(2800),
};
const site = http.createServer((req, res) => {
	res.setHeader("content-type", "text/html; charset=utf-8");
	res.end(pages[req.url?.slice(1) ?? ""] ?? "");
});
await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
const port = (site.address() as net.AddressInfo).port;
const options: RenderOptions = {
	browser: process.env.XPF_BROWSER ?? "",
	cgroup: process.env.XPF_CGROUP ?? null,
	timeout: 60000,
	resources: { memory: 4 * 1024 ** 3, cpu: os.cpus().length, pids: 1000 },
	network: {
		lookup: async () => [{ address: "93.184.216.34", family: 4 }],
		dial: () => net.connect(port, "127.0.0.1"),
	},
};
console.log(`### ${process.argv[2] ?? "Measurements"}\n`);
console.log("| Page | HTML | Time | CPU | Peak memory | Peak tasks | Result |");
console.log("|---|---|---|---|---|---|---|");
for (const name of Object.keys(pages))
	for (let run = 0; run < 3; run++) {
		const started = performance.now();
		let usage: () => Promise<{
			peak: number;
			cpuMs: number;
			pids: number;
		} | null> = async () => null;
		let last: Awaited<ReturnType<typeof usage>> = null;
		const poll = setInterval(async () => {
			last = (await usage()) ?? last;
		}, 100);
		let size = 0;
		let result = "ok";
		try {
			const page = await render(`http://news.example/${name}`, {
				...options,
				onStart: (sandbox) => {
					usage = async () => {
						const now = await sandbox.usage();
						return now?.peak ? now : null;
					};
				},
			});
			size = Buffer.byteLength(page.html);
			last = page.usage;
		} catch (error) {
			result = (error as Error).message.split("\n")[0].slice(0, 80);
		}
		clearInterval(poll);
		const mib = (n = 0) => `${Math.round(n / 1024 / 1024)} MiB`;
		console.log(
			`| ${name} | ${Math.round(size / 1024)} KiB | ${Math.round(performance.now() - started)} ms | ${Math.round(last?.cpuMs ?? 0)} ms | ${mib(last?.peak)} | ${last?.pids ?? 0} | ${result} |`,
		);
	}
console.log("");
site.close();
site.closeAllConnections();
