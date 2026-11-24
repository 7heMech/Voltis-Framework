# Content Negotiation

Content negotiation is how one endpoint serves the right representation to different clients: JSON to an API consumer, an HTML page to a browser, XML to a legacy integration — all from the same route, decided by the request's `Accept` header.

Voltis gives you a complete, first-class negotiation toolkit:

- **One clear decision method** — `request.wantsJson()` answers "JSON or HTML?" without the spread of confusingly-similar helpers other frameworks ship.
- **Family predicates** — `request.acceptsJson()` / `acceptsHtml()` / `acceptsXml()` for simple "does the client take this?" checks.
- **A proper `Accept` engine** — RFC 9110 quality factors, specificity ordering, wildcards, and full `+json` / `+xml` structured-suffix support.
- **A declarative responder** — `context.respondTo({...})` picks and runs the matching branch, with an automatic `406 Not Acceptable` when nothing fits.
- **Route-level capability gating** — `.produces(...)` rejects a request up front when a route cannot emit anything the client will accept.
- **Negotiated errors** — error responses follow the same rule: JSON for API clients, an HTML page for browsers (see [Negotiated error responses](#negotiated-error-responses)).

Negotiation is **opt-in**. A plain `context.response.json(...)` ignores the `Accept` header entirely — a simple JSON API behaves exactly as before. You reach for the tools on this page only when an endpoint genuinely serves more than one shape.

---

## Media types

The `MediaType` constants name the media types Voltis understands, so you wire negotiation with references instead of stray string literals:

```typescript
import { MediaType } from "voltis/http";
```

| Constant | Value |
| --- | --- |
| `MediaType.Json` | `application/json` |
| `MediaType.Html` | `text/html` |
| `MediaType.Text` | `text/plain` |
| `MediaType.Xml` | `application/xml` |
| `MediaType.XmlText` | `text/xml` |
| `MediaType.Form` | `application/x-www-form-urlencoded` |
| `MediaType.Multipart` | `multipart/form-data` |
| `MediaType.OctetStream` | `application/octet-stream` |
| `MediaType.EventStream` | `text/event-stream` |
| `MediaType.Any` | `*/*` |

The values are **bare** media types with no `charset` — the charset is appended only when a response is written, and never participates in matching. Every method on this page accepts a plain string too, so `request.accepts("application/json")` and `request.accepts(MediaType.Json)` are equivalent; the constants are simply the refactor-safe, typo-proof way to spell them.

---

## Reading what the client accepts

The simplest negotiation question is "will the client take this type?" Three family predicates answer it directly:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class FeedControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        if (context.request.acceptsJson())
        {
            return context.response.json({ items: [] });
        }

        if (context.request.acceptsXml())
        {
            return context.response.xml({ feed: { items: "" } });
        }

        return context.response.text("items: none");
    }
}

