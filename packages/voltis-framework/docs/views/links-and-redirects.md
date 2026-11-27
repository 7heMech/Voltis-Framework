# Links and redirects

A view builds links with `this.route()`, by a route's name, and `this.url()`, by a path. Both write a path, such as `/users/1`, so a link works at whatever address the browser reached the app at.

```typescript
html`
    <a href="${ this.route('users.show', { id: this.props.user.id }) }">${ this.props.user.name }</a>
    <a href="${ this.url('/search', { term: this.props.term, page: 2 }) }">Next page</a>
`
```

---

## `route()` and `url()`

- **`this.route(name, parameters?, options?)`** links to the route registered under `name`. `parameters` fill the route's path, and any the path does not use go in the query string: `this.route('users.show', { id: 7, tab: 'posts' })` is `/users/7?tab=posts`. An unknown name, or a missing parameter, throws.
- **`this.url(path, query?, options?)`** links to a path within the app, with `query` merged into its query string. Whatever `path` holds, the link stays on the app's own address.

Each parameter and query value is encoded for the URL. That is why a link is built with a helper and not by hand:

```typescript
// ❌ Safe from script, since the value is HTML-escaped, but an id of
//    "../admin" changes the path, and one of "1&role=admin" the query
html`<a href="/users/${ this.props.id }">Profile</a>`

// ✅ The id is encoded: "../admin" becomes "..%2Fadmin"
html`<a href="${ this.route('users.show', { id: this.props.id }) }">Profile</a>`
```

A value in a template is HTML-escaped, which keeps it from being read as markup, not URL-encoded. For a URL assembled by hand from a visitor's value, encode each part with `encodeURIComponent()`.

### A full URL

Pass `{ absolute: true }` for a full URL, built on `app.url`, for a link read away from the page:

```typescript
html`
    <link rel="canonical" href="${ this.route('articles.show', { slug: this.props.slug }, { absolute: true }) }">
    <meta property="og:url" content="${ this.url('/about', {}, { absolute: true }) }">
`
```

A canonical link, an `og:url` tag, and a link in a feed or a document a visitor downloads are read somewhere other than the page, so they need the full address.

### `app.url`

`app.url` (`APP_URL`) is the address the app is reached at. A path-only link is put under the path it holds: with an `app.url` of `https://example.com/shop`, `this.route('cart')` writes `/shop/cart`. A full URL is built on it. The address is never read from a request's `Host` header, which a client chooses.

**An app with a front end is served at the root of its address.** Below a path, links and redirects follow the path, but the front end does not: the tags `assets()` writes, the paths in the built files, and the paths a page's own scripts use all start at the root, so its pages load without their scripts and styles. The server warns as it starts when `app.url` has a path and the app has a front end. A server-rendered app with no front end can be served below a path.

---

## What the scheme check does not decide

A URL a view writes is checked for its scheme ([Escaping — URLs](./escaping.md#urls)): `javascript:` and other schemes that are not a page's are blocked. Where a link with an allowed scheme goes is the app's own choice. A link or a form pointing at another site, `https://other.example/`, is written as given, so an address that comes from a visitor and should stay on the site is built with `route()` or `url()`, which cannot leave it.

---

## Redirects

A handler redirects with `context.redirect`, whose methods build the `Location` the same way:

```typescript
return context.redirect.route('users.show', { id: user.id });
return context.redirect.to('/dashboard');
return context.redirect.back({ fallback: '/cart' });
```

- **`to()` and `route()` stay on the app.** They build a full URL on `app.url`, so a path a visitor supplied cannot send the browser to another site. `away(url)` is the one way to redirect off-site, and is given only addresses the app trusts.
- **`back()`** returns the visitor to the page its `Referer` header names, when that page is on `app.url`'s origin, and to its `fallback`, or `/`, otherwise. A [referrer policy](../core-concepts/http/security-headers.md#referrer-policy) of `no-referrer`, `origin` or `strict-origin` hides the path, so every `back()` goes to its fallback, with one warning the first time.
- **Flash data across the redirect** with `with()`, `withErrors()` and `withInput()`.

Everything else, what `back()` does for each method and status, and flashing, is on [Redirects](../core-concepts/redirects.md).

### Open the app at its `app.url` in development

A redirect is a full URL built on `app.url`, so it leads to that address. Open the app at the address `app.url` names, `http://127.0.0.1:3000` say, and not another name for the same server, `http://localhost:3000`: a redirect from a page opened at `localhost` leads to `127.0.0.1`, which the browser treats as another site, so the session's cookie is not sent and the visitor appears signed out. Links are paths, so they keep whatever address the page was opened at. Running the app in a container and on a Mac, each with its own address, is on [`voltis dev`](../console/dev.md#in-a-container-and-on-macos).

---

## Outside a request

`route()` and `url()` read the request a page is rendered for. In a view rendered with `ViewRenderer.render()`, in a command or a job, there is none, so both throw `ViewHelperUnavailableError`: build the links before the render, with an injected `UrlGenerator`, and pass them in as props.

---

## Links in a mail

A mail view's link helpers work differently, since a mail is read in an inbox, with no page a path could be read against. `this.route()`, `this.url()`, `this.signedRoute()` and `this.temporarySignedRoute()` always give a full URL on `app.url`, take no `absolute` option, and read no request, so they work in a queue worker as in a request. An address written into a link in a mail view must be a full URL: a path such as `/users/1`, or an empty address, is refused when the mail is built ([Mail views](../mail/mail-views.md)).

---

## Related

- [URL generation](../core-concepts/url-generation.md) — `UrlGenerator`, signed URLs, and the full set of URL builders.
- [Redirects](../core-concepts/redirects.md) — `context.redirect`, `back()` and its loop rule, and flashing data.
- [Escaping — URLs](./escaping.md#urls) — the scheme check every URL a view writes passes through.
- [Security headers — Referrer-Policy](../core-concepts/http/security-headers.md#referrer-policy) — the policies that hide the path `back()` reads.
- [Assets and Vite](../frontend/assets-and-vite.md) — the front end, and why an app with one is served at the root.
- [Mail views](../mail/mail-views.md) — the link helpers of a mail view, which always give a full URL.
