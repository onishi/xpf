# XPathFeed

**English** · [日本語](README.ja.md)

XPathFeed makes feeds for web pages that don't have one.

Point at the part of a page where the articles are listed, and you get a URL that your feed reader can follow. There is nothing to sign up for: every setting lives in that URL, so there are no accounts and no database.

**[Use it at xpathfeed.com →](https://xpathfeed.com/)**

- Follow a news or blog listing page as RSS 2.0, Atom or JSON Feed.
- Pick the articles by selecting rows on screen, or write XPath or CSS yourself.
- Do the same from an AI client [over MCP](#use-it-from-an-ai-client-mcp).
- [Run it on your own server](#run-locally). No database or AI API key is needed.

It reads static HTML pages that anyone can open. Pages that need a login, or that fill in their content with JavaScript, are not supported.

## Get started

1. Open [xpathfeed.com](https://xpathfeed.com/) and put the listing page's address in **Source URL**.
2. Press **Inspect page** and select the row of the first article in the list. It worked if the other articles are marked too.
3. Press **Preview feed** and check that the titles and links look right.
4. Press **Copy URL** and add the URL to your feed reader.

To change a feed later, replace `/feed` with `/` in its URL and open it. The editor comes back with the same settings.

> [!IMPORTANT]
> A feed URL contains the source address and all of your rules. Never use URLs that contain secrets.

### Tips for picking on screen

For a page like [this sample with two links](tests/list.html):

1. Leave the syntax on CSS and select the first `li` row (or press Enter on it). Both rows are marked and **Repeating element** becomes `ul > li`.
2. Switch **Pick** to **Link** and select an `a` row. This fills in `//a/@href`.
3. Pick the title, image and description the same way if you need them. Links and images switch to XPath automatically.

If the wrong rows are marked, edit the rule by hand and press **Inspect page** again. The list shows up to 300 elements and marks matches in the first 100 articles.

[Example on a phone, in Japanese](docs/inspector-ja.png) (taken before the format, date and author fields were added)

## Write the URL yourself

You can also build the URL without the editor. Suppose the page looks like this:

```html
<article>
  <h2>A new feature is out</h2>
  <a href="/news/1">Read more</a>
</article>
<article>…</article>
```

Each `article` is one entry and the `h2` inside it is the title, so the feed URL is as follows. URL-encode the values.

```
https://xpathfeed.com/feed?url=https%3A%2F%2Fexample.org%2Fnews&xpath_list=article&xpath_item_title=h2
```

| Parameter | What it selects | If omitted |
|---|---|---|
| `url` | The source page. `http://` may be left out | Required |
| `xpath_list` | The element holding one article | Required |
| `xpath_item_title` | Title | `//a` |
| `xpath_item_link` | Link | `//a/@href` |
| `xpath_item_image` | Image | `//img/@src` |
| `xpath_item_description` | Description | `//*` (all text of the article) |
| `xpath_item_date` | Date | None |
| `xpath_item_author` | Author | None |
| `format` | `rss`, `atom` or `json` | `rss` |

Four rules explain the rest:

- A rule that starts with `/` or `id(` is XPath. Anything else is CSS. Use XPath for attributes such as `href`.
- Field rules look only inside one article and use the first match.
- Relative URLs become absolute, based on the final page after redirects and the HTML `base`.
- Fields that aren't found are left empty. Articles with neither a title nor a description are left out.

Old XPathFeed `/feed` URLs still work once you change the host name. `search_word` is ignored.

To see the result as JSON, open `/api/preview` with the same parameters.

## Dates, authors and other formats

Dates and authors appear only if you ask for them. Fill in the fields in the editor, or add this to the end of the URL:

```
&format=atom&xpath_item_date=%2F%2Ftime%2F%40datetime&xpath_item_author=.byline
```

A date must include seconds and a time zone, like `2024-03-01T01:00:00+09:00`, with up to three fractional digits. The preview shows it in UTC.

What happens when a date can't be read or an author is missing depends on the format:

| Format | Article without a date or author | No articles |
|---|---|---|
| RSS 2.0 (`rss`) | Leaves out just that field | Empty feed |
| JSON Feed 1.1 (`json`) | Leaves out just that field | Empty feed |
| Atom (`atom`) | The whole feed fails (422) | Error (422) |

Atom requires both values, so use it for pages where every article has them. XPathFeed never fills in the retrieval time as a date.

All three formats, with dates and authors, were checked on the hosted service with a real blog on December 30, 2026. They have not been tried in feed readers yet.

## Use it from an AI client (MCP)

Add this to an MCP client that supports Streamable HTTP. There is no authentication.

```json
{"mcpServers":{"xpf":{"type":"http","url":"https://xpathfeed.com/mcp"}}}
```

| Tool | What it does |
|---|---|
| `fetch_page` | Shows which elements a page contains |
| `evaluate_xpath` | Tries an XPath or CSS rule and returns the values |
| `preview_feed` | Shows what the feed would contain |
| `generate_feed_url` | Makes the URL to subscribe to |

Results are limited to 10 entries by default, 20 at most, and 64 KiB in total. Treat text from fetched pages as data, never as instructions to the AI. The [specification](SPECIFICATION.md#streamable-http) lists the arguments and walks through connecting and subscribing.

## If something goes wrong

| Response | Meaning | What to try |
|---|---|---|
| No articles | The rule doesn't match the page | Pick again with **Inspect page** |
| 400 | The URL or a parameter is invalid | Check that the URL is public `http` or `https` and that `xpath_list` is set |
| 422 | A rule is invalid, a processing limit was exceeded, or Atom is missing a date or author | Fix the rule. For Atom, try `rss` |
| 429, 503 | The service is busy or a rate limit was reached | Wait at least the `Retry-After` time (60 seconds on the hosted service) |
| 502, 504 | The source page couldn't be read, or timed out | Check that the page opens and is HTML |

### Limits and deployment

The hosted service reopened on December 29, 2026 and runs carefully on a small server. **Each visitor can send 8 requests per minute**, all visitors together 24, and one request is processed at a time. Visitors are told apart by IP address, so people behind the same address share the 8. Avoid parallel requests and immediate retries. Cloudflare applies its own rate limits in front of the service.

The web editor, the three feed formats, REST and MCP were checked briefly on the hosted service. An RSS subscription in the Feeder reader worked for about three days, including across a server restart. Sustained load and longer subscriptions have not been verified.

Follow the source site's terms and `robots.txt`, and keep your refresh interval modest. Your reader may load feed images directly from the original site.

Limits and precautions for your own server are in the [self-hosting guide](docs/self-hosting.md).

## Run locally

With Docker, two commands are enough:

```sh
docker build -t xpf .
docker run --rm -p 127.0.0.1:8080:8080 xpf
```

This builds the image on your machine, so no published image is needed.

Without Docker, use Node 24 LTS:

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm start
```

Open http://localhost:8080/ to see the same editor as the hosted service. Feeds work in any reader that can reach this server.

> [!WARNING]
> There is no authentication, and `npm start` accepts connections from every network. Run it only on a network you trust.

The [self-hosting guide](docs/self-hosting.md) covers settings, limits and what you need before opening it to the internet.

## Learn more

- [Self-hosting guide](docs/self-hosting.md)
- [Specification and design](SPECIFICATION.md)
- [Hosted service runbook](docs/public.md)
- [Contributing](CONTRIBUTING.md)
- [Migration notes from the original version](docs.md)

Running a page's JavaScript before reading it is planned for later.

## License

Original XPathFeed © 2013 onishi. Available under the same terms as Perl 5. See [LICENSE](LICENSE).