export const FeedController = bindController(FeedControllerDefinition);
```

| Method | Returns | True when the client accepts… |
| --- | --- | --- |
| `request.acceptsJson()` | `boolean` | `application/json` (or a compatible `+json` range) |
| `request.acceptsHtml()` | `boolean` | `text/html` |
| `request.acceptsXml()` | `boolean` | `application/xml` **or** `text/xml` (or a compatible `+xml` range) |
| `request.accepts(type)` | `boolean` | the given media type |
| `request.prefers(offered)` | `string \| null` | — returns the client's most-preferred type from the list you can produce |

`accepts(type)` is the general form behind the predicates. `prefers(offered)` is the one to reach for when a handler can produce several types and wants the single best match:

```typescript
// The server can emit JSON or XML; pick whichever the client prefers.
const chosen = context.request.prefers([MediaType.Json, MediaType.Xml]);
// "application/json" | "application/xml" | null   (null when the client accepts neither)
```

`prefers()` returns the chosen type **in your spelling** (so you can pass it straight to a `Content-Type`), resolves ties to the earlier-listed type, and — for a client that expressed no preference (`*/*` or no `Accept`) — returns the **first** type you offered, since the order you list them in is your own preference.

---

## How the `Accept` header is interpreted

An `Accept` header is a ranked list of media ranges. Voltis parses it to the letter of RFC 9110 §12.5.1 so negotiation behaves the way HTTP clients expect:

```
Accept: text/html, application/xhtml+xml, application/xml;q=0.9, */*;q=0.8
```

- **Quality factors (`q`)** rank the ranges. `q` defaults to `1`; `q=0` means "explicitly not acceptable" and can veto an otherwise-matching wildcard. A lone `*/*;q=0` is the client saying "accept nothing" — it is **not** the indifferent default, so `prefers()` returns `null` and negotiation yields a `406`. Values outside `0–1` and malformed `q` values are repaired, never thrown.
- **Specificity wins ties.** A concrete `text/html` beats `text/*`, which beats `*/*`, even when a broader range carries a higher `q`. The *most specific* matching range decides a type's quality.
- **Wildcards** match as you'd expect: `*/*` matches anything, `type/*` matches any subtype of that type.
- **Structured suffixes** (`+json`, `+xml`, per RFC 6839) are understood both ways: a client accepting `application/json` is served `application/vnd.api+json`, and vice versa. Two *distinct* vendor suffixes (`application/vnd.api+json` vs `application/ld+json`) are **not** treated as interchangeable — they share a syntax, not a format.

A malformed or absent header never causes an error: an absent `Accept` is treated as "accept anything", and a header where every range is unusable falls back to accept-anything too.

---

## `wantsJson()`: the JSON-or-HTML decision

The most common negotiation in a real app is "should this respond with JSON or with HTML?" `request.wantsJson()` is the single, honest answer:

```typescript
if (context.request.wantsJson())
{
    return context.response.json(payload);
}

return context.response.html(renderPage(payload));
```

The decision tree, in order:

1. If the client's `Accept` ranks **JSON above HTML**, `wantsJson()` is `true`.
2. If it ranks **HTML above JSON**, it is `false`.
3. If the two are **equally ranked**, or the client expressed **no preference** (`*/*` or no `Accept`), it defers to whether the request looks like a scripted call — `true` if it is an [XHR / `fetch` request](#detecting-xhr-and-fetch-requests), `false` otherwise (i.e. a browser navigation gets HTML).

The practical upshot:

| Client | `Accept` | `wantsJson()` |
| --- | --- | --- |
| API consumer / SDK | `application/json` | `true` |
| Browser navigation | `text/html,...` | `false` |
| `fetch()` with no explicit `Accept` | *(absent)* + `X-Requested-With: XMLHttpRequest` | `true` |
| `curl` with no headers | *(absent)* | `false` (treated as a browser-like default) |

> **`curl` and HTTP clients should send `Accept: application/json`** to opt into JSON. With no `Accept` and no XHR signal, Voltis defaults to the browser-friendly choice (HTML) — the modern, correct behaviour, and the reason API integrations always send the header.

### `wantsHtml()`: did the client ask for a page?

`request.wantsHtml()` is true when the `Accept` header names `text/html` itself and `wantsJson()` is false: a browser loading a page or submitting a form. It is not the opposite of `wantsJson()`. A client that states no preference wants neither, so both are false for it:

| Client | `Accept` | `wantsJson()` | `wantsHtml()` |
| --- | --- | --- | --- |
| Browser navigation or form submission | `text/html,...` | `false` | `true` |
| API consumer / SDK | `application/json` | `true` | `false` |
| `curl`, or a `fetch()` with no explicit `Accept` | *(absent)* or `*/*` | `false` | `false` |

Use it where an answer only makes sense as a page a person will look at. The framework uses it to decide whether [a failed form validation is redirected back to its form](../exception-handling.md#a-failed-form-validation-is-redirected-back), so a script is never sent a redirect to a page. `acceptsHtml()` is the wider question: it is true for `*/*` too, since a wildcard covers HTML.

---

## Detecting XHR and fetch requests

`request.isXmlHttpRequest()` reports whether the request carries `X-Requested-With: XMLHttpRequest` (matched case-insensitively):

```typescript
if (context.request.isXmlHttpRequest())
{
    // A scripted call from the page, rather than a full navigation.
}
```

It is the tie-breaker inside `wantsJson()`, and is occasionally useful on its own — e.g. returning a partial fragment to an in-page `fetch` while a direct navigation to the same URL gets the full page.

---

## Responding in multiple formats: `respondTo()`

When a handler genuinely serves several representations, `context.respondTo({...})` is the declarative way to express it. You hand it a map of format → callback; Voltis picks the branch that matches the client's `Accept` and runs **only that one**:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class ArticleControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        const article = { id: context.request.params.id, title: "Hello" };

        return await context.respondTo({
            json: () => context.response.json(article),
            html: () => context.response.html(`<h1>${article.title}</h1>`),
            xml:  () => context.response.xml({ article }),
        });
    }
}

export const ArticleController = bindController(ArticleControllerDefinition);
```

The map keys are `json`, `html`, `text`, and `xml`. The rules:

- **Only the chosen callback runs.** The branches are lazy — an expensive `html` render never executes when the client asked for `json`.
- **Insertion order is your preference.** A client that expressed no preference (`*/*` or no `Accept`) gets the **first** key you listed.
- **No acceptable match → `406`.** When the client sends an explicit `Accept` that matches none of the offered formats, `respondTo()` throws `NotAcceptableException`, which the framework renders as a `406 Not Acceptable`.
- **Callbacks may be async.** Each callback returns `context.response.*` (or a promise of it); `respondTo` awaits and returns it.
- **An empty map is a programming error**, not a `406` — it throws a developer-facing `Error` so the mistake surfaces immediately.
- **The `xml` key accepts both XML spellings.** It serves clients sending either `application/xml` or `text/xml` (matching `acceptsXml()`), so `if (request.acceptsXml()) return respondTo({ xml })` never 406s a `text/xml` client. Whichever is negotiated, the response is the canonical `application/xml`.

