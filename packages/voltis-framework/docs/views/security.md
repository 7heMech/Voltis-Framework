# Security

Voltis protects a page from cross-site scripting in two layers. Its views escape every value for the place it sits in, so a visitor's text never becomes markup or script. And a new app sends a content security policy that lets a page run only the scripts and styles it wrote itself, so a script that reached the page another way does not run.

---

## What is automatic

- **Escaping by place.** Text between tags, in an attribute, in a `<title>` or a `<textarea>` is escaped the way that place needs ([Escaping](./escaping.md)).
- **URLs are checked whole.** A link whose scheme is not `http`, `https`, `mailto` or `tel` is written as `about:invalid` and logged without the URL ([Escaping — URLs](./escaping.md#urls)).
- **Unsafe places are refused.** A value inside a `<script>` or a `<style>`, in an event-handler attribute, in `srcset` or `srcdoc`, and in the other places a browser runs or loads a value, is refused the first time the template renders, and a value in `style` each time one is written there ([Where a value is refused](./escaping.md#where-a-value-is-refused)).
- **Visitors' HTML is cleaned** with `sanitise()` before it is shown, never written as it is ([Sanitising HTML](./sanitising-html.md)).
- **Each page's tags carry the request's nonce,** so they run under a policy that blocks every other script ([below](#the-nonce)).

## Where escaping is the app's job

Each of these writes HTML as it is given, so a visitor's value in it is markup:

- **`raw()`**, which marks a string as HTML the app trusts. Use it for HTML the app wrote, never for a visitor's.
- **`response.html()`**, which sends its string as it is. A page built with a plain template literal, `` `<p>${ name }</p>` ``, sends a visitor's value unescaped: build the page with a view instead, or escape every value yourself ([Response — HTML from a string](../core-concepts/http/response.md#html-from-a-string)).
- **Vue's `v-html`**, which writes a string as HTML in the browser. Clean a visitor's HTML on the server with the sanitiser before it reaches the page, and show it with `v-html` only then ([Building with Vue](../frontend/building-with-vue.md#a-visitors-html)).
- **A client-side library that evaluates the page's HTML.** Escaping protects what the browser's HTML parser reads, not what a script does with it later. A library that runs attribute values as code (`x-data`, `v-on`, `hx-on` and the like), or compiles the page's own HTML as a template (`{{ … }}` in its text), runs a visitor's value that the view escaped correctly. Never put a visitor's value where such a library evaluates it: pass data through [`jsonDataBlock()`](./escaping.md#data-for-a-script), or a `data-` attribute the script reads as text.

---

## The content security policy

A new app's `config/http.ts` turns on this policy:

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

| Directive | Why |
| --- | --- |
| `default-src 'self'` | Everything not named below loads from the app's own address only |
| `script-src 'self' 'nonce-{csp-nonce}'` | A script runs when it is the app's own file, or its tag carries the response's nonce |
| `style-src 'self' 'nonce-{csp-nonce}'` | The same for stylesheets and `<style>` blocks |
| `https://rsms.me` in `style-src` and `font-src` | The welcome page's typeface. Take it out when you replace that page |
| `img-src 'self' data:` | The app's own images, and images written as `data:` addresses, which Vite writes for a small image a front-end file imports |
| `object-src 'none'` | No plugin content (`<object>`, `<embed>`) |
| `base-uri 'self'` | A `<base>` cannot move the page's relative addresses to another site |
| `form-action 'self'` | A form posts to the app only |

A `style` attribute in HTML is never allowed by this policy, since a nonce belongs to a tag, so a `style="…"` written in a view's template is blocked too: use a class. Vue's style bindings are not attributes in HTML, so they still work. A page's view never writes a value into a `style` attribute ([Escaping](./escaping.md#where-a-value-is-refused)).

### The nonce

`'nonce-{csp-nonce}'` is replaced with a fresh random value on each response, and the same value is written on every `<script>`, `<style>` and stylesheet or module-preload `<link>` a view writes, a push to a [stack](./layouts-and-components.md#stacks) included, and on the tags [`assets()`](../frontend/assets-and-vite.md) writes for the front end. Vite's own code in the browser reads it from the `csp-nonce` meta tag `assets()` writes, so the styles it adds carry it too.

- **A view needs nothing.** The tags are stamped as the page renders.
- **HTML built by hand** writes the nonce itself, from [`context.cspNonce`](../core-concepts/http/context.md#the-content-security-policy-nonce).
- **Not stamped:** `raw()` content, a static `.html` file in `public/`, and a [JSON data block](./escaping.md#data-for-a-script), which the browser does not run.
- The placeholder anywhere but inside `'nonce-…'` fails the boot. The settings are on [Security headers](../core-concepts/http/security-headers.md#content-security-policy).

### What a policy blocks

A policy blocks what it does not name, and the framework never widens it on its own, apart from in development. When something is blocked, the browser's console names the directive, and the page shows nothing. Each thing a Voltis app commonly loads, and what the policy needs for it:

| What the page loads | Add |
| --- | --- |
| A view's own inline `<script>` and `<style>` | `'nonce-{csp-nonce}'` in `script-src` and `style-src`, which the starter has |
| Images from an upload bucket or a CDN | The host in `img-src`, the same host the sanitisation policy names in `allowImagesFrom()` |
| Inline pictures kept by `allowInlineImages()` | `data:` in `img-src` |
| Embedded players kept by `allowFramesFrom()` | The hosts in `frame-src` |
| An upload straight to a bucket, or any `fetch()` to another origin | The host in `connect-src` |
| An analytics service's script, such as Cloudflare Web Analytics | Its address in `script-src`, or what [Web analytics](../frontend/web-analytics.md) names for the service |
| A typeface or a stylesheet from another site | The host in `font-src` or `style-src` |
| The Vite development server, in development | Nothing: the framework adds its address itself, in the development environment only |

The [sanitisation policy](./sanitising-html.md#the-content-security-policy) and the content security policy are two lists the app keeps in step by hand; that page shows one of each that match.

### Trying a policy before enforcing it

`reportOnly: true` beside the policy sends it as `Content-Security-Policy-Report-Only`: the browser reports what the policy would block, in its console or to a reporting address the policy names, and blocks nothing. Run a new or a tightened policy report-only, watch for violations, then remove the flag.

---

## In an email

A mail view is escaped and checked the same way as a page's view, with stricter rules for its links: every address in an email is a full URL, and an empty one is refused ([Escaping — In a mail view](./escaping.md#in-a-mail-view)).

An email is sent with no response, so no content security policy applies to it and no nonce is written in it. A mail view writes its styles inline, as mail clients expect, in a `<style>` block or a `style` attribute of the template's own text. A value reaches a `style` attribute only through the mail view's `styles()`, which refuses a declaration that could end itself, start another or load an address, and a CSS function that is not on its list ([Mail views](../mail/mail-views.md)).

---

## Related

- [Escaping](./escaping.md) — every place a value is escaped, checked or refused.
- [Sanitising HTML](./sanitising-html.md) — the sanitiser, its policies, and the content security policy each option needs.
- [Security headers](../core-concepts/http/security-headers.md) — the policy's settings, the other headers, and boot validation.
- [Assets and Vite](../frontend/assets-and-vite.md) — the nonce on the front end's tags, and what development widens.
- [Session security](../session/security.md) — the session's cookie and the CSRF token, the other half of a page's protection.
- [Mail views](../mail/mail-views.md) — links, styles and images in an email, and what a mail view refuses.
