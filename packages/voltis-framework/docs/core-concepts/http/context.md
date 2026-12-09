# Context

The `Context` is the per-request object that Voltis threads through every middleware and into your controller actions. It wraps the request/response pair for the current request and carries a small per-request state map for sharing data along the pipeline.

One `Context` exists per HTTP request. It is created when the request arrives, passed to each middleware as the first argument, handed to the matched route handler, and discarded once the response is sent. Everything a handler needs to read the incoming request and shape the outgoing response hangs off it.

```typescript
import { type Context, type HttpResponse } from "voltis/http";

export class CalendarControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ id: context.request.param("id") });
    }
}
```

---

## The request and response

A `Context` pairs the request with the response being built for it:

- `context.request` — the [`HttpRequest`](./request.md) for the current request. Read headers, query parameters, body, and route parameters from here.
- `context.response` — the `HttpResponse` you build up and return. Set the status, headers, and body here.

```typescript
public async store(context: Context): Promise<HttpResponse>
{
    const payload = await context.request.json();

    return context.response.json({ received: payload }, 201);
}
```

Both getters return the same instance for the whole request. Mutating `context.response` in a middleware and then returning it later from a handler operates on one shared object — this is what lets a CORS or timing middleware decorate a response the handler produced. See [Middleware](../middleware.md) for the return contract that depends on this.

### Negotiating the response

`context` also carries `respondTo({...})`, which spans the request and response together: it picks the representation — `json`, `html`, `text`, or `xml` — that best matches the client's `Accept` header, runs only that branch, and raises an automatic `406` when none fit.

```typescript
return await context.respondTo({
    json: () => context.response.json(article),
    html: () => context.response.html(renderArticle(article)),
});
```

It lives on `context` precisely because it needs both halves of the pair. See [Content Negotiation](./content-negotiation.md) for the full selection rules and route-level `.produces(...)` gating.

> **Note:** The full request surface — typed query and body accessors, route parameters, header helpers, and the date-header parser — lives on `HttpRequest`. Start with the [Request](./request.md) page for the complete reference. The response surface is documented on the [Response](./response.md) page.

---

## The session

`context.session` is the request's own [session](../../session/index.md): values the request stores for the visitor's later requests, read and written through the typed keys a module declares.

```typescript
// Illustrative — CartSession is a session schema of your own
context.session.put(CartSession.coupon, 'SPRING');

const coupon = context.session.get(CartSession.coupon);   // string | undefined
```

It works on every route the session middleware runs on, which in a new app is every route in `HttpGroup.Web`. Anywhere else it throws `SessionNotStartedError`, as it does when sessions are turned off. The session closes as the response is finalised, so a stream's producer reads what it needs from it before the stream starts. See [Using the session](../../session/using-the-session.md).

`context.hasSession()` says whether `session` can be read, without reading it, so asking changes nothing about the response's caching. Code that runs both with and without the session middleware asks first, as the starter's shell view does before it writes the CSRF meta tag:

```typescript
return context.response.view(AppShellView, { hasSession: context.hasSession() });
```

`context.canRedirect()` says whether `context.redirect` can be used. It is true on every `Context` the server builds for a request, and false only on one a test built with no URL generator, where reading `redirect` throws.

---

## The signed-in user

`context.auth` is the person signed in on this request, and what changes that: signing in and out, changing their password or their email address. `context.user` is the user the request acts as, a read-only copy of their row, or `null` for a visitor who is not signed in:

```typescript
// Illustrative — inside a controller action on a route in the web group
const user = context.user;                        // AuthUser | null
const signedInUser = context.auth.userOrFail();   // AuthUser, or a 401
```

- **They work on every route in the web group,** which loads the signed-in user. Anywhere else they throw `AuthNotStartedError`.
- **`context.hasAuth()`** says whether `context.auth` can be read, without reading it.

