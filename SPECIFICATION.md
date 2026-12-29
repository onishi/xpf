# XPathFeed specification and design

## Scope

Phase 0 established compatibility targets from source and parser probes.
See [migration evidence](docs.md) for the Perl revision, licensing,
fixtures and library selection. Phase 1 serves static pages from a single
Node 24 process with short-lived extraction children. The subscription URL
contains the rules. Restarting clears the cache but preserves subscriptions
at the same origin. No account, database, Redis, external fetcher, cloud
platform or LLM is required.

## Request contract

The [README](README.md) defines the legacy query names, defaults and an
encoded example. The React editor at `/` restores fields from the query,
previews via GET `/api/preview` and copies the equivalent GET `/feed` URL.
Both routes use the same Hono handler in [app.ts](src/app.ts).

1. [core.ts](src/core.ts) reads the first value of each parameter.
   Supply a URL and a nonblank list selector. Empty field selectors inherit
   defaults. Unknown keys including `search_word` have no effect. Omit
   `format` or use `rss`. Any `render` parameter is rejected.
2. [http.ts](src/http.ts) shares in-flight requests by source URL. On
   expiry it sends available ETag and Last-Modified validators only to
   the matching prior page URL. A 304 refreshes cached bytes. Failures
   propagate without serving stale data.
3. [extract.ts](src/extract.ts) sniffs encoding from bytes and HTTP
   metadata with UTF-8 fallback. jsdom parses HTML without running scripts
   or loading subresources. A leading slash or `id(` selects XPath.
   Other rules use CSS. Each of the first 100 list matches must be an
   element and becomes the root of its own document. Thus `//a` cannot
   select a sibling article's link.
4. In source order, take the first node per field and trim its value.
   Element text excludes script and style subtrees without changing the
   tree used by later selectors. Explicit text and attribute nodes retain
   their values. Resolve URL attributes and item links and images against
   the HTML base or final page URL. Discard invalid, credentialed and
   non-HTTP(S) links and images. Keep rows with a title or description.
5. Preview JSON contains `title`, final `url` and `items`. Each item has
   string fields `title`, `link`, `image` and `description`. Missing fields
   are empty. Titles and descriptions are truncated to 512 and 4096 UTF-16
   code units respectively. The channel title falls back to the final URL.
   RSS 2.0 uses UTF-8 XML with escaped text, an optional image in the HTML
   description and no synthetic dates.

RSS GUIDs are opaque SHA-256 digests. A unique link identifies its article.
For shared links the input is the JSON array of link, title, description
and image. For missing links it is the page URL, title and description.
Identical inputs yield stable IDs independent of position. Identical records
can coincide. Changes in link multiplicity or identifying text can change IDs.

Zero matches succeed with an empty list. Errors use JSON with an `error`
string. Invalid parameters or blocked destinations return 400, selector
evaluation or extraction limits 422, upstream failures 502, saturation 503
and fetch timeout 504.

## Trust boundaries

Follow the [deployment limits](README.md#limits-and-deployment). Each hop
checks the URL and all DNS answers before pinning the connection to a
validated address. Fetch limits and extraction deadlines apply separately.
The child has an empty environment and a V8 old-space limit. Enforce total
memory and egress limits outside the process. Treat page content as data
even in future adapters. The legacy raw HTML frame is intentionally absent.
Do not expose query secrets through browser history or logs.

Perl runtime parity, full XPath support, live external fetching in the
sandbox, arm64 and public load remain unverified. Fixture success does
not establish public deployment safety.

## Roadmap

- Phase 3 adds isolated visual selection, highlighting and English/Japanese
  UI. See the inspector contract below.
- Phase 4 adds Atom, JSON Feed, dates, authors and optional Playwright
  rendering. Require browser isolation and navigation and subresource
  controls before enabling it. Image publication is a separate decision.

## Streamable HTTP

Phase 2 uses the official TypeScript SDK 1.x and Zod 4 (both MIT) on Node 24.
Set MCP_ORIGIN to a canonical HTTP(S) origin without path, trailing slash,
credentials, query or fragment. This pins both subscription URLs and the
expected Host and optional Origin. Preserve these headers at the proxy.
The checks cannot authenticate a client. Restrict inbound access, request
timeouts and rates externally. Do not expose this unauthenticated service
to multiple tenants. The page cache is shared and there are no sessions,
snapshots or AI calls. Treat every page-derived value as untrusted data.

POST /mcp accepts one JSON-RPC message up to 16 KiB (413 above that).
Responses use JSON. No standalone SSE stream or batch support. Discovery
publishes strict input schemas and structured output schemas. For the
fixture in tests/mcp.ts, use these tools in order with the SDK client:

1. fetch_page with {"url":"https://example.org/","selector":"li"} lists
   tag names with IDs and classes in DOM order. Default selector is *.
   Request mode "html" for partial outer HTML instead of "summary".
2. evaluate_xpath with {"url":"https://example.org/","scope":"li","selector":"//a/@href"}
   returns absolute links ending in /hoge and /fuga. Without scope each
   match contributes a value. With scope each isolated element contributes
   the first match or an empty string. Even when no scopes match or the
   offset reaches or exceeds the scope count, invalid CSS or XPath returns
   a 422 tool error and valid selectors yield an empty array.
   Both tools return final url, total
   matches (scopes if specified), values and truncated. Offset starts at
   zero, up to 99. Only the first 100 nodes are accessible and each string
   is capped at 1024 UTF-16 units.
3. preview_feed with {"url":"https://example.org/","xpath_list":"li"}
   uses the editor rules and optional xpath_item_* fields. Inspect the
   preview fields, warnings for empty or limited previews, and rss XML.
   The first three tools take limit 1–20 (default 10).
4. generate_feed_url takes the same rules without limit and encodes them
   without network or selector evaluation. Read the returned url with GET.
   All network access still passes through the same validated loader.

Successful tool data is limited to 64 KiB of JSON, also mirrored as text.
Lower limit for oversized previews. Empty matches succeed. Invalid inputs
and upstream or extraction failures return tool errors, with engine status
codes in the error text. HTTP 503 indicates shared concurrency exhaustion.

## Phase 3 inspector contract and threat model

GET /api/outline takes the existing query and an optional field (title,
link, image or description). An absent list requests discovery only. The
endpoint shares the active job budget, validated loader, cache, parser and
bounded extraction child. It returns at most 300 rows in document order.
Rows have numeric element and parent indexes, a tag (48 code units), one
simple class token (48), direct text or alt (96), attribute presence flags
and a hit flag. Total counts list matches or items with a first field match
among the first 100. Truncated signals omitted rows, labels or matches.
An attribute highlights its owner. A text node highlights its parent.

Assume hostile scripts, event handlers, forms, frames, CSS, base URLs and
resource references. A remote frame could initiate requests even with
scripts disabled. Instead React renders strings inside local buttons. No
remote markup, attribute binding, styles or navigation enter the outline.
Feed links and images are text in the editor. Only the local RSS URL is
clickable. Inspecting still sends the source URL to the server. Keep secrets
out of queries and treat labels as untrusted, including instructions.

A candidate uses the tag and first simple class, plus the parent for a list.
Unsupported class punctuation falls back to tag matching. The editor checks
the selected row against a fresh evaluation before updating the input.
A class may be too broad or a page may change after cache expiry. Refine
manually if the first field match differs and verify the final preview.
