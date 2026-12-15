# Middleware

Middleware lets you run code around the HTTP request lifecycle in Voltis. It can inspect the request, share state through the `Context`, stop the pipeline early, and modify the response before it is sent.

Voltis middleware is reference-based. You register middleware using class references or prepared instances rather than string aliases.

---

## What Middleware Does

Each middleware receives:

- the current `Context`
- a `next()` callback that continues the pipeline

Middleware can:

- run logic before the route handler
- run logic after the route handler
- do work on both sides of the handler
- return a response early and stop the inner pipeline
- share per-request data with other middleware and handlers through `context.get()` / `context.set()`

---

## Defining Middleware

Extend the `Middleware` base class and implement `handle(context, next)`. Every middleware must return an `HttpResponse` — either one you produce yourself (short-circuit) or the one you got back from `next()` (pass-through or transform). This gives you a compile-time guarantee that every branch of your middleware produced a response.

```typescript
import {
    HttpStatus,
    Middleware,
    type Context,
    type HttpResponse,
    type MiddlewareNext,
} from "voltis/http";

export class RequireTenantMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const tenantSlug = context.request.header("X-Tenant");

        if (tenantSlug === null)
        {
            return context.response.text("The X-Tenant header is required.", HttpStatus.BAD_REQUEST);
        }

        return next();
    }
}
```

### Return Contract

Every `handle()` call must return `context.response`. There are two idiomatic shapes:

1. **Short-circuit** — return `context.response` without calling `next()`. The request never reaches deeper middleware or the route handler. Use this for auth rejections, rate-limit denials, maintenance-mode notices, and so on:

    ```typescript
    if (!authorized) {
        return context.response.text("Unauthorized", HttpStatus.UNAUTHORIZED);
    }
    ```

2. **Continue (pass-through or transform)** — call `next()` to advance the pipeline and return its result. `next()` always returns `context.response`, so the simplest form is a bare `return next()`. When you want to inspect or mutate the response produced downstream, capture it first:

    ```typescript
    const response = await next();
    response.setHeader("X-Response-Time", elapsed);
    return response;
    ```

    Every cross-cutting decorator — CORS headers, trace IDs, timing, compression, error envelopes — fits this shape.

Returning anything other than `context.response` is rejected — at compile time for non-`HttpResponse` returns (the `MiddlewareContract` type guards this), and at runtime for a fresh `HttpResponse` instance (the runner throws because it would silently strip framework decorators written to `context.response`).

### Common Patterns

**Short-circuit with an explicit response:**

```typescript
return context.response.json({ error: "rate limit exceeded" }, HttpStatus.TOO_MANY_REQUESTS);
```

**Pre-processing (run before the handler, then continue):**

```typescript
context.set("startedAt", performance.now());
return next();
```

**Error-translation (convert downstream errors into a specific response):**

```typescript
// Illustrative — ValidationException is imported from voltis/validation
try {
    return await next();
}
catch (error) {
    if (error instanceof ValidationException) {
        return context.response.json({ errors: error.errors }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    throw error;
}
```

### Mutating The Response (Three Equivalent Patterns)

The most common kind of middleware just adds a header, trace ID, or timing value to the outgoing response. There are three ways to write this. All three produce the same result — pick the one that fits your taste.

> Important semantic note: `return response` **after** `await next()` is not a short-circuit. Short-circuit only happens when you don't call `next()`. Once `next()` has been awaited, the chain already ran; `return` is just forwarding its result back up the onion.
>
> Also important: every request has exactly one response object (`context.response`) and every middleware, handler, and controller action returns that instance. `next()` always returns `context.response`, so capturing its return and mutating it is safe — you're operating on the same object everyone else in the chain is too.

#### Pattern 1 — One-liner (chainable)

`HttpResponse` mutators like `setHeader`, `setStatus`, `appendHeader`, and `setContentType` return `this`, so you can chain directly off `next()`:

```typescript
export class PoweredByMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return (await next()).setHeader("X-Powered-By", "Voltis");
    }
}
```

Use this when you only need the returned response and one (or a few chained) mutations. It's the shortest form.

#### Pattern 2 — Capture, mutate, return

When you need to run logic against the returned response — reading its status, branching on content type, computing a header from timing state — capture it first:

```typescript
export class ResponseTimingMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const startedAt = Date.now();
        const response = await next();
        response.setHeader("X-Response-Time", `${Date.now() - startedAt}ms`);
        return response;
    }
}
```

This is the most explicit form and the one to reach for any time the "after" side does more than a single chained call. It's the same pattern the first-party `CorsRequestProcessor` uses to write CORS headers onto the response on the way out of the onion.

