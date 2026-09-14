# The request URL

`request.url` is your feature-rich, proxy-aware view of the incoming request's URL. It is the primary URL interface — host, scheme, port, path segments, pattern matching, and full-URL building all live here — and it is a thin wrapper over the native Web `URL`, so the raw object is always one property away.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class DiagnosticsControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        const url = context.request.url;

        return context.response.json({
            scheme:  url.scheme,        // "https"
            host:    url.host,          // "api.example.com"
            path:    url.path,          // "/v1/orders/42"
            full:    url.full(),        // "https://api.example.com/v1/orders/42"
            isOrder: url.is("v1/orders/*"),
        });
    }
}

export const DiagnosticsController = bindController(DiagnosticsControllerDefinition);
```

> **`request.url` is proxy-aware.** When your app runs behind a trusted reverse proxy or load balancer, the scheme, host, and port reflect the **effective public-facing** values (from `X-Forwarded-Proto` / `-Host` / `-Port`), not the internal address the proxy connected to. This only happens for proxies you explicitly trust — see [Trusted proxies and forwarded headers](./trusted-proxies.md). With no trusted proxies configured (the default), the values come straight from the request as received.

---

## Scheme and security

| Member | Returns | Notes |
| --- | --- | --- |
| `url.scheme` | `HttpScheme` | `"http"` or `"https"` — the effective scheme. Typed as the `HttpScheme` union (exported from `voltis/http`), the same type `request.scheme()` returns |
| `url.isSecure()` | `boolean` | `true` when the effective scheme is `https` |

```typescript
// Redirect any plaintext request to its HTTPS equivalent.
if (context.request.url.isSecure() === false)
{
    return context.response.redirect(`https://${context.request.url.httpHost}${context.request.url.path}`);
}
```

> **Security caveat:** `url.host` / `url.httpHost` reflect the client-controlled `Host` (or a trusted proxy's `X-Forwarded-Host`). With **no** host allowlist configured, a spoofed host turns a redirect like the one above into an **open redirect** to an attacker-controlled host. Configure a [`trustedHosts` allowlist](./trusted-hosts.md): the firewall then rejects a non-matching host with `400` before any handler runs, and `request.trustedHost()` returns a host that is *guaranteed* validated. Build security-sensitive absolute URLs (redirects, password-reset links) from `request.trustedHost()`, not the raw host.

For convenience the two most common reads are also mirrored directly on the request: `request.scheme()` and `request.secure()` return the same values as `request.url.scheme` and `request.url.isSecure()`.

---

## Host and port

| Member | Returns | Notes |
| --- | --- | --- |
| `url.host` | `string` | The host **without** a port (e.g. `api.example.com`, or `[2001:db8::1]` for an IPv6 literal) |
| `url.port` | `number` | The effective port (e.g. `443`, `8080`) |
| `url.httpHost` | `string` | Host **with** `:port`, omitting the port when it is the scheme default (80 for http, 443 for https) |
| `url.schemeAndHttpHost` | `string` | The effective origin: `scheme://httpHost` |
| `url.root` | `string` | Alias of `schemeAndHttpHost` — the application root URL |

```typescript
// Request to https://api.example.com/orders        ->  default 443 omitted
context.request.url.host;               // "api.example.com"
context.request.url.port;               // 443
context.request.url.httpHost;           // "api.example.com"
context.request.url.schemeAndHttpHost;  // "https://api.example.com"

// Request to http://localhost:8080/orders          ->  non-default port rendered
context.request.url.httpHost;           // "localhost:8080"
context.request.url.root;               // "http://localhost:8080"
```

IPv6 hosts are kept bracketed so they compose into a URL authority unambiguously — `[2001:db8::1]:8443`, never `2001:db8::1:8443`. `request.host()` and `request.port()` delegate to `url.host` / `url.port`, so they return the identical value and the identical type: `string` and `number` respectively, never `null`. Like the URL view, they fall back to the parsed authority when no proxy-forwarded host/port is present.

---

## Full URLs

| Method | Returns | Includes |
| --- | --- | --- |
| `url.full()` | `string` | Origin + path + query string (no fragment) |
| `url.fullWithoutQuery()` | `string` | Origin + path only |
| `url.fullWithQuery(params)` | `string` | `full()` with `params` merged **over** the existing query |
| `url.toString()` | `string` | Alias of `full()` — so `` `${request.url}` `` works |

