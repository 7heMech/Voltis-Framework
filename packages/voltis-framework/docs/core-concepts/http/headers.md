# HTTP headers

Voltis exposes request and response headers through the standard `Headers` interface, with two specialised request accessors on top: `request.tryDateHeader(name)` for any header whose wire format is the RFC 7231 §7.1.1.1 HTTP-date, and `request.bearerToken()` for the `Authorization: Bearer` credential. The framework also auto-stamps the `Date` response header on every outbound response per RFC 7231 §7.1.1.2.

This page covers the date-header accessor, the auto-stamp, and how to set the other date-bearing headers (`Last-Modified`, `Expires`) from a controller. For the underlying parser and emitter see [HTTP-date headers](../../datetime/http-dates.md).

---

## At a glance

- `request.header(name)` and `request.hasHeader(name)` return raw header values — same shape as `Headers.get(name)`.
- `request.tryDateHeader(name)` parses any RFC 7231 date header (`Date`, `Last-Modified`, `If-Modified-Since`, `If-Unmodified-Since`, `Expires`) into a typed `Instant`. Returns `Result<Instant | null, InvalidHttpDateError>` — three distinct outcomes for absent / parsed / malformed.
- `request.bearerToken()` extracts the token from an `Authorization: Bearer <token>` header, or `null` when the header is absent, uses a non-`Bearer` scheme, or carries no token.
- The `Date` response header is auto-stamped on every outbound response — userland never has to remember it. A handler that sets `Date` explicitly keeps its value.
- Typed response setters cover the date-bearing response headers: `response.lastModified(instant)`, `response.expires(instant)`, `response.date(instant)`. Each takes an `Instant` and emits the RFC 7231 IMF-fixdate form. Fluent — returns `this`.

---

## Reading date headers — `request.tryDateHeader(name)`

The accessor distinguishes three outcomes in one `Result`:

| Outcome | Meaning |
|---|---|
| `Result.ok(null)` | The header is absent. |
| `Result.ok(instant)` | The header parsed cleanly. |
| `Result.error(InvalidHttpDateError)` | The header was present but malformed. |

Distinguishing "not sent" from "sent but malformed" matters for conditional-request middleware. RFC 7232 treats `If-Modified-Since` very differently in the two cases — a malformed value is usually ignored by caches, but a sane framework should signal the parse failure to the caller (and choose whether to 400 or fall back).

```typescript
// Illustrative — PostController's show action, over the Blog module's PostRepository
import { type Context, type HttpResponse, HttpStatus } from 'voltis/http';
import { Instant } from 'voltis/datetime';
import { v } from 'voltis/validation';

public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.findOrFail(id);

    const ifModifiedSinceResult = context.request.tryDateHeader('If-Modified-Since');

    if (ifModifiedSinceResult.isError())
    {
        // The framework's default exception handler maps
        // InvalidHttpDateError to a 400 Bad Request automatically —
        // re-throwing the typed error is enough. See
        // "Malformed date headers" below.
        throw ifModifiedSinceResult.error;
    }

    const ifModifiedSince = ifModifiedSinceResult.value;

    // An HTTP-date carries whole seconds, so compare at that precision.
    const lastModified = Instant.fromEpochSeconds(Math.floor(post.updatedAt.toEpochSeconds()));

    if (ifModifiedSince !== null && lastModified.isAfter(ifModifiedSince) === false)
    {
        return context.response.empty(HttpStatus.NOT_MODIFIED);  // 304
    }

    return context.response
        .json({ data: { id: post.id, title: post.title, body: post.body } })
        .lastModified(post.updatedAt);
}
```

`post.updatedAt` is the `updatedAt` column the `timestamps` option stamps when the row is inserted and whenever a save changes it, an `Instant` with milliseconds; `Last-Modified` and `If-Modified-Since` carry whole seconds, which is why the comparison drops the milliseconds first ([Timestamps](../../database/orm/timestamps.md)).

> This hand-rolls the `304` to demonstrate `tryDateHeader`. For everyday conditional GETs, the higher-level `response.isNotModified()` / `response.notModified()` primitives evaluate `If-None-Match` *and* `If-Modified-Since` for you (and add `ETag` support) — see [Caching and conditional requests](./caching.md). Reach for `tryDateHeader` directly when you need the parsed `Instant` for custom logic, as shown here.

The header lookup is case-insensitive (per standard `Headers` semantics), so `tryDateHeader('Date')`, `tryDateHeader('date')`, and `tryDateHeader('DATE')` all behave identically.

### Malformed date headers — the framework maps `InvalidHttpDateError` to 400 by default

A peer-supplied malformed date header is the peer's problem, not the server's. The framework's `DefaultExceptionHandler` maps `InvalidHttpDateError` to `400 Bad Request` automatically — so a handler that re-throws the error (or calls `.unwrap()` on the failing `Result`) produces a clean 400 response without any userland exception handler.

