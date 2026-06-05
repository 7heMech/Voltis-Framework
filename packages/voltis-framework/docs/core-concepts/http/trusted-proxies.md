# Trusted proxies and forwarded headers

Voltis runs correctly **both** as a direct-to-internet server **and** behind a reverse proxy or load balancer (nginx, AWS ALB/ELB, Cloudflare, GCP, …). When you run behind a proxy, the socket the server sees belongs to the *proxy*, not the client — so the real client IP, the original scheme (the proxy usually terminates TLS), and the public host all arrive in `X-Forwarded-*` headers instead.

This page covers how Voltis turns those headers into trustworthy values — and, just as importantly, when it refuses to.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class WhoamiControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            clientIp: context.request.clientIp(),   // the real client, even behind a proxy
            scheme:   context.request.scheme(),      // "https" when TLS was terminated upstream
            secure:   context.request.secure(),
            host:     context.request.host(),        // the public host
        });
    }
}

export const WhoamiController = bindController(WhoamiControllerDefinition);
```

---

## The trust gate (read this first)

`X-Forwarded-*` headers are just request headers — **any client can send them**. If Voltis trusted them blindly, anyone could forge their IP (bypassing rate limits, IP allowlists, audit logs) or their scheme/host. So the entire feature is built on one rule:

> **No `X-Forwarded-*` header is ever read unless the direct socket peer is a proxy you have explicitly configured as trusted.**

- **No trusted proxies configured (the default):** forwarded headers are ignored entirely. `request.clientIp()` is the socket peer, `request.scheme()` is the server's own scheme. A forged `X-Forwarded-For` does nothing.
- **Behind a trusted proxy:** because the request genuinely arrived *from* your proxy (its IP matches your trust list), the headers it set are honoured.

This is **safe by default** — you cannot accidentally inherit a spoofable configuration. You opt in by naming your proxies.

---

## Quick start

`config/http.ts` is a required config file (it ships with every new Voltis app). Trusted-proxy support is **opt-in by value**: the default is direct-connection mode.

```typescript
// config/http.ts
import { env } from 'voltis/config';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    // '' (default) => trust no proxies. A comma-separated list of IPs / CIDR
    // ranges trusts those proxies.
    trustedProxies: env<string>('TRUSTED_PROXIES', ''),

    // '' => honour all four X-Forwarded-* headers once a proxy is trusted.
    trustedHeaders: env<string>('TRUSTED_PROXY_HEADERS', ''),
};
```

```typescript
// env.schema.ts
TRUSTED_PROXIES:       { type: 'string', default: '' },
TRUSTED_PROXY_HEADERS: { type: 'string', default: '' },
```

Then set the env var to your proxy's address(es):

```bash
# A single proxy, a private subnet, or a mix of IPv4 / IPv6 CIDRs:
TRUSTED_PROXIES=10.0.0.0/8
TRUSTED_PROXIES=172.16.0.5,192.168.0.0/16,2001:db8::/32
```

That's it — `request.clientIp()`, `request.scheme()`, and `request.host()` are now proxy-aware.

---

## The client IP

Three accessors, with deliberately distinct meanings:

| Accessor | Returns | Meaning |
| --- | --- | --- |
| `request.clientIp()` | `string \| null` | The **resolved originating client** — proxy-aware. This is the one you almost always want. |
| `request.clientIps()` | `readonly string[]` | The full client-asserted chain, **client-first**. Index 0 is `clientIp()`; later entries are further-left, less-trustworthy hops. |
| `request.rawIp` | `string \| null` | The **raw socket peer** as seen by the server. Not proxy-aware — behind a proxy this is the proxy's IP. |

```typescript
// Direct connection (or no trusted proxies): clientIp === rawIp.
// Behind a trusted proxy with `X-Forwarded-For: 203.0.113.9, 10.0.0.4`:
context.request.clientIp();   // "203.0.113.9"  — the real client
context.request.clientIps();  // ["203.0.113.9"]  (trusted hops peeled off)
context.request.rawIp;        // "10.0.0.4"     — the proxy's socket address
```

Use `clientIp()` for rate-limit keys, audit logs, geo-fencing, and anything client-identifying. Reach for `rawIp` only when you specifically want the immediate peer (e.g. diagnosing the proxy hop itself).

### How the client IP is resolved

When the peer is trusted and `X-Forwarded-For` is honoured, Voltis walks the chain from the proxy inward, discarding each hop that is itself a trusted proxy; the first address that is **not** a trusted proxy is the real client. Malformed hops, IPv6 brackets, and `:port` suffixes are normalised away. An IPv4-mapped IPv6 socket (`::ffff:10.0.0.4`, which dual-stack servers report) correctly matches an IPv4 trust list like `10.0.0.0/8`.

---

## Proxy-aware scheme, host, and port

The same trust gate makes the URL helpers reflect the **public-facing** request rather than the internal hop. These read `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-Port` respectively (when trusted):

```typescript
// Client → https://shop.example.com  →  [LB terminates TLS]  →  http://10.0.0.20:3000 → app
context.request.secure();        // true        (X-Forwarded-Proto: https)
context.request.scheme();        // "https"
context.request.url.host;        // "shop.example.com"   (X-Forwarded-Host)
context.request.url.full();      // "https://shop.example.com/..."  — the real public URL
```

Without this, `request.url.full()` would report the internal `http://10.0.0.20:3000/...`. See [The request URL](./url.md) for the full host/scheme/port/URL surface — every accessor there is proxy-aware through this same mechanism.

