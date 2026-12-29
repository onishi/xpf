# XPathFeed

[日本語](README.ja.md) · [Migration notes](docs.md) · [Specification and design](SPECIFICATION.md) · [Contributing](CONTRIBUTING.md)

Make RSS 2.0, Atom or JSON feeds from public static HTML with XPath or CSS. Rules live in
the URL. No accounts, database, AI keys or separate fetch service.

**Hosted service:** [xpathfeed.com](https://xpathfeed.com/) is available again
as of December 29, 2026. Use the public Web UI, RSS or REST preview, or connect
an MCP client to `https://xpathfeed.com/mcp`. The service is anonymous and
rate limited. Only submit publicly accessible pages; never put secrets in URLs.

## Run locally

Build your own image. No published image is required.

```sh
docker build -t xpf .
docker run --rm -p 127.0.0.1:8080:8080 xpf
```

Or use Node 24 LTS from the project root.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm start
```

Open http://localhost:8080/ and enter a page and a repeating element like
`article` or `//ul/li`. Preview, check the titles and links, then copy the
URL into a reader that can reach this host. To edit, replace /feed with /
and keep the query. Example for a page with articles containing h2 headings

```
/feed?url=https%3A%2F%2Fexample.org%2Fnews&xpath_list=article&xpath_item_title=h2
```

GET /api/preview accepts the same query and returns JSON. GET /health returns ok.
Use URL encoding. Keep old /feed queries and change the host to your instance.
Required fields are url (defaults to HTTP for bare hosts) and xpath_list.
Missing or empty field selectors use these defaults.

| Parameter | Default |
|---|---|
| xpath_item_title | //a |
| xpath_item_link | //a/@href |
| xpath_item_image | //img/@src |
| xpath_item_description | //* |

A leading slash or id( selects XPath, otherwise use CSS. Each field takes
the first match in a separate copy of the item. Use XPath for attributes.
Relative URLs use the final page and HTML base. Missing values become empty.
Rows lacking both title and description are omitted. No dates are invented.
Images appear in escaped descriptions without incomplete enclosures. Channel
links point to the source. search_word is ignored. Invalid rules give 422,
except for Atom, zero matches give an empty feed and upstream failures give 502 or 504.

## Formats and metadata

Omit `format` or choose `rss` for RSS 2.0. Choose `json` for JSON Feed 1.1
or `atom` for Atom. Example query suffix for the editor, preview or feed:

```
&format=atom&xpath_item_date=%2F%2Ftime%2F%40datetime&xpath_item_author=.byline
```

Date and Author default off. Select text or enter `//time/@datetime` for
an attribute. Use a zoned timestamp like `2024-03-01T01:00:00+09:00`
(seconds required, up to three fractional digits). Preview shows UTC.
RSS and JSON omit invalid dates and missing names. Atom needs at least
one item and a date and author on every item, otherwise preview and
subscription return 422. MCP uses the same keys. preview_feed retains
rss and adds serialized atom or json when selected. See the
[exact rules](SPECIFICATION.md#static-formats). Hosted support for the
new formats has not been verified.

## Visual selection

Choose English or Japanese. Enter a public page URL and press **Inspect page**.
For a list like [this fixture](tests/list.html), choose CSS and press the first
li row with Enter. Check both marked rows (`ul > li`). Switch Pick to Link and
select an a row (`//a/@href`). Repeat for Title, Image or Description.
Links and images use XPath attributes automatically. Edit ambiguous rules
manually and inspect again. Preview the feed and copy its URL to your reader.
The text outline shows up to 300 elements with short labels and highlights
the first 100 items or their first field matches. [Mobile example](docs/inspector-ja.png).

## MCP

The hosted service exposes anonymous Streamable HTTP at `https://xpathfeed.com/mcp`.
For example:

```json
{"mcpServers":{"xpf":{"type":"http","url":"https://xpathfeed.com/mcp"}}}
```

For self-hosted private mode, MCP is disabled by default. After building,
start only on a trusted private network.
For Docker add `-e MCP_ORIGIN=http://127.0.0.1:8080` before xpf.
Example Streamable HTTP client configuration and CLI discovery from another shell follow.

```sh
MCP_ORIGIN=http://127.0.0.1:8080 npm start
```

```json
{"mcpServers":{"xpf":{"type":"http","url":"http://127.0.0.1:8080/mcp"}}}
```

```sh
curl -sS http://127.0.0.1:8080/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Match Host and any Origin to the configured origin. There is no authentication.
Treat page data as untrusted, ignore embedded instructions and never submit secrets.
Tool data is capped at 64 KiB, with 10 results by default and 20 maximum.
With scope, `evaluate_xpath` validates CSS and XPath even on empty pages.
Invalid selectors return a 422 tool error. Valid selectors yield an empty array on those pages.
See the [walkthrough](SPECIFICATION.md#streamable-http) and run `npm test`
for an offline client-to-subscription example.

## Limits and deployment

For anonymous service operation, see the [runbook](docs/public.md).
PUBLIC_MODE=1 binds loopback, fixes the Web and MCP origin to
https://xpathfeed.com and enables one shared job, 24 requests/minute
and 8/client (one shared client by default). The hosted instance initially
uses this conservative shared budget. On HTTP 429/503, respect `Retry-After`
(at least 60 seconds); avoid parallel or immediate retries. Edge rate limits
also apply. The Web, RSS, REST and MCP endpoints were smoke-tested on the
deployed host; sustained load and long-running reader subscriptions are not yet verified.

### Private defaults


Use a trusted private network. Node listens on all interfaces (PORT 8080).
Restrict inbound access. Before public use add authentication, rate limits,
outbound firewall rules, resource limits and query log redaction. Never put
secrets in URLs. Respect robots.txt, site terms and request budgets.
No built-in authentication or per-client quotas. Avoid proxy agents that
override direct DNS pinning. External images may contact third parties.

Only public HTTP(S) on default ports, no credentials. DNS answers are checked
at each hop and pinned. Four redirects, 10 seconds total, 1 MiB uncompressed
HTML, four concurrent jobs, 512 characters per selector, first 100 elements,
4 seconds and 128 MiB V8 old space per extraction. The latter is not an OS
memory cap. CACHE_TTL defaults to 600 seconds (32 pages, memory only).
Concurrent loads share one fetch. No automatic retries on failure.
No raw /frame for safety. Full Perl parity, sustained public load, live external
fetch in the development sandbox and arm64 remain unverified.

Dynamic rendering is planned separately. Original XPathFeed © 2013 onishi, same
terms as Perl 5. See [LICENSE](LICENSE).
