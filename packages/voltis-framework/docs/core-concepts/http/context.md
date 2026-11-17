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

---

## The state map

Beyond the request and response, every `Context` carries a string-keyed state map. This is the sanctioned channel for passing data **forward** through the pipeline — a middleware computes something once, stashes it, and a later middleware or the route handler reads it back.

The state map is deliberately separate from the request and response. It is not serialised, not sent over the wire, and not visible to the client. It exists purely to share per-request data between the components that handle that request.

### Reading and writing state

```typescript
context.set("requestId", crypto.randomUUID());

const requestId = context.get<string>("requestId");   // string | undefined
const hasRequestId = context.has("requestId");          // boolean
context.delete("requestId");                            // true if the key existed
```

The full surface:

| Method | Returns | Behaviour |
| --- | --- | --- |
| `context.set<StateType>(key, value)` | `void` | Writes `value` under `key`. The `StateType` generic types the value you store. |
| `context.get<StateType>(key)` | `StateType \| undefined` | Reads the value back, cast to `StateType`; `undefined` when the key is absent. |
| `context.has(key)` | `boolean` | Whether the key is present. |
| `context.delete(key)` | `boolean` | Removes the entry; `true` if the key existed (`Map.delete` semantics). |
| `context.state` | `Map<string, unknown>` | The raw underlying `Map`, for when you need direct iteration or inspection. |

> **Important:** `context.get(...)`, `context.has(...)`, and `context.delete(...)` operate on the **state map** — they are not the request/response getters. `context.get("user")` reads state; `context.request` reads the request. The naming overlap is intentional (the state map reads like a small key/value store) but the two are entirely distinct. To read the incoming request, always reach for `context.request`.

`get<StateType>` casts the stored value to the generic you pass — the map itself holds `unknown`, so the type you assert is a contract you are responsible for keeping consistent between the writer and the reader. Pairing a typed `set<User>("user", user)` with a matching `get<User>("user")` keeps both ends honest.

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

- [Request](./request.md) — the full `HttpRequest` surface: typed query and body accessors, route parameters, and header helpers reached through `context.request`.
- [Immutable request input](./immutable-input.md) — why the state map (not the request) is the home for forward-looking data: request input is a frozen read-model you never rewrite.
- [Response](./response.md) — the `context.response` builder: JSON / HTML / text / XML helpers, status, headers, and redirects.
- [Response streaming](./streaming.md) — `context.response.stream()` / `eventStream()` and the `context.request.signal` disconnect signal that pairs with them.
- [Content Negotiation](./content-negotiation.md) — `context.respondTo({...})`, `request.wantsJson()`, and serving the right representation per `Accept`.
- [Middleware](../middleware.md) — the pipeline that threads the `Context` through your app, including the response-return contract that relies on the shared `context.response`.
- [Middleware Parameters](../middleware-params.md) — typed per-registration parameters and constructor injection, the other way middleware receives data alongside the `Context`.
- [Headers](./headers.md) — reading request headers and the date-header parser, all accessed via `context.request`.
- [Sessions](../../session/index.md) — `context.session`: the values a request keeps for the visitor's later requests.