The [Authentication](../../auth/index.md) section covers both, starting with [Protecting routes](../../auth/protecting-routes.md#reading-the-signed-in-user).

---

## The content security policy nonce

`context.cspNonce` is this request's [content security policy nonce](./security-headers.md#content-security-policy): a random value, made the first time it is read and the same for the rest of the request. When the configured policy holds `'nonce-{csp-nonce}'`, the policy header carries it, and so does every `<script>`, `<style>` and stylesheet or module-preload `<link>` a [view](../../views/index.md) writes, so a view never needs it.

Read it only for HTML you build by hand, to write `nonce="…"` on a tag of those kinds yourself:

```typescript
const nonce = context.cspNonce;

return context.response.html(`<!doctype html><script nonce="${nonce}">startClock();</script>`);
```

Never put it where a visitor's input could be reflected, and never log it.

---

## The request's id

`context.requestId` is the id the server gave the request, the same value as `context.request.id`: a random UUID the response carries as its `X-Request-Id` header and every log record of the request carries as `requestId`. It is `null` when request ids are turned off. See [The request's id](./request.md#the-requests-id).

---

## When the response is finalised

`context.onResponseFinalised(listener)` has a function called once the kernel has finalised the request's response: after the session is saved, the cookies are written and every header is stamped, and before the response is sent.

```typescript
// Illustrative — inside a middleware's handle()
context.onResponseFinalised((response, requestEnding) => {
    metrics.record(context.request.path, response.status, requestEnding);
});

return next();
```

It exists because code after `await next()` does not always see the response the client gets. A handler that throws unwinds through every middleware before its exception is turned into a response, so a middleware that wants the real status of every request, a thrown `404` or `500` included, registers a listener. The [request log](../../logging/request-logging.md) is written this way.

- **`response`** is the response the client is sent, with its final status and headers.
- **`requestEnding`** is `"completed"`, `"failed"` when something threw and the response is an error one, or `"aborted"` when the client disconnected or the server is shutting down, so whoever made the request may never read the response.
- **Listeners are called in the order they were registered**, each once. One that throws is logged on the `HTTP` channel and stops neither the others nor the response.
- **A listener reads.** The response is already finalised, so a change made to it there may not reach the client.
- **Keep a listener short and synchronous.** Write a log record, add to a count kept in memory. Do not write a listener as an `async` function: the kernel does not wait for it, so the response is sent while it runs, and what it does after its first `await` runs once the request's scope has ended, where nothing request-scoped can be resolved and its order against the other listeners is lost. Work that has to wait on something, such as a call over the network, does not belong in a listener. An async listener's rejection is still logged like a throw, as a safety net, since one nothing handles would end the server process.
- **Register before the response is returned**, from middleware or the handler. A registration made after the response was finalised, from a stream's producer say, throws `ResponseAlreadyFinalisedError`.

For a streamed response the listener runs when the response's headers are ready to send, not when the stream ends.

---

## The state map

Beyond the request and response, every `Context` carries a string-keyed state map. This is the sanctioned channel for passing data **forward** through the pipeline — a middleware computes something once, stashes it, and a later middleware or the route handler reads it back.

The state map is deliberately separate from the request and response. It is not serialised, not sent over the wire, and not visible to the client. It exists purely to share per-request data between the components that handle that request.

It lasts for one request. The map is created with the `Context` and is gone when the request ends, so nothing in it reaches a later request.

It is a small tool for small computed values: a resolved tenant, a start time, a flag a middleware worked out. Its keys are plain strings and its values are not type-checked, so reach for what the framework already gives a typed home before reaching for the map:

- The signed-in user is [`context.user`](#the-signed-in-user), which the web group's middleware loads.
- A value kept for the visitor from one request to the next is in [`context.session`](#the-session).
- A service that one request needs its own instance of is a request-scoped registration on the container, not an entry in the map. See [The request scope](../facades-and-helpers.md#the-request-scope).

### Reading and writing state

```typescript
context.set("startedAt", performance.now());

const startedAt = context.get<number>("startedAt");   // number | undefined
const hasStartedAt = context.has("startedAt");          // boolean
context.delete("startedAt");                            // true if the key existed
```

The full surface:

| Method | Returns | Behaviour |
| --- | --- | --- |
| `context.set<StateType>(key, value)` | `void` | Writes `value` under `key`. The `StateType` generic types the value you store. |
| `context.get<StateType>(key)` | `StateType \| undefined` | Reads the value back, cast to `StateType`; `undefined` when the key is absent. |
| `context.has(key)` | `boolean` | Whether the key is present. |
| `context.delete(key)` | `boolean` | Removes the entry; `true` if the key existed (`Map.delete` semantics). |
| `context.state` | `Map<string, unknown>` | The raw underlying `Map`, for when you need direct iteration or inspection. |

> **Important:** `context.get(...)`, `context.has(...)`, and `context.delete(...)` operate on the **state map** — they are not the request/response getters. `context.get("tenant")` reads state; `context.request` reads the request. The naming overlap is intentional (the state map reads like a small key/value store) but the two are entirely distinct. To read the incoming request, always reach for `context.request`.

`get<StateType>` casts the stored value to the generic you pass — the map itself holds `unknown`, so the type you assert is a contract you are responsible for keeping consistent between the writer and the reader. Pairing a typed `set<Tenant>("tenant", tenant)` with a matching `get<Tenant>("tenant")` keeps both ends honest.

### A realistic example: middleware resolves the current tenant

The canonical use of the state map is a middleware that computes something once — here the current tenant, resolved from the request host — and makes it available to every handler downstream without re-running the lookup. The raw host is *input* (immutable); the resolved `Tenant` is *computed app data*, so it belongs in the state map rather than on the request.

```typescript
import {
    HttpStatus,
    Middleware,
    type Context,
    type HttpResponse,
    type MiddlewareNext,
} from "voltis/http";

// Illustrative — assumes an injected tenant repository and a `Tenant` type.
export class ResolveTenantMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const host = context.request.host();

        const tenant = await this.tenants.findByHost(host);

        if (tenant === null)
        {
            return context.response.text("Unknown tenant", HttpStatus.NOT_FOUND);
        }

        // Share the resolved tenant with everything further down the pipeline.
        context.set<Tenant>("tenant", tenant);

        return next();
    }
}
```

The handler then reads it back with the same key and type, with no second lookup:

```typescript
public async dashboard(context: Context): Promise<HttpResponse>
{
    const tenant = context.get<Tenant>("tenant");

    if (tenant === undefined)
    {
        return context.response.text("Unknown tenant", HttpStatus.NOT_FOUND);
    }

    return context.response.json({ id: tenant.id, name: tenant.name });
}
```

Because the middleware runs earlier in the pipeline and short-circuits when no tenant matches, a handler mounted behind it can rely on the `"tenant"` key being present — but reading defensively (the `undefined` check above) keeps the handler safe if it is ever mounted on a route the middleware does not cover.

---

## How a Context is created

`Context` has a private constructor and is built through a static factory:

```typescript
public static create(bunRequest: Request, options: ContextOptions): Context
```

`Context.create(...)` wires up an `HttpRequest` (via `HttpRequest.fromBunRequest(bunRequest, options)`) and a fresh `HttpResponse`, then wraps both in a single `Context`. The framework's server calls this for you on every incoming request, supplying the `options` — the server-observed connection facts (remote IP, scheme), the trusted-proxy and cookie resolvers, the input expander, the URL generator, and the session's binding.

You never call `Context.create(...)` directly in application code — the framework hands you a fully-built `Context` in every middleware and handler. (The framework's own test suite builds one through dedicated request factories that supply the required `options`; a `Context` is never constructed by hand in userland.)

---

## Related

- [Request — The request's id](./request.md#the-requests-id) — what `context.requestId` is, where clients are shown it, and the `http.requestId` settings.
- [Request logging](../../logging/request-logging.md) — the request log, written from a `context.onResponseFinalised()` listener so it names the status a thrown request became.
- [Request](./request.md) — the full `HttpRequest` surface: typed query and body accessors, route parameters, and header helpers reached through `context.request`.
- [Immutable request input](./immutable-input.md) — why the state map (not the request) is the home for forward-looking data: request input is a frozen read-model you never rewrite.
- [Response](./response.md) — the `context.response` builder: JSON / HTML / text / XML helpers, status, headers, and redirects.
- [Response streaming](./streaming.md) — `context.response.stream()` / `eventStream()` and the `context.request.signal` disconnect signal that pairs with them.
- [Content Negotiation](./content-negotiation.md) — `context.respondTo({...})`, `request.wantsJson()`, and serving the right representation per `Accept`.
- [Middleware](../middleware.md) — the pipeline that threads the `Context` through your app, including the response-return contract that relies on the shared `context.response`.
- [Middleware Parameters](../middleware-params.md) — typed per-registration parameters and constructor injection, the other way middleware receives data alongside the `Context`.
- [Headers](./headers.md) — reading request headers and the date-header parser, all accessed via `context.request`.
- [Sessions](../../session/index.md) — `context.session`: the values a request keeps for the visitor's later requests.
- [Protecting routes](../../auth/protecting-routes.md) — `context.auth`, `context.user`, and the groups that load and require them.
- [Security headers — Content-Security-Policy](./security-headers.md#content-security-policy) — the policy whose `{csp-nonce}` placeholder `context.cspNonce` fills.
- [Views](../../views/index.md) — HTML rendered on the server, whose tags carry the nonce with no code of yours.
