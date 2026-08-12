# Response

The `HttpResponse` object is the per-request response builder. It carries the status code, headers, and body, and exposes expressive helpers for JSON, HTML, plain text, and XML payloads, as well as redirects and empty responses. You reach for it through `context.response` inside a controller action or route handler.

Every handler must **return `context.response`** — see [Routing → Route Handler Contract](../routing.md#route-handler-contract) for why the single-instance return is mandatory. The methods below all mutate that instance and return `this`, so they chain freely and the return satisfies the contract on every branch.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class HealthControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ status: "ok" });
    }
}

export const HealthController = bindController(HealthControllerDefinition);
```

---

## Body helpers

Each helper sets the body, the matching `Content-Type`, and (optionally) the status in one call. They are the everyday surface of the response object.

| Method | `Content-Type` | Notes |
| --- | --- | --- |
| `json(data, status?)` | `application/json; charset=utf-8` | Serialises `data` with `JSON.stringify` |
| `html(content, status?)` | `text/html; charset=utf-8` | `content` is a string |
| `text(content, status?)` | `text/plain; charset=utf-8` | `content` is a string |
| `xml(data, status?)` | `application/xml; charset=utf-8` | Object → serialised; string → raw passthrough (see [XML](./xml.md)) |
| `empty(status?)` | — | No body; defaults to `204 No Content` |
| `noContent()` | — | Semantic alias for `empty()` (always `204`) |

```typescript
return context.response.json({ id: 1 });                 // 200, application/json
return context.response.json({ id: 1 }, 201);            // 201 Created
return context.response.html("<h1>Hi</h1>");             // 200, text/html
return context.response.text("pong");                    // 200, text/plain
return context.response.xml({ pong: "" });               // 200, application/xml
return context.response.empty();                         // 204 No Content
return context.response.empty(200);                      // 200 with no body
```

The status argument defaults to `200 OK` for the content helpers (and `204` for `empty()`); pass an `HttpStatus` value for anything else. All four content helpers attach `; charset=utf-8` to the `Content-Type` — the wire payload is always UTF-8.

> **`empty()` vs `noContent()`** — both produce a `204`. `empty()` is the canonical name; `noContent()` reads more clearly when the semantic intent is "this resource genuinely has no body" (e.g. a `DELETE`). See [Routing → Responses With No Body](../routing.md#responses-with-no-body).

### XML responses

`response.xml()` serialises a JS object to XML, escaping every value automatically — the safe, default way to emit XML:

```typescript
return context.response.xml({ user: { "@_id": 1, name: "Al" } });
// <user id="1"><name>Al</name></user>
```

Attributes use the `@_` prefix; special characters (`< & > "`) in text and attribute values are escaped automatically, so a value can never break out of the document.

When you already hold pre-built XML **as a string** — rendered from a template, produced by another system, or cached — send it verbatim with `response.xmlRaw()`:

```typescript
return context.response.xmlRaw(`<?xml version="1.0"?><ok/>`);   // sent as-is
```

`xmlRaw()` writes the string byte-for-byte: Voltis does **not** parse, validate, or escape it, so **you own safety on this path** — the string must be well-formed, and any user-controlled data interpolated into it must already be escaped. Prefer `xml(object)` whenever you can; it escapes for you. See [XML requests and responses](./xml.md) for the full serialisation conventions.

---

## Status

The status is usually set via the body helper's second argument, but you can also set it explicitly with `setStatus()` and read it back via the `status` getter:

```typescript
context.response.setStatus(202).json({ queued: true });   // 202 Accepted
context.response.status;                                  // 202
```

`setStatus()` chains, so it composes with everything else on the builder.

---

## Headers

The response carries a standard WHATWG `Headers` object, with chainable mutators for the common operations:

| Method | Behaviour |
| --- | --- |
| `setHeader(name, value)` | Set (replace) a header |
| `setHeaders(record)` | Set (replace) several headers from a `Record<string, string>` |
| `appendHeader(name, value)` | Append a value (for repeatable headers) |
| `appendHeaders(record)` | Append several headers from a `Record<string, string>` |
| `removeHeader(name)` | Remove a header |
| `removeHeaders(...names)` | Remove several headers |
| `setContentType(value)` | Shorthand for setting `Content-Type` |
| `headers` *(getter)* | The raw `Headers` object |

```typescript
return context.response
    .setHeaders({
        "X-Request-Id": requestId,
        "Cache-Control": "no-store",
    })
    .json(payload);
```