> **No TLS setup required.** `secure()` / `scheme()` work purely from `X-Forwarded-Proto` (the standard "TLS terminated at the load balancer" topology). You do not need Voltis itself to serve TLS.

---

## Configuration reference

### `trustedProxies`

The proxies whose forwarded headers you trust. Accepts a comma-separated string (the framework parses it — your config never needs its own split helpers) or an array.

| Value | Meaning |
| --- | --- |
| `''` / `[]` (default) | Trust no proxies — direct-connection mode. |
| `'10.0.0.0/8'` | Trust a single IP or CIDR range (IPv4 or IPv6). |
| `'172.16.0.5,192.168.0.0/16,2001:db8::/32'` | Trust several. |
| `'*'` | **Trust whatever peer connects** — see the warning below. |

A malformed entry (a typo'd CIDR) **fails the boot** with `HttpConfigMissingError`/`InvalidCidrRangeError` rather than silently downgrading you to "trust nobody" — a misconfigured trust list is a security problem you want to see immediately.

### `trustedHeaders`

Which `X-Forwarded-*` headers to honour once a proxy is trusted. Defaults to all four. Restrict it for chained or partial-edge topologies where a downstream hop must not be allowed to inject a host or port you don't expect.

| Forwarded header | Drives | `trustedHeaders` name |
| --- | --- | --- |
| `X-Forwarded-For` | `clientIp()` / `clientIps()` | `for` |
| `X-Forwarded-Proto` | `scheme()` / `secure()` | `proto` |
| `X-Forwarded-Host` | `host()` / `url.host` | `host` |
| `X-Forwarded-Port` | `port()` / `url.port` | `port` |

```bash
TRUSTED_PROXY_HEADERS=          # empty => all four (the common single-LB case)
TRUSTED_PROXY_HEADERS=for,proto # honour client IP + scheme only; ignore forwarded host/port
```

Only the four names above (case-insensitive) are valid. An empty value means "all four"; any **unrecognised** name (a typo such as `for,prto`) **fails the boot** with `InvalidTrustedHeaderError`, exactly like a malformed CIDR. This is deliberate: a silently-dropped header name would let a trusted proxy open the gate while the header you meant to honour is quietly ignored — the kind of misconfiguration you want surfaced immediately, not discovered in production.

### Trust-all (`'*'`) — handle with care

`trustedProxies: '*'` trusts whatever peer connects, which is necessary for cloud load balancers whose IPs rotate and can't be enumerated (e.g. AWS ALB).

> **`'*'` is only safe when the app is network-isolated** so that nothing but your load balancer can open a socket to it — for example, the app in a private subnet with a security group that only admits the ALB. If the app's port is reachable directly, `'*'` lets any client spoof their IP, scheme, and host. Voltis logs a warning at boot whenever `'*'` is active.

---

## Deployment recipes

**nginx / a fixed proxy IP** — trust the proxy's address (or the subnet it lives on):

```bash
TRUSTED_PROXIES=10.0.0.0/8
```

Ensure nginx forwards the headers:

```nginx
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host  $host;
```

**AWS ALB / ELB (unknowable IPs, network-isolated)** — trust-all, relying on the security group as the real boundary:

```bash
TRUSTED_PROXIES=*
```

**Direct to the internet (no proxy)** — leave it empty. `clientIp()` is the socket peer; forged headers are ignored.

```bash
TRUSTED_PROXIES=
```

---

## Advanced: trust checks in your own code

The resolver is registered in the container, so a service, rate-limiter, or middleware can inject it to ask trust questions directly:

```typescript
import { ForwardedHeaderResolver } from "voltis/http";

export class AuditService
{
    public constructor(private readonly forwardedHeaders: ForwardedHeaderResolver) {}

    public describe(rawPeerIp: string): string
    {
        // True only for IPs inside your configured trusted-proxy ranges.
        return this.forwardedHeaders.isTrustedProxy(rawPeerIp) ? "internal proxy" : "external";
    }
}
```

`isTrustedProxy(ip)` parses the string and returns `false` for a malformed or untrusted address.

---

## Known limitations (by design, for now)

These are deliberately deferred; the configuration leaves room for them:

- **Trusted-hosts allowlist.** `request.host()` reflects a trusted proxy's `X-Forwarded-Host` but is **not yet validated against an allowlist**. Until that lands, avoid building security-sensitive absolute URLs (password-reset links, etc.) from `request.host()` if a compromised or misconfigured proxy could inject a poisoned host.
- **RFC 7239 `Forwarded` header.** Only the `X-Forwarded-*` family is read today. A `trustForwardedHeader` config seam is reserved.
- **`X-Forwarded-Prefix` / base-path** and **`X-Real-IP`** are not consumed.

---

## Related

- [The request URL](./url.md) — `request.url`'s host / scheme / port / `full()` surface, all proxy-aware through the mechanism on this page.
- [Request](./request.md) — the rest of the request object: typed query / body / route-parameter accessors and content negotiation.
- [Request logging](../../logging/request-logging.md) — the `RequestLoggingMiddleware` logs `clientIp()`; enable it with `includeIp`.
- [Configuration](../../config/index.md) — `config/*.ts` files, `env.schema.ts`, and the `env()` / `config()` helpers used to wire `config/http.ts`.
- [HTTP server](../../servers/http.md) — `app.hostname` / `app.port` and the Bun runtime your proxy sits in front of.
