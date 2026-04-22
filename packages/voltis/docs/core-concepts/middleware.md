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

The normal userland pattern is to extend the `Middleware` base class and implement `handle(context, next)`.

```typescript
import {
    HttpStatus,
    Middleware,
    type Context,
    type MiddlewareNext,
} from "voltis/http";

export class GlobalAuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        const authorizationHeader = context.request.header("Authorization");

        if (authorizationHeader === null)
        {
            context.response.text("Unauthorized", HttpStatus.UNAUTHORIZED);
            return;
        }

        await next();
    }
}
```

Important points:

- returning without `await next()` short-circuits the inner pipeline
- `await next()` continues to the next middleware or the route handler
- any code after `await next()` runs on the way back out of the onion

### Class And Instance References

Use class references by default:

```typescript
app.middleware(GlobalAuthMiddleware);
```

You can also pass a prepared instance when you need constructor arguments or preconfigured state:

```typescript
app.middleware(new GlobalAuthMiddleware());
```

Voltis currently documents and encourages class-based middleware usage. String aliases are not part of the current middleware API.

---

## Registering Global Middleware

Global middleware wraps the full HTTP lifecycle handled by `HttpKernel`.

Use:

- `app.middleware(...)` for middleware registered in the inbound request portion of the onion
- `app.afterMiddleware(...)` for middleware registered in the outbound response portion of the onion

```typescript
import { App } from "voltis/system";

const app = new App({
    basePath: import.meta.dir,
});

app.middleware(RequestLoggerMiddleware, GlobalAuthMiddleware);
app.afterMiddleware(ResponseLogMiddleware);
```

Register middleware before calling `app.boot()`. Middleware registration is part of application setup, just like route registration.

---

## First-Party Middleware

Voltis also includes first-party CORS support built on top of the middleware pipeline.

See:

- [CORS](../http/cors.md)

---

## Applying Middleware To Routes

Each route method returns a `RouteDefinitionBuilder`, which lets you attach route-specific middleware fluently:

```typescript
router.get("/dashboard", (context) => {
    return context.response.text("Dashboard");
})
    .middleware(GlobalAuthMiddleware)
    .afterMiddleware(ResponseLogMiddleware);
```

To remove matching middleware from a specific route, use `withoutMiddleware(...)`:

```typescript
router.get("/public", (context) => {
    return context.response.text("Public");
}).withoutMiddleware(GlobalAuthMiddleware);
```

Route exclusions apply to the final middleware stack for that route. That includes:

- matching global middleware
- inherited group middleware
- route-specific middleware

For class-based middleware, exclusions match by class identity. This means `withoutMiddleware(GlobalAuthMiddleware)` works whether that middleware was registered as `GlobalAuthMiddleware` or `new GlobalAuthMiddleware()`.

---

## Applying Middleware To Route Groups

Route groups can register middleware inside the group callback:

```typescript
router.group("/admin", (group) => {
    group.middleware(AdminAuthMiddleware);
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
    group.middleware(AdminAuthMiddleware);

    group.group("/public", (publicGroup) => {
        publicGroup.withoutMiddleware(AdminAuthMiddleware);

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
    type MiddlewareNext,
} from "voltis/http";
import { App } from "voltis/system";

class GlobalAuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        const middlewareTrail = context.get<string[]>("middlewareTrail") ?? [];
        middlewareTrail.push("global-auth");
        context.set("middlewareTrail", middlewareTrail);

        await next();
    }
}

class GlobalLogMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();

        context.response.setHeader("X-Trail", "global-log");
    }
}

const app = new App({
    basePath: import.meta.dir,
});

app.middleware(GlobalAuthMiddleware);
app.afterMiddleware(GlobalLogMiddleware);

app.routes((router) => {
    router.get("/public", (context) => {
        return context.response.json({
            trail: context.get<string[]>("middlewareTrail") ?? [],
        });
    }).withoutMiddleware(GlobalAuthMiddleware);

    router.get("/dashboard", (context) => {
        return context.response.json({
            trail: context.get<string[]>("middlewareTrail") ?? [],
        });
    });
});
```

In this example:

- `/public` removes `GlobalAuthMiddleware` from the global before stack for that route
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
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        console.log(`Incoming request: ${context.request.method} ${context.request.path}`);

        await next();
    }
}
```

### After-Only Example

```typescript
export class ResponseHeaderMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();

        context.response.setHeader("X-Framework", "Voltis");
    }
}
```

### Around Example

```typescript
export class RequestTimingMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        const startedAt = Date.now();

        await next();

        const durationInMilliseconds = Date.now() - startedAt;
        context.response.setHeader("X-Response-Time", `${durationInMilliseconds}ms`);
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

Middleware can stop the request pipeline by returning a response early instead of calling `next()`.

```typescript
import { HttpStatus } from "voltis/http";

export class BlockPreviewMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        if (context.request.queryParam("blocked") === "1")
        {
            context.response.text("Preview blocked by middleware.", HttpStatus.FORBIDDEN);
            return;
        }

        await next();
    }
}
```

When middleware returns early:

- inner middleware is skipped
- the route handler is skipped
- outer middleware that already entered the onion can still continue their post-`next()` work if they awaited deeper layers before the short-circuit happened

---

## Shared Request State

Middleware and route handlers can share per-request state through the `Context`.

```typescript
export class RequestIdMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        context.set("requestId", crypto.randomUUID());

        await next();
    }
}

router.get("/profile", (context) => {
    const requestId = context.get<string>("requestId");

    return context.response.json({
        requestId: requestId ?? null,
    });
});
```

This is useful for:

- request tracing
- timing information
- authentication state
- middleware communication that should stay scoped to one request

---

## Error Handling

If middleware throws and the error is not handled inside the middleware itself, Voltis lets that error bubble to `HttpKernel`, which converts the request into a `500 Internal Server Error` response.

Use early responses for expected control flow such as:

- authentication failures
- authorization failures
- validation blocking

Reserve thrown errors for unexpected failures.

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

### Not Yet Implemented

TODO:

- named middleware groups such as `web` or `auth`
- parameterised middleware aliases such as `role:admin`
- string alias middleware registration
