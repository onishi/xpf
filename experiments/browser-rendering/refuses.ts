// Passes only if rendering refuses to start on this host as it is configured.
import { render } from "./render.js";
import { Unavailable } from "./sandbox.js";

try {
	await render("https://news.example/", {
		browser: process.env.XPF_BROWSER ?? "",
		cgroup: null,
	});
	console.error("It started without the boundary");
	process.exitCode = 1;
} catch (error) {
	if (!(error instanceof Unavailable)) throw error;
	console.log(`Refused as expected: ${error.message}`);
}
