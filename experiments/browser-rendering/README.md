# Browser rendering prototype

An experiment for the [safety design](../../docs/browser-rendering.md). It is not part of XPathFeed: nothing in `src` or the image uses it, and `render` is still rejected.

It opens one page in a new Chromium inside [bubblewrap](https://github.com/containers/bubblewrap), with a checking proxy as the only way out, and returns the HTML.

| File | Role |
|---|---|
| `sandbox.ts`, `listener.mjs` | Namespaces, seccomp filter, cgroup and the proxy's socket |
| `proxy.ts` | Address checks, byte and rate limits |
| `render.ts` | One render over DevTools pipes |
| `boundary.test.ts`, `probe.mjs` | Checks without a browser. A probe plays a compromised one |
| `browser.test.ts` | Checks with a real browser and a hostile page |
| `measure.ts` | Memory, CPU, time and tasks |

## Run it

Linux with Node 24, bubblewrap and `nsenter`, as a normal user:

```sh
npx tsc -p experiments/browser-rendering
node --test build/experiment/experiments/browser-rendering/boundary.test.js
```

`XPF_BROWSER` is the path of a Chromium binary and turns on the browser checks. `XPF_CGROUP` is a cgroup v2 directory that you may manage. Without it, memory, CPU and task limits are not tested. The [workflow](../../.github/workflows/browser-prototype.yml) shows the full setup and runs only when this directory changes.

The results are in the [design document](../../docs/browser-rendering.md#prototype-results).
