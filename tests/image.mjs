// CI pipes this file into the built image to check that extraction works there.
// It runs from /app and uses the compiled server with an injected page. It prints
// the item IDs so that CI can compare them before and after a restart.
import assert from "node:assert/strict";
const { app } = await import("/app/build/src/app.js");
const bytes = Buffer.from(
	'<title>News</title><ul><li><a href="./hoge">ほげ</a><li><a href="./fuga">ふが</a></ul>',
);
const fetcher = async (url) => ({
	url: url.href,
	bytes,
	type: "text/html; charset=utf-8",
	time: Date.now(),
	status: 200,
});
const query = "url=https%3A%2F%2Fexample.org%2F&xpath_list=%2F%2Ful%2Fli";
const response = await app(fetcher).request(`/feed?${query}`);
const body = await response.text();
assert.equal(response.status, 200, body);
assert.match(body, /<title>ほげ<\/title><link>https:\/\/example\.org\/hoge</);
assert.match(body, /<title>ふが<\/title><link>https:\/\/example\.org\/fuga</);
const guids = [...body.matchAll(/<guid[^>]*>([^<]+)<\/guid>/g)].map((m) => m[1]);
assert.equal(guids.length, 2, body);

// The page is injected above, so also call the listening server. It has no public
// page to fetch here, but it must answer and refuse its own loopback address.
const live = await fetch(
	"http://127.0.0.1:8080/feed?url=http%3A%2F%2F127.0.0.1%2F&xpath_list=%2F%2Fli",
);
assert.equal(live.status, 400);
assert.match(await live.text(), /Blocked address/);

console.log(guids.join("\n"));
