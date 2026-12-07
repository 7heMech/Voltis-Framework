# Security response headers

Every Voltis response ships with a set of hardening headers, stamped automatically at response finalisation. They close a family of browser-side attacks — MIME sniffing, clickjacking, referrer leakage — that are cheap to prevent at the framework layer and expensive to retrofit once an app is live. An app with **zero configuration** gets the four browser-behaviour defaults on every response; HSTS, CSP, and Permissions-Policy are **opt-in**, because each one asserts something about *your* deployment or application that the framework cannot know.

The feature is **secure by default and adjustable at three levels**:

- **Globally** — the optional `securityHeaders` block in `config/http.ts`: change a value, or set any key to `false` (or `null`) to switch that header off.
- **Per route** — `.withoutSecurityHeaders()` on any route opts its responses out entirely.
- **Per response** — the stamp is **set-if-absent**, so a header your handler (or middleware) writes always wins over the framework default.

## The default set

| Header | Default | What it prevents |
| --- | --- | --- |
| `X-Content-Type-Options` | `nosniff` | Browsers guessing ("sniffing") a response into a different content type — the root of sniffing-based XSS |
| `X-Frame-Options` | `SAMEORIGIN` | Cross-site framing of your pages — the classic clickjacking vector |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Full URLs (paths, query strings) leaking to other origins via the `Referer` header |
| `X-XSS-Protection` | `0` | The legacy browser XSS auditor — modern guidance is to keep it explicitly disabled, because its filtering modes introduced vulnerabilities of their own |
| `Strict-Transport-Security` | **off** — opt-in | Protocol-downgrade and SSL-stripping attacks, once enabled. Off by default because HSTS pins browsers to HTTPS for a chosen duration — a deployment promise the framework never makes for an app that has not said it serves HTTPS. [Enable it below.](#strict-transport-security-hsts) |
| `Content-Security-Policy` | **off** — opt-in | Off by default because a CSP is app-specific — a framework-imposed policy would break real apps. [Switch it on below.](#content-security-policy) |
| `Permissions-Policy` | **off** — opt-in | Off by default for the same reason. [Switch it on below.](#permissions-policy) |

## Quick start

Doing nothing is a valid start: the defaults above stamp on every response. To adjust them, add the optional `securityHeaders` block to `config/http.ts`. The create-voltis template ships it with every default spelled out, and with [a starter content security policy](#the-starter-policy) turned on. The framework's own defaults look like this:

```typescript
// config/http.ts
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    maxBodySize: 16777216,

    // OPTIONAL — omit this whole block and secure defaults apply.
    securityHeaders: {
        contentTypeOptions: 'nosniff',
        frameOptions: 'SAMEORIGIN',                     // or 'DENY'
        referrerPolicy: 'strict-origin-when-cross-origin',
        xssProtection: '0',
        hsts: false,                                     // opt-in — see the HSTS section
        contentSecurityPolicy: false,                    // off until you write a policy
        permissionsPolicy: false,                        // off until you write a policy
    },
};
```

Every key accepts `false` or `null` to disable exactly that header — and disabling is always per-key: there is no block-level off-switch, and `securityHeaders: false` fails the boot rather than silently meaning anything (see [Boot validation](#boot-validation)). To silence the whole set, set each of the four on-by-default keys to `false`, or opt routes out with `.withoutSecurityHeaders()`. The value sets are also exported as references for refactor-safe wiring:

```typescript
import { XFrameOption, ReferrerPolicy } from 'voltis/http';

// Inside the securityHeaders block — identical to the string literals:
// frameOptions: XFrameOption.Deny,
// referrerPolicy: ReferrerPolicy.NoReferrer,
```

Routes that must emit none of the framework's headers — a response whose complete header surface a downstream system owns, say — opt out on the route builder:

```typescript
router.get('/exports/raw', ExportController.stream).withoutSecurityHeaders();
```

The opt-out is **per-route only**. Calling `.withoutSecurityHeaders()` on a route *group* fails route registration with `GroupSecurityHeadersOptOutError`: a group snapshots its state into each route at the moment the route is declared, so a group-level opt-out would cover only the routes below the call — statement order silently deciding a security surface. The framework refuses that trap outright; opt each route out on its own builder.

TODO: a group-level opt-out is planned as a `RouteGroupOptions` key (applied at group creation, before any route registers, so no ordering trap exists), alongside per-route security-header overrides.

The full opt-out is deliberately blunt — reach for it only when you truly want *no* framework-authored headers. A framing problem is narrower: only `X-Frame-Options` blocks embedding, so override that one header per response (below) or grant specific origins with CSP [`frame-ancestors`](#content-security-policy), and keep `nosniff` and the rest.

And a handler that needs a *different* value simply sets it — the stamp never overwrites a header that already exists:

```typescript
public async show(context: Context): Promise<HttpResponse>
{
    return context.response
        .setHeader('X-Frame-Options', 'DENY')   // wins over the SAMEORIGIN default
        .json({ id: 1 });
}
```

That is the whole API.

---

## What gets stamped, and when

The stamp happens in the kernel's single response-finalisation step — the same place the [`Date` header is auto-stamped](./headers.md#the-date-response-header-is-auto-stamped) — so **every** response carries the policy:

- Successful handler responses, including `HEAD`, [streamed bodies](./streaming.md), and [server-sent events](./server-sent-events.md).
- Error renderings — the negotiated JSON envelope and the built-in HTML error page alike.
- `404` / `405` responses for unmatched routes, trailing-slash canonical redirects, CORS preflight answers, and the [automatic `OPTIONS` courtesy](../routing.md#automatic-options-responses).
- The server's own transport-level responses that never reach the kernel (the shutdown-drain `503` and the last-resort `500`).

Three behaviours to internalise:

1. **Set-if-absent is the override mechanism.** The framework checks each header with `has()` before writing it. A value set anywhere in your code — handler, middleware, controller base class — is never clobbered. That holds on error paths too: when a request unwinds with an exception (or the cookie flush fails at finalisation), any security header your code had already written is preserved across the internal response reset and restored onto the error render — a handler that tightened a header never downgrades on its own error page. An error render's own writes still win over the preserved values.
2. **A route's opt-out covers its error responses too.** When a `.withoutSecurityHeaders()` route throws, the error rendering for that request also skips the stamp — the opt-out is a property of the route, not of the happy path. A security header the handler itself wrote before throwing is still restored, though: preservation carries *your* writes, and the opt-out suppresses only the framework's own stamp.
3. **Unmatched requests always get the defaults.** A `404` has no route to opt out through, so it is always hardened — no matched route never means no protection.

---

## Each header in detail

### `X-Content-Type-Options: nosniff`

The only defined value is `nosniff`: browsers must trust your declared `Content-Type` and never reinterpret the bytes as something else. Voltis already sends an explicit `Content-Type` with charset on every text response; `nosniff` removes the entire class of sniffing-based content-type confusion on top. Config: `contentTypeOptions: 'nosniff' | false | null`.

### `X-Frame-Options`

Controls who may embed your pages in a frame. `SAMEORIGIN` (the default) allows your own origin only; `DENY` blocks all framing. The obsolete `ALLOW-FROM` directive is deliberately unsupported — modern browsers ignore it, and origin-scoped framing grants belong to CSP's `frame-ancestors` directive via [`contentSecurityPolicy`](#content-security-policy). Config: `frameOptions: 'SAMEORIGIN' | 'DENY' | false | null`, or an `XFrameOption` reference.

### `Referrer-Policy`

Controls how much of the current URL the browser reveals in the `Referer` request header. The default `strict-origin-when-cross-origin` (also the modern browser default) sends full URLs same-origin, origin-only cross-origin, and nothing on HTTPS→HTTP downgrades — useful referrers without leaking paths or query strings to third parties. All eight spec tokens are accepted, as literals or `ReferrerPolicy` references. Config: `referrerPolicy: '<token>' | false | null`.

`no-referrer`, `origin` and `strict-origin` leave the path out even between your own pages, which [`context.redirect.back()`](../redirects.md#when-the-browser-does-not-say-which-page) needs: under those three it always goes to its fallback, and logs a warning the first time it does.

### `X-XSS-Protection: 0`

Old browsers shipped a built-in "XSS auditor" this header controlled. The auditor itself became an attack vector (its selective blocking enabled cross-site leaks), modern browsers removed it, and current guidance — which Voltis follows — is to send `0` so it stays disabled in older browsers too. The framework only ever emits `0`: config that would *enable* the auditor is rejected at boot. Config: `xssProtection: '0' | false | null`.

### `Strict-Transport-Security` (HSTS)

Tells a browser that reached your site over HTTPS to connect **only** via HTTPS for the next `max-age` seconds, defeating SSL-stripping and downgrade attacks.

**HSTS is opt-in — off until you enable it.** Unlike the four defaults above, which only adjust browser behaviour, HSTS makes a durable promise about *your deployment*: "this host is HTTPS-only for the next `max-age` seconds". The framework never makes that promise on your behalf — an app that has not said it serves HTTPS must not pin its visitors' browsers to HTTPS. Enable it once HTTPS is genuinely in place:

```typescript
// Inside the securityHeaders block — {} takes the standard policy shown:
hsts: {
    maxAgeSeconds: 31536000,     // one year
    includeSubDomains: true,
    preload: false,
},
```

Three behaviours are load-bearing once enabled:

- **Emitted only on secure requests** (`request.secure()`). Browsers ignore HSTS over plain HTTP, so emitting it there would only mislead. Behind a TLS-terminating proxy this makes `trustedProxies` configuration essential — see [the deployment walkthrough below](#hsts-behind-a-tls-terminating-reverse-proxy-nginx).
- **`includeSubDomains` reaches every `*.your-domain`** — including sibling services you may not own or control. Served from an apex domain, a year-long `includeSubDomains` policy takes a legacy HTTP subdomain dark for every visitor who has hit this app, and the only rollback is serving `max-age=0` over HTTPS and waiting for each browser to revisit. It defaults to `true` within an enabled policy (a policy that skips subdomains leaves them strippable), so set it to `false` deliberately when your subdomains are not uniformly HTTPS.
- **`maxAgeSeconds: 0` is valid** and tells browsers to forget a previously-set policy — the sanctioned way to back out of HSTS.

`preload: true` appends the `preload` token for [browser preload-list](https://hstspreload.org) submission. Opt in deliberately: preloading is effectively irreversible (removal from shipped browser lists takes months), and the list requires `includeSubDomains` with a `max-age` of at least one year — the boot warns when a `preload` config does not meet those preconditions. Config: `hsts: { maxAgeSeconds?, includeSubDomains?, preload? } | false | null`.

### `Content-Security-Policy`

Off by default — a CSP allowlists where scripts, styles, and other resources may load from, and that is inherently application-specific. When configured, the policy string is emitted as written, with two exceptions, both described below: the `{csp-nonce}` placeholder, and, in development only, the address of a running Vite development server.

#### The starter policy

A new app from create-voltis starts with this policy turned on, and its `config/http.ts` explains it line by line:

```typescript
contentSecurityPolicy: {
    policy: "default-src 'self'; "
        + "script-src 'self' 'nonce-{csp-nonce}'; "
        + "style-src 'self' 'nonce-{csp-nonce}' https://rsms.me; "
        + "font-src 'self' https://rsms.me; "
        + "img-src 'self' data:; "
        + "object-src 'none'; "
        + "base-uri 'self'; "
        + "form-action 'self'",
},
```

Everything loads from the app's own address, and a `<script>` or `<style>` runs only when its tag carries the response's nonce, which the tags your views and `assets()` write always do. `https://rsms.me` is there for the welcome page's typeface: take it out of `style-src` and `font-src` when you replace that page, and add any other site your pages load from to the directive for what they load.

```typescript
// A starter policy for a JSON API or server-rendered app with no inline scripts:
contentSecurityPolicy: {
    policy: "default-src 'self'; frame-ancestors 'none'",
    reportOnly: true,
},
```

`reportOnly: true` emits the policy as `Content-Security-Policy-Report-Only` — violations are reported (if the policy names a reporting endpoint) but never blocked, the standard way to trial a policy against real traffic before enforcing it. Start report-only, watch for violations, then flip to `reportOnly: false`. Note that report-only without a `report-to` / `report-uri` directive in the policy has no observable effect in most browsers — pair it with one, or with browser-devtools testing.

Because `config/http.ts` is a config file, the policy can ride environment variables like any other value — trial a policy report-only in staging and enforce it in production without a code change. Declare the variables in `env.schema.ts` and read them with `env()`:

```typescript
// env.schema.ts
HTTP_CSP_POLICY:      { type: 'string', optional: true },
HTTP_CSP_REPORT_ONLY: { type: 'boolean', default: true },
```

```typescript
// config/http.ts — inside the securityHeaders block:
contentSecurityPolicy: {
    policy: env<string>('HTTP_CSP_POLICY', "default-src 'self'; frame-ancestors 'none'"),
    reportOnly: env<boolean>('HTTP_CSP_REPORT_ONLY', true),
},
```

The same pattern fits any key in the block — the boot validation runs on whatever value the environment resolved, so a malformed deployed policy still fails loud instead of reaching the wire.

**A nonce for your own scripts and styles.** Write a nonce source as `'nonce-{csp-nonce}'`, quotes included, and each response carries a fresh random nonce in its place:

```typescript
contentSecurityPolicy: {
    policy: "default-src 'self'; script-src 'self' 'nonce-{csp-nonce}'; style-src 'self' 'nonce-{csp-nonce}'",
},
```

The same nonce is written on every `<script>`, `<style>` and stylesheet or module-preload `<link>` tag a [view](../../views/index.md)'s own templates emit, so those run and a tag an attacker managed to inject does not. The placeholder anywhere but inside a nonce source fails the boot.

- **What carries it:** a `<script>`, a `<style>`, and a `<link>` whose `rel` is `stylesheet` or `modulepreload`, written in a view's template or pushed to a [stack](../../views/layouts-and-components.md#stacks); the tags [`assets()`](../../frontend/assets-and-vite.md) writes; and the styles and lazily loaded stylesheets Vite's own code adds in the browser, which read it from the `csp-nonce` meta tag `assets()` writes. A tag that already has a `nonce` attribute is left as written.
- **What does not:** HTML handed to `raw()`, a JSON data block (the browser does not run it, so it needs none), a static `.html` file in `public/`, and HTML a handler builds itself. For that last, read [`context.cspNonce`](./context.md#the-content-security-policy-nonce) and write `nonce="…"` on the tag yourself.
- **No placeholder, no nonce.** When the policy does not hold `{csp-nonce}`, or no policy is set, no tag carries a nonce and none is made.
- **One per request,** made the first time something reads it, so the header and every tag agree. It is never logged.
- **A page with a nonce must not be served again from a shared cache,** since a cached copy would carry an old nonce. The framework's own default for a response, `private, no-cache`, already keeps it out of one; a handler that makes such a page public opts back in.
- **A policy a handler writes itself wins,** as every security header does, and its `{csp-nonce}` is not filled in.
- **Report-only works the same way:** `reportOnly: true` sends the same policy, the nonce filled in, as `Content-Security-Policy-Report-Only`.

Which directives a Voltis app needs for what it loads (a bucket's images, an embedded player, a call to another site) is listed on [Views — Security](../../views/security.md#what-a-policy-blocks).

**The Vite development server, in development.** A page of an app with a front end loads it from the Vite development server while that server runs, and a policy written for production does not name that server. So while `app.environment` is `development` and the development server is running, the policy that is sent has the server's address added to `script-src`, `style-src`, `connect-src` (with its `ws:` address, for hot reload), `img-src` and `font-src`, and `blob:` added to `worker-src`, which Vite's reconnection after a restart needs. A directive the policy lacks is started from the one a browser reads in its place, `default-src` for most, so nothing the policy allowed is dropped, and a directive with no such fallback is left out, since the policy does not limit it. The configured policy itself is not changed, no other environment is affected, and a policy a handler writes on the response itself is sent as written.

Adding the address does not allow inline styles. Vite adds a stylesheet that a script imports to the page as a `<style>` tag, so in development `style-src` needs `'nonce-{csp-nonce}'`, which those tags then carry, or `'unsafe-inline'`.

### `Permissions-Policy`

Off by default. When configured, the policy string is emitted verbatim — the modern way to switch off browser features your app never uses:

```typescript
permissionsPolicy: 'camera=(), microphone=(), geolocation=()',
```

The framework deliberately ships no default list: the feature registry evolves with browsers, and which features an app needs is the app's call.

---

## HSTS behind a TLS-terminating reverse proxy (nginx)

The standard deployment: nginx (or a load balancer) owns TLS, and the Voltis app serves plain HTTP behind it. On that topology **every request reaches the app as HTTP**, so `request.secure()` is `false` and an enabled HSTS silently never emits — unless the app is told whom to trust. Three pieces make it work, one line each:

**1. Enable HSTS** — it is opt-in ([above](#strict-transport-security-hsts)):

```typescript
// config/http.ts, inside securityHeaders:
hsts: {},   // the standard one-year policy
```

**2. The proxy forwards the original scheme** (nginx sends this with the standard proxy header block):

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

**3. The app trusts the proxy** so the forwarded scheme is honoured:

```bash
# .env — trust the local nginx in front of the app
TRUSTED_PROXIES=127.0.0.1
```

With all three in place, a request that arrived at nginx over HTTPS resolves as secure inside the app, and the HSTS header is emitted. Nothing else changes — Voltis never needs to serve TLS itself. [HTTPS and TLS](../../deployment/https-and-tls.md) covers the whole set-up, behind nginx or Cloudflare.

Getting this wrong is loud rather than silent: when HSTS is enabled, `app.url` is `https`, and no trusted proxy can assert the scheme (`trustedProxies` empty, or `proto` excluded from `trustedHeaders`), **the boot logs a warning** naming the misconfiguration — because on that setup the header can never fire. Configuring `TRUSTED_PROXIES` as above clears it. The full trust model — CIDR ranges, RFC 7239 `Forwarded`, restricting which forwarded headers are honoured — lives in [Trusted proxies and forwarded headers](./trusted-proxies.md).

---

## Boot validation

The `securityHeaders` block is optional, but a present-and-malformed value **fails the boot** with `InvalidSecurityHeadersConfigError` — the server never starts silently unhardened. The message names the offending key, the rule, and the value.

| Problem | Rejected because |
| --- | --- |
| `securityHeaders: false` (or `null`, or any non-object block) | The block itself must be an options object — disabling is per header (`{ frameOptions: false }`), never on the whole block. Without this gate a mis-typed block would silently apply every default in place of your intent |
| `hsts: true` (or any non-object enable attempt) | Enabling HSTS is the options object — `hsts: {}` takes the standard one-year policy; `false` / `null` keep it off |
| `frameOptions: 'sameorigin'`, an unknown `referrerPolicy` token | Values must match the spec spellings exactly (`'SAMEORIGIN'`, `'strict-origin-when-cross-origin'`, …) |
| `xssProtection: '1; mode=block'` | The legacy auditor can only be kept disabled — `'0'` is the only accepted value |
| `hsts.maxAgeSeconds: 1e21`, `-1`, `1.5`, `NaN`, `'31536000'` | Must be a non-negative **safe integer** number of seconds |
| A CSP or Permissions-Policy string containing CR, LF, other control characters, or non-ASCII | Header values are validated to the header-safe character set — the header-injection guard |
| An empty, whitespace-only, or padded `policy` / `permissionsPolicy` string (`''`, `'  '`, `' policy '`) | A policy string must begin and end with a visible character. The web platform's `Headers` layer strips leading/trailing whitespace when a header is written, so a padded value could never reach the wire as configured — and a whitespace-only one would collapse to an empty header. Use `false` to switch a header off |

Route registration carries one guard of its own, separate from config validation: a group-level `.withoutSecurityHeaders()` throws `GroupSecurityHeadersOptOutError` — the opt-out is per-route only ([see above](#quick-start)).

Two conditions produce boot **warnings** (not errors): HSTS that can never fire behind an untrusted proxy ([above](#hsts-behind-a-tls-terminating-reverse-proxy-nginx)), and `preload: true` without the preload list's preconditions.

---

## Deferred: COOP and CORP

`Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` (browser-context and subresource isolation, the `SharedArrayBuffer` enablers) are deliberately not part of this release — they defend browser-frontend scenarios a backend framework barely touches, and no mainstream framework defaults them either. They are planned as additional `securityHeaders` keys.

TODO: COOP and CORP support is planned but not yet implemented.

---

## Related

- [Headers](./headers.md) — the other automatic stamp (`Date`) applied in the same finalisation step, and the date-header setters.
- [Response](./response.md) — the header mutators (`setHeader` and friends) whose writes always win over the framework defaults.
- [CORS](./cors.md) — the other header-policy layer with a per-route opt-out (`.withoutCors()`); CORS and security headers use disjoint header sets and never interact.
- [Trusted proxies and forwarded headers](./trusted-proxies.md) — the trust gate behind `request.secure()`, which decides whether HSTS is emitted; essential reading for any deployment behind nginx or a load balancer.
- [Trusted hosts](./trusted-hosts.md) — the sibling hardening feature in the same `config/http.ts`: the Host-allowlist firewall.
- [Cookies](./cookies.md) — the other secure-by-default subsystem configured through `config/http.ts` (`Secure`, `HttpOnly`, `SameSite=Lax`).
- [Request size limits](./request-size-limits.md) — the request-body cap sharing `config/http.ts` and the same fail-loud boot posture.
- [Config and env in production](../../deployment/config-and-env-in-production.md) — the deployment checklist, including the `TRUSTED_PROXIES`-or-no-HSTS item.
- [Views — Security](../../views/security.md) — the content security policy for a page with views and a front end: the starter policy, what it blocks until the app allows it, and the places where escaping is the app's own job.
- [Context — The content security policy nonce](./context.md#the-content-security-policy-nonce) — `context.cspNonce`, for HTML a handler builds by hand.