```typescript
// Request to https://example.com/search?q=boots&page=2

context.request.url.full();                       // "https://example.com/search?q=boots&page=2"
context.request.url.fullWithoutQuery();           // "https://example.com/search"

// Merge / override query parameters (the request's own query is never mutated):
context.request.url.fullWithQuery({ page: "3" }); // "https://example.com/search?q=boots&page=3"  (override)
context.request.url.fullWithQuery({ sort: "new" }); // "...?q=boots&page=2&sort=new"               (append)
context.request.url.fullWithQuery({ tag: ["a", "b"] }); // "...&tag=a&tag=b"                        (array)
```

> **`href` vs `full()`.** `url.href` returns the **native** href as parsed from the socket — behind a proxy that's the internal origin. `url.full()` (and `toString()`) returns the **effective public-facing** URL. Use `full()` for anything user-facing (links, redirects, logs); reach for `href` / `native` only when you specifically want the locally-parsed address.

---

## The base path (`X-Forwarded-Prefix`)

When the app is mounted under a sub-path by a trusted proxy — served at `https://example.com/api/...` where the proxy strips `/api` and forwards `/...` — Voltis can prepend that public prefix to generated URLs so links reflect the mount point. This is opt-in via `useForwardedPrefix`; see [Trusted proxies → The public base path](./trusted-proxies.md#the-public-base-path-x-forwarded-prefix).

| Member | Returns | Notes |
| --- | --- | --- |
| `url.basePath` | `string` | The external base path from a trusted `X-Forwarded-Prefix` (e.g. `/api`), or `''` when none |

```typescript
// App receives GET /orders; the trusted proxy sent X-Forwarded-Prefix: /api
context.request.url.basePath;            // "/api"
context.request.url.full();              // "https://example.com/api/orders"
context.request.url.fullWithoutQuery();  // "https://example.com/api/orders"

context.request.path;                    // "/orders"   — UNCHANGED
context.request.url.segments();          // ["orders"]  — UNCHANGED
context.request.url.is("orders");        // true        — routing-side, prefix-free
```

The base path is **URL-generation only**: `full()`, `fullWithoutQuery()`, and `fullWithQuery()` prepend it, but it never touches `path`, `segments()`, `is(...)`, `pathname`, or routing — the proxy already stripped the prefix before forwarding, so the app routes on the correct path as received. `request.basePath()` is a convenience mirror of `url.basePath`. The value is `''` whenever prefix support is off or no trusted `X-Forwarded-Prefix` is present, so `full()` is unaffected in the common case.

---

## Path and segments

| Member | Returns | Notes |
| --- | --- | --- |
| `url.path` | `string` | The raw pathname, percent-encoded as received (e.g. `/users/%C3%A9`) |
| `url.decodedPath` | `string` | The pathname with percent-encoding decoded for display; falls back to the raw path on a malformed escape (never throws) |
| `url.segments()` | `readonly string[]` | The path split into segments, frozen and cached |
| `url.segment(index, fallback?)` | `string \| undefined` | The **0-indexed** segment, or `fallback` (default `undefined`) when out of range |

### Positional fidelity

`segments()` keeps empty segments so positions stay stable — it strips only the single leading-slash artefact and preserves everything else. This is deliberately different from frameworks that silently collapse empties: a malformed `/posts//edit` must never impersonate a valid `/posts/edit`.

| Pathname | `segments()` |
| --- | --- |
| `/` | `[]` |
| `/foo` | `["foo"]` |
| `/foo/bar` | `["foo", "bar"]` |
| `/foo//bar` | `["foo", "", "bar"]` |
| `/foo/bar/` | `["foo", "bar", ""]` |

```typescript
// Route: GET /teams/:teamId/members/:memberId  ->  /teams/7/members/12
context.request.url.segment(0);   // "teams"
context.request.url.segment(1);   // "7"
context.request.url.segment(99);  // undefined
context.request.url.segment(99, "?"); // "?"
```

`segment()` is 0-indexed (`segment(0)` is the first segment). Negative indices are treated as out of range, not from-the-end.

---

## Pattern matching with `is()`

`url.is(...patterns)` answers "does this request path match any of these patterns?" using **segment-bounded** wildcards:

- `*` matches exactly **one** path segment — it never spans a `/`.
- `**` is a **greedy tail** matching the rest of the path (zero or more remaining segments); it must be the final segment.

```typescript
// Request path: /admin/users/5
context.request.url.is("admin/*");        // false  — '*' is one segment; this path is deeper
context.request.url.is("admin/**");       // true   — '**' matches admin and everything under it
context.request.url.is("admin/users/*");  // true   — exactly one segment after admin/users
context.request.url.is("dashboard", "admin/**"); // true — matches if ANY pattern matches
```

This is intentionally stricter than glob-style `*`: matching `admin/*` against `/admin/users/5` would be a substring-style surprise, so `*` is segment-bounded and `**` is the explicit "and everything under it" operator. Matching is **full-path anchored** (no substring matches) and **case-sensitive**, consistent with URL path semantics and how the router matches routes.

A **trailing slash is insignificant**, so `is(...)` stays consistent with the router (which routes `/foo/` to the `/foo` route):

```typescript
context.request.url.is("foo");      // true for BOTH /foo and /foo/
context.request.url.is("admin/**"); // true for /admin, /admin/, /admin/users, …
```

Because `/foo/` is treated as equivalent to `/foo`, a single-segment wildcard has nothing to bind to after it: `is("foo/*")` does **not** match `/foo/` — use `is("foo/**")` to match `/foo` itself. (Internal `//` empty segments are *not* collapsed — only a trailing slash is ignored — so `is("foo/*/bar")` still matches `/foo//bar`.)

| Pattern | Matches | Does NOT match |
| --- | --- | --- |
| `users` | `/users`, `/users/` | `/users/5`, `/v1/users` |
| `admin/*` | `/admin/users` | `/admin`, `/admin/`, `/admin/users/5` |
| `admin/**` | `/admin`, `/admin/`, `/admin/users`, `/admin/x/y` | `/dashboard` |
| `*/edit` | `/posts/edit` | `/edit`, `/a/b/edit` |

> **Tip:** to express "the path starts with `/admin`", use `is("admin/**")` rather than a substring check — it matches `/admin` and anything beneath it without also matching `/administrator`.

---

## The native escape hatch

`request.url` is a wrapper, never a wall. The underlying Web `URL` and its members are always reachable:

| Member | Returns | Notes |
| --- | --- | --- |
| `url.native` | `URL` | The underlying native `URL` — the full escape hatch (`origin`, `protocol`, `username`, …) |
| `url.searchParams` | `URLSearchParams` | The native query params (the same instance `request.query` wraps) |
| `url.pathname` | `string` | Native pathname |
| `url.hash` | `string` | Native fragment |
| `url.href` | `string` | Native (locally-parsed) absolute href — see the `href` vs `full()` note above |

```typescript
// Raw repeated-key query access via the native params:
const tags = context.request.url.searchParams.getAll("tag");   // ["a", "b", "c"]

// Anything not surfaced on the wrapper:
const origin = context.request.url.native.origin;
```

`request.url` is memoised — `request.url === request.url` returns the same `RequestUrl` instance, and `segments()` returns the same frozen array on repeat calls, so caching a reference is safe.

---

## Related

- [Trusted proxies and forwarded headers](./trusted-proxies.md) — how `scheme` / `host` / `port` / `basePath` become proxy-aware, plus `request.clientIp()` for the originating client IP behind a load balancer.
- [Trusted hosts](./trusted-hosts.md) — the host-allowlist firewall behind the security caveat above, and `request.trustedHost()` for a guaranteed-validated host.
- [Request](./request.md) — the typed query / body / route-parameter accessors, and `request.query` (the convenience layer over `url.searchParams`).
- [Response](./response.md) — `response.redirect(...)` and the response builder used alongside the URL helpers above.
- [Pagination — Links and URLs](../../pagination/links-and-urls.md) — every pagination link starts from `request.url.fullWithQuery()`: the proxy-aware origin and base path, with the page parameters written over the request's own query.
- [Routing](../routing.md) — the `:param` / `*` / `**` route patterns that `is()` mirrors, and how route parameters are matched before they reach `request.params`.