#### Pattern 3 — Mutate `context.response`, then continue

You can also mutate `context.response` *before* calling `next()` and just return `next()`:

```typescript
export class PoweredByMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.response.setHeader("X-Powered-By", "Voltis");
        return next();
    }
}
```

This works because `context.response` is the single response instance for the request — the same one every handler and middleware returns, and the same one `next()` produces. Your pre-set header lives on that object and survives back up the onion whether downstream code mutates it further or not.

All three patterns are equally safe under the strict `context.response`-only contract. Pick on readability alone.

#### Quick Reference

| Goal | Pattern |
|------|---------|
| Add a single header to every response | `return (await next()).setHeader("X-Powered-By", "Voltis");` |
| Decorate the response with logic that reads it | `const r = await next(); r.setHeader(...); return r;` |
| Pre-mutate `context.response` and continue | `context.response.setHeader(...); return next();` |

### `return next()` Vs `return await next()`

Both forms work and both produce the same response in the happy path, because `handle()` is `async` and the runner awaits whatever it returns. The difference matters for error handling and stack traces.

**When there is no `try/catch` and no post-`next()` code**, either form is fine:

```typescript
return next();         // shortest, equivalent in this case
return await next();   // also fine; marginally better stack traces
```

**When there is a `try/catch` around `next()`, you must use `return await next()`.** Without the `await`, your function returns the promise *before* it rejects, so the `catch` block never sees the error:

```typescript
// BROKEN — the catch never runs. The promise rejects after this function has
// already returned, so the rejection escapes the try/catch entirely.
try {
    return next();
}
catch (error) {
    return context.response.text("Server error", 500);
}

// CORRECT — await forces the rejection to surface inside this frame so the
// catch can handle it.
try {
    return await next();
}
catch (error) {
    return context.response.text("Server error", 500);
}
```

This is the single most important gotcha in the middleware contract. Any middleware that wraps `next()` in a `try/catch`, a `try/finally`, or any other control-flow block that reacts to downstream errors must use `return await next()`.

**When you need the resolved response** — to inspect, mutate, or compose with other values — you already write `await next()`, so the question doesn't come up.

**Guidance**: if you always write `return await next()`, you can't accidentally introduce the try/catch footgun later, and you get better stack traces when something deeper throws. If you prefer the shorter `return next()` for pure pass-through, that's fine too — just remember to upgrade to `return await` the moment you add error handling around it.

> Why the newer TS guidance favours `return await`: historically the `no-return-await` ESLint rule flagged `return await foo()` as redundant. V8 and the TypeScript team reversed that guidance because `return await` keeps the current async frame on the stack when the inner promise rejects, giving cleaner stack traces that point at your middleware rather than just the runner. The modern `@typescript-eslint/return-await` rule with `"always"` or `"error-handling-correctness-only"` encodes this.

### Class And Instance References

Use class references by default:

```typescript
app.middleware(RequireTenantMiddleware);
```

You can also pass a prepared instance when you want preconfigured state:

```typescript
app.middleware(new RequireTenantMiddleware());
```

Middleware whose constructor declares **service dependencies** does not need a prepared instance — keep the class reference and the container injects them at resolution time (see [Middleware Parameters](./middleware-params.md)).

Voltis currently documents and encourages class-based middleware usage. String aliases are not part of the current middleware API.

---

## Registering Global Middleware

Global middleware wraps the full HTTP lifecycle handled by `HttpKernel`.

The framework may register its own global **before** middleware ahead of yours. **CORS** is always wired that way internally (first in the before stack) so preflights and response headers stay correct — configure it through [CORS](./http/cors.md), not by adding a CORS class to the global middleware.

Declare global middleware on the app's HTTP kernel, `bootstrap/HttpKernel.ts`, as a new app does:

- `globalBeforeMiddleware` for middleware in the inbound request portion of the onion
- `globalAfterMiddleware` for middleware in the outbound response portion of the onion

```typescript
// bootstrap/HttpKernel.ts — Illustrative: RequireTenantMiddleware and ResponseLogMiddleware are your own middleware classes
import type { MiddlewareReference } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        RequestLoggingMiddleware,
        RequireTenantMiddleware,
    ];

    protected override readonly globalAfterMiddleware: readonly MiddlewareReference[] = [
        ResponseLogMiddleware,
    ];
}
```

As the app boots, the kernel passes each list, in its order, to `app.middleware(...)` and `app.afterMiddleware(...)`. An app that builds its `App` without a kernel definition calls those two methods itself ([Kernels](../system/kernels.md)).

