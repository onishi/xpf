# XPathFeed specification and design

This document is for people who develop or review XPathFeed. To use it, start with the [README](README.md).

- [How it works](#how-it-works)
- [Request contract](#request-contract): URLs, extraction, output and errors
- [Static formats](#static-formats): dates, authors, Atom and JSON Feed
- [Streamable HTTP](#streamable-http): MCP tools
- [Visual inspector](#visual-inspector): choosing elements on screen
- [Trust boundaries](#trust-boundaries): what is untrusted and how it is contained
- [Roadmap](#roadmap)

## How it works

One Node 24 process serves everything. The web editor, RSS, REST and MCP all go through the same engine, so a rule behaves the same everywhere.

```mermaid
flowchart LR
    A["Feed URL<br>(contains the rules)"] --> B["core.ts<br>read the rules"]
    B --> C["http.ts<br>fetch or reuse the page"]
    C --> D["extract.ts<br>parse and pick items<br>in a child process"]
    D --> E["core.ts<br>write RSS, Atom or JSON"]
```

Three decisions shape the design:

- **The subscription URL is the storage.** It contains every rule. Restarting clears the page cache, but subscriptions at the same origin keep working. No account, database, Redis, external fetcher, cloud platform or LLM is required.
- **Extraction runs in a short-lived child process.** A slow or hostile page can be stopped without taking the server down.
- **Old subscription URLs keep working.** The compatibility targets come from the original source and parser probes. See the [migration evidence](docs.md) for the Perl revision, licensing, fixtures and library selection.

## Request contract

The [README](README.md#write-the-url-yourself) lists the parameters, their defaults and an encoded example.

| Path | Returns |
|---|---|
| `/` | The React editor. It restores its fields from the query |
| `/api/preview` | The feed as JSON |
| `/feed` | The feed in the selected format |
| `/api/outline` | Page elements for the [visual inspector](#visual-inspector) |
| `/mcp` | [MCP tools](#streamable-http), when enabled |
| `/health` | `ok` |

All of these are GET except `/mcp`, which takes POST.

The editor previews with `/api/preview` and copies the equivalent `/feed` URL. Both use the same Hono handler in [app.ts](src/app.ts).

### Reading the parameters

[core.ts](src/core.ts) reads the first value of each parameter.

- A URL and a nonblank list selector are required.
- Empty field selectors inherit the defaults.
- Unknown keys, including `search_word`, have no effect.
- `format` is omitted or `rss`, `atom` or `json`. Any `render` parameter is rejected.

### Fetching the page

[http.ts](src/http.ts) shares in-flight requests by source URL and keeps pages in memory.

- When a cached page expires, it sends the available ETag and Last-Modified validators, and only to the matching prior page URL. A 304 refreshes the cached bytes.
- Failures propagate. Stale data is never served.

### Picking the items

[extract.ts](src/extract.ts) detects the encoding from bytes and HTTP metadata, with a UTF-8 fallback. jsdom parses the HTML without running scripts or loading subresources.

1. Evaluate the list selector. A leading slash or `id(` selects XPath. Other rules use CSS. Old CSS forms and rows directly under a table [still work](docs.md#comparison-with-the-running-original).
2. Take the first 100 matches. Each must be an element, and each becomes the root of its own document. Thus `//a` cannot select a sibling article's link.
3. In each item, take the first node per field in source order and trim its value.
4. Keep items that have a title or description.

Values are read as follows:

- Element text excludes script and style subtrees, without changing the tree used by later selectors. Explicit text and attribute nodes retain their values.
- URL attributes, item links and images are resolved against the HTML base or the final page URL. Invalid, credentialed and non-HTTP(S) links and images are discarded.

### Preview JSON and RSS

Preview JSON contains `title`, final `url` and `items`. Each item has the string fields `title`, `link`, `image` and `description`. Missing fields are empty. Items also have `date` and `author` when [selected and valid](#static-formats).

- Titles are truncated to 512 UTF-16 code units and descriptions to 4096.
- The channel title falls back to the final URL. The channel link points to the source page.
- RSS 2.0 is UTF-8 XML with escaped text. An image goes in the HTML description. Enclosures are left out because their length and type are unknown. Dates are never invented.

### Item identity

RSS GUIDs are opaque SHA-256 digests. They do not depend on an item's position, so identical inputs yield stable IDs.

| Item | Input to the digest |
|---|---|
| Has a link no other item uses | The link |
| Shares its link with another item | JSON array of link, title, description and image |
| Has no link | JSON array of page URL, title and description |

Changing the identifying text, or how many items share a link, can change IDs. Identical records can coincide in RSS. Atom and JSON Feed need distinct IDs, so they rehash later occurrences with a colon and the number of preceding occurrences.

### Errors

Errors are JSON with an `error` string. Zero matches are not an error, except for Atom.

| Status | Cause |
|---|---|
| 400 | Invalid parameters or a blocked destination |
| 422 | Selector evaluation or extraction limits, or incomplete Atom data |
| 502 | Upstream failure |
| 503 | Too many requests at once |
| 504 | Fetch timeout |

Public mode adds 429 and 503 for rate limits, and 422 for oversized output. See the [runbook](docs/public.md#initial-ceilings).

## Static formats

### Dates and authors

Set `xpath_item_date` (e.g. `//time/@datetime`) and `xpath_item_author` (e.g. `.byline`) explicitly. Both default to off. Each takes the first value, trimmed. The author is plain text of up to 512 UTF-16 units.

Dates use a strict subset of [RFC 3339](https://www.rfc-editor.org/rfc/rfc3339.txt), case insensitive:

- A calendar date, `T`, `HH:mm:ss`, an optional 1–3 fractional digits, then `Z` or `±HH:mm`.
- No leap seconds, no unknown `-00:00` offset and no UTC years outside 1000–9999.

Valid dates are normalized to UTC milliseconds. The retrieval time is never substituted.

### Output by format

| | RSS (default) | JSON Feed | Atom |
|---|---|---|---|
| Selected by | `format=rss` or no `format` | `format=json` | `format=atom` |
| Standard | [RSS 2.0](https://www.rssboard.org/rss-specification) | [JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/) | [RFC 4287](https://www.rfc-editor.org/rfc/rfc4287.txt) |
| Date | `pubDate`, in whole seconds | `date_published` | `updated`. The feed uses the latest |
| Author | `dc:creator` | `authors` | `author` |
| Item ID | GUID | GUID as `id` | SHA-256 `ni` URI |
| Missing or invalid metadata | Omitted | Omitted | 422 for preview and subscription |
| No items | Empty feed | Empty feed | 422 |

- RSS keeps its original GUID inputs, so existing subscriptions are unaffected.
- JSON Feed puts the description in `content_text`.
- Atom requires at least one item, and a date and author on every entry. The feed's own ID is a SHA-256 `ni` URI of the rules.
- JSON item previews omit absent or invalid metadata too.

On December 30, 2026 the hosted service returned the same five entries of a real blog in all three formats, each with a date and an author. An RSS subscription in the Feeder reader then showed titles, links, dates and authors correctly, and its owner reported no delivery problems over about three days. Across a server restart on January 2, 2027, the URL kept working, the IDs of the two entries seen before did not change in any format, and read entries stayed read.

The feed parser of Miniflux v2.3.7 read all three formats from a local fixture. Atom and JSON Feed have not been viewed in a reader's interface, and subscriptions longer than three days remain unverified.

## Streamable HTTP

MCP uses the official TypeScript SDK 1.x and Zod 4 (both MIT) on Node 24. There are no sessions, snapshots or AI calls.

### Enabling it safely

Set `MCP_ORIGIN` to a canonical HTTP(S) origin without a path, trailing slash, credentials, query or fragment. This fixes the subscription URLs that tools return, and the expected `Host` and optional `Origin`. Preserve these headers at the proxy.

These checks cannot authenticate a client. Restrict inbound access, request timeouts and rates externally. Do not expose an unauthenticated private instance to multiple tenants, because the page cache is shared. Treat every page-derived value as untrusted data.

### Requests

`POST /mcp` accepts one JSON-RPC message of up to 16 KiB and returns 413 above that. Responses use JSON. There is no standalone SSE stream or batch support. Discovery publishes strict input schemas and structured output schemas.

### Tools

Use the tools in this order. The examples match the fixture in [tests/mcp.ts](tests/mcp.ts), and `npm test` runs the whole path from an SDK client to a subscription offline.

1. **`fetch_page`** shows what a page contains.
   `{"url":"https://example.org/","selector":"li"}` lists tag names with IDs and classes in DOM order. The default selector is `*`. Use mode `html` for partial outer HTML instead of `summary`.
2. **`evaluate_xpath`** tries a rule.
   `{"url":"https://example.org/","scope":"li","selector":"//a/@href"}` returns absolute links ending in `/hoge` and `/fuga`.
   - Without `scope`, each match contributes a value.
   - With `scope`, each isolated element contributes its first match or an empty string.
   - With `scope`, rules are checked even if no scopes match or the offset is past the last one. Invalid CSS or XPath returns a 422 tool error, and valid selectors yield an empty array.
3. **`preview_feed`** shows the feed.
   `{"url":"https://example.org/","xpath_list":"li"}` uses the editor's rules and the optional `xpath_item_*` fields and `format`. Check the preview fields, the warnings for empty or limited previews, and the `rss` XML. If `atom` or `json` is selected, that feed is added as serialized text. Data is validated before it is truncated.
4. **`generate_feed_url`** takes the same rules without `limit` and returns the `url` to read with GET. It validates and encodes the rules without network access or selector evaluation.

All network access passes through the same validated loader.

### Limits and errors

- `fetch_page`, `evaluate_xpath` and `preview_feed` take `limit` from 1 to 20 (default 10).
- `fetch_page` and `evaluate_xpath` return the final `url`, `total` matches (scopes if specified), `values` and `truncated`. The offset runs from 0 to 99, only the first 100 nodes are accessible, and each string is capped at 1024 UTF-16 units.
- Successful tool data is limited to 64 KiB of JSON, also mirrored as text. Use a lower limit for oversized previews.
- Empty matches succeed, except for Atom previews. Invalid inputs and upstream or extraction failures return tool errors, with engine status codes in the error text. HTTP 503 indicates shared concurrency exhaustion.

Public mode replaces error details with a generic message.

## Visual inspector

The inspector lets people choose elements from a text outline of the page, in English or Japanese.

### Outline endpoint

`GET /api/outline` takes the existing query and an optional `field` (`title`, `link`, `image`, `description`, `date` or `author`). Without a list selector it only discovers elements. It shares the active job budget, validated loader, cache, parser and bounded extraction child.

It returns at most 300 rows in document order. Each row has:

- numeric element and parent indexes
- a tag (48 code units) and one simple class token (48)
- direct text or alt text (96)
- attribute presence flags and a hit flag

The total counts list matches, or items with a first field match among the first 100. `truncated` signals omitted rows, labels or matches. An attribute match highlights its owner, and a text node highlights its parent.

### Turning a selection into a rule

A candidate rule uses the tag and first simple class, plus the parent for a list. Unsupported class punctuation falls back to tag matching. The editor checks the selected row against a fresh evaluation before it updates the input.

A class may be too broad, or a page may change after the cache expires. Refine the rule manually if the first field match differs, and verify the final preview.

### Threat model

Assume hostile scripts, event handlers, forms, frames, CSS, base URLs and resource references. A remote frame could initiate requests even with scripts disabled, so the page itself is never shown.

- React renders strings inside local buttons. No remote markup, attribute binding, styles or navigation enter the outline.
- Feed links and images are plain text in the editor. Only the local feed URL is clickable.
- Inspecting still sends the source URL to the server. Keep secrets out of queries, and treat labels as untrusted, including any instructions in them.

## Trust boundaries

Everything that comes from a page is data, including in future adapters.

- **Fetching:** each hop checks the URL and all DNS answers before pinning the connection to a validated address.
- **Extraction:** the child has an empty environment and a V8 old-space limit. Fetch limits and extraction deadlines apply separately.
- **Outside the process:** enforce total memory and egress limits there. Do not expose query secrets through browser history or logs.
- **Left out on purpose:** the legacy raw HTML frame.

Follow the [self-hosting limits](docs/self-hosting.md#limits), and the [runbook](docs/public.md) for anonymous public service.

Perl runtime parity, full XPath support, live external fetching in the sandbox and sustained public load remain unverified. Fixture success does not establish public deployment safety.

## Roadmap

| Phase | Content | Status |
|---|---|---|
| 0 | Compatibility targets from the original source and parser probes | Done |
| 1 | Static pages to RSS, with a preview editor | Done |
| 2 | MCP over Streamable HTTP | Done |
| 3 | Visual selection, highlighting and an English/Japanese UI | Done |
| 4 | Atom, JSON Feed, dates and authors for static pages | Done. RSS tried in an external reader; Atom and JSON Feed only in a reader's parser |
| 4 | Playwright rendering for dynamic pages | Deferred. See the [safety design](docs/browser-rendering.md) |

Dynamic rendering requires browser isolation, and navigation and subresource controls, before it can be enabled. Image publication is a separate decision.
