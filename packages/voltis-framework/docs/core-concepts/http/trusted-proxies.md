# Trusted proxies and forwarded headers

Voltis runs **both** as a server clients reach directly **and** behind a reverse proxy or load balancer (nginx, AWS ALB/ELB, Cloudflare, GCP, …). It serves plain HTTP, so an app people reach over HTTPS always runs behind one: [HTTPS and TLS](../../deployment/https-and-tls.md) shows the set-ups. Behind a proxy the socket the server sees belongs to the *proxy*, not the client — so the real client IP, the original scheme (the proxy usually terminates TLS), the public host, and the public mount path all arrive in forwarded headers instead.

This page covers how Voltis turns those headers into trustworthy values — and, just as importantly, when it refuses to. For the **host firewall** that validates the resulting host against an allowlist (Host-injection / open-redirect hardening, and `request.trustedHost()`), see [Trusted hosts](./trusted-hosts.md).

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

Forwarded headers — the `X-Forwarded-*` family, the RFC 7239 `Forwarded` header, nginx's `X-Real-IP`, and `X-Forwarded-Prefix` — are just request headers, and **any client can send them**. If Voltis trusted them blindly, anyone could forge their IP (bypassing rate limits, IP allowlists, audit logs), their scheme, or their host. So the entire feature is built on one rule:

> **No forwarded header is ever read unless the direct socket peer is a proxy you have explicitly configured as trusted.**

- **No trusted proxies configured (the default):** every forwarded header is ignored entirely. `request.clientIp()` is the socket peer, `request.scheme()` is the server's own scheme. A forged `X-Forwarded-For` (or `Forwarded`, or `X-Real-IP`) does nothing.
- **Behind a trusted proxy:** because the request genuinely arrived *from* your proxy (its IP matches your trust list), the headers it set are honoured.

This is **safe by default** — you cannot accidentally inherit a spoofable configuration. You opt in by naming your proxies.

---

## Quick start

`config/http.ts` is a required config file (it ships with every new Voltis app). Trusted-proxy support is **opt-in by value**: the default is direct-connection mode.

