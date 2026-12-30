# XPathFeed agent instructions

Follow [CONTRIBUTING.md](CONTRIBUTING.md) for the full development workflow.
Read [SPECIFICATION.md](SPECIFICATION.md) and [docs.md](docs.md) for behavior
and migration context. For hosted-service work, read the
[public service runbook](docs/public.md).

## Language and naming

- Write commit messages in English. Prefer Conventional Commits, such as
  `fix: preserve item scope in XPath queries`.
- Use English for identifiers, code comments, developer documentation
  (including this file), and API descriptions.
- Keep [README.md](README.md) in English and [README.ja.md](README.ja.md) in
  Japanese. Update both in the same change, keep their reciprocal links, and
  check that examples, defaults, setup, limitations, and release status agree.
- Use XPathFeed for the product and `xpf` for the repository and local image.

## Implementation and verification

- Use strict TypeScript, ESM imports with `.js` paths for local runtime
  modules, tabs, and the surrounding Biome style. Explain compatibility and
  safety decisions in comments. Keep dependencies small and review licenses.
- Keep the original Perl repository read-only and preserve its copyright and
  license terms. Preserve subscription URL compatibility unless safety
  requires a documented exception.
- Keep Hono routes thin and share validation, fetching, and extraction
  across consumers. Keep React and Vite focused on editing and presentation.
- Use Node 24 LTS and the committed lockfile. Run `npm ci`,
  `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` from
  the root when verifying code changes.
- Reproduce regressions with `node:test` using local HTML, injected fetchers,
  or loopback servers. Keep live-site checks separate and preserve production
  SSRF rules in tests. Compare preview JSON with RSS parsed by `rss-parser`.
  For editor changes, exercise input, preview, copy, and reopening the URL.
- For image verification, follow CI's restart checks for `/health` and `/`.
  Check the same subscription across restart and record the source or fixture.

## Branches and review

- Use a focused branch and PR per change. Follow the current dev-hub README
  for tracked work. Include scope, compatibility effects, commands, results,
  untested environments, risks, and next steps in the PR.
- Request independent review for security or CI changes. For review fixes,
  verify the open PR and reviewed head, add regression tests on the same
  branch, recheck the head before pushing, and stop on divergence. Report
  results in the PR and request another review.
- Never force-push or push directly to `main`. Leave merging to the
  maintainer. Deployment and image publishing require separate authorization.