The bulk mutators are atomic: the whole batch is validated first, so one invalid header name or value throws a `TypeError` naming the offending header (the platform's original error rides on `cause`) and leaves the response's headers exactly as they were — nothing is applied partially. The rejected *value* is never echoed in the message, so an injection payload cannot ride an error into your logs. Each record entry follows the same semantics as its single-header counterpart, and a record carries at most one value per name, so appending several values to the *same* header remains repeated `appendHeader` calls.

Because every mutator returns `this`, header configuration and the body helper read as one fluent statement. Framework middleware and finalisation (CORS, response timing, the auto-stamped `Date` header, the [default security headers](./security-headers.md)) also write to this same instance on the way out — which is exactly why handlers must return `context.response` rather than a fresh object. The security-header stamp is set-if-absent, so any header you write here always wins over the framework default.

For the date-oriented header helpers — `lastModified()`, `expires()`, and `date()` — see [Headers](./headers.md).

---

## Redirects

`redirect(url, status?)` sets the `Location` header and a redirect status (default `302 Found`):

```typescript
return context.response.redirect("/login");              // 302
return context.response.redirect("/articles/1", 301);    // 301 Moved Permanently
```

---

## Caching and conditional requests

The response carries first-class HTTP caching helpers: `etag()` for a validator, `cacheControl()` / `noStore()` for cache policy, and `isNotModified()` / `notModified()` for `304 Not Modified` short-circuiting.

```typescript
// Illustrative — assumes an Article with a versionHash field.
import { CacheControl } from "voltis/http";

context.response.json(article).etag(article.versionHash);

// Send a 304 when the client's cached copy is still fresh:
if (context.response.isNotModified(context.request))
{
    return context.response.notModified();
}

// Or state a cache policy on the response:
return context.response.json(asset).cacheControl(CacheControl.public().maxAge(3600));
```

See [Caching and conditional requests](./caching.md) for ETags, the conditional-request semantics, and the full `CacheControl` directive set.

---

## Responding in multiple formats

When an endpoint serves more than one representation, do not branch by hand on the `Accept` header — use `context.respondTo({...})`, which selects and runs the matching branch and raises an automatic `406` when nothing fits:

```typescript
return await context.respondTo({
    json: () => context.response.json(article),
    html: () => context.response.html(renderArticle(article)),
    xml:  () => context.response.xml({ article }),
});
```

`respondTo` lives on `context` (it needs both the request and the response). See [Content Negotiation](./content-negotiation.md) for the full responder, the selection rules, and route-level `.produces(...)` gating.

---

## Raw access

The builder never hides the underlying primitives:

| Member | Returns | Use for |
| --- | --- | --- |
| `status` *(getter)* | `HttpStatus` | Reading the current status |
| `headers` *(getter)* | `Headers` | Direct WHATWG header access |
| `body` *(getter)* | `Bun.BodyInit \| null` | Inspecting the staged body |
| `setBody(body)` | `this` | Setting a raw body (streams, `Blob`, `ArrayBuffer`, …) |
| `reset()` | `this` | Clearing the response back to a blank `200` |

`setBody()` accepts any `Bun.BodyInit`, so binary responses are a `setContentType()` + `setBody()` pair when the typed helpers do not fit. A `ReadableStream` set via `setBody()` gets the same transport lifecycle as the first-class [`stream()` / `eventStream()` helpers](./streaming.md) (lazy start, backpressure, client-disconnect propagation, idle-timeout handling) while leaving every header untouched — the header-silent escape hatch. Prefer the helpers for streamed responses; they manage the header side as well.

---

## Related

- [Request](./request.md) — the read side of the request/response pair, accessed through `context.request`.
- [Response streaming](./streaming.md) — `response.stream()`: sending the body while it is produced, backpressure, the client-disconnect signal, and mid-stream failure semantics.
- [Server-sent events](./server-sent-events.md) — `response.eventStream()`: pushing live events to `EventSource` clients, with heartbeats and proxy-safe defaults.
- [Cookies](./cookies.md) — the secure-by-default cookie subsystem `response.cookie(...)` / `expireCookie(...)` belong to.
- [Content Negotiation](./content-negotiation.md) — `respondTo`, `wantsJson()`, and serving the right representation per `Accept`.
- [XML requests and responses](./xml.md) — `response.xml()` serialisation conventions and the hardened `request.xml()` parser.
- [Headers](./headers.md) — the date-header helpers (`lastModified` / `expires` / `date`) and the auto-stamped `Date` response header.
- [Security response headers](./security-headers.md) — the secure-by-default header set stamped at finalisation; handler-set headers always win over it.
- [Caching and conditional requests](./caching.md) — `etag()`, `cacheControl()` / `noStore()`, and the `isNotModified()` / `notModified()` 304 primitives.
- [The Vary header](./vary.md) — the accumulating `response.vary()` / `getVary()`, and the `Accept` / `Origin` values content negotiation and CORS set on the response automatically.
- [Routing — Route Handler Contract](../routing.md#route-handler-contract) — why every handler must return `context.response`.
- [Controllers](../controllers.md) — actions return an `HttpResponse`, with `context.response` shown throughout.
