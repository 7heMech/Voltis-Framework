# Not here yet

What a front end may look for in Voltis that is not built yet, and what to do in the meantime.

---

## Server-side rendering of Vue pages

A Vue page is rendered in the browser. The server sends the shell, and Vue draws the page once its scripts load, so the page's HTML holds no content until then.

**Today:** render a page whose content must be in its first HTML, for search engines or for a first paint with no script, as a [server-rendered view](../views/index.md). An app can mix the two.

## Uploading and downloading files through the framework

Voltis has no file upload or download support yet, and `voltis/client` sends JSON only.

**Today:** upload straight from the browser to a storage bucket, with an address the server signs, and keep only the file's address: [Sanitising HTML — Uploading straight to the bucket](../views/sanitising-html.md#uploading-straight-to-the-bucket) shows the pattern. A file the browser downloads is served from the bucket, or from [`public/`](../core-concepts/http/static-files.md) when it ships with the app.

## An app with a front end below a path

An app whose `app.url` holds a path, `https://example.com/shop`, has its links and redirects under it, but its front end loads from the root of the address.

**Today:** serve an app with a front end at the root of its address, on a domain or subdomain of its own. The server warns as it starts when it is not ([Assets and Vite — An app below a path](./assets-and-vite.md#an-app-below-a-path)).

## A front end on another site

`voltis/client` calls the app's own server only, and the session's cookie reaches only the app's own site, so a front end served from another domain, or an API on another origin, cannot use them.

**Today:** serve the front end from the app's own origin. A sibling subdomain of the same domain is another origin, so a request from it that would change something is refused by the CSRF check ([CSRF protection — A front end on another origin](../session/csrf.md#a-front-end-on-another-origin)). Signing in from another site is on the authentication section's [Not here yet](../auth/not-here-yet.md). Call another service with `fetch()`.

## Response types taken from the server's routes

A call names the type of what it reads, `client.get<CalendarEventJson>(…)`, and nothing ties a route's path to the type it answers with.

**Today:** keep each route's JSON type in a plain type file beside its resource, which the resource returns and the page names, so a change on one side fails to compile on the other ([Data and forms — Types both sides share](./data-and-forms.md#types-both-sides-share)).

## Streams through `voltis/client`

The client reads a whole JSON answer, so it cannot read a [streamed response](../core-concepts/http/streaming.md) or [server-sent events](../core-concepts/http/server-sent-events.md).

**Today:** read a stream with `fetch()` or `EventSource` in the page itself, calling only the app's own paths. An `EventSource` sends a `GET`, which needs no token. A stream started with a `POST` sends the CSRF token in the `X-CSRF-Token` header: read it from the `csrf-token` meta tag, which the client writes once an answer has carried a token, or, in a page whose shell holds none, as a new app's pages do, ask `GET /data/csrf-token` first and read its answer's `X-CSRF-Token` header ([CSRF protection — How a page gets the token](../session/csrf.md#how-a-page-gets-the-token)). The example app's streaming demo (`modules/Streaming/resources/`) reads its streams this way.

## Creating an app without a front end

Every new app is a Vue app.

**Today:** remove the front end by hand, as [Running your app — An app without a front end](../getting-started/running-your-app.md#an-app-without-a-front-end) lists.

---

## Related

- [The front end](./index.md) — what Voltis's front end is, and is for.
- [Choosing an approach](./choosing-an-approach.md) — the ways to build a front end today.
- [The browser client](./client.md) — what `voltis/client` does today.
