# Anonymous service runbook (proposed, unverified on the host)

Keep ingress disabled until independent review, Phase 3 merge, fresh main
diff and CI, host checks and separate owner approval. Never submit secrets.
Only fetch permitted pages in accordance with terms, robots.txt and site
limits. No automated robots enforcement. Do not retry denials.

## Isolated start

Keep the old private instance and record its image digest and settings.
Use one Node 24 process, no replicas. Build the reviewed image locally.
Example for a Linux host running cloudflared on the host, after approval

```sh
docker run -d --name xpf-public --network host --memory 384m --memory-swap 384m --cpus 0.5 --pids-limit 64 --read-only --cap-drop ALL --security-opt no-new-privileges -e PUBLIC_MODE=1 -e PORT=18081 -e MCP_ORIGIN=https://xpathfeed.com xpf:reviewed
curl -fsS http://127.0.0.1:18081/health
curl -fsS -H 'Host: xpathfeed.com' http://127.0.0.1:18081/
```

Host networking shares the host stack. Verify only 127.0.0.1:18081 listens,
isolate egress by service (DNS to trusted resolver, public TCP 80/443 only,
block internal/metadata ranges and host public addresses), and never expose
the socket directly. Verify cgroup enforcement and free headroom first.
Avoid proxy agents. Prefer a dedicated network namespace shared only with
a dedicated tunnel connector if local processes are untrusted.

Route only xpathfeed.com over HTTPS to http://127.0.0.1:18081 preserving
Host, with a final 404 rule. Disable caching. Block other hosts, unnecessary
methods and large bodies at the edge. Apply plan-supported WAF rate limits
before origin including static paths and invalid traffic. Use blocks with
short expiry, avoiding interactive challenges for RSS and MCP. Check that
no Worker, rewrite or alternate route permits client IP spoofing. Leave
TRUST_TUNNEL unset unless the socket is exclusive to trusted callers and
CF-Connecting-IP is overwritten by the verified edge. Only then set it to 1.
Missing or invalid IPs share one bucket, as do all requests by default.
Ignore X-Forwarded-For. Disable request logging, debug and body capture
throughout. Verify edge retention and redaction before opening ingress.

## Initial ceilings

One active dynamic request, no queue, 16 sockets and 20 s idle timeout.
A single 128 MiB old-space child leaves room for native allocations and
the parent within the proposed 384 MiB cgroup on a shared 1 GiB host.
Measure before use. Eight 1 MiB pages for 600 s. Each rolling minute
allows 24 dynamic requests (including cache hits and errors), 8 per IPv4
or IPv6 /64, 12 outbound attempts including redirects, 4 per hostname and
4 per resolved network. This reserves capacity for other readers and
limits repeated upstream work. Failed attempts consume budget. Up to two
pending DNS lookups. Counters expire lazily after 60 s, at most 128 keys,
fail closed on overflow. Back off at least Retry-After (60 s) on 429
(client) or 503 (capacity). State resets at restart. MCP accepts single
POST messages only (16 KiB, 5 s body, JSON response), 64 KiB tool data.
Dynamic output above 512 KiB returns 422. Other fetch and child limits
follow README. Host and optional Origin must match the fixed site except
for local health probes.

## Verification and rollback

Check anonymous preview, outline, copied legacy RSS before and after restart
using the same permitted fixture, and MCP discovery and tool calls.
Verify false Host/Origin rejection, IP attribution, blocked destinations,
cache bypass at edge and absence of query strings in logs. Observe aggregate
429/503/5xx, latency, timeout counts, docker stats, cgroup memory.events,
host MemAvailable, swap, CPU and neighboring service latency. Stop on OOM,
sustained pressure, repeated timeouts, leakage or neighbor degradation.
First disable only this tunnel route, then docker stop xpf-public.
Verify ingress closed and prior private service health. Restore recorded
private image/settings if necessary, never route traffic to the private
build. Reopen only after investigation and renewed approval.
