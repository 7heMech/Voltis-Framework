# HTTP-date headers

RFC 7231 §7.1.1.1 defines the wire format used by every date-bearing HTTP header — `Date`, `Last-Modified`, `If-Modified-Since`, `If-Unmodified-Since`, `Expires`, and the `Expires=` attribute on cookies (RFC 6265). Voltis exposes the format as a first-class parser and emitter on `Instant`, so reading and writing those headers is a single typed call rather than a `new Date(string)` detour with silent-overflow risk.

This page covers the three `Instant` methods that parse and emit HTTP-date values. For the HTTP-side accessors (`request.tryDateHeader(name)`, response auto-stamping) see [HTTP request headers](../core-concepts/http/headers.md).

---

## At a glance

- `Instant.fromHttpDate(input)` parses a trusted HTTP-date string and returns an `Instant`. Throws `InvalidHttpDateError` on parse failure.
- `Instant.tryFromHttpDate(input)` is the `Result`-returning variant — use it for peer-supplied header values where parse failure is a normal outcome that should map to `400 Bad Request`, not an unhandled throw.
- `instant.toHttpDate()` emits the modern `IMF-fixdate` form, which RFC 7231 §7.1.1.2 mandates for outbound traffic.
- The parser accepts all three RFC 7231 wire formats — `IMF-fixdate`, `RFC 850`, `asctime` — for backwards compatibility with very old origin servers. The framework only ever emits the modern form.
- Strict calendar/clock validation: an out-of-range day-of-month (`Nov 32`), an invalid Feb-29 in a non-leap year, an hour of `25`, etc. all surface as `InvalidHttpDateError` rather than silently rolling to a different instant.

---

## The three accepted wire formats

RFC 7231 §7.1.1.1 requires recipients to accept three historical formats. The framework only generates the modern `IMF-fixdate`, but real-world HTTP traffic still carries the obsolete forms — the parser handles all three transparently.

| Format | Example | When you'll see it |
|---|---|---|
| `IMF-fixdate` (modern) | `Sun, 06 Nov 1994 08:49:37 GMT` | Almost everything. The only form RFC 7231 §7.1.1.2 permits senders to generate. |
| `RFC 850` (obsolete) | `Sunday, 06-Nov-94 08:49:37 GMT` | Older origin servers; two-digit-year windowing per RFC 6265 (00-69 → 20xx, 70-99 → 19xx). |
| `asctime` (obsolete) | `Sun Nov  6 08:49:37 1994` | Inherited from the C library's `asctime(3)`. Single-digit days are space-padded. |

All three encode UTC — there is no zone or offset field. The resulting `Instant` is the UTC moment the wall-clock fields name.

---

## Parsing HTTP-date strings

### `Instant.fromHttpDate(input)` — the throwing variant

Use for **trusted input**: fixtures, test setup, internal echoes, anything where a malformed value is exceptional and should crash loudly.

```typescript
import { Instant } from 'voltis/datetime';

const instant = Instant.fromHttpDate('Sun, 06 Nov 1994 08:49:37 GMT');
// → Instant for 1994-11-06T08:49:37.000Z

Instant.fromHttpDate('garbage');
// → throws InvalidHttpDateError
```

### `Instant.tryFromHttpDate(input)` — the `Result` variant

Use for **peer-supplied input** — any HTTP header that came in from a client. Returns `Result<Instant, InvalidHttpDateError>` so middleware can branch to `400 Bad Request` without an unhandled throw escaping into the framework's default `500` path.

```typescript
// Illustrative — assumes headerValue, a header's raw string
import { Instant } from 'voltis/datetime';
import { BadRequestException } from 'voltis/http';

const result = Instant.tryFromHttpDate(headerValue);

if (result.isError())
{
    // result.error is InvalidHttpDateError — translate to 400 here
    throw new BadRequestException('Malformed date header.');
}

const instant = result.value;
```

In HTTP request handlers you typically don't call this directly — `request.tryDateHeader(name)` wraps both the header lookup and the parse step. See [HTTP request headers](../core-concepts/http/headers.md).

### Strict validation — the security-relevant difference from `new Date(...)`

The parser **rejects** field values that fall outside the calendar/clock range. Native `Date.parse` would silently roll them:

```typescript
// Native Date silently rolls overflow:
new Date('Mon, 30 Feb 1994 08:49:37 GMT').toISOString();
// → '1994-03-02T08:49:37.000Z'  (silently became March 2)

new Date('Sun, 06 Nov 1994 25:00:00 GMT').toISOString();
// → '1994-11-07T01:00:00.000Z'  (silently became next day)

// Voltis rejects both:
Instant.tryFromHttpDate('Mon, 30 Feb 1994 08:49:37 GMT').isError();  // → true
Instant.tryFromHttpDate('Sun, 06 Nov 1994 25:00:00 GMT').isError();  // → true
```

This matters because caller-controlled HTTP headers reach the parser directly. A peer sending `If-Modified-Since: Mon, 30 Feb 1994 08:49:37 GMT` could otherwise coerce conditional-cache logic into a March 2 comparison anchor — letting an attacker shift cache semantics by hours or days through a header that looks malformed but actually validates. The strict check closes that path.

### Deliberate tolerance — day-of-week mismatch

RFC 7231 §7.1.1.1 encourages recipients to be robust. Many real origin servers and older caches generate HTTP-date values with the wrong day-of-week label (a long-standing bug in legacy implementations), so the parser **accepts** them — it relies on the date fields, not the day-of-week label:

