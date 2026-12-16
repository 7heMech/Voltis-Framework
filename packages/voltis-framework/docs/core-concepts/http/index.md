# HTTP

Voltis's HTTP module owns the request/response layer — the value objects your application reads from and writes to on every request. Routing decides *which* handler runs and middleware decides *what wraps* it; the HTTP module is *what they operate on*: a typed `HttpRequest`, an expressive `HttpResponse`, and the `Context` that threads the pair through the whole pipeline.

One `Context` is created per request, handed to each middleware and then to the matched handler, and discarded once the response is sent. Everything a handler needs — reading the query string, parsing a JSON body, negotiating a representation, setting cache headers, building the response — hangs off that single object.

This page is the map of the module. Read it for the shape of the layer, then follow the links below into each focused topic.

---

## At a glance

- One `Context` per request threads the `HttpRequest` / `HttpResponse` pair — plus a per-request state map — through every middleware and into your handler. See [Context](./context.md).
- The request is read through one typed vocabulary: `request.query` and `request.body` (each with `.as(...)` coercion against the `v.*` validators) and route parameters via `request.param(...)` / `request.paramAs(...)`, alongside `request.json()` / `request.xml()` / `request.text()` body parsers. See [Request](./request.md).
- Request input is a **frozen, read-only record** of what the client sent — you read it, never rewrite it; normalise inbound data with input transforms and carry computed data in the `context` state map. See [Immutable request input](./immutable-input.md).
- The parsed body is normalised before your handler by kernel-declared input transforms — `TrimStrings` and `ConvertEmptyStringsToNull` ship enabled and removable, and you can add your own. See [Input transforms](./input-transforms.md).
- Bracket-notation keys (`user[name]`, `tags[]`) in form bodies and query strings are expanded into nested objects / arrays, bounded by two configurable DoS limits. See [Input expansion](./input-expansion.md).
- The response is built fluently: `response.json(...)`, `.html(...)`, `.text(...)`, `.xml(...)`, `.redirect(...)`, `.empty()`, with chainable status and header mutators. See [Response](./response.md).
- Shape API output with a **resource** — `PostResource.make(post)`, `.collection(posts)`, `.page(page)` — a class whose synchronous `toJson()` builds the response's shape from the fields it names, so a row's other columns and an entity's private state stay out of it. See [Resources](./resources.md).
- Serve multiple representations from one endpoint with `context.respondTo({ json, html, xml })` — it runs the branch matching the client's `Accept` header and raises an automatic `406` when none fit. See [Content Negotiation](./content-negotiation.md).
- First-class HTTP caching: `ETag` validators, conditional `304 Not Modified` short-circuiting, and a `CacheControl` directive builder. See [Caching and conditional requests](./caching.md).
- Secure-by-default cookies: encrypted and authenticated by default (with signed and plain modes), read with `request.cookie(...)` and set with `response.cookie(...)`. See [Cookies](./cookies.md).
- Production edge handling out of the box: proxy-aware client IPs, a trusted-host firewall, CORS, and request-body size caps. See [Trusted proxies](./trusted-proxies.md), [Trusted hosts](./trusted-hosts.md), [CORS](./cors.md), and [Request size limits](./request-size-limits.md).

---

## A quick tour

A controller action receives the `Context`, reads what it needs from the request, and returns the response:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class ArticleControllerDefinition extends Controller
{
    // GET /articles/:id — read a route parameter, return JSON.
    public async show(context: Context): Promise<HttpResponse>
    {
        const id = context.request.param("id");

        return context.response.json({ id });
    }

    // POST /articles — read the JSON body, return 201 Created.
    public async store(context: Context): Promise<HttpResponse>
    {
        const payload = await context.request.json();

        return context.response.json({ created: payload }, 201);
    }
}