Register middleware before calling `app.boot()`. Middleware registration is part of application setup, just like route registration.

---

## First-Party Middleware

Voltis includes first-party CORS support implemented as middleware, but **CORS is registered internally** as global before-middleware (see [Middleware stack placement](./http/cors.md#middleware-stack-placement) in the CORS guide). Your global middleware runs after that layer.

See:

- [CORS](./http/cors.md)

---

## Applying Middleware To Routes

Each route method returns a `RouteDefinitionBuilder`, which lets you attach route-specific middleware fluently:

```typescript
router.get("/dashboard", (context) => {
    return context.response.text("Dashboard");
})
    .middleware(RequireTenantMiddleware)
    .afterMiddleware(ResponseLogMiddleware);
```

To remove matching middleware from a specific route, use `withoutMiddleware(...)`:

```typescript
router.get("/public", (context) => {
    return context.response.text("Public");
}).withoutMiddleware(RequireTenantMiddleware);
```

Route exclusions apply to the final middleware stack for that route. That includes:

- matching global middleware
- inherited group middleware
- route-specific middleware

For class-based middleware, exclusions match by class identity. This means `withoutMiddleware(RequireTenantMiddleware)` works whether that middleware was registered as `RequireTenantMiddleware` or `new RequireTenantMiddleware()`.

---

## Applying Middleware To Route Groups

Route groups can register middleware inside the group callback:

```typescript
router.group("/admin", (group) => {
    group.middleware(HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware);
    group.afterMiddleware(AdminAuditMiddleware);

    group.get("/users", (context) => {
        return context.response.text("Users");
    });

    group.get("/settings", (context) => {
        return context.response.text("Settings");
    });
});
```

Group middleware is inherited by child routes. Nested groups merge middleware predictably, so parent middleware wraps child middleware.

You can also remove inherited middleware for an entire nested subtree:

```typescript
router.group("/admin", (group) => {
    group.middleware(HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware);

    group.group("/public", (publicGroup) => {
        publicGroup.withoutMiddleware(RequireAdminMiddleware);

        publicGroup.get("/status", (context) => {
            return context.response.text("OK");
        });
    });
});
```

---

## Excluding Global Middleware For A Single Route

Route exclusions can remove matching global middleware for one route while leaving the rest of the global stack intact.

> The example below uses `app.routes()` for brevity. The same middleware registration and exclusion APIs work unchanged on routes registered inside a Module's `boot()` hook — see [Routing](./routing.md) for both registration patterns.

```typescript
import {
    Middleware,
    type Context,
    type HttpResponse,
    type MiddlewareNext,
} from "voltis/http";
import { App } from "voltis/system";

class RequireTenantMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const middlewareTrail = context.get<string[]>("middlewareTrail") ?? [];
        middlewareTrail.push("require-tenant");
        context.set("middlewareTrail", middlewareTrail);

        return next();
    }
}

class GlobalLogMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.setHeader("X-Trail", "global-log");
        return response;
    }
}

const app = new App({
    basePath: import.meta.dir,
});

app.middleware(RequireTenantMiddleware);
app.afterMiddleware(GlobalLogMiddleware);

app.routes((router) => {
    router.get("/public", (context) => {
        return context.response.json({
            trail: context.get<string[]>("middlewareTrail") ?? [],
        });
    }).withoutMiddleware(RequireTenantMiddleware);

    router.get("/dashboard", (context) => {
        return context.response.json({
            trail: context.get<string[]>("middlewareTrail") ?? [],
        });
    });
});
```

In this example:

- `/public` removes `RequireTenantMiddleware` from the global before stack for that route
- `GlobalLogMiddleware` still runs because it is not excluded
- unmatched requests still run the full global middleware stack, because there is no matched route to provide route-level exclusions

---

## Onion Model

Voltis middleware follows an onion-style pipeline. Each layer can do work before the inner pipeline runs, and more work after the inner pipeline returns.

```mermaid
flowchart TD
  request[Request] --> globalBefore["Global middleware before next"]
  globalBefore --> groupBefore["Group middleware before next"]
  groupBefore --> routeBefore["Route middleware before next"]
  routeBefore --> handler[Route handler]
  handler --> routeAfter["Route middleware after next"]
  routeAfter --> groupAfter["Group middleware after next"]
  groupAfter --> globalAfter["Global middleware after next"]
  globalAfter --> response[Response]
```

The important rule is this:

- code before `await next()` runs on the way in
- code after `await next()` runs on the way out

That means a single middleware class can do before work, after work, or both.

---

## `middleware()` Vs `afterMiddleware()`

`middleware()` and `afterMiddleware()` do not use different middleware contracts. Both register the same kind of middleware class.

The difference is where Voltis places that middleware in the composed onion stack.

Use:

- `middleware()` when the middleware conceptually belongs in the inbound request portion of the stack
- `afterMiddleware()` when the middleware conceptually belongs in the outbound response portion of the stack

The actual before/after behaviour still comes from where your code is placed relative to `await next()` inside `handle()`.

### Before-Only Example

```typescript
export class RequestLoggerMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        console.log(`Incoming request: ${context.request.method} ${context.request.path}`);

        return next();
    }
}
```

### After-Only Example

```typescript
export class ResponseHeaderMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.setHeader("X-Framework", "Voltis");
        return response;
    }
}
```

### Around Example

```typescript
export class RequestTimingMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const startedAt = Date.now();

        const response = await next();

        const durationInMilliseconds = Date.now() - startedAt;
        response.setHeader("X-Response-Time", `${durationInMilliseconds}ms`);

        return response;
    }
}
```

You do not need separate middleware classes for “before” and “after” phases. One middleware class can do both when that makes sense.

### Important Warning

If you register a middleware that only does post-`next()` work via `app.middleware()` instead of `app.afterMiddleware()`, it will still run, but it will be nested differently than intended. Voltis does not currently detect that mistake at runtime.

---

## Execution Order

Registration order is predictable:

- `middleware(A, B)` means `A` runs before `B` on the way in
- `afterMiddleware(A, B)` means `A` runs before `B` on the way out
- parent group middleware wraps child group middleware
- route middleware is the innermost middleware layer around the handler

For before middleware, the first registered middleware is the outermost wrapper.

For after middleware, Voltis reverses the internal after stack so post-handler execution still matches the order you registered.

---

## Short-Circuiting Requests

Middleware can stop the request pipeline by **returning an `HttpResponse`** instead of calling `next()`. This is the explicit, self-documenting way to express "deny this request and produce a response":

```typescript
import { HttpStatus, Middleware, type Context, type HttpResponse, type MiddlewareNext } from "voltis/http";

export class BlockPreviewMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (context.request.query.get("blocked") === "1")
        {
            return context.response.text("Preview blocked by middleware.", HttpStatus.FORBIDDEN);
        }

        return next();
    }
}
```

When middleware short-circuits by returning a response:

- inner middleware is skipped
- the route handler is skipped
- outer middleware that already entered the onion still runs its post-`next()` code with the short-circuit response threaded through — so response decorators like "X-Response-Time" still apply

---

## Shared Request State

Middleware and route handlers can share per-request state through the `Context`.

```typescript
export class RequestTimingMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.set("startedAt", performance.now());

        return next();
    }
}

router.get("/profile", (context) => {
    const startedAt = context.get<number>("startedAt");

    return context.response.json({
        startedAt: startedAt ?? null,
    });
});
```

This is useful for:

- request tracing
- timing information
- the current tenant
- middleware communication that should stay scoped to one request

The signed-in user is not kept here: it is `context.user`, which the web group loads ([Protecting routes](../auth/protecting-routes.md)).

---

## Error Handling

If middleware throws and the error is not handled inside the middleware itself, Voltis lets that error bubble to `HttpKernel`, which hands it to the app's global exception handlers and then to the framework default — the same path an error thrown by a route handler takes once it leaves the middleware chain. An HTTP exception answers with its own status, and an error no handler maps answers with a `500 Internal Server Error` response. See [Exception Handling](./exception-handling.md).

Use early responses for expected control flow such as:

- a request missing what the route needs, such as a header
- a feature switched off for this visitor
- validation blocking

Reserve thrown errors for unexpected failures.

### Code after `await next()` and a thrown error

A throw from the route handler, or from any middleware after this one, that no controller exception handler renders **rejects `next()`**. So in every middleware, global ones included:

- **The code after `await next()` does not run** for that request. A header a middleware adds on the way out is missing from the error response, and so is anything else it does there. Code in a `finally` block still runs.
- **The kernel resets the response before it renders the error,** so a header a middleware set before calling `next()` is gone from the error response too. The one exception is a security header your code wrote, which is [kept across the reset](./http/security-headers.md#what-gets-stamped-and-when).

An error a **controller's own exception handler** renders is different: `next()` resolves with the rendered error response, and the code after it runs, as [Committing from Middleware](#committing-from-middleware) below warns.

```typescript
// Illustrative — Middleware, Context, HttpResponse and MiddlewareNext imported from voltis/http
export class ResponseTimeMiddleware extends Middleware
{
    public override async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const startedAt = performance.now();
        const response = await next();

        // Not reached when a thrown error leaves the chain: the error
        // response the framework renders has no X-Response-Time header.
        return response.setHeader('X-Response-Time', `${Math.round(performance.now() - startedAt)}ms`);
    }
}
```

Pick the tool by what you need:

- **To see how every request ended,** a thrown one included, register a listener with [`context.onResponseFinalised()`](./http/context.md#when-the-response-is-finalised). It runs with the response the client is sent, whatever produced it:

  ```typescript
  public override async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
  {
      const startedAt = performance.now();

      context.onResponseFinalised((finalResponse) =>
      {
          // Illustrative — `metrics` is the app's own counter.
          metrics.recordRequest(finalResponse.status, performance.now() - startedAt);
      });

      return next();
  }
  ```

- **To shape an error response,** write a global or controller exception handler's `render()` ([Exception Handling](./exception-handling.md)).
- **For the framework's own headers** (the security headers, CORS, cookies, the session's cookie and `X-Request-Id`), do nothing: each is applied as the response is finalised, error responses included.

---

## Committing from Middleware

`Middleware` carries the commit methods — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` — as `Controller`, `Service`, `Handler`, `Command`, `Listener`, `Subscriber` and `Job` do. They reach the request's [unit of work](../database/orm/unit-of-work.md), and they are `protected`, so only the middleware class and its subclasses call them.

Calling `this.commit()` after `await next()` is legal, and writes whatever the request staged. Avoid it:

- **It writes what a failed action staged.** When the controller's own exception handler renders a throw, `next()` still resolves normally, with the rendered error response, so a commit after it writes whatever the action staged before it threw. A throw no controller handler renders rejects `next()` instead, so the commit is never reached.
- **It hides a forgotten commit.** A request that ends without failing, with writes still staged, is reported at its end; a middleware that commits every request writes them silently instead.

```typescript
// Illustrative — Middleware, Context, HttpResponse and MiddlewareNext imported from voltis/http
// ❌ Commits around the action, whether or not the action succeeded
export class CommitAfterMiddleware extends Middleware
{
    public override async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        await this.commit();
        return response;
    }
}
```

Commit where the work is done — in the controller action, the handler or the service. The commit methods are taught in full on [The application layer](./application-layer.md). `Middleware` also carries `dispatch()`, which announces an event ([Events — Dispatching](../events/dispatching.md)), and `queue()`, which queues a job, so a middleware cannot declare an instance member of either name.

---

## Middleware Groups and Aliases

Voltis supports typed middleware groups and aliases, letting you bundle and name sets of middleware behind a single typed key.

See [Middleware Groups and Aliases](./middleware-groups.md) for the full guide.

---

## Middleware Parameters and Constructor Injection

Middleware can accept typed per-registration parameters via `Middleware.with(...)`, and can declare constructor dependencies that are injected automatically from the service container.

Middleware resolution runs against the current request's per-request store, so a constructor-injected **request-scoped** dependency is the same instance the route handler, the exception layers, and any [request-scoped facade](./facades-and-helpers.md#request-scoped-facades) read within that request — middleware is a full participant in the request scope, on both the global and route-level stacks.

See [Middleware Parameters](./middleware-params.md) for the full guide, including [request-scoped dependencies in middleware](./middleware-params.md#request-scoped-dependencies-in-middleware) — the worked example, the facade alternative, and why a middleware injecting request-scoped services cannot itself be registered as a singleton.

---

## Current Status

### Supported Today

- global middleware
- route middleware
- group middleware
- nested group inheritance
- route and group exclusions
- class and prepared instance references
- before, after, and around middleware patterns
- named middleware groups (typed keys, not strings)
- middleware aliases (typed keys, not strings)
- typed per-registration parameters via `Middleware.with()`
- constructor injection of services from the DIC
- the commit methods, reaching the request's unit of work

---

## Related

- [Middleware Parameters](./middleware-params.md) — per-registration parameters with `with()`, constructor injection, and request-scoped dependencies.
- [Middleware Groups and Aliases](./middleware-groups.md) — bundling and naming sets of middleware behind typed keys.
- [Routing](./routing.md) — the routes and groups middleware attaches to.
- [CORS](./http/cors.md) — the first-party middleware the framework registers itself.
- [Exception Handling](./exception-handling.md) — where an error thrown in middleware goes once it leaves the chain.
- [Context — When the response is finalised](./http/context.md#when-the-response-is-finalised) — `context.onResponseFinalised()`, for code that must see every request's final response, a thrown one included.
- [The application layer](./application-layer.md) — the commit methods middleware shares with controllers, services, handlers, commands, listeners, subscribers and jobs.