```typescript
// config/http.ts
import { env } from 'voltis/config';
import { ByteSize } from 'voltis/utilities';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    // The file's one REQUIRED value — the request-body cap. Unrelated to
    // proxying; see Request size limits.
    maxBodySize: env<number>('HTTP_MAX_BODY_SIZE', ByteSize.mebibytes(16)),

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

That's it — `request.clientIp()`, `request.scheme()`, and `request.host()` are now proxy-aware. The remaining opt-in features (host firewall, RFC 7239, base path, X-Real-IP, chain cap) ship in the template as additional `config/http.ts` keys, all defaulting off — see the [Configuration reference](#configuration-reference).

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

When the peer is trusted and `X-Forwarded-For` is honoured, Voltis walks the chain from the proxy inward, discarding each hop that is itself a trusted proxy; the first address that is **not** a trusted proxy is the real client. IPv6 brackets and `:port` suffixes are normalised away, and an IPv4-mapped IPv6 socket (`::ffff:10.0.0.4`, which dual-stack servers report) correctly matches an IPv4 trust list like `10.0.0.0/8`.

The walk **stops** at any hop that does not name an address — `unknown`, an obfuscated identifier such as `_hidden`, or anything unparseable. Each hop was written by the proxy behind it, so such a hop means that proxy did not identify its own peer, and nothing further along the chain can be attributed to a proxy you trust: the client could have written it. The client then resolves to the proxy that wrote the hop. Reading past it would let a client choose its own IP by sending `X-Forwarded-For: <chosen>` through a proxy that reports its peer as `unknown`.

> **Zone-scoped IPv6 is rejected, not stripped.** A hop like `fe80::1%eth0` carries a `%zone` scope identifier that is only meaningful on the local host — it is never a routable proxy or a real client across a network hop. Voltis treats the hop as unidentified — the walk stops there, as above — rather than stripping the `%zone` and keeping the address (some IP libraries strip-and-keep). The same rule applies at boot: a zone-scoped address in `trustedProxies` fails with `InvalidCidrRangeError`, so write trusted proxies as plain addresses or CIDRs.

### Capping the chain length (DoS hardening)

`maxForwardedForHops` (default `0` = unlimited) bounds how many `X-Forwarded-For` (or RFC 7239 `for`) hops are parsed when resolving the client. When set and a chain is longer, the excess **client-side** (leftmost, least-trustworthy) hops are ignored — the hops closest to the server are retained, so the resolution stays correct for real topologies (a real chain is short).

```typescript
// config/http.ts
maxForwardedForHops: env<number>('TRUSTED_PROXY_MAX_HOPS', 0),  // 0 = unlimited
```

The request is **not** rejected — this purely bounds parsing work against a forged multi-kilobyte chain. Leave it `0` unless you have a specific reason to cap; the cap should comfortably exceed your real proxy hop count.

### nginx `X-Real-IP` fallback

nginx commonly sets `X-Real-IP` (via `proxy_set_header X-Real-IP $remote_addr;`), sometimes *instead* of `X-Forwarded-For`. `X-Real-IP` is non-standard and carries a single IP rather than a chain, so Voltis does not read it by default. Opt in when your edge relies on it:

```typescript
// config/http.ts
useRealIpFallback: env<boolean>('TRUSTED_PROXY_REAL_IP', false),
```

When enabled, `X-Real-IP` is consulted **only** when `X-Forwarded-For` is absent and the `for` header is trusted — `X-Forwarded-For` always wins when both are present. Like every forwarded header, it is gated by the trust check, so it is never read from an untrusted peer.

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

> **No TLS setup required.** `secure()` / `scheme()` work purely from `X-Forwarded-Proto` (the standard "TLS terminated at the load balancer" topology). You do not need Voltis itself to serve TLS: [HTTPS and TLS](../../deployment/https-and-tls.md) shows the set-ups, Cloudflare's included.

> **Hardening the host.** `request.host()` / `url.host` reflect a trusted proxy's `X-Forwarded-Host`. When you configure a `trustedHosts` allowlist, that effective host is **validated by a firewall** (a non-matching host is rejected with `400` before any handler runs), and `request.trustedHost()` gives you a guaranteed-validated host. See [Trusted hosts](./trusted-hosts.md) — important before you build absolute URLs (password-reset links, redirects) from the request host.

### Which value wins when a header carries several

A client can send `X-Forwarded-Proto`, `X-Forwarded-Host` or `X-Forwarded-Port` itself, and a proxy that **adds** its own header line rather than replacing the header passes the client's line along in front of its own. The runtime joins repeated lines into one comma-separated value in wire order, so the framework sees `evil.example, shop.example.com` — the client's value first, the proxy's last.

Voltis therefore honours the **last** value of each of these headers. Proxies append, so the last value is always the one written by the proxy nearest the app — whether it replaced the header, added a line, or appended to the existing value — and a value the client supplied is never read. An empty last value (a trailing comma) counts as absent: the server's own scheme, host or port applies, and Voltis never falls back to an earlier value.

Two consequences for how you configure your edge:

- **Prefer set/replace over add.** nginx's `proxy_set_header` replaces, and so does the `set` form of most proxies' header directives. Where a directive only adds a line, the last-value rule still gives the right answer behind a single proxy.
- **A chain of proxies that each append their own view resolves to the innermost proxy's.** If your edge terminates TLS but an inner balancer appends `X-Forwarded-Proto: http` describing the internal hop, the last value is `http`. That is the safe wrong answer — never attacker-controlled — but the fix is either to have only the edge write these headers, or to switch to [RFC 7239 mode](#rfc-7239-forwarded-mode), whose elements carry the per-hop identity the legacy headers lack.

---

## The public base path (`X-Forwarded-Prefix`)

When your proxy serves the app under a sub-path — e.g. it routes `https://example.com/api/...` to the app, stripping `/api` so the app receives `/...` — set `useForwardedPrefix: true` and Voltis reads the trusted `X-Forwarded-Prefix`, prepending it to generated URLs so links reflect the public mount point:

```typescript
// config/http.ts
useForwardedPrefix: env<boolean>('TRUSTED_PROXY_PREFIX', false),
```

```typescript
// Request reaches the app as GET /orders, with X-Forwarded-Prefix: /api
context.request.url.basePath;  // "/api"
context.request.url.full();    // "https://example.com/api/orders"  — public URL
context.request.path;          // "/orders"  — UNCHANGED
```

