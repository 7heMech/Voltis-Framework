# Web analytics

Web analytics counts visits and page views, most often with a small script on your pages. Voltis has no analytics of its own: you add a service's script, and allow it in the app's content security policy. This page shows how for each service it covers, starting with Cloudflare's.

The policy is the part that needs care. The starter policy in `config/http.ts` runs a script only when it comes from the app's own address or its tag carries the response's nonce, so a script from an analytics service is blocked until the policy allows it, and the browser's console names the directive that blocked it ([Security — What a policy blocks](../views/security.md#what-a-policy-blocks)).

---

## Cloudflare

Cloudflare offers two kinds of analytics, and many sites use both: traffic analytics, which Cloudflare records as it passes requests to the app and which needs nothing from the app, and Web Analytics, a script on your pages.

### Traffic analytics, without a script

When your site's traffic passes through Cloudflare, as [HTTPS and TLS](../deployment/https-and-tls.md#behind-cloudflare) describes, Cloudflare counts every request it handles, from its own records, and shows the totals in its dashboard: requests, data sent, page views and visits. No script runs on your pages, so neither the app nor its content security policy changes, and an ad blocker cannot hide a visit from it. Every site whose traffic passes through Cloudflare gets these totals; the Pro, Business and Enterprise plans add a detailed view, such as a breakdown by page.

Cloudflare counts a page view when it sends an HTML page. In a Vue single-page application, that is the first page a visitor opens: moving to another page inside the app fetches JSON from `/data`, which is not a page view, so the count is lower than the number of pages people saw. [Web Analytics](#cloudflare-web-analytics) counts each of those changes of page.

These records hold each request's full address, so a token in a reset link or a magic link is among them, as it is in any proxy's logs. That is why a token works once and expires soon after it is sent ([Authentication — What a proxy logs](../auth/going-to-production.md#what-a-proxy-logs)).

### Cloudflare Web Analytics

Cloudflare Web Analytics is free, and records page views and how quickly pages load, from a script in the visitor's browser. The script sets no cookies, keeps nothing in the browser's storage, and does not fingerprint visitors, so it adds no cookie to your pages. An ad blocker can block it, so its counts can be lower than traffic analytics' for the first page a visitor opens.

There are two ways to add it. For an app that runs behind Cloudflare, the automatic set-up is the simpler one.

#### Set up automatically

For a site whose traffic passes through Cloudflare, turn Web Analytics on for the site in the Cloudflare dashboard. Cloudflare then adds its script to each HTML page on its way to the browser, so the app's own views do not change.

The policy needs one entry: Cloudflare's script address, `https://static.cloudflareinsights.com`, in `script-src`. The starter policy with it added:

```typescript
// config/http.ts, inside securityHeaders:
contentSecurityPolicy: {
    policy: "default-src 'self'; "
        + "script-src 'self' 'nonce-{csp-nonce}' https://static.cloudflareinsights.com; "
        + "style-src 'self' 'nonce-{csp-nonce}' https://rsms.me; "
        + "font-src 'self' https://rsms.me; "
        + "img-src 'self' data:; "
        + "object-src 'none'; "
        + "base-uri 'self'; "
        + "form-action 'self'",
},
```

Nothing else changes. The script sends what it records to `/cdn-cgi/rum` on your own address, which Cloudflare answers itself, and `default-src 'self'` already allows a request to your own address.

#### Add the script yourself

For a site whose traffic does not pass through Cloudflare, or to choose which pages carry the script, add the snippet the Cloudflare dashboard gives you, with your site's token, to the `<head>` of the app's shell view, or of the layout your server-rendered pages share. A view writes the response's nonce on every `<script>` tag in its template, so the script runs without a `script-src` entry. Writing it only in production keeps visits from development out of the count:

```typescript
// shared/Interface/Views/AppShellView.ts, in the <head>, after assets()
${ config.getOrFail<string>('app.environment') === 'production'
    ? html`<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "your-site-token"}'></script>`
    : null }
```

Added this way, the script sends what it records to `https://cloudflareinsights.com`, so the policy needs a `connect-src` directive. Keep `'self'` in it: a `connect-src` directive takes the place of `default-src` for every request a page's scripts make, the app's own `/data` and `/action` calls included.

```typescript
// config/http.ts, added to the starter policy
+ "connect-src 'self' https://cloudflareinsights.com; "
```

#### A Vue app's pages are counted too

In a Vue single-page application, a link inside the app shows the next page without loading a new HTML page. Cloudflare's script follows those changes of page in the browser, through the browser's navigation and history APIs, and counts each one as a page view, so a Vue app needs nothing more.

#### Pages to leave out

The pages that read a token from their address, `?token=`, are best left out of the count: in the starter kit, `/reset-password`, `/set-password` and `/sign-in/link`. A Web Analytics rule, which a site whose traffic passes through Cloudflare can set, leaves out the paths it names, so those addresses never reach the analytics dashboard. The framework already hides a token in every address it logs itself ([Authentication — What a proxy logs](../auth/going-to-production.md#what-a-proxy-logs)).

---

## Related

- [HTTPS and TLS — Cloudflare features that change your pages](../deployment/https-and-tls.md#cloudflare-features-that-change-your-pages) — the other scripts Cloudflare can add to a page, and which work with the starter policy.
- [Security](../views/security.md) — the content security policy, its nonce, and what a policy blocks.
- [Security response headers — Content-Security-Policy](../core-concepts/http/security-headers.md#content-security-policy) — where the policy is set, and its boot checks.
- [Assets and Vite](./assets-and-vite.md) — the content security policy a built front end needs.
- [Pages and routing](./pages-and-routing.md) — the Vue router's pages, and the shell view each page address answers with.
