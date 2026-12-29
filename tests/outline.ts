import { test } from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/app.js";
import { candidate, type Outline } from "../src/outline.js";

test("visual candidates resolve inside isolated items without shipping markup", async () => {
	const bytes = Buffer.from(
		`<script>alert(1)</script><form action="/secret"><ul>${["A", "B"].map((x) => `<li class="card card"><a class="a:b" href="./${x}" onclick="alert(2)">${x} &amp; &lt;</a><img src="/img"><p class="note">News</p></li>`).join("")}</ul></form>`,
	);
	let loads = 0;
	const api = app(async (url) => {
		loads++;
		return {
			url: url.href,
			time: Date.now(),
			status: 200,
			bytes,
			type: "text/html",
		};
	});
	const q = new URLSearchParams({ url: "https://example.org/news" });
	const read = async () =>
		(await (await api.request(`/api/outline?${q}`)).json()) as Outline;
	const { rows } = await read();
	assert.doesNotMatch(JSON.stringify(rows), /alert|secret|onclick|\/img/);
	for (const [field, tag] of [
		["", "li"],
		["title", "a"],
		["link", "a"],
		["image", "img"],
		["description", "p"],
	]) {
		const row = rows.find((r) => r.tag === tag);
		assert.ok(row);
		for (const xpath of [false, true]) {
			q.set("field", field);
			q.set(
				field ? `xpath_item_${field}` : "xpath_list",
				candidate(rows, row, field, xpath),
			);
			const data = await read();
			assert.equal(data.total, 2, q.toString());
			assert.deepEqual(
				data.rows.filter((r) => r.hit).map((r) => r.tag),
				[tag, tag],
			);
		}
	}
	const feed = await (await api.request(`/api/preview?${q}`)).json();
	assert.deepEqual(feed.items[0], {
		title: "A & <",
		link: "https://example.org/A",
		image: "https://example.org/img",
		description: "News",
	});
	assert.equal(loads, 1);
	q.set("xpath_list", "missing");
	assert.equal((await read()).total, 0);
	q.set("xpath_item_description", "[");
	assert.equal((await api.request(`/api/outline?${q}`)).status, 422);
	q.set("xpath_list", "a".repeat(513));
	assert.equal((await api.request(`/api/outline?${q}`)).status, 400);
});
test("outline bounds the display and highlighted items", async () => {
	const api = app(async (url) => ({
		url: url.href,
		time: Date.now(),
		status: 200,
		bytes: Buffer.from("<li>x</li>".repeat(350)),
		type: "text/html",
	}));
	const result = (await (
		await api.request("/api/outline?url=example.org&xpath_list=li")
	).json()) as Outline;
	assert.equal(result.rows.length, 300);
	assert.equal(result.total, 350);
	assert.equal(result.rows.filter((r) => r.hit).length, 100);
	assert.ok(result.truncated);
});
