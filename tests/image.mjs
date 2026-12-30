// CI pipes this file into the built image to check that extraction works there.
// It runs from /app and uses the compiled server with an injected page.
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
console.log(`feed ok on ${process.arch}`);
