# Trusted hosts

The `Host` header (and a proxy's `X-Forwarded-Host`) is **client-controlled**. If your app reads the request host and builds an absolute URL from it — a password-reset link, an email confirmation URL, a redirect — an attacker who controls the host controls where that URL points. This is **Host-header injection**, and it leads to poisoned password-reset links, cache poisoning, and open redirects.

Voltis closes this with a **trusted-hosts allowlist**: configure the hosts your app legitimately serves, and a firewall rejects any request whose effective host is not on the list — **before** the request reaches a handler. It also gives you `request.trustedHost()`, a host accessor that is *guaranteed* to be allowlist-validated.

> This is opt-in and complements [Trusted proxies](./trusted-proxies.md). The allowlist works **with or without a proxy** — the `Host` header is attacker-controllable on a direct connection too.

```typescript
// config/http.ts
import { env } from 'voltis/config';
import { ByteSize } from 'voltis/utilities';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    // Required request-body cap — see Request size limits.
    maxBodySize: env<number>('HTTP_MAX_BODY_SIZE', ByteSize.mebibytes(16)),

    trustedProxies: env<string>('TRUSTED_PROXIES', ''),
    trustedHeaders: env<string>('TRUSTED_PROXY_HEADERS', ''),

    // The host allowlist. Empty (default) => the firewall is OFF.
    trustedHosts: env<string>('TRUSTED_HOSTS', ''),
};
```

```bash
# A comma-separated list of exact hosts and/or leading-label wildcards:
TRUSTED_HOSTS=shop.example.com,*.cdn.example.com
```

---

## The threat, made concrete

Without an allowlist, `request.host()` reflects whatever host the client (or a misconfigured/compromised proxy) asserted. A naive password-reset flow becomes an attack vector:

```typescript
// ⚠️ DANGEROUS when no trustedHosts allowlist is configured.
// An attacker sends `Host: evil.example` and the reset link points at their server.
const resetUrl = `https://${context.request.host()}/reset?token=${token}`;
await Mail.to(user.email).send({ subject: 'Reset your password', text: `Reset it here: ${resetUrl}` });
```

With a `trustedHosts` allowlist configured, the firewall rejects the malicious `Host` with a `400` before this handler ever runs — and `request.trustedHost()` lets you state the requirement explicitly so the code fails loud if the allowlist was never set up.

A link a mail class or a mail view builds with `route()`, `url()` or a signed route helper is built on `app.url`, never on the request's host, so it is not exposed to this: build a reset link that way ([Mail classes](../../mail/mail-classes.md)).

---

## The host firewall

When `trustedHosts` is **non-empty**, Voltis validates the **effective host** of every request before dispatch:

- the host is matched against the allowlist (see [Matching rules](#matching-rules) below);
- a non-matching host is rejected with **`400 Untrusted Host`** (`UntrustedHostException`, body code `untrusted_host`) — the handler never runs. The client is told nothing more: the refused host is recorded on the server, at debug level;
- the check covers **both** a direct `Host` header **and** a trusted proxy's `X-Forwarded-Host`, because it validates the same value `request.host()` returns.

The firewall runs *before* routing, so a bad host on a non-existent path is still a `400` (not a `404`). When `trustedHosts` is **empty** (the default), the firewall does not run and behaviour is unchanged.

```bash
# With TRUSTED_HOSTS=shop.example.com
curl -H 'Host: shop.example.com' https://app/...   # 200 — allowlisted
curl -H 'Host: evil.example'     https://app/...   # 400 { "code": "untrusted_host", ... }
```

### Matching rules

Patterns are **case-insensitive** and there is **no regex** (so an attacker-supplied `Host` can never trigger catastrophic backtracking). Two forms:

| Pattern | Matches | Does NOT match |
| --- | --- | --- |
| `shop.example.com` (exact) | `shop.example.com` only | anything else |
| `*.example.com` (leading-label wildcard) | `api.example.com`, `a.b.example.com` | `example.com` (the **apex**), `evilexample.com` (no dot boundary), `example.com.evil.com` |

The wildcard is anchored on the **dot boundary**: `*.example.com` matches a strict subdomain (one or more labels before `.example.com`) but never the apex and never a host that merely ends in the same letters. List the apex separately if you want it:

```bash
TRUSTED_HOSTS=example.com,*.example.com   # the apex AND every subdomain
```

The host is compared **without a port** — the firewall strips a `:port` from a forwarded host before matching, so `shop.example.com:8443` matches an allowlist entry of `shop.example.com`.

> **Fail-closed:** the matcher denies on anything it does not explicitly allow — an empty/whitespace host, a malformed value, or a `*` written without the `.`. A bare `*` is treated as the literal host `*` and matches nothing, so it arms a **deny-all** firewall (every request → `400`); because that is almost always a mistake — unlike `trustedProxies: '*'`, a bare `*` here is **not** allow-all — Voltis logs a boot warning when it sees one. A typo that empties the allowlist (e.g. `TRUSTED_HOSTS=" , "`) disarms the firewall rather than failing the boot, so keep the value meaningful.

---

## `trustedHost()` — a guaranteed-validated host

`request.host()` returns the effective host whether or not an allowlist is configured. For security-sensitive URL building you want a stronger guarantee: *this host has been validated*. That is `request.trustedHost()`.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class PasswordResetControllerDefinition extends Controller
{
    public async store(context: Context): Promise<HttpResponse>
    {
        // Returns the host ONLY because a trustedHosts allowlist is configured
        // (the firewall already rejected any non-matching host with 400).
        // Throws TrustedHostNotConfiguredError if no allowlist is configured —
        // so a missing allowlist fails loud instead of silently trusting the
        // client's Host header.
        const resetUrl = `https://${context.request.trustedHost()}/reset?token=${token}`;

        return context.response.json({ sent: true });
    }
}