> `respondTo()` is the **only** API that performs automatic representation *selection*. A plain `context.response.json(...)` never inspects `Accept`. Pair `respondTo` with `.produces(...)` below when you also want the route to reject unacceptable clients before the handler runs.

---

## Declaring what a route can produce: `.produces()`

`.produces(...)` declares the media types a route is able to emit. The kernel then **gates** the request: if the client's explicit `Accept` matches none of the declared types, the request is rejected with `406 Not Acceptable` **before the handler runs**.

```typescript
import { Router } from "voltis/http";
import { MediaType } from "voltis/http";

export function registerArticleRoutes(router: Router): void
{
    // JSON-only endpoint: a browser asking for text/html gets a 406, the
    // handler never executes, and no work is wasted producing a response
    // the client said it cannot use.
    router.get("/api/articles", listArticles)
        .produces(MediaType.Json);
}
```

The gate is **capability-based, opt-in, and additive**:

- A route with **no** `.produces()` is never gated — it returns whatever the handler produces regardless of `Accept` (the backwards-compatible default).
- A client that expressed no preference (`*/*` or no `Accept`) always passes the gate.
- The gate checks the route's **declared** capability, not the handler's actual output. `.produces(MediaType.Json, MediaType.Html)` with a JSON-only handler lets a `text/html` client through the gate but still receive JSON — so pair `.produces()` with `respondTo()` when the handler really does serve every declared type. Use `.produces(MediaType.Json)` alone for the common "this endpoint is JSON-only, reject anyone who can't take JSON" case.

`.produces()` is inherited by route groups, so you can declare it once for a whole API surface. See [Routing → Producible media types](../routing.md#producible-media-types-and-the-406-gate) for group inheritance and the full mechanics.

---

## Negotiated error responses

Error responses negotiate too. The framework's default exception handler inspects `request.wantsJson()` and renders accordingly:

- **API / XHR clients** (`wantsJson()` is `true`) get the JSON error envelope `{ code, message }` — unchanged from a JSON-only app.
- **Browsers** get a minimal, self-contained HTML error page (status, message, and any validation field list) — no stack traces, ever.

This applies to every error path: thrown exceptions, validation failures (`422`, apart from a form a browser submitted on a route with a session, which is [redirected back to the form](../exception-handling.md#a-failed-form-validation-is-redirected-back)), `404` / `405` routing outcomes, and the `406` that `respondTo` / `.produces()` raise. You do not configure anything — it is the default behaviour. See [Exception Handling → Negotiated rendering](../exception-handling.md#negotiated-rendering-json-vs-html) for the full detail and how userland handlers fit in.

---

## The `Accept` header object

For advanced cases, `request.acceptHeader()` returns the parsed, immutable `AcceptHeader` value object directly — the same engine the helpers above are built on:

```typescript
import { AcceptHeader } from "voltis/http";

const accept: AcceptHeader = context.request.acceptHeader();

accept.quality("application/json");   // number — 0 means "not acceptable"
accept.accepts("text/html");          // boolean
accept.prefers([MediaType.Json, MediaType.Html]);  // best match, or null
accept.isIndifferent;                 // true when the client expressed no real preference
```

The instance is cached per request, so repeated calls are free. Most handlers never need this — `accepts`, `prefers`, and `wantsJson` cover the common cases — but it is there when you want to inspect quality factors or ordering yourself.

---

## Related

- [Response](./response.md) — `response.json` / `html` / `text` / `xml`, the building blocks every `respondTo` branch returns.
- [The Vary header](./vary.md) — negotiating on `Accept` sets `Vary: Accept` automatically; this is also where the manual `response.vary("Accept")` for hand-rolled `wantsJson()` branching is documented.
- [XML requests and responses](./xml.md) — `request.xml()` and `response.xml()`, the hardened XML engine behind the `xml` negotiation branch.
- [Routing — Producible media types](../routing.md#producible-media-types-and-the-406-gate) — `.produces(...)` on routes and groups, and the kernel `406` gate in full.
- [Exception Handling — Negotiated rendering](../exception-handling.md#negotiated-rendering-json-vs-html) — how error responses pick JSON vs HTML, and the built-in HTML error page.
- [Pagination — The errors a client sees](../../pagination/json-envelope.md#the-errors-a-client-sees) — the `422` and `400` a paging client receives, and why it sends `Accept: application/json` to get them as JSON.
- [Request](./request.md) — the rest of the typed request surface that `context.request` exposes.
