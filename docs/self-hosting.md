# Running XPathFeed yourself

[日本語](self-hosting.ja.md) · [Back to the README](../README.md)

The [README](../README.md#run-locally) shows how to start the server. It runs on amd64 and arm64, and CI builds and checks the image on both. This guide covers settings, limits and what you need before making it public.

## Settings

Set these as environment variables. All of them are optional.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Port to listen on |
| `CACHE_TTL` | `600` | Seconds to reuse a fetched page |
| `MCP_ORIGIN` | Unset (MCP is off) | Turns MCP on and sets the origin it accepts |
| `PUBLIC_MODE` | Unset | `1` selects the public mode made for xpathfeed.com |
| `TRUST_TUNNEL` | Unset | Tells clients apart in public mode. Use it only under [these conditions](public.md#isolated-start) |

To check that the server is running, open `/health`. It returns `ok`.

The cache is held in memory and disappears on restart. Feed settings live in the URL, so subscriptions keep working as long as the host name stays the same.

## Turn on MCP

Set `MCP_ORIGIN` to this server's address as clients see it, without a trailing `/`.

```sh
MCP_ORIGIN=http://127.0.0.1:8080 npm start
```

With Docker, add `-e MCP_ORIGIN=http://127.0.0.1:8080` before the image name.

Client configuration:

```json
{"mcpServers":{"xpf":{"type":"http","url":"http://127.0.0.1:8080/mcp"}}}
```

To check the connection, list the tools from another shell:

```sh
curl -sS http://127.0.0.1:8080/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

A 403 means that `Host` or `Origin` doesn't match `MCP_ORIGIN`. MCP has no authentication either, so use it only on a network you trust.

With `scope`, `evaluate_xpath` checks the rule even when the result page is empty. An invalid rule returns a 422 tool error and a valid one returns an empty array.

## Limits

These limits keep a single page or rule from taking over the server.

| Limit | Default mode | Public mode |
|---|---|---|
| Requests processed at once | 4 | 1 |
| Requests per client | None | 8 per minute (all clients share this by default) |
| Requests in total | None | 24 per minute |
| Pages kept in the cache | 32 | 8 |
| Listens on | All interfaces | Loopback only |

Public mode also limits requests per source site, among others. The [runbook](public.md#initial-ceilings) lists every value.

These are the same in both modes:

| Limit | Value |
|---|---|
| Fetching a page | 10 seconds in total, up to 4 redirects |
| HTML size | 1 MiB, fetched uncompressed |
| Rule length | 512 characters each |
| Articles | First 100 |
| Extraction | 4 seconds and 128 MiB of V8 old space per run |

The V8 value does not cap the memory of the whole process. Set a separate limit in the OS or container.

Simultaneous requests for the same page share one fetch. Failed fetches are not retried automatically.

## Which pages it will fetch

To keep the server from being used to reach internal networks, it fetches only:

- `http` and `https` on their default ports. URLs containing a user name or password are rejected.
- Public IP addresses. Every DNS answer is checked at each redirect, and the connection goes to the address that was checked.

Avoid sending outbound traffic through a proxy, because that bypasses this check. For safety, the old `/frame` page that showed the original HTML is not available.

## Before you make it public

The default mode is meant for a trusted network. Before opening it to the internet, set up at least:

- Authentication and a rate limit per client
- Outbound firewall rules
- CPU and memory limits
- Logs without query strings, because feed URLs contain the source address

`PUBLIC_MODE=1` listens on loopback only and fixes the web and MCP origin to `https://xpathfeed.com`, so it can't be used for another domain. The [runbook](public.md) describes how xpathfeed.com is operated.

## Not verified yet

- Full parity with the original Perl version, beyond the [cases compared](../docs.md#comparison-with-the-running-original)
- Sustained public load
- Fetching external sites directly from the development sandbox