export const ArticleController = bindController(ArticleControllerDefinition);
```

When one endpoint should answer different clients in different formats, let `respondTo` choose the representation instead of branching on the `Accept` header by hand:

```typescript
// Illustrative — assumes an `article` in scope and a `renderArticle` helper.
return await context.respondTo({
    json: () => context.response.json(article),
    html: () => context.response.html(renderArticle(article)),
});
```

---

## The request/response pair

The `Context` is the single object the pipeline passes around. It pairs `context.request` (the read side) with `context.response` (the build side), both returning the same instance for the entire request. A middleware that decorates `context.response` and a handler that later returns it are operating on one shared object, which is what lets cross-cutting middleware (CORS, response timing, the auto-stamped `Date` header) shape a response the handler produced.

| You want to… | Reach for | Page |
| --- | --- | --- |
| Read the incoming request | `context.request` | [Request](./request.md) |
| Build the outgoing response | `context.response` | [Response](./response.md) |
| Decide what a value looks like in the response | a `Resource` | [Resources](./resources.md) |
| Serve the right format per client | `context.respondTo({ ... })` | [Content Negotiation](./content-negotiation.md) |
| Share data forward through the pipeline | `context.set(...)` / `context.get(...)` | [Context](./context.md) |

Every handler **returns `context.response`** — the same instance it was handed, not a fresh object. That single-instance return is a deliberate contract: it is what keeps the response that middleware decorated and the response the handler returns one and the same. See [Routing → Route Handler Contract](../routing.md#route-handler-contract) for the rule in full.

---

## The lifecycle of a request

1. The server accepts the connection and builds a `Context` for the request (`Context.create(...)`), wiring up the `HttpRequest` and a blank `HttpResponse`, and gives the request its id.
2. A `GET` or `HEAD` for a file of `public/` is answered with the file, as the last step of the global middleware. Every other request goes on to routing.
3. The matched route's middleware run in order, each receiving the `Context` and calling `next()` to pass control inward. A browser's page request that matched no route is answered by the fallback route, when the app has one.
4. The route handler — a controller action or an inline closure — reads from `context.request` and returns `context.response`.
5. Middleware decorate the returned response on the way back out. The framework then finalises it: saves the session, writes the cookies, stamps the `Date`, `X-Request-Id` and security headers, applies CORS, and calls the `context.onResponseFinalised()` listeners.
6. The response is written to the socket and the `Context` is discarded.

For the complete walkthrough — including the per-request DI scope and the three-layer exception pipeline that turns a thrown error into a response — see [Request lifecycle](../../architecture/request-lifecycle.md).

---

## Module documentation

### The request/response pair

- [Context](./context.md) — the per-request object threading the request, response, and a per-request state map through the pipeline.
- [Request](./request.md) — the read side: typed query / body / route-parameter accessors, body parsers, method predicates, and content-negotiation reads.
- [Immutable request input](./immutable-input.md) — the stance: request input is a read-only, frozen record; the sanctioned ways to normalise it (input transforms) and to carry computed data (the `context` state map), and how it differs from Express / Laravel.
- [Response](./response.md) — the build side: JSON / HTML / text / XML helpers, `view()` for a server-rendered page, why `html()` sends its string unescaped, what `json()` refuses, status, headers, redirects, and empty responses.
- [Resources](./resources.md) — `Resource` from `voltis/http`: why API output goes through one, writing `toJson()`, `make()` / `collection()` / `page()`, nesting, typing a resource to a load so a forgotten one fails to compile, the resource errors, and `create:resource`.
- [Response streaming](./streaming.md) — `response.stream()`: sending the body while it is produced, backpressure, the `request.signal` client-disconnect signal, and mid-stream failure semantics.
- [Server-sent events](./server-sent-events.md) — `response.eventStream()`: live event push to `EventSource` clients, event ids and `Last-Event-ID` reconnection, heartbeats, and proxy-safe defaults.
- [Request body streaming](./request-body-streaming.md) — `request.bodyStream()`: chunk-by-chunk reading of the incoming body, the one-shot consumption contract, and per-chunk size-cap enforcement.
- [Input transforms](./input-transforms.md) — kernel-declared normalisation of the parsed body before the handler: the built-in `TrimStrings` / `ConvertEmptyStringsToNull`, apply order, per-route `.withoutInputTransform(...)`, and writing your own.
- [Input expansion](./input-expansion.md) — bracket-notation form bodies and query strings expanded into nested objects / arrays (`user[name]`, `tags[]`), the expanded-vs-raw accessor split, the `http.bracketExpansion` limits, and the `400 malformed_input` contract.

### The URL and the client

- [The request URL](./url.md) — proxy-aware host / scheme / secure / port, positional path segments, `is(...)` pattern matching, and full-URL building.
- [Trusted proxies and forwarded headers](./trusted-proxies.md) — reading the real client IP and scheme behind a reverse proxy via the `X-Forwarded-*` / RFC 7239 `Forwarded` trust gate.
- [Trusted hosts](./trusted-hosts.md) — the host-allowlist firewall against Host-header injection and open redirects, plus `request.trustedHost()`.

### Content and formats

- [Content Negotiation](./content-negotiation.md) — serving JSON / HTML / XML from one endpoint: the `accepts` / `prefers` / `wantsJson` predicates, the declarative `respondTo` responder, and `.produces(...)` route gating.
- [XML requests and responses](./xml.md) — `request.xml()` and `response.xml()`, the attribute / text conventions, and the security-hardened parser for untrusted XML.
- [Static files](./static-files.md) — `public/`, the one folder a browser can request files from: what is served and never served, the headers, and what runs around a file.

### Headers, caching, and cache correctness

- [Headers](./headers.md) — reading date headers via `request.tryDateHeader`, the bearer-token helper, the auto-stamped `Date` response header, and setting `Last-Modified` / `Expires`.
- [Security response headers](./security-headers.md) — the secure-by-default hardening set stamped on every response: the `http.securityHeaders` config block, the content security policy and its per-request nonce, per-route `.withoutSecurityHeaders()`, and the HSTS deployment walkthrough.
- [Caching and conditional requests](./caching.md) — `ETag`, `If-None-Match` / `If-Modified-Since` → `304` via `isNotModified()` / `notModified()`, and the `CacheControl` directive builder.
- [The Vary header](./vary.md) — the accumulating `response.vary()` / `getVary()`, the values content negotiation and CORS set automatically, and the response-cache correctness it protects.

### Cookies and state

- [Cookies](./cookies.md) — the secure-by-default cookie subsystem: `request.cookie` / `request.signedCookie` reads, `response.cookie` / `expireCookie` writes, the `Cookie` builder, the encrypted / signed / plain protection modes, the `__Host-` / `__Secure-` prefixes, and the `http.cookies` config.

### Cross-origin and request limits

- [CORS](./cors.md) — first-party Cross-Origin Resource Sharing: preflight handling, response headers, and per-route policy overrides.
- [Request size limits](./request-size-limits.md) — the request-body cap: `http.maxBodySize`, per-route / per-group `.maxBodySize(...)` overrides, the `ByteSize` helper, the `413` contract, and the `http.jsonBody` limits on a JSON body's shape.

---

## Related

- [Routing](../routing.md) — how URLs map to handlers before a request reaches the HTTP layer, and the route-handler return contract.
- [Middleware](../middleware.md) — the pipeline the `Context` flows through, and the response-return contract that relies on the shared `context.response`.
- [Controllers](../controllers.md) — where actions live, how they receive the `Context`, and how they shape responses.
- [Exceptions](../exceptions.md) — how an error thrown inside a handler becomes an HTTP response through the three-layer handler pipeline.
- [Request lifecycle](../../architecture/request-lifecycle.md) — the full socket-to-response walkthrough, with the per-request DI scope and exception pipeline.
