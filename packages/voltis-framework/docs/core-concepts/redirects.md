# Redirects

A redirect response tells the client to make a second request to a different URL. Voltis offers two levels: a low-level primitive on the response (`response.redirect(...)`) and a fluent redirector on the context (`context.redirect.*`) that integrates with [URL generation](./url-generation.md).

---

## The primitive — `response.redirect()`

`context.response.redirect(url, status?)` sets the status and the `Location` header on the response. The status defaults to `302 Found`:

```typescript
// Illustrative — inside a route handler or controller action.
return context.response.redirect("/dashboard");                          // 302
return context.response.redirect("/sign-in", HttpStatus.SEE_OTHER);        // 303
```

`HttpStatus` exposes every redirect code: `FOUND` (302), `MOVED_PERMANENTLY` (301), `SEE_OTHER` (303), `TEMPORARY_REDIRECT` (307), and `PERMANENT_REDIRECT` (308).

Use the primitive when you already have a URL string in hand. To redirect to a *named route*, the redirector below is more convenient.

Like [`away()`](#away-is-the-off-site-escape-hatch), the primitive writes the `Location` **verbatim** — it does not coerce the URL to your origin, so it can target any host. That makes it an off-site escape hatch too: pass it only a URL you trust, never unvalidated user input (the same open-redirect caution that `context.redirect.to` / `route` are built to avoid).

---

## The fluent redirector — `context.redirect`

`context.redirect` is a small builder, available on every request, that generates the target URL for you and returns the configured response:

```typescript
// Illustrative — inside a route handler or controller action.
return context.redirect.route("users.show", { id: user.id });   // 302 → /users/:id
return context.redirect.to("/dashboard");                       // 302 → /dashboard
return context.redirect.away("https://example.com");            // 302 → off-site
return context.redirect.permanent("/new-home");                 // 301 → /new-home
```

| Method | Builds the `Location` from | Default status |
|---|---|---|
| `to(path, status?)` | an arbitrary path, against `app.url` | `302` |
| `route(name, parameters?, status?)` | a [named route](./routing.md#named-routes) | `302` |
| `away(url, status?)` | a verbatim off-site URL (no `app.url` prefix) | `302` |
| `permanent(path)` | an arbitrary path, against `app.url` | `301` |

`to` and `route` resolve through the [`UrlGenerator`](./url-generation.md) — same-origin, against your configured `app.url`. Each method returns the request's `HttpResponse`, so `return context.redirect.route(...)` is the whole handler.

### `away()` is the off-site escape hatch

`to` and `route` are for URLs *within* your application. `away` exists specifically for redirecting *off-site*, and is kept separate so the two intents read distinctly at the call site — `to`/`route` for "somewhere in my app", `away` for "somewhere else entirely".

The split is also a security boundary. `to` and `route` are **guaranteed same-origin** — the generator coerces the path so a hostile value such as `//evil.com` or `/\evil.com` can never produce an off-site redirect (see [URL generation → Always same-origin](./url-generation.md#always-same-origin)). That makes them safe to hand a user-supplied path. `away` is the *only* redirector method that can leave your origin, so it does **not** sanitise its argument — pass it a URL you trust (e.g. a configured partner URL), never unvalidated user input, or you reintroduce the open-redirect vulnerability the other methods close.

### Availability

`context.redirect` is wired into every request the server handles. It is unavailable only in a headless boot or a hand-constructed test `Context` that was given no `UrlGenerator` — calling it there throws a clear error rather than producing a broken `Location`.

---

## Going back

`back()` returns the visitor to the page the request came from, as its `Referer` header names it:

```typescript
return context.redirect.back({ fallback: "/cart" });
```

The header is the client's to set, so it is followed only when it names a page of your own application: one on the origin of `app.url`, which `to()` and `route()` build against. Anything else goes to `fallback`, or to `/` when none is given: a missing or malformed header, another site, and a `Referer` naming the request's own URL when following it would redirect in a loop. The `Location` is rebuilt through `to()`, so `back()` cannot be turned into a redirect off-site. It needs no session.

The host a request names is never read to decide this. An app that answers at a second address, one its [trusted-hosts](./http/trusted-hosts.md) allowlist names included, sends a `back()` from a page opened at that address to the fallback, since that page is not on `app.url`'s origin.

### A request sent back to its own URL

A form is often served and handled at one URL: `GET /sign-in` shows it and `POST /sign-in` handles it. The `Referer` of that `POST` is the request's own URL, and going back to it is how the form is shown again. That is safe only when the browser answers the redirect with a `GET`. If it sends the same request again, the handler runs again and redirects again.

Which of the two a browser does depends on the method it sent and on the redirect's status, so `back()` follows a `Referer` naming the request's own URL only where the browser will fetch the page with a `GET`:

| The request was sent as | `301`, `302` | `303` | `307`, `308` |
| --- | --- | --- | --- |
| `GET`, `HEAD` | fallback | fallback | fallback |
| `POST` | followed | followed | fallback |
| `PUT`, `PATCH`, `DELETE` | fallback | followed | fallback |

So a form's `POST` goes back to its form with the default status, and a `PUT`, `PATCH` or `DELETE` a script sent needs `back({ status: HttpStatus.SEE_OTHER })`, which the redirect after a failed form validation uses. The rule reads the method the browser sent, `request.sentMethod`: a form's `POST` that [names another method](./http/request.md#a-form-naming-another-method) is still a `POST` to the browser.

### When the browser does not say which page

`back()` depends on the browser sending the `Referer` header with the page's path. Under a [`referrerPolicy`](./http/security-headers.md#referrer-policy) of `no-referrer`, `origin` or `strict-origin`, a browser sends no header, or one holding only the application's address, even between the application's own pages. A `Referer` holding only the address then names no page, so every `back()` goes to its fallback. The first redirect that happens to logs a warning on the `HTTP` channel, once for the life of the server process, until it restarts. An application that never redirects back sees no warning. `same-origin` and the default `strict-origin-when-cross-origin` keep the path for the application's own pages.

---

## Flashing data across a redirect

`with()`, `withErrors()` and `withInput()` store data in the session for the request the redirect leads to, and that request only. Each returns the redirector, so they chain ahead of `to()`, `route()` or `back()`:

```typescript
// Illustrative — NoticeSession is a session schema of your own.
return context.redirect
    .with(NoticeSession.status, "Saved")
    .route("cart.show");

return context.redirect
    .withErrors(errors)
    .withInput(await context.request.body.all())
    .back();
```

The next request reads them with `context.session.get(NoticeSession.status)`, `context.session.errors()` and `context.session.oldInput()`. `withInput()` leaves out password fields and uploaded files, and takes the input as an argument because reading a request's body is asynchronous. These three need a session, so the route must run `SessionMiddleware`, as every route in `HttpGroup.Web` does. [Flash data and redirects](../session/flash-data-and-redirects.md) covers them in full, with a form round trip.

---

## Related

- [URL generation](./url-generation.md) — the `UrlGenerator` behind `to` / `route`, and `route(name, params, { absolute: false })` for the relative form.
- [Named routes](./routing.md#named-routes) — naming the routes `context.redirect.route(...)` targets.
- [Response](./http/response.md) — the `response.redirect(...)` primitive and the rest of the response builder.
- [Signed URLs](./signed-urls.md) — combine with `context.redirect.away(...)` / `to(...)` to redirect to a tamper-proof link.
- [Flash data and redirects](../session/flash-data-and-redirects.md) — what `with()`, `withErrors()` and `withInput()` store, and reading it on the next request.
- [Session schemas](../session/schemas.md) — declaring the typed keys `with()` takes.
- [Request — A form naming another method](./http/request.md#a-form-naming-another-method) — `request.sentMethod`, which `back()` reads to know what the browser will send after the redirect.
- [Security response headers — `Referrer-Policy`](./http/security-headers.md#referrer-policy) — the setting that decides whether a browser tells `back()` which page a request came from.
- [Exception handling — A failed form validation is redirected back](./exception-handling.md#a-failed-form-validation-is-redirected-back) — the redirect the framework makes through `back()` when a browser's form fails validation.
