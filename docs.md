# Phase 0 findings

Reviewed [the Perl tree](https://github.com/onishi/xpathfeed/tree/220db73b77aaf7517858962ba95fc0192c67d39e)
(61 commits, including Heroku/cache changes), README, LICENSE, PSGI routes,
inspector, lib and t. Preserved the original Perl terms and copyright.
The compile, UserAgent and engine tests are reference material only. Perl and
hosted feeds were not run. tests/list.html models t/XPathFeed.t's ul li case
with omitted end tags. Expected ordered links are /hoge and /fuga.

XPathFeed.pm converts CSS unless a rule starts with / or id(, clones each
match and takes the first field node. search_word was excluded from feed_uri.
The old client used LWP (30 seconds), file or Redis cache (600 seconds)
and conditional GET. Use Node HTTP with a pinned public address and a shorter
total deadline, in-memory cache and validators. Avoid the /frame route that
injected inspector.js into remote HTML for mouse selection.

Node 24 probe with jsdom 31 (MIT, HTML5 parser, built-in CSS and XPath)
confirmed malformed list recovery and isolated //a, //a/@href, //a/text()
and //* using one HTML document per imported root. Unlabelled bytes defaulted
to Windows-1252, so supply UTF-8 fallback. Keep scripts and resource loading
disabled and bound evaluation outside the HTTP process. This avoids native
XML dependencies. Full XPath 1.0 conformance, unusual HTML repairs and
Perl CSS translator extensions are unverified. Test these before upgrades.

# Comparison with the running original

On December 30, 2026 the original code at the revision above was run with Perl
5.38 on 191 small pages and rules, without network access. The modules came from
Ubuntu 24.04 (HTML::TreeBuilder::XPath 0.14, HTML::Selector::XPath 0.28), so they
are newer than the original snapshot in places. 160 cases return the same items.
[cases.json](tests/legacy/cases.json) keeps every page, rule and original result,
[legacy.ts](tests/legacy.ts) checks them in CI and
[original.pl](tests/legacy/original.pl) records them again.

The comparison found old rules that returned nothing or an error here. These now
work as before:

- `//table/tr` and `table > tr`. HTML parsers add a `tbody` that the page omits,
  which the original did not. If a list rule that mentions `tr` has no match,
  it is tried again as if plain `tbody` elements were absent.
- CSS forms that the original accepted but CSS does not: `[class!="x"]`,
  `:contains("text")` for an element's own text, `:selected`, and class names and
  IDs that start with a digit, such as `.2col`.

The remaining 31 cases differ on purpose or because the parser follows HTML5:

| Difference | Original | XPathFeed now |
|---|---|---|
| Elements such as `article`, `main`, `figure` and custom elements | Dropped, so rules found nothing | Matched |
| A field rule with `table/tr`, when the list rule selects the table | Matched | Empty. Filling it would change the IDs of existing items that have no link |
| A field rule that selects `text()` | Empty | The text |
| An invalid field rule | Only that field was empty | The whole feed fails with 422 |
| `(//li)[1]` and other rules starting with a parenthesis | No items | 422 |
| `javascript:`, `mailto:` and `data:` links and images | Kept | Left out for safety |
| HTML `base` | Ignored | Used for relative links |
| A link or image rule that gives a relative path without a link attribute | Kept as written | Made absolute |
| An empty `href` | The page URL | Empty |
| Line breaks and repeated spaces inside text | Collapsed to one space | Kept as in the page |
| Names in rules | `//LI`, `LI` and `:has()` found nothing | Matched as HTML5 and CSS define |

Not compared: the original's exact module versions, pages from live sites, and
every XPath function and axis. Rules outside the recorded cases may still differ.
