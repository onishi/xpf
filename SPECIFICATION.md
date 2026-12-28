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

## Roadmap (future work in separate issues)

- Phase 2 adds Streamable HTTP MCP adapters for page fetch, selector
  evaluation, preview and URL generation. Reuse the shared engine, bound
  output and keep AI decisions with the client.
- Phase 3 adds isolated visual selection, highlighting and English/Japanese
  UI. Verify agreement across UI, REST and MCP.
- Phase 4 adds Atom, JSON Feed, dates, authors and optional Playwright
  rendering. Require browser isolation and navigation and subresource
  controls before enabling it. Image publication is a separate decision.
