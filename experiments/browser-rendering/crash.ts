// Started by the tests and then killed, to show that the sandbox dies with it.
import net from "node:net";
import { fileURLToPath } from "node:url";
import { descendants } from "./processes.js";
import { RESOURCES } from "./render.js";
import { startSandbox } from "./sandbox.js";

const stall = fileURLToPath(
	new URL(
		"../../../../experiments/browser-rendering/stall.sh",
		import.meta.url,
	),
);
const report = () => console.log(JSON.stringify(descendants(process.pid)));
const sandbox = startSandbox({
	program: {
		path: process.execPath,
		args: ["-e", "setInterval(() => {}, 1000)"],
		binds: ["/usr/lib", "/usr/lib64"],
	},
	proxy: net.createServer(),
	cgroup: process.env.XPF_CGROUP ?? null,
	resources: RESOURCES,
	// "waiting" never gets its proxy socket, so the program must not start.
	...(process.argv[2] === "waiting" ? { nsenter: stall } : {}),
});
if (process.argv[2] === "waiting") setTimeout(report, 500);
else sandbox.then(() => setTimeout(report, 300));
