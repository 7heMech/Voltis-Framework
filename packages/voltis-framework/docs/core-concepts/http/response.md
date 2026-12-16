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
| `json(data, status?)` | `application/json; charset=utf-8` | Serialises `data` with `JSON.stringify`, and refuses a value with no JSON form (see [What `json()` refuses](#what-json-refuses)) |
| `view(ViewClass, props?, status?)` | `text/html; charset=utf-8` | Renders a [view](../../views/index.md), escaping every value by where it sits |
| `html(content, status?)` | `text/html; charset=utf-8` | `content` is a string, sent exactly as given (see [HTML from a string](#html-from-a-string)) |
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

### HTML from a view

`view()` renders a [server-rendered view](../../views/index.md) and sends it. The class and its props are given together, so a missing or misspelt prop is a compile error at the call; a view that takes no props is given alone, and either form takes a status last:

```typescript
return context.response.view(CartView, { cart });
return context.response.view(MaintenanceView, HttpStatus.SERVICE_UNAVAILABLE);
```

The view is rendered at the call, not when the response is sent, so an error in a template is thrown inside the handler. A `Context` built by hand in a test has no renderer unless it is given one, and `view()` then throws `ViewRenderingUnavailableError`.

### HTML from a string

`html()` sends its string exactly as given, with nothing escaped. It is the one way to send HTML the view engine has not escaped, so a page built with a plain template literal sends a visitor's value as markup:

```typescript
// ❌ A name of <script>…</script> runs in the visitor's browser
return context.response.html(`<p>Hello, ${name}</p>`);

// ✅ The view escapes the name
return context.response.view(GreetingView, { name });
```

Build pages with a view. Reach for `html()` for HTML that holds no value from outside the application, or escape every such value yourself, and clean a visitor's HTML with the [sanitiser](../../views/sanitising-html.md), before handing the string over. [Views — Security](../../views/security.md) lists it beside `raw()` and Vue's `v-html` as the places where escaping is the app's own job.

### XML responses

`response.xml()` serialises a JS object to XML, escaping every value automatically — the safe, default way to emit XML:

```typescript
return context.response.xml({ user: { "@_id": 1, name: "Al" } });
// <user id="1"><name>Al</name></user>
```

Attributes use the `@_` prefix; special characters (`< & > "`) in text and attribute values are escaped automatically, so a value can never break out of the document. A key is written as an element or attribute name, which cannot be escaped, so a key that is not a valid XML name throws [`InvalidXmlNameError`](#invalidxmlnameerror).

When you already hold pre-built XML **as a string** — rendered from a template, produced by another system, or cached — send it verbatim with `response.xmlRaw()`:

```typescript
return context.response.xmlRaw(`<?xml version="1.0"?><ok/>`);   // sent as-is
```

`xmlRaw()` writes the string byte-for-byte: Voltis does **not** parse, validate, or escape it, so **you own safety on this path** — the string must be well-formed, and any user-controlled data interpolated into it must already be escaped. Prefer `xml(object)` whenever you can; it escapes for you. See [XML requests and responses](./xml.md) for the full serialisation conventions.

---

## What `json()` refuses

`json(data, status?)` serialises `data` with `JSON.stringify`, and refuses a value that has no JSON form instead of sending a broken body. The refusal comes before the status, the body or the headers change, so the response still holds exactly what it held before the call.

The refusals are for programmer errors, not for the client, so each one is an error that extends `Error` directly rather than an `HttpException`. Thrown in a route handler, it leaves the handler, and unless a userland handler maps it, the default exception handler logs it on the `HTTP` channel and answers with the generic 500: its message, which names the problem, never reaches the client ([Exception handling](../exception-handling.md)).

### A value that refers back to itself

An object that contains itself through its properties has no JSON form, and `json()` refuses it with [`ResponseCycleError`](#responsecycleerror), naming the property that closes the cycle and the enclosing value it refers back to. The usual cause is loaded objects returned as they are. Inside a request one row is one object, so a user loaded with their posts, and each post with its author, holds a cycle: the first post's author is that user.

```typescript
// Illustrative — assumes a UserRepository, injected as users, declaring posts: hasMany(posts, { author: belongsTo(users, posts.authorId) })
const user = await this.users.with(this.users.relations.posts.author).findOrFail(id);

return context.response.json(user);   // throws ResponseCycleError
```

```
response.json() was given a value with a cycle: $.posts[0].author refers back to $, which contains it, so the value has no JSON form. Shape the response with a Resource (voltis/http), which builds fresh plain objects, instead of returning loaded objects as they are.
```

A [resource](./resources.md) is the fix the message names: its `toJson()` builds new plain objects from the fields it names, so its output holds no cycle, as long as it names fields rather than returning loaded objects as they are.

What counts, and how the error reads:

- **Only a reference back to an enclosing value is a cycle.** A value shared by two branches, such as one object under two keys, serialises as two copies and is not refused.
- **The paths are JSONPaths**, such as `$.posts[0].author`, in `path` and `referencedPath`. Property names can themselves be data, so each name is capped at 64 code points, ending in `…`; a name that is not a plain identifier is written as a quoted, escaped string, with DEL, the C1 controls, U+2028 and U+2029 written as `\uXXXX`; and a path deeper than 24 segments keeps 12 from each end, around `…`. Values never appear.
- **A value that serialises pays nothing.** The search for the cycle runs only after `JSON.stringify` has already failed with a `TypeError`.
- **The first failure the serialisation meets is the one reported.** A BigInt it reaches before any cycle makes `json()` rethrow the engine's own `TypeError`, unchanged. A cycle it reaches first is a `ResponseCycleError`, which keeps that `TypeError` as its `cause`. For a value that reads the same each time it is read, a `toJSON()`, a getter or a coercion that throws is rethrown as it was.

### A value written as nothing

`JSON.stringify` writes nothing at all for `undefined`, a function or a symbol, or for a value whose `toJSON()` returns one of them. Given as the whole value, that would be an empty body under a JSON content type, which no client can parse, so `json()` refuses it with [`EmptyJsonResponseError`](#emptyjsonresponseerror). The usual cause is a value that was never set: a missing `return`, a field nothing loaded passed as the value (`json(post.author)`), or a function passed without being called.

Only the value as a whole is refused. Inside an object, a property holding one of them is left out, and in an array the element becomes `null`, as `JSON.stringify` writes them; neither is refused.

```typescript
// Illustrative — summarise() was meant to be called
return context.response.json(report.summarise);   // throws EmptyJsonResponseError
```

```
response.json() was given a function, which JSON.stringify writes as nothing, so the response would declare JSON and send an empty body that no client can parse. Pass the value the response should carry, null for an empty JSON value, or use response.noContent() for a response with no body.
```

`json(null)` is not refused: it sends the JSON value `null`. For a response with no body, use `noContent()` or `empty()`.

### `ResponseCycleError`

Exported from `voltis/http`.

| | |
|---|---|
| `code` | `"http-response-cycle"` |
| Fields | `path: string` — the property that closes the cycle; `referencedPath: string` — the enclosing value it refers back to; both JSONPaths. `cause` is the `TypeError` `JSON.stringify` threw |
| Fires when | `json()` is given a value that refers back to itself, and the serialisation reaches the cycle before any other failure |

```
response.json() was given a value with a cycle: <path> refers back to
<referencedPath>, which contains it, so the value has no JSON form. Shape the
response with a Resource (voltis/http), which builds fresh plain objects,
instead of returning loaded objects as they are.
```

**Resolution:** return the value through a [resource](./resources.md), or build a plain object holding the fields the response needs.

### `EmptyJsonResponseError`

Exported from `voltis/http`, with its `EmptyJsonValueKind` type.

| | |
|---|---|
| `code` | `"http-response-empty-json"` |
| Fields | `valueKind: EmptyJsonValueKind` — `"undefined"`, `"function"`, `"symbol"`, or `"to-json-result"` for a value whose `toJSON()` returned one of them. It names the kind of value, never the value |
| Fires when | `json()` is given a value `JSON.stringify` writes as nothing |

```
response.json() was given <description>, which JSON.stringify writes as
nothing, so the response would declare JSON and send an empty body that no
client can parse. Pass the value the response should carry, null for an empty
JSON value, or use response.noContent() for a response with no body.
```

`<description>` is `undefined`, `a function`, `a symbol`, or `a value whose toJSON() returned undefined, a function or a symbol`.

**Resolution:** pass the value the response should carry, `null` for an empty JSON value, or send no body with `noContent()`.

### `InvalidXmlNameError`

Exported from `voltis/http`.

| | |
|---|---|
| `code` | `"http-response-invalid-xml-name"` |
| Fields | `invalidName: string` — the key, without the `@_` of an attribute or the `?` of a processing instruction, cut to its first 100 characters; `isAttributeName: boolean` |
| Fires when | `xml()` is given an object with a key that is not a valid XML element or attribute name. The response's status, body and headers are left as they were |

```
response.xml() was given the key "<name>", which is not a valid XML name, so it
cannot be written as an element name: written as it stands, it could add markup
of its own to the document. An XML name starts with a letter or _, and holds
only letters, digits, -, ., _ and one : between a prefix and a local name.
Rename the key, or carry what it holds as an element's text or an attribute's
value.
```

**Resolution:** rename the key, or, when the names come from input, carry each as a value, as in [Keys must be valid XML names](./xml.md).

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
        "X-Robots-Tag": "noindex",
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
return context.response.redirect("/sign-in");              // 302
return context.response.redirect("/articles/1", 301);    // 301 Moved Permanently
```

---

## Caching and conditional requests

The response carries first-class HTTP caching helpers: `etag()` for a validator, `cacheControl()` / `noStore()` for cache policy, `cdnCacheControl()` for a policy at a CDN alone, `forbidSharedCaching()` to keep a response out of every shared cache, and `isNotModified()` / `notModified()` for `304 Not Modified` short-circuiting.

```typescript
// Illustrative — assumes an Article with a versionHash field.
import { CacheControl } from "voltis/http";

context.response.json(article).etag(article.versionHash);

// Send a 304 when the client's cached copy is still fresh:
if (context.response.isNotModified(context.request))
{
    return context.response.notModified();
}

// A response is private by default. To let shared caches store one, say so:
return context.response.json(asset).cacheControl(CacheControl.public().maxAge(3600));
```

A response stays public only while it is not built for one visitor: one that sets a cookie, read or wrote the session, carries the session's CSRF token, loaded the signed-in user or was marked with `forbidSharedCaching()` is narrowed to private as it is finalised, whatever your code declared ([A response for one visitor is never shared](./caching.md#a-response-for-one-visitor-is-never-shared)).

See [Caching and conditional requests](./caching.md) for ETags, the conditional-request semantics, the full `CacheControl` directive set, and caching pages at a CDN.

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
- [Resources](./resources.md) — shaping rows, entities and DTOs into the plain objects `json()` sends, with no cycle and only the fields they name.
- [Exception handling](../exception-handling.md) — the default handler that answers `ResponseCycleError`, `EmptyJsonResponseError` and `InvalidXmlNameError` with the generic 500, and mapping them to a handler of your own.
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