```json
{
  "code": "invalid-http-date",
  "message": "400 Input \"definitely not a date\" is not a valid RFC 7231 HTTP-date (IMF-fixdate, RFC 850, or asctime)."
}
```

The mapping is registered alongside the other channel-agnostic-error mappings (`ValidationException → 422`, etc.) — it's a framework default, not something you opt into.

Three practical consequences:

1. **You don't need a custom `HttpExceptionHandler` for malformed date headers.** Re-throwing the typed error is sufficient — the framework handles the translation.
2. **The error is not logged at ERROR level.** 4xx responses are the peer's problem; logging every malformed inbound date header at ERROR would flood production. The suppression matches the existing rule for `HttpException` subclasses with `statusCode < 500` and for `ValidationException`.
3. **You can still override it.** Register a userland `HttpExceptionHandler` for `InvalidHttpDateError` in your `bootstrap/HttpKernel.ts` and it will run before the framework default — useful if you want a different response shape or different logging behaviour.

The framework does **not** pre-emptively parse incoming date headers and reject malformed values. The header is only parsed when the controller actually reads it via `tryDateHeader(...)` — pre-emptive rejection would change behaviour for clients sending malformed `Date` values that the controller never reads, which breaks interop for no real safety gain.

### Strict validation closes the silent-overflow attack surface

