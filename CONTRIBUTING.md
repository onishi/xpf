# Developing XPathFeed

Use XPathFeed for the product and xpf for the repository and local image.
Start with the [specification](SPECIFICATION.md) and [migration notes](docs.md).
Keep the original Perl repository read-only and preserve copyright and license terms.

## Style and scope

- Write English commit messages, preferably Conventional Commits such as
  `fix: preserve item scope in XPath queries`. Use English for identifiers,
  comments, developer documents and API descriptions.
- Keep [README.md](README.md) in English and [README.ja.md](README.ja.md)
  in Japanese. Update both in the same change, retain reciprocal links and
  compare examples, defaults, setup, limitations and release status.
  Treat [docs/self-hosting.md](docs/self-hosting.md) and
  [docs/self-hosting.ja.md](docs/self-hosting.ja.md) as the same kind of pair.
- Use strict TypeScript, ESM imports with .js paths for local runtime modules,
  tabs and the surrounding Biome style. Explain compatibility or safety
  decisions in comments. Keep dependencies small and review licenses.
- Keep Hono routes thin. Share validation, fetching and extraction across
  consumers. Keep React and Vite focused on editing and presenting results.
  Preserve URL compatibility unless safety requires a documented exception.

## Verification

Use Node 24 LTS. Run the [README commands](README.md#run-locally) from
the root with the committed lockfile. For regressions first reproduce the
failure with node:test. Use local HTML, injected fetchers and loopback test
servers. Keep live-site checks separate and never relax production SSRF
rules for tests. Compare preview JSON with RSS parsed by rss-parser.
For editor changes exercise input, preview, copy and reopening the URL.

[CI](.github/workflows/ci.yml) runs on pushes and pull requests with
read-only contents access. It runs npm ci, type checking, Biome lint,
tests and the build, then builds the local multi-stage image, on both
amd64 and arm64. Runtime
uses the non-root node user. Check /health and / before and after restart
as CI does. Also try the same subscription across restart and record the
source or fixture used. Before and after the restart, CI also pipes
tests/image.mjs into the container. It extracts RSS from an injected page,
compares the item IDs and calls the listening server over HTTP, but it does
not fetch a live page.

## Review

Use a focused branch and PR per change. Follow the current dev-hub README
for tracked work. Include scope, compatibility effects, commands, results,
untested environments, risks and next steps. Request independent review
for security or CI changes. For review fixes verify the open PR and reviewed
head, add regression tests on the same branch and recheck the head before
pushing. Stop on divergence. Report results in the PR and request another
review. Never force-push or push directly to main. Leave merging to the
maintainer. Deployment and publishing images require separate authorization.