The prefix feeds **URL generation only** (`url.full()`, `url.fullWithoutQuery()`, `url.basePath`). It never affects `request.path`, `url.segments()`, `url.is(...)`, or routing — the proxy already stripped it before forwarding, so the path the app routes on is correct as received. A forwarded prefix is **fail-closed sanitised**: a value containing `?`, `#`, `//`, a backslash, or whitespace is ignored (resolves to `''`) so it can never inject a query, fragment, or protocol-relative authority into a generated URL. See [The request URL → The base path](./url.md#the-base-path-x-forwarded-prefix).

---

## RFC 7239 `Forwarded` mode

`X-Forwarded-*` is the older de-facto convention; **RFC 7239** is the official IETF standard that consolidates it into one header:

```
Forwarded: for=192.0.2.60;proto=https;host=shop.example.com
```

In practice almost every proxy and CDN still emits `X-Forwarded-*` by default, so that is what Voltis reads by default — you are not missing anything by relying on it. If your edge emits `Forwarded` instead, opt in:

```typescript
// config/http.ts
useForwardedHeader: env<boolean>('TRUSTED_PROXY_FORWARDED', false),
```

When enabled (and the peer is trusted), Voltis resolves the client IP, scheme, host, and port from `Forwarded` instead of the `X-Forwarded-*` family. The `for` list is peeled exactly like `X-Forwarded-For` (the first element is the client-most), and quoted IPv6 nodes such as `for="[2001:db8::1]:443"` are handled. RFC 7239 has no separate port parameter, so the public-facing port is taken from the `host=` authority — `host=shop.example.com:8443` resolves `request.port()` to `8443`, gated by the same `port` trusted-header as `X-Forwarded-Port`.

Each proxy appends one element describing the request as *it* received it, so the element naming the resolved client was written by the outermost trusted proxy — and that is the element whose `proto` and `host` Voltis honours. Elements before it were written by the client and are never read, even one that names the client's own real address. A value the honoured element omits falls back to the server's own scheme or host, never to an inner proxy's element. This does mean every trusted proxy must emit `for`: an element without one ends the walk at that proxy, exactly as `for=unknown` does (see [How the client IP is resolved](#how-the-client-ip-is-resolved)).

> **Operator contract — strip the legacy headers.** Enabling RFC 7239 mode is a contract with your edge proxy: it MUST send `Forwarded` and **strip** the legacy `X-Forwarded-*` family. A request that arrives — from a trusted peer — carrying **both** is **rejected with `400`** (`ConflictingForwardedHeadersException`) rather than resolved from two potentially-contradictory sources, which is a known spoofing vector. The client is told only `Conflicting forwarded headers.`; the refusal is recorded on the server, at debug level, with what the edge proxy must send. If you enable `useForwardedHeader`, make sure your proxy removes `X-Forwarded-*` whenever it sets `Forwarded`.

---

## Configuration reference

Every trusted-proxy key lives in `config/http.ts` and is read once at boot. All are opt-in by value; the create-voltis template ships every key wired to an env var and defaulting off. (`config/http.ts` also holds the one key that is NOT opt-in — the required `maxBodySize` request-body cap; see [Request size limits](./request-size-limits.md).)

| Config key | Env var | Default | Purpose |
| --- | --- | --- | --- |
| `trustedProxies` | `TRUSTED_PROXIES` | `''` | IPs / CIDRs (or `'*'`) whose forwarded headers are trusted |
| `trustedHeaders` | `TRUSTED_PROXY_HEADERS` | `''` (all four) | which `X-Forwarded-*` headers to honour |
| `trustedHosts` | `TRUSTED_HOSTS` | `''` | host-allowlist firewall — see [Trusted hosts](./trusted-hosts.md) |
| `useForwardedHeader` | `TRUSTED_PROXY_FORWARDED` | `false` | honour RFC 7239 `Forwarded` instead of `X-Forwarded-*` |
| `useForwardedPrefix` | `TRUSTED_PROXY_PREFIX` | `false` | honour `X-Forwarded-Prefix` as the public base path |
| `useRealIpFallback` | `TRUSTED_PROXY_REAL_IP` | `false` | fall back to `X-Real-IP` when `X-Forwarded-For` is absent |
| `maxForwardedForHops` | `TRUSTED_PROXY_MAX_HOPS` | `0` (unlimited) | cap the forwarded-for / `for` chain length |

### `trustedProxies`

The proxies whose forwarded headers you trust. Accepts a comma-separated string (the framework parses it — your config never needs its own split helpers) or an array.

| Value | Meaning |
| --- | --- |
| `''` / `[]` (default) | Trust no proxies — direct-connection mode. |
| `'10.0.0.0/8'` | Trust a single IP or CIDR range (IPv4 or IPv6). |
| `'172.16.0.5,192.168.0.0/16,2001:db8::/32'` | Trust several. |
| `'*'` | **Trust whatever peer connects** — see the warning below. |

A malformed entry (a typo'd CIDR) **fails the boot** with `InvalidCidrRangeError` rather than silently downgrading you to "trust nobody" — a misconfigured trust list is a security problem you want to see immediately.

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

The remaining keys — `trustedHosts`, `useForwardedHeader`, `useForwardedPrefix`, `useRealIpFallback`, `maxForwardedForHops` — are covered in their own sections above (and, for `trustedHosts`, on the [Trusted hosts](./trusted-hosts.md) page).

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
# Optional — only if you set useRealIpFallback and rely on X-Real-IP:
proxy_set_header X-Real-IP         $remote_addr;
```

`proxy_set_header` **replaces** each header, so a client-sent `X-Forwarded-Host` never reaches the app alongside nginx's. A proxy whose directive adds a line instead is still resolved correctly — Voltis honours the proxy's later line, see [Which value wins](#which-value-wins-when-a-header-carries-several) — but prefer the replacing form.

**AWS ALB / ELB (unknowable IPs, network-isolated)** — trust-all, relying on the security group as the real boundary:

```bash
TRUSTED_PROXIES=*
```

**Cloudflare** — trust the process that connects to the app, `cloudflared` or nginx, at `127.0.0.1`. Behind nginx, nginx must pass on the visitor's address from Cloudflare's `CF-Connecting-IP` header, or the app records Cloudflare's address as the visitor's: see [HTTPS and TLS — Behind Cloudflare](../../deployment/https-and-tls.md#behind-cloudflare).

```bash
TRUSTED_PROXIES=127.0.0.1
TRUSTED_PROXY_HEADERS=for,proto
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

- **`X-Forwarded-Proto` values beyond `https`.** Only `https` is read as secure. Some legacy proxies signal TLS with `on` / `ssl` / `1` (often via a *different* header); those are not yet recognised, so `secure()` would be `false` for them — over-conservative, never a security weakening. Every modern proxy (nginx, ALB, Cloudflare, GCP) sends `X-Forwarded-Proto: https`.
- **Native TLS serving.** `secure()` / `scheme()` reflect `X-Forwarded-Proto`. Voltis serving TLS itself is a separate planned feature; when it lands, `secure()` / `scheme()` reflect the bound scheme automatically.
- **The legacy headers carry no per-hop identity.** Behind a chain in which more than one trusted proxy appends its own `X-Forwarded-Proto` / `-Host` / `-Port`, the last value is the innermost proxy's view rather than the edge's — see [Which value wins](#which-value-wins-when-a-header-carries-several). RFC 7239 mode resolves such a chain correctly, because each element names the hop it describes.

---

## Related

- [HTTPS and TLS](../../deployment/https-and-tls.md) — the proxy, load balancer and Cloudflare set-ups that serve the app over HTTPS, with the settings each needs.
- [Trusted hosts](./trusted-hosts.md) — the host-allowlist firewall, `request.trustedHost()` / `tryTrustedHost()`, and Host-injection / open-redirect hardening.
- [The request URL](./url.md) — `request.url`'s host / scheme / port / `full()` / `basePath` surface, all proxy-aware through the mechanism on this page.
- [Request](./request.md) — the rest of the request object: typed query / body / route-parameter accessors and content negotiation.
- [Request size limits](./request-size-limits.md) — `maxBodySize`, the required request-body cap that shares `config/http.ts` with the keys on this page.
- [Security response headers](./security-headers.md) — HSTS is gated on the proxy-aware `request.secure()` this page's trust model produces; its nginx walkthrough shows the exact `TRUSTED_PROXIES` + `X-Forwarded-Proto` pairing.
- [Request logging](../../logging/request-logging.md) — the `RequestLoggingMiddleware` logs `clientIp()`; enable it with `includeIp`.
- [Configuration](../../config/index.md) — `config/*.ts` files, `env.schema.ts`, and the `env()` / `config()` helpers used to wire `config/http.ts`.
- [HTTP server](../../servers/http.md) — `app.hostname` / `app.port` and the Bun runtime your proxy sits in front of.