```typescript
// 1994-11-06 was a Sunday. The parser still accepts "Mon" and produces the Sunday instant.
const instant = Instant.fromHttpDate('Mon, 06 Nov 1994 08:49:37 GMT');
// → Instant for 1994-11-06T08:49:37.000Z
```

Rejecting on day-of-week mismatch would break interop with a meaningful chunk of the live web. The calendar/clock validation already catches the actually-dangerous overflow cases.

---

## Emitting HTTP-date strings

### `instant.toHttpDate()`

Returns the `IMF-fixdate` form. RFC 7231 §7.1.1.2: "A sender that generates HTTP-date values MUST generate them in the IMF-fixdate format."

```typescript
import { Instant } from 'voltis/datetime';

Instant.fromIso('1994-11-06T08:49:37Z').toHttpDate();
// → 'Sun, 06 Nov 1994 08:49:37 GMT'
```

The wire format is **second-precision**. Sub-second values truncate (not round):

```typescript
Instant.fromIso('1994-11-06T08:49:37.999Z').toHttpDate();
// → 'Sun, 06 Nov 1994 08:49:37 GMT'
```

This is the format expected by every HTTP-date header you'll emit:

```typescript
// Illustrative — PostController's show action, as on Resources
const id = await context.request.paramAs('id', v.number().integer().positive());
const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

return context.response
    .json({ data: PostResource.make(post) })
    .setHeader('Last-Modified', post.updatedAt.toHttpDate());
```

`post.updatedAt` is an `Instant`, which the framework stamps from the bound clock on a table declared with the `timestamps` option — [ORM — Timestamps](../database/orm/timestamps.md) says when. The body goes out through a [resource](../core-concepts/http/resources.md), which chooses the fields a client sees, rather than the row itself.

The framework auto-stamps the `Date` response header for you — see [HTTP request headers](../core-concepts/http/headers.md#the-date-response-header-is-auto-stamped). You don't need to set it manually.

---

## Errors — `InvalidHttpDateError`

Parse failures surface as `InvalidHttpDateError`, which extends [`DateTimeError`](./index.md) — so a catch-all userland handler `{ exceptions: [DateTimeError], handler: ... }` matches it automatically via prototype-chain dispatch.

```typescript
// Illustrative — assumes headerValue, a header's raw string
import { Instant, InvalidHttpDateError } from 'voltis/datetime';

const result = Instant.tryFromHttpDate(headerValue);

if (result.isError())
{
    console.log(result.error.input);    // → the offending input string
    console.log(result.error.code);     // → 'invalid-http-date'
    console.log(result.error.message);  // → 'Input "..." is not a valid RFC 7231 HTTP-date (IMF-fixdate, RFC 850, or asctime).'
}
```

The error is intentionally distinct from `InvalidIsoStringError` — HTTP-date is not ISO 8601, and the two parser surfaces fail through separate header/userland validation paths. Both extend `DateTimeError` so the family catch-all still works.

---

## Round-trip identity

The framework round-trip — emit, parse back — is exact at second precision:

```typescript
const original = Instant.fromIso('2026-06-15T09:00:00Z');
const reparsed = Instant.fromHttpDate(original.toHttpDate());

reparsed.toEpochMilliseconds() === original.toEpochMilliseconds();  // → true
```

Sub-second precision is lost (the wire format has no millisecond field), but second-precision identity is guaranteed.

---

## Why a dedicated parser rather than `new Date(string)`?

JavaScript's native parser handles HTTP-date in a way that's unsafe for framework use:

1. **Silent overflow** — `new Date('Mon, 30 Feb 1994 ...')` silently rolls to March 2 rather than rejecting. On peer-controlled headers this is a real cache-poisoning surface.
2. **Inconsistent format coverage** — `Date.parse` reliably handles `IMF-fixdate` but coverage of `RFC 850` and `asctime` varies across engines (V8 vs JavaScriptCore vs SpiderMonkey). RFC 7231 mandates accepting all three.
3. **No `Result` discipline** — `new Date('garbage').getTime()` returns silent `NaN`. The framework's contract is `Result.error` so peer-input parse failures map cleanly to `400 Bad Request`.
4. **Awkward typed conversion** — `string → Date → Instant.fromDate(...)` is a two-step detour that bypasses the `Clock` seam (you can't freeze native `Date`) and produces ambiguous error paths.

The first reason is the load-bearing one. The strict-validation tests in the parser (`Nov 32`, `Feb 30`, `25:00:00`) exist specifically to close the silent-overflow attack surface that `new Date(...)` opens.

---

## Related

- [HTTP request headers](../core-concepts/http/headers.md) — `request.tryDateHeader(name)` for reading date headers from incoming requests, and the auto-stamped `Date` response header.
- [Caching and conditional requests](../core-concepts/http/caching.md) — how `Last-Modified` and `If-Modified-Since` drive `304 Not Modified` via `response.isNotModified()`.
- [ORM — Timestamps](../database/orm/timestamps.md) — when a commit stamps the `updatedAt` a `Last-Modified` header is built from.
- [The type model](./type-model.md) — why HTTP-date parsing returns `Instant` (a UTC point on the timeline) rather than `ZonedDateTime` (`GMT` is implicit; there is no calendar context to recover).
- [Result](../utilities/result.md) — the discipline `tryFromHttpDate` follows.
- [Exception handling](../core-concepts/exception-handling.md) — `InvalidHttpDateError` extends `DateTimeError`, so a family-level catch-all handler covers it.
