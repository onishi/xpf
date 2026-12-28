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