export const PasswordResetController = bindController(PasswordResetControllerDefinition);
```

- **With a `trustedHosts` allowlist configured** → `trustedHost()` returns the host (already firewall-validated).
- **Without an allowlist** → `trustedHost()` throws `TrustedHostNotConfiguredError`, which surfaces as a `500`. This is intentional: code that *needs* a trustworthy host should fail loudly when the app was never configured to provide one, rather than silently building a poisonable URL.

### `tryTrustedHost()` — the `Result` form

When you would rather branch than throw — for example, fall back to a canonical host from config — use the `Result`-returning counterpart:

```typescript
import { config } from "voltis/config";

const result = context.request.tryTrustedHost();

const host = result.ok
    ? result.value                       // allowlist configured → the validated host
    : config<string>("app.canonicalHost", "shop.example.com"); // not configured → a fixed host you control (replace with your own)

const url = `https://${host}/reset?token=${token}`;
```

`tryTrustedHost()` returns `Result.ok(host)` when an allowlist is configured and `Result.error(TrustedHostNotConfiguredError)` when it is not. Both `trustedHost()` and `tryTrustedHost()` gate on whether an allowlist **exists** — the per-request host *membership* is enforced separately by the kernel firewall, which has already rejected any non-matching host before your handler runs.

---

## Customising the rejection

`UntrustedHostException` is a normal framework exception (HTTP `400`, body code `untrusted_host`). It renders through the standard exception pipeline, and you can map it on your `HttpKernel` to audit or reshape the response — e.g. to log the spoofed host:

```typescript
// bootstrap/HttpKernel.ts
import { HttpKernelDefinition, UntrustedHostException } from "voltis/http";

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers = [
        { exceptions: [UntrustedHostException], handler: SuspiciousHostHandler },
    ];
}
```

See [Exception handling](../exception-handling.md) for the handler contract.

---

## Related

- [Trusted proxies and forwarded headers](./trusted-proxies.md) — the trust gate and how `request.host()` becomes proxy-aware via `X-Forwarded-Host`; the `trustedHosts` key lives in the same `config/http.ts`.
- [The request URL](./url.md) — `url.host` / `url.httpHost` and building full URLs; the security caveat that this page resolves.
- [Request](./request.md) — `request.host()` and the rest of the request surface.
- [Request size limits](./request-size-limits.md) — `maxBodySize`, the required request-body cap that shares `config/http.ts` with the host allowlist.
- [Exception handling](../exception-handling.md) — mapping `UntrustedHostException` to a custom handler.
- [Security response headers](./security-headers.md) — the sibling hardening feature in the same `config/http.ts`: the secure-by-default response-header set.
- [Mail classes](../../mail/mail-classes.md) — the link helpers that build a mail's links on `app.url`, whatever host a request named.