The accessor delegates to [`Instant.tryFromHttpDate`](../../datetime/http-dates.md#strict-validation--the-security-relevant-difference-from-new-date), which rejects out-of-range fields (`Nov 32`, `Feb 30` in a non-leap year, hour `25`) rather than silently rolling them. A peer cannot launder a different instant through the parser by overflowing a field:

```typescript
// A malicious header value:
//   If-Modified-Since: Mon, 30 Feb 1994 08:49:37 GMT
// would silently parse to 1994-03-02 through native `new Date(...)`.
// `tryDateHeader` returns Result.error instead.
```

This is why the framework provides its own parser rather than reaching for `new Date(...)`. See [HTTP-date headers](../../datetime/http-dates.md#why-a-dedicated-parser-rather-than-new-datestring).

---

## Reading the bearer token — `request.bearerToken()`

`request.bearerToken()` pulls the credential out of an `Authorization: Bearer <token>` header, returning the token string or `null`:

```typescript
const token = context.request.bearerToken();
// → "abc123" for `Authorization: Bearer abc123`, or null when the header
//   is absent, carries a non-Bearer scheme, or has no token.
```

It is strict about what counts as a usable token and lenient about the formatting RFC 7235 permits:

| `Authorization` header | `bearerToken()` |
|---|---|
| `Bearer abc123` | `"abc123"` |
| `bearer abc123` / `BEARER abc123` | `"abc123"` — the scheme is case-insensitive (RFC 7235 §2.1) |
| `Bearer    abc123` | `"abc123"` — repeated `1*SP` whitespace is tolerated |
| *(absent)* | `null` |
| `Basic dXNlcjpwYXNz` | `null` — a non-`Bearer` scheme is not a bearer token |
| `Bearer` *(no token)* | `null` — never an empty string |

`null` is the single "no usable token" signal: absent header, wrong scheme, and empty token all collapse to it, so a caller only checks for `null` before using the value. It extracts the token and carries no notion of validity or identity: the Auth module signs people in through the session, and verifying a bearer token, for a mobile app or another server, is [not here yet](../../auth/not-here-yet.md). Until then, a route that accepts one checks it itself.

---

## The `Date` response header is auto-stamped

RFC 7231 §7.1.1.2: *"An origin server MUST send a Date header field in all responses."* Bun's HTTP layer follows the Fetch API and does not auto-add server-only headers like `Date`, so the framework handles this in `HttpKernel.finaliseResponse` — every outbound response gets a `Date` header set to the current `Clock.now()` rendered in `IMF-fixdate` form. The same finalisation step also stamps the [default security response headers](./security-headers.md) (`X-Content-Type-Options`, `X-Frame-Options`, and friends), with the same set-if-absent, userland-wins semantics described below.

```typescript
// Every response — success, 404, redirects, error renderings — emerges with:
//   Date: Sat, 15 Jun 2024 12:00:00 GMT
```

Two practical consequences:

1. **The value is captured at response finalisation, not at request entry.** A long-running handler that completes seconds after the request arrived will stamp the moment the response was sent, which matches every HTTP intermediary's expectation.
2. **It reads through the `Clock` facade.** Tests can `Clock.freeze(...)` and assert on the exact header value without monkey-patching the date. See [Clock and testing](../../datetime/clock-and-testing.md).

### Overriding the auto-stamp

If a handler sets `Date` explicitly (e.g. echoing back an upstream response, proxying, or pinning a specific value in a test), the framework leaves it alone. The RFC's MUST clause only requires *a* Date header, not the framework's own reading of the clock — userland intent always wins.

```typescript
public async proxy(context: Context): Promise<HttpResponse>
{
    const upstream = await this.fetchUpstream();

    return context.response
        .text(upstream.body)
        .date(upstream.timestamp);  // wins over the auto-stamp
}
```

---

## Setting `Last-Modified`, `Expires`, and overriding `Date`

The framework cannot auto-set `Last-Modified` or `Expires` — only the handler knows when its resource was last modified or when it expires. Three typed setters cover the date-bearing response headers, each taking an `Instant` and emitting the RFC 7231 IMF-fixdate form:

| Method | Header | RFC |
|---|---|---|
| `response.lastModified(instant)` | `Last-Modified` | RFC 7232 §2.2 |
| `response.expires(instant)` | `Expires` | RFC 7234 §5.3 |
| `response.date(instant)` | `Date` | RFC 7231 §7.1.1.2 (override of auto-stamp) |

```typescript
// Illustrative — PostController's show action, over the Blog module's PostRepository
import type { Context, HttpResponse } from 'voltis/http';
import { Instant } from 'voltis/datetime';
import { v } from 'voltis/validation';

public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.findOrFail(id);

    return context.response
        .json({ data: { id: post.id, title: post.title, body: post.body } })
        .lastModified(post.updatedAt)
        .expires(Instant.now().plus({ minutes: 5 }));
}
```

The setters are fluent (return `this`), so they chain after the body setters. Taking `Instant` directly rather than a string means call sites can't accidentally pass an ISO 8601 value where IMF-fixdate is required — the conversion is the setter's responsibility, not the caller's.

`response.date(instant)` is rarely needed because the kernel auto-stamps `Date` on every response. Use it when a specific value is required — proxying an upstream response, echoing back a partner system's timestamp, or pinning the header from a test fixture.

### Underneath the setters

The three methods are conveniences on top of `Headers.set` and [`Instant.toHttpDate`](../../datetime/http-dates.md#instanttohttpdate). Equivalent to:

```typescript
context.response.setHeader('Last-Modified', post.updatedAt.toHttpDate());
```

The typed setters are preferred at call sites because they're discoverable via autocomplete, type-check the `Instant` input, and eliminate the "I forgot `.toHttpDate()`" failure mode.

### What's not in the framework yet

- **Automatic `Last-Modified` from a resource or a repository** — *Not yet implemented*. The controller calls `response.lastModified(...)` itself.
- **Automatic conditional-request middleware** — a kernel-level middleware that generates ETags and short-circuits matching requests to a `304` without the handler asking. *Not yet implemented*. The manual primitives that do this today — `response.etag()`, `response.isNotModified()`, `response.notModified()`, and the `CacheControl` builder — are documented in [Caching and conditional requests](./caching.md).
- **Write preconditions (`If-Match` / `If-Unmodified-Since` → `412`)** — evaluating an unsafe write's precondition headers in the framework, per RFC 9110 §13, and answering a failed one with `412`. *Not yet implemented*. Optimistic locking itself ships in the database layer: a table's `versionColumn` option, with `versionOf()` and `expectVersion()` to carry a version through an `ETag` and an `If-Match` you compare by hand, and a `409 Conflict` when it no longer stands — see [Optimistic locking — Versions over HTTP](../../database/orm/optimistic-locking.md#versions-over-http--etag-and-if-match).
- **`Retry-After`** — a typed setter, taking an `Instant` for the date form and a number of seconds for the delta-seconds form, is *Not yet implemented*; it lands with the throttling/rate-limit work, where the dual format makes sense.

---

## Related

- [Security response headers](./security-headers.md) — the other automatic stamp in the same finalisation step: the secure-by-default header set, its config block, and the per-route opt-out.
- [Caching and conditional requests](./caching.md) — `ETag`, the `isNotModified()` / `notModified()` 304 primitives, and the `CacheControl` builder that build on these date headers.
- [HTTP-date headers](../../datetime/http-dates.md) — the parser and emitter on `Instant`, plus the three RFC 7231 wire formats and validation rules.
- [Clock and testing](../../datetime/clock-and-testing.md) — `Clock.freeze(...)` for deterministic `Date` header values in tests.
- [Optimistic locking](../../database/orm/optimistic-locking.md) — the `versionColumn` option and `versionOf()` / `expectVersion()`, carried through `ETag` and `If-Match` by hand until write preconditions ship.
- [Exceptions](../exceptions.md) — `BadRequestException` for translating `InvalidHttpDateError` to a 400 response.
- [Result](../../utilities/result.md) — the discipline `tryDateHeader` follows.
- [Request](./request.md) — the typed query/body/route-param accessors and the full request input surface.
