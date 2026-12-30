# Browser rendering: safety design

**Status: proposal. Nothing here is part of the product, and `render` is still rejected.** A [prototype](../experiments/browser-rendering/README.md) passed the checks below, with the [results and limits](#prototype-results) listed there. On 2026-12-30 the maintainer decided to wait until a feed needs it.

Some pages fill in their articles with JavaScript, so the HTML that XPathFeed fetches has nothing to extract. A browser can read them, but it also runs code chosen by a stranger, inside the server's network. This document describes how to do that without weakening the protections of the static fetcher.

## Summary

- Rendering is off by default, needs its own image, and runs only when a feed URL asks for it with `render=browser`.
- The browser has **no network route except a filtering proxy** in the server. The proxy applies the same address checks as [http.ts](../src/http.ts).
- The browser also has its own view of files, processes and sockets, with nothing of the host's in it.
- The operating system enforces both. Browser flags and request interception are a second layer, not the boundary.
- The server proves the isolation with a self-test at startup. If the test fails, rendering stays off and static feeds keep working.
- The browser only produces HTML. The existing extraction child reads it, so rules behave the same in every mode.
- Recommendation: keep rendering off on the hosted service.

## Out of scope

- Sign-in, CAPTCHAs and any way around access controls
- Clicking, scrolling or scripts supplied by the feed author
- Switching to the browser automatically when a static page has no matches
- A required external browser or fetch service

## How a render would work

```mermaid
flowchart LR
    A["Feed URL<br>render=browser"] --> B["Validate rules and URL"]
    B --> C["Browser<br>own user, sandbox,<br>no direct network"]
    C -->|"only route"| D["Filtering proxy<br>check address, pin, count"]
    D --> E["Public site"]
    C -->|"HTML, up to 1 MiB"| F["extract.ts<br>existing child"]
```

1. Validate the rules and the page URL exactly as for a static feed.
2. Allow one render at a time. Others get 503 instead of waiting in a queue.
3. Start a new browser with an empty profile. Do not reuse it for another page, so nothing carries over between feeds.
4. Open the page through the proxy. Stop when the page is quiet or the time limit is reached.
5. Read the document as HTML, check its size and final URL, and kill the whole browser process group.
6. Pass the HTML to the extraction child. Cache it under the URL **and** the render mode.

### The filtering proxy

A small HTTP proxy in the server process, reachable only by the browser:

- **Plain HTTP requests** go through the same `target()`, `resolve()` and pinned `request()` checks as static fetches.
- **`CONNECT` for HTTPS** is allowed for port 443 only. The proxy resolves the name once, rejects the request if any answer is not public, and connects to the checked address. The browser still verifies the certificate.
- With an HTTP proxy, [Chromium leaves name resolution to the proxy](https://chromium.googlesource.com/chromium/src/net/+/HEAD/docs/proxy.md), so there is no second lookup to swap the address.
- It also refuses the server's own addresses, including public ones: every address on a local interface, plus configured ones for hosts behind NAT. A public address passes the check in `http.ts`, so the hosted service blocks this in its firewall today. The proxy must not depend on that.
- It counts connections, hosts and bytes **in both directions** per render, limits the rate, and closes everything at the limit. Inside a `CONNECT` tunnel it can't read the content, but it relays every byte, so it counts and slows them there as well. The public budgets for hosts and networks apply here too.

### No other route

A flag can be missed and a compromised browser can ignore it. The boundary therefore has to be outside the browser:

| Environment | Boundary |
|---|---|
| Container | The browser starts in its own network namespace with only loopback. The proxy accepts connections on a socket that was opened there and handed out, so no bridge stays inside |
| systemd host | The same namespace, or a dedicated user whose traffic the firewall limits to the proxy |
| Neither is possible | Rendering stays off |

Creating the namespaces, and Chromium's own sandbox, both need user namespaces. Docker's defaults block them, and a seccomp profile alone, [as Playwright recommends for untrusted sites](https://github.com/microsoft/playwright/blob/ff0d6971517fd29531f2e34033c12aa9bf650e69/docs/docker/README.md), [was not enough](#containers-are-the-weak-point) in the prototype. Adding `SYS_ADMIN` or running with `--no-sandbox` is not an acceptable substitute.

### Files, sockets and processes

A network namespace alone is not enough. It separates network interfaces and abstract Unix sockets, but a Unix socket **with a path** can be opened by anyone who can see the file. Docker, database and system sockets are typical examples. So the browser also gets its own mount, process and IPC namespaces:

| Resource | What the browser sees |
|---|---|
| Files | A new root with only the browser, its libraries, fonts and certificates, all read-only, and an empty size-limited temporary directory for the profile |
| Unix sockets | None from the host, and no path to the proxy. The proxy listens on loopback inside the namespace |
| Processes | Only its own. `/proc` shows nothing of the server |
| Shared memory and other IPC | Its own, with a size limit. Docker's `--ipc=host` is not used |
| Devices | The minimum, such as `null` and `urandom` |
| Environment and open files | Empty environment. Only the pipes that control the browser are inherited |

If any of these can't be set up, rendering stays off.

### Browser settings

These are the second layer:

- `chromiumSandbox: true`. Playwright's default is `false`.
- Proxy bypass list `<-loopback>`. Without it, Chromium sends `localhost`, `127.0.0.0/8` and `169.254.0.0/16` around the proxy.
- WebRTC limited to proxied traffic, and QUIC off.
- Service workers blocked, because requests they handle escape Playwright's interception.
- Downloads, permissions, dialogs and new windows refused.
- Images, media and fonts not loaded. Extraction needs only their URLs.
- An unprivileged user, an empty environment, and a temporary profile that is deleted afterwards.

## Threats and controls

| Threat | Control |
|---|---|
| The page navigates or redirects to an internal address | Every connection passes the proxy checks. The final URL is checked again before extraction |
| Scripts, frames, images or `fetch()` call internal services | Same. There is no route around the proxy |
| DNS answers change between check and use | The proxy resolves once and connects to that address |
| WebSocket | Uses `CONNECT`, so the same checks and limits apply |
| Local files, or a service that listens on a Unix socket | Not visible in the browser's root |
| The server's own public address | Refused by the proxy, whatever the firewall does |
| WebRTC, QUIC or other UDP | The namespace has no route. Flags also turn them off |
| Service worker keeps running or hides requests | Registration is blocked and the browser is killed after each page |
| Download or popup | Refused, and counted against the time limit |
| Browser exploit | Chromium sandbox, separate user, no secrets in reach, no network except the proxy, and a new process per page |
| Endless scripts, large memory or many processes | A hard deadline, then the process group is killed. A cgroup limits memory, CPU and process count |
| The server is used to attack other sites | One render at a time, with limits on connections, hosts, bytes in both directions and rate. Only GET and HEAD for plain HTTP. HTTPS methods can't be seen, so the connection limits matter most |
| Hostile text or markup in the result | Treated like any fetched page. It is parsed again without scripts, and output is escaped |

What remains: a page can send any request to a public HTTPS site through the server's address, within the limits. A static fetch cannot. This is the main reason to keep the hosted service off.

## Interface

- `render=browser` in the feed URL. Any other value is an error, as today. Omitting it never changes an existing feed.
- The editor gets a choice, and `preview_feed`, `fetch_page`, `evaluate_xpath` and `generate_feed_url` get a `render` field.
- A server without rendering answers 400 and says that it is not available there. Limits answer 422, a busy renderer 503 and a page that never loads 504.
- `/health` does not depend on the browser.

## Packaging

- The default image stays small and has no browser.
- A second image adds Chromium and `RENDER=1`. How it gets its namespaces in Docker is [still open](#containers-are-the-weak-point). Browser updates mean rebuilding this image often, so whether images are published affects how useful it is.
- Playwright is Apache-2.0. Confirm the Chromium notices before distributing an image.

## Limits

These values are only for the prototype. Set the real ones after measuring peak memory, CPU and time in the intended deployment, with its own memory and CPU limits:

| Limit | Prototype value |
|---|---|
| Renders at once | 1 |
| Whole render | 20 seconds |
| Quiet time that ends a render | 1 second without requests, at most 5 seconds after the page has loaded |
| Connections / hosts per render | 60 / 20 |
| Bytes received per render | 10 MiB |
| Bytes sent per render, all tunnels together | 256 KiB |
| Rate per render, each direction | 2 MiB/s received, 64 KiB/s sent |
| HTML passed on | 1 MiB, as for static pages |

The hosted service runs in a 384 MiB cgroup with 64 tasks on a 1 GiB host, and one extraction child may already use 128 MiB there. A browser [does not fit](#cost).

## Prototype checks

Before the implementation is approved, a prototype has to show all of these on Linux with local test servers:

1. A page whose articles are added by a script yields the same items as its static equivalent.
2. A listener on loopback, one on a private address, one on the host's own public address and one posing as a metadata service receive **no** connection from: navigation, redirect, frame, image, script, `fetch()`, form, WebSocket, WebRTC, service worker, and a host name that resolves to them.
3. The same holds with the browser flags removed. This shows that the namespace is the real boundary.
4. From inside the browser's namespaces, a test process can't open a host Unix socket (with a path or abstract), read a server file, see a server process or attach to its shared memory.
5. A name that changes its answer between lookups never reaches the second address.
6. A page that uploads or downloads without end over HTTPS is cut off at the byte limit and never exceeds the rate.
7. An endless loop, a memory hog and a page that opens many windows are stopped, and `/feed` for a static page keeps answering.
8. No browser process or profile remains after success, timeout or crash.
9. If the sandbox, any namespace, the seccomp profile or the proxy is missing, the server starts, serves static feeds and rejects `render=browser`. Each one is tested by removing it.

Record peak memory, CPU time and duration for a small page and a large one, once without limits and once inside the cgroup of the intended deployment. All checks except the measurements become automated tests if the feature is built.

## Prototype results

Run on 2026-12-30 on GitHub's Ubuntu 24.04 x64 runner with Google Chrome 158 and bubblewrap 0.9. The checks that need no browser also passed on arm64.

| Check | Result |
|---|---|
| 1. Same items as the static page | Passed over HTTP and HTTPS |
| 2. Nothing reaches internal addresses | Passed for 15 ways to send a request, plus navigation, redirects and WebRTC. The metadata and private addresses were never dialed |
| 3. The same without the browser's flags | Passed. With the network namespace removed as a control, the same page reached the traps in all 15 ways and over UDP |
| 4. Files, sockets, processes and IPC | Passed with a probe in place of the browser |
| 5. A name that changes its answer | Passed at the proxy |
| 6. Endless HTTPS transfers | Passed. Cut off at 10 MiB received and 256 KiB sent, within the rates |
| 7. Loops, memory and windows | Passed. Static feeds kept answering within about 0.6 seconds |
| 8. Nothing left behind | Passed after success, failure and timeout, and when the server itself was killed |
| 9. Fail closed | Passed for each missing part, for a host that forbids user namespaces, and for Docker's defaults |

### Cost

Three runs each. "Large" is an 800 KiB page with 2,800 items.

| Condition | Page | Time | CPU | Peak memory | Tasks |
|---|---|---|---|---|---|
| No tight limits | small | 1.4 s | 0.8 s | 180 MiB | about 157 |
| No tight limits | large | 1.8 s | 1.0 s | 245 MiB | about 157 |
| 384 MiB, half a CPU | small | 2.9 s | 0.8 s | 180 MiB | about 157 |
| 384 MiB, half a CPU | large | 3.4 s | 1.0 s | 246 MiB | about 157 |
| The same with 64 tasks, as hosted | any | – | – | – | **The browser does not start** |

These are test pages without images, ads or trackers. Real pages need more. The numbers do not include the server and the extraction child, which share the hosted service's 384 MiB.

### What the prototype changed

- **No bridge.** A helper opens the listening socket inside the namespace, passes it to the proxy and exits.
- **A dead server must not start a browser.** bubblewrap also continues when the pipe that holds it back closes. The prototype sends the seccomp filter last, and bubblewrap refuses to run without it.
- **Clean up at the start.** A killed server can't remove its empty cgroups, so the next render does.
- **Pages that never go quiet** are read 5 seconds after they load. Otherwise long polling would always end in a timeout.

### Containers are the weak point

Docker's defaults block the namespaces. On the Ubuntu runner, the boundary worked in a container only with `seccomp=unconfined`, `apparmor=unconfined` **and** `systempaths=unconfined` together. That protects the server from the browser by removing protections around the server. A narrower seccomp profile could replace the first. AppArmor would need its own profile, loaded on the host by an administrator. This contradicts the plan of one image with one profile to pass.

A separate browser container on an internal network might avoid this. It has not been tried.

### Not tested

- Playwright. The prototype speaks the DevTools protocol directly, which is enough for these pages.
- Chrome itself inside a container, and any browser on arm64
- The hosted server, live sites, and pages with ads and trackers
- A real browser exploit. The probe shows what one could reach after leaving Chromium's own sandbox, not that the kernel has no flaws.

## Decisions for the maintainer

The first is made. The others apply only if a feed needs rendering later.

1. Build it at all? It adds a browser to maintain and a larger attack surface. **Decided on 2026-12-30: wait until there is a feed that needs it.** The boundary holds on a Linux host, but Docker is the main way to run XPathFeed and has no good answer yet.
2. Is a separate image acceptable? The recommendation is yes, but settle the container question first.
3. Should the hosted service offer it? The recommendation is no, even after the prototype passes. It fits a separate instance that its owner turns on.

Accepting this document does not approve the implementation. That decision comes when a feed needs it.
