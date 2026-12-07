# Caching and conditional requests

HTTP caching is two things working together: the **cache-response metadata** a server emits (`ETag`, `Last-Modified`, `Cache-Control`) and the **conditional requests** a client sends back to revalidate a cached copy — letting the server answer `304 Not Modified` with no body instead of resending an unchanged representation. Voltis is the **origin server** in this picture: it emits the validators and cache directives, and evaluates the client's preconditions. The downstream caches (browsers, CDNs, reverse proxies) are what actually store and reuse responses.

This page covers `response.etag(...)`, the `response.isNotModified(...)` / `response.notModified()` conditional-request primitives, and the `CacheControl` directive builder. For the date-bearing headers (`Last-Modified`, `Expires`, the auto-stamped `Date`) see [Headers](./headers.md); for the underlying HTTP-date parser see [HTTP-date headers](../../datetime/http-dates.md).

> **"Caching" is two unrelated concerns.** This page is about HTTP cache-response *headers* — pure metadata, no storage. A general-purpose application **cache store** (a key-value `Cache` with drivers and TTLs) is a separate, not-yet-built module; see [What's not in the framework yet](#whats-not-in-the-framework-yet).

---

## At a glance

- `response.etag(value, { weak? })` — set an `ETag` validator from an opaque value (quotes added for you).
- `response.cacheControl(directives)` — set `Cache-Control` from a [`CacheControl`](#cache-control--responsecachecontrol) builder; `response.noStore()` is the shortcut for the common "never store this" case. A response that sets none leaves as `private, no-cache`.
- `response.cdnCacheControl(directives)` — cache at a CDN alone, through `CDN-Cache-Control` ([Caching pages at a CDN](#caching-pages-at-a-cdn)).
- `response.forbidSharedCaching()` — mark a response personalised in a way the framework cannot see, so no shared cache may store it. A response that sets a cookie, read or wrote the session, carries the session's CSRF token or loaded the signed-in user is marked by itself.
- `response.isNotModified(request)` — a pure predicate: does the client's cached copy match this response's validators (so a `304` is allowed)? Pass `{ convertToNotModified: true }` to also rewrite the response into a `304` in the same call.
- `response.notModified()` — rewrite the response into a `304 Not Modified` (clears the body, strips representation headers, keeps validators).
- These are **manual primitives**. The framework does not yet auto-generate ETags or auto-handle conditional requests in a middleware — that is [not yet implemented](#whats-not-in-the-framework-yet).

---

## ETags — `response.etag()`

An entity-tag (`ETag`) is an opaque **validator** for a specific version of a representation (RFC 9110 §8.8.3). It is *not* required to be a hash — it can be anything that changes when the resource changes: a content hash, a database row version, an `updatedAt` timestamp, a revision id. You choose the value; Voltis validates it, wraps it in quotes, and compares it.

```typescript
// Illustrative — in PostController, with a post loaded through the Blog module's PostRepository
context.response
    .json({ data: { id: post.id, title: post.title, body: post.body } })
    .etag(this.posts.versionOf(post));   // ETag: "4"
```

On a table with the `versionColumn` option, `versionOf()` hands out the row's version as a string. A commit's save of the row moves it on, and so does a query-builder UPDATE, unless it says `withoutVersioning()` or sets the version column itself; raw SQL runs as written and leaves the version where it was ([Optimistic locking — Versions over HTTP](../../database/orm/optimistic-locking.md#versions-over-http--etag-and-if-match)). A validator must change whenever the representation does, so the version suits a response built from the row's own columns, as long as every write that changes them moves it on.

Pass the **bare** opaque value — the surrounding quotes are part of the wire format and are added for you, so `etag("v1")` emits `ETag: "v1"`. A strong validator is the default; pass `{ weak: true }` for a weak validator (`W/"v1"`), appropriate when two representations are semantically equivalent but not byte-for-byte identical:

```typescript
// Illustrative — a feed whose ordering may differ but content is equivalent.
context.response.json(feed).etag(feedHash, { weak: true });
```

A value containing characters that would break the `"..."` wire syntax (a double quote, a control character, DEL) throws [`InvalidEntityTagError`](#errors) at the call site rather than emitting a corrupt header.

> Voltis does not hash the response body to produce an ETag for you — you supply the validator. Automatic body-hash ETags are [not yet implemented](#whats-not-in-the-framework-yet); supplying a cheap validator you already have (a version column, `updatedAt`) is both faster and the common case.

### Streamed responses

Validators pair naturally with [streamed responses](./streaming.md) — precisely *because* an ETag need not be a hash. Derive it from what you already know (a version column, `updatedAt`, a content-address recorded at write time), set it alongside `stream()`, and revalidation works end-to-end: `notModified()` discards the streamed body, and since producers are lazy the discarded producer never runs a single line — a revalidated `304` costs no production work at all.

What is *not* possible is hashing the streamed body to stamp *this* response's ETag: headers are committed before the first chunk exists, an HTTP fundamental. Where no domain validator exists, the niche fallback is hash-behind — hash chunks as they flow (a stream transform), cache the digest, and serve it as the ETag on subsequent requests.

---

## Conditional requests — `304 Not Modified`

A client that already holds a cached copy revalidates by sending `If-None-Match` (its stored `ETag`) or `If-Modified-Since` (its stored `Last-Modified`). If the copy is still fresh, the server should answer `304 Not Modified` with no body — saving the bandwidth of resending an identical representation.

Set your validators, then ask `isNotModified()`:

```typescript
// Illustrative — PostController's show action, over the Blog module's PostRepository
import { type Context, type HttpResponse } from 'voltis/http';
import { v } from 'voltis/validation';

public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.findOrFail(id);

    context.response
        .json({ data: { id: post.id, title: post.title, body: post.body } })
        .etag(this.posts.versionOf(post));

    if (context.response.isNotModified(context.request))
    {
        return context.response.notModified();
    }

    return context.response;
}
```

`isNotModified(request)` is a **pure predicate by default** — it answers the question and changes nothing, so you apply the `304` yourself with `notModified()`. If you prefer a single call that both checks and applies, pass `{ convertToNotModified: true }`:

```typescript
// Illustrative — the same post, inside the same action.
context.response
    .json({ data: { id: post.id, title: post.title, body: post.body } })
    .etag(this.posts.versionOf(post));

// Rewrites the response into a 304 in place when the client's copy is fresh;
// leaves the full 200 response untouched otherwise.
context.response.isNotModified(context.request, { convertToNotModified: true });

return context.response;
```

### How the match is decided

`isNotModified()` evaluates the request's preconditions against the response's current `ETag` / `Last-Modified` headers, following RFC 9110 §13:

| Rule | Behaviour |
| --- | --- |
| **Safe methods only** | Only `GET` and `HEAD` are cache-validated. Any other method is never a `304`. |
| **`If-None-Match` wins** | When present, it is authoritative — `If-Modified-Since` is ignored entirely. |
| **Weak comparison** | `If-None-Match` matches using weak comparison, so `W/"v1"` matches `"v1"`. |
| **`*` wildcard** | `If-None-Match: *` matches whenever the response carries any `ETag`. |
| **`If-Modified-Since` fallback** | Used only when `If-None-Match` is absent: not-modified when the response's `Last-Modified` is not newer than the client's date. |
| **Malformed / missing** | A malformed `If-Modified-Since`, or a missing validator on the response, is treated as "no match" (not a `304`) — never an error. |

### What `notModified()` does

`notModified()` rewrites the response into a `304 Not Modified` (RFC 9110 §15.4.5):

- Sets the status to `304`.
- **Clears the body.** This is mandatory, not cosmetic — `304` is a null-body status, so a body would be invalid on the wire.
- **Strips representation metadata** the `304` must not carry: `Content-Type`, `Content-Length`, `Content-Encoding`, `Content-Language`, `Transfer-Encoding`.
- **Keeps validator and caching headers** so the cache can refresh its freshness metadata: `ETag`, `Last-Modified`, `Cache-Control`, `Expires`, `Date`, `Vary`, `Content-Location`. (`Vary` in particular is preserved because CORS depends on it.)

---

## Cache-Control — `response.cacheControl()`

`Cache-Control` (RFC 9111) is the modern way to state caching policy. **Every response your code builds is private by default:** one that sets no `Cache-Control` leaves with `private, no-cache`, so a shared cache (a CDN, a proxy) stores a response only when your code says it may. The one response that is public without your code saying so is a file of the application's `public/` folder, which the framework serves itself: `public, no-cache`, or `public, max-age=31536000, immutable` for a file under `/build/`, whose name carries a hash of its content ([Static files](./static-files.md#the-headers-a-file-is-sent-with)).

To say so, build a directive set with the immutable `CacheControl` builder and pass it to `response.cacheControl(...)`:

```typescript
// Illustrative — a controller action; assetManifest is your own
import { CacheControl, type Context, type HttpResponse } from "voltis/http";

public async asset(context: Context): Promise<HttpResponse>
{
    // A fingerprinted static asset: cacheable by anyone, for a year, and it
    // never changes within that window.
    return context.response
        .json(assetManifest)
        .cacheControl(CacheControl.public().maxAge(31536000).immutable());
}
```

Construction starts from a cacheability factory and chains additional directives. Every method returns a **new** instance — the builder is immutable, like the other header value objects.

| Builder | Directive | Meaning |
| --- | --- | --- |
| `CacheControl.public()` | `public` | Any cache may store it, including shared (proxy / CDN) caches. Never applies to a response that sets a cookie or reads the session: see below. |
| `CacheControl.private()` | `private` | Only a private (browser) cache may store it; shared caches must not. |
| `CacheControl.noStore()` | `no-store` | No cache may store any part of the response. The strongest directive. |
| `CacheControl.noCache()` | `no-cache` | May be stored, but must be revalidated with the origin before reuse. |
| `CacheControl.empty()` | — | Start with no cacheability directive (build an arbitrary combination). |
| `.maxAge(seconds)` | `max-age=N` | Freshness lifetime in seconds. |
| `.sharedMaxAge(seconds)` | `s-maxage=N` | Freshness lifetime for shared caches, overriding `max-age` for them. |
| `.mustRevalidate()` | `must-revalidate` | Once stale, must revalidate; must not serve stale on origin failure. |
| `.proxyRevalidate()` | `proxy-revalidate` | `must-revalidate`, but for shared caches only. |
| `.noTransform()` | `no-transform` | Caches/proxies must not transform the payload (e.g. recompress images). |
| `.immutable()` | `immutable` | The body will not change in its freshness lifetime — no revalidation on reload. |
| `.staleWhileRevalidate(seconds)` | `stale-while-revalidate=N` | May serve stale for `N`s while revalidating in the background. |
| `.staleIfError(seconds)` | `stale-if-error=N` | May serve stale for `N`s when revalidation errors. |

For the very common "this response carries sensitive data, never store it" case, `response.noStore()` is a shortcut for `cacheControl(CacheControl.noStore())`:

```typescript
return context.response.json(account).noStore();   // Cache-Control: no-store
```

To cache a response at a CDN alone, and not in browsers, use `response.cdnCacheControl(...)`. It takes the same builder and sets `CDN-Cache-Control` (RFC 9213), leaving `Cache-Control` at its private default:

```typescript
return context.response.html(page).cdnCacheControl(CacheControl.public().maxAge(300));
```

### A response for one visitor is never shared

A response built for one visitor can never be stored by a shared cache, whatever cache headers your code gave it: a shared cache that stored it would hand one visitor's cookie or data to the next. A response is built for one visitor when:

- it sets any cookie;
- its request read or wrote the session;
- it carries the session's CSRF token, in its `X-CSRF-Token` header;
- its route loaded the signed-in user, as every route in the web group does, a guest's request included;
- your code marked it with `response.forbidSharedCaching()`.

As the response is finalised, the framework:

- removes `public`, `s-maxage` and `proxy-revalidate` from its `Cache-Control`, and adds `private`;
- removes every header a CDN reads in place of `Cache-Control`: `CDN-Cache-Control` and each vendor's form of it, `Surrogate-Control`, `Edge-Control` and `X-Accel-Expires`;
- logs a warning on the `HTTP` channel, once per route, naming the route, when your code had declared the response cacheable by shared caches.

A response that carries the session's own cookie leaves as `private, no-store`, and one that used the session, or carries its CSRF token, carries `Vary: Cookie` ([Sessions — Security](../../session/security.md#caching)). For a response personalised some other way, such as by an `Authorization` header, call `response.forbidSharedCaching()` to give it the same protection. The mark cannot be taken back, and an error rendered in the response's place keeps it.

No header can stop a CDN that is configured to ignore the origin's cache headers, so a "cache everything" rule at the CDN must leave out every route that sets a cookie or runs the session or auth middleware, which is every route in the web group.

A few behaviours worth knowing:

- **Directives emit in a fixed order**, regardless of the order you add them, so the header is deterministic (`public, max-age=3600, immutable`).
- **`delta-seconds` values are validated strictly.** `maxAge`, `sharedMaxAge`, `staleWhileRevalidate`, and `staleIfError` require a non-negative integer (RFC 9111 §1.2.2); a negative, fractional, or non-finite value throws [`InvalidCacheDirectiveError`](#errors) rather than being silently floored.
- **Contradictory combinations are emitted verbatim.** The builder does not police nonsensical pairs (e.g. `no-store, max-age=60`) — directive semantics are left to the caches that read them.
- These methods only **emit** the header. Voltis is the origin server, so there is nothing further to "implement" for `max-age`, `immutable`, and friends — the downstream caches act on the directive.

---

## Caching pages at a CDN

A site with public pages, such as articles anyone can read, can cache them at its CDN while every page built for one visitor stays private. The guard above never stands in the way of that, provided the public pages carry nothing of one visitor's.

### What the guard narrows, and what it leaves alone

The guard narrows a response only when it **sets** a cookie (a `Set-Cookie` header), when its request **used the session** or it **carries the session's CSRF token**, when its route **loads the signed-in user**, or when your code **marked it** with `forbidSharedCaching()`. It leaves alone:

- **Cookies the browser sends.** An analytics, theme or consent cookie arriving with a request does not make the page private.
- **A guest who only reads, on a route that loads no user.** A visitor with no session gets none from reading pages: no cookie is sent, and nothing is narrowed. A route in the web group is different: `LoadAuthenticatedUserMiddleware` marks every response of such a route private, a guest's included, since what the route answers can depend on who asked.
- **One cache entry for everyone.** `Vary: Cookie` is added only when the session was used or its token sent, so a page that never touches the session keeps a single entry at the CDN for every visitor.

### Why no cookie may be cached, whatever it holds

A shared cache that stores a response with a `Set-Cookie` replays that cookie to every later visitor. That is never harmless, even for a cookie with nothing secret in it: one visitor's theme becomes everyone's, every visitor gets the same tracking ID, and one visitor's consent is applied to all. It is a correctness rule as much as a security one, and common shared caches refuse to store such a response by default too. No cookie can be marked as shareable.

### Keeping pages cacheable

- **Register a page everyone may share outside the web group.** The web group loads the signed-in user, which makes every response of its routes private. A public article has no need of a session or a user, so its route takes neither.
- **Set a preference cookie only on the request that changes it,** usually a POST, never on every page view. The page itself then sets no cookie, and stays cacheable.
- **Set analytics and consent cookies in the browser,** from a script, rather than from the server's response.
- **Fetch what is personal separately,** such as a greeting, a basket count or a form's CSRF token, from a request that is not cached, and leave the page itself the same for everyone.
- **Cache at the CDN alone with `cdnCacheControl()`,** keeping browsers on the private default, so a page can be purged at the CDN without waiting on browser caches:

```typescript
// Illustrative — a controller action rendering a public article
return context.response
    .html(page)
    .cdnCacheControl(CacheControl.public().maxAge(300));
```

When a page you meant to be cacheable turns out to be built for one visitor, the framework narrows it and logs a warning on the `HTTP` channel naming its route, once per route, so the log shows which page stopped being cacheable:

```
A response declared cacheable by shared caches was built for one visitor, so its cache headers were narrowed to private: it set a cookie, read the session, carried the session's CSRF token, loaded the signed-in user, or was marked with forbidSharedCaching(). …
```

A page that shows who is signed in, such as an account name in its header, can still be cached at a CDN: the page is the same for everyone, and its script asks a route in the web group for the user. [Authentication recipes — A public page cached at a CDN](../../auth/recipes.md#a-public-page-cached-at-a-cdn) shows it, with what cannot be done.

### What sits outside the framework

A CDN rule that ignores the origin's headers, such as "cache everything", or one that strips `Set-Cookie` so it can cache the body, overrides everything above. Such rules are the CDN operator's choice, and no header the framework sends can make them safe: leave every route that sets a cookie or runs the session or auth middleware, which is every route in the web group, out of them.

---

## Errors

Both validators throw a typed error when given a value they cannot represent, rather than emitting a corrupt header:

| Error | Thrown by | When |
| --- | --- | --- |
| `InvalidEntityTagError` | `response.etag(...)` | The ETag value contains a character illegal in an entity-tag. |
| `InvalidCacheDirectiveError` | `CacheControl.maxAge(...)` etc. | A `delta-seconds` argument is not a non-negative integer. |

Both extend `HttpHeaderError`, a module-level base that extends `Error` directly (these are library / mechanism failures, not HTTP-status responses — see the [Result usage taxonomy](../../utilities/result.md)). A userland catch-all matches the whole family via prototype-chain dispatch:

```typescript
import { HttpHeaderError } from "voltis/http";

// In bootstrap/HttpKernel.ts exceptionHandlers:
//   { exceptions: [HttpHeaderError], handler: MyHeaderErrorHandler }
```

These are programmer errors — they signal a bad value passed at the call site — so they throw rather than returning a `Result`.

---

## What's not in the framework yet

- **Automatic ETag generation** — a kernel-level middleware that hashes the response body, injects the `ETag`, and short-circuits matching `If-None-Match` requests to a `304` automatically. *Not yet implemented*; the manual `etag()` / `isNotModified()` / `notModified()` primitives on this page are the building blocks it will use. It can only ever apply to buffered bodies — a streamed body does not exist when headers commit (see [Streamed responses](#streamed-responses)).
- **Write preconditions (`If-Match` / `If-Unmodified-Since` → `412 Precondition Failed`)** — the framework evaluating an unsafe write's precondition headers itself ("only apply my update if the resource still matches the version I last saw"). *Not yet implemented*. The same `EntityTag` machinery (including strong comparison) is already in place for it. Optimistic locking itself ships in the database layer: a table's `versionColumn` option makes a commit's save require the version it loaded, and `versionOf()` / `expectVersion()` carry a version across requests through an `ETag` and an `If-Match` you compare by hand, a stale one answered with `409 Conflict` rather than `412` — see [Optimistic locking — Versions over HTTP](../../database/orm/optimistic-locking.md#versions-over-http--etag-and-if-match).
- **An application cache store** — a general-purpose key-value `Cache` with drivers (in-memory, file, Redis) and TTLs. A separate module, unrelated to the HTTP cache-response headers on this page. *Not yet implemented*.

---

## Related

- [Static files](./static-files.md) — the cache headers a file of `public/` is sent with, and why `/build/` may be kept for a year.
- [Headers](./headers.md) — `response.lastModified()` / `expires()` / `date()`, the auto-stamped `Date` header, and `request.tryDateHeader()` for reading conditional request headers.
- [Response](./response.md) — the full `context.response` builder these methods live on.
- [The Vary header](./vary.md) — why a `304` must carry `Vary`, the accumulating `response.vary()` API, and the `Accept` / `Origin` values content negotiation and CORS set automatically.
- [HTTP-date headers](../../datetime/http-dates.md) — the RFC 7231 parser/emitter on `Instant` that backs `Last-Modified` and `If-Modified-Since`, with the strict-validation rationale.
- [CORS](./cors.md) — sets `Vary`, which `notModified()` deliberately preserves on a `304`.
- [Production builds](../../deployment/production-builds.md) — the minification rules; `CacheControl` and `EntityTag` are minification-safe value types.
- [Optimistic locking](../../database/orm/optimistic-locking.md) — a row's version as the validator for unsafe writes: `versionOf()` into an `ETag`, `expectVersion()` against the `If-Match` that comes back.
- [Sessions — Security](../../session/security.md#caching) — why a response that used the session is never shared, and the session cookie's own `no-store`.
- [Authentication recipes — A public page cached at a CDN](../../auth/recipes.md#a-public-page-cached-at-a-cdn) — a public page on a site with signed-in users.
- [Cookies](./cookies.md) — the cookies whose `Set-Cookie` makes a response private.
