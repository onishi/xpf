import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { app } from "../src/app.js";
test("reopen old URL, edit, preview, copy and subscribe", async () => {
	const { window } = new JSDOM('<main id="root"></main>', {
		url: "http://localhost/?url=example.org&xpath_list=li",
	});
	const { document, location, history } = window;
	const api = app(async (url) => ({
		url: url.href,
		bytes: readFileSync("tests/metadata.html"),
		type: "text/html",
		status: 200,
		time: 0,
	}));
	let copied = "";
	Object.assign(navigator, {
		clipboard: {
			writeText: (value: string) => {
				copied = value;
			},
		},
	});
	Object.assign(globalThis, {
		window,
		document,
		location,
		history,
		fetch: (path: string) => api.request(path),
	});
	await import("../src/web.js");
	async function waitFor(selector: string) {
		for (let n = 0; n < 500; n++) {
			const el = document.querySelector(selector);
			if (el) return el;
			await delay(20);
		}
		throw Error(document.body.textContent);
	}
	const format = (await waitFor("[name=format]")) as HTMLSelectElement;
	assert.equal(format.value, "rss");
	format.value = "atom";
	format.dispatchEvent(new window.Event("change", { bubbles: true }));
	for (const [name, value] of [
		["date", "//time/@datetime"],
		["author", "b"],
	]) {
		const input = document.querySelector(`[name=xpath_item_${name}]`);
		Object.getOwnPropertyDescriptor(
			window.HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input?.dispatchEvent(new window.Event("input", { bubbles: true }));
	}
	document.querySelector("form")?.requestSubmit();
	const button = (await waitFor("section button")) as HTMLButtonElement;
	button.click();
	assert.equal(copied, `http://localhost/feed${location.search}`);
	assert.equal(new URL(copied).searchParams.get("format"), "atom");
	assert.match(await (await api.request(copied)).text(), /<entry>/);
	window.close();
});
