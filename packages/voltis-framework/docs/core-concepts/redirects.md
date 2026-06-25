# Redirects

A redirect response tells the client to make a second request to a different URL. Voltis offers two levels: a low-level primitive on the response (`response.redirect(...)`) and a fluent redirector on the context (`context.redirect.*`) that integrates with [URL generation](./url-generation.md).

---

## The primitive — `response.redirect()`

`context.response.redirect(url, status?)` sets the status and the `Location` header on the response. The status defaults to `302 Found`:

```typescript
// Illustrative — inside a route handler or controller action.
return context.response.redirect("/dashboard");                          // 302
return context.response.redirect("/login", HttpStatus.SEE_OTHER);        // 303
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

## Not yet available

`back()` (redirect to the previous URL) and flash data (`with(...)`, `withInput()`, `withErrors()` for carrying messages/old input across a redirect) both depend on the **session module**, which does not exist yet. They are deliberately deferred — when sessions land, the redirector gains them without changing the methods above.

---

## Related

- [URL generation](./url-generation.md) — the `UrlGenerator` behind `to` / `route`, and `route(name, params, { absolute: false })` for the relative form.
- [Named routes](./routing.md#named-routes) — naming the routes `context.redirect.route(...)` targets.
- [Response](./http/response.md) — the `response.redirect(...)` primitive and the rest of the response builder.
- [Signed URLs](./signed-urls.md) — combine with `context.redirect.away(...)` / `to(...)` to redirect to a tamper-proof link.
