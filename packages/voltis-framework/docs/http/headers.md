# HTTP headers

Voltis exposes request and response headers through the standard `Headers` interface, with one specialised accessor on top: `request.tryDateHeader(name)` for any header whose wire format is the RFC 7231 §7.1.1.1 HTTP-date. The framework also auto-stamps the `Date` response header on every outbound response per RFC 7231 §7.1.1.2.

This page covers the date-header accessor, the auto-stamp, and how to set the other date-bearing headers (`Last-Modified`, `Expires`) from a controller. For the underlying parser and emitter see [HTTP-date headers](../datetime/http-dates.md).

---

## At a glance

- `request.header(name)` and `request.hasHeader(name)` return raw header values — same shape as `Headers.get(name)`.
- `request.tryDateHeader(name)` parses any RFC 7231 date header (`Date`, `Last-Modified`, `If-Modified-Since`, `If-Unmodified-Since`, `Expires`) into a typed `Instant`. Returns `Result<Instant | null, InvalidHttpDateError>` — three distinct outcomes for absent / parsed / malformed.
- The `Date` response header is auto-stamped on every outbound response — userland never has to remember it. A handler that sets `Date` explicitly keeps its value.
- Other date-bearing response headers (`Last-Modified`, `Expires`, etc.) are set manually by calling `response.setHeader(name, instant.toHttpDate())`. The framework can't auto-stamp them because only the handler knows when its resource was last modified.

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
import { BadRequestException, type Context, type HttpResponse, HttpStatus } from 'voltis/http';

public async show(context: Context): Promise<HttpResponse>
{
    const post = await this.posts.find(context.request.params.id);

    const ifModifiedSinceResult = context.request.tryDateHeader('If-Modified-Since');

    if (ifModifiedSinceResult.isError())
    {
        throw new BadRequestException('Malformed If-Modified-Since header.');
    }

    const ifModifiedSince = ifModifiedSinceResult.value;

    if (ifModifiedSince !== null && !post.updatedAt.isAfter(ifModifiedSince))
    {
        return context.response.empty(HttpStatus.NOT_MODIFIED);  // 304
    }

    return context.response
        .json(post)
        .setHeader('Last-Modified', post.updatedAt.toHttpDate());
}
```

The header lookup is case-insensitive (per standard `Headers` semantics), so `tryDateHeader('Date')`, `tryDateHeader('date')`, and `tryDateHeader('DATE')` all behave identically.

### Strict validation closes the silent-overflow attack surface

The accessor delegates to [`Instant.tryFromHttpDate`](../datetime/http-dates.md#strict-validation--the-security-relevant-difference-from-new-datestring), which rejects out-of-range fields (`Nov 32`, `Feb 30` in a non-leap year, hour `25`) rather than silently rolling them. A peer cannot launder a different instant through the parser by overflowing a field:

```typescript
// A malicious header value:
//   If-Modified-Since: Mon, 30 Feb 1994 08:49:37 GMT
// would silently parse to 1994-03-02 through native `new Date(...)`.
// `tryDateHeader` returns Result.error instead.
```

This is why the framework provides its own parser rather than reaching for `new Date(...)`. See [HTTP-date headers](../datetime/http-dates.md#why-a-dedicated-parser-rather-than-new-datestring).

---

## The `Date` response header is auto-stamped

RFC 7231 §7.1.1.2: *"An origin server MUST send a Date header field in all responses."* Bun's HTTP layer follows the Fetch API and does not auto-add server-only headers like `Date`, so the framework handles this in `HttpKernel.finaliseResponse` — every outbound response gets a `Date` header set to the current `Clock.now()` rendered in `IMF-fixdate` form.

```typescript
// Every response — success, 404, redirects, error renderings — emerges with:
//   Date: Sat, 15 Jun 2024 12:00:00 GMT
```

Two practical consequences:

1. **The value is captured at response finalisation, not at request entry.** A long-running handler that completes seconds after the request arrived will stamp the moment the response was sent, which matches every HTTP intermediary's expectation.
2. **It reads through the `Clock` facade.** Tests can `Clock.freeze(...)` and assert on the exact header value without monkey-patching the date. See [Clock and testing](../datetime/clock-and-testing.md).

### Overriding the auto-stamp

If a handler sets `Date` explicitly (e.g. echoing back an upstream response, proxying, or pinning a specific value in a test), the framework leaves it alone. The RFC's MUST clause only requires *a* Date header, not the framework's own reading of the clock — userland intent always wins.

```typescript
public async proxy(context: Context): Promise<HttpResponse>
{
    const upstream = await this.fetchUpstream();

    return context.response
        .text(upstream.body)
        .setHeader('Date', upstream.dateHeader);  // wins over the auto-stamp
}
```

---

## Setting `Last-Modified`, `Expires`, and other date response headers

The framework cannot auto-set these — only the handler knows when its resource was last modified or when it expires. The pattern is one call:

```typescript
public async show(context: Context): Promise<HttpResponse>
{
    const post = await this.posts.find(context.request.params.id);

    return context.response
        .json(post)
        .setHeader('Last-Modified', post.updatedAt.toHttpDate())
        .setHeader('Expires',        post.expiresAt.toHttpDate());
}
```

[`Instant.toHttpDate()`](../datetime/http-dates.md#instanttohttpdate) returns the `IMF-fixdate` form required by RFC 7231 §7.1.1.2.

### What's not in the framework yet

- **Automatic `Last-Modified` from a `Resource` or `Repository` convention** — deferred. The current API requires the controller to set it.
- **Conditional-request middleware** — `If-Modified-Since` → 304, `If-Unmodified-Since` → 412 short-circuits per RFC 7232 are not yet a built-in middleware. The example above shows how to implement the 304 case manually in a handler. A dedicated middleware (combined with ETag support) is planned.
- **`Cache-Control` header helpers** — the modern preferred form for caching policy. Planned alongside the conditional-request work.

---

## See also

- [HTTP-date headers](../datetime/http-dates.md) — the parser and emitter on `Instant`, plus the three RFC 7231 wire formats and validation rules.
- [Clock and testing](../datetime/clock-and-testing.md) — `Clock.freeze(...)` for deterministic `Date` header values in tests.
- [Exceptions](../core-concepts/exceptions.md) — `BadRequestException` for translating `InvalidHttpDateError` to a 400 response.
- [Result](../utilities/result.md) — the discipline `tryDateHeader` follows.
