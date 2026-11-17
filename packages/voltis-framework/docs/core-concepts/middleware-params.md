# Middleware Parameters

Middleware parameters let you pass per-registration configuration directly to a middleware class when you attach it to a route, group, or group definition. Each registration site can supply its own values, so one middleware class can serve multiple use cases without subclassing or global state.

---

## Why Parameters

A single middleware class often needs to behave differently in different places. Without parameters you end up with multiple classes (`ThrottleMiddlewareFiftyPerMinute`, `ThrottleMiddlewareHundredPerMinute`) or you reach for global config. Parameters solve this cleanly — one class, configured per-registration.

```typescript
// Standard routes — 60 requests per minute
router.group({ prefix: '/calendar', middleware: [ThrottleMiddleware.with(60, '1m')] }, (group) => {
    group.get('/', CalendarController.index);
});

// Export endpoint — restricted to 5 per hour
router.get('/calendar/export', CalendarController.export)
    .middleware(ThrottleMiddleware.with(5, '1h'));
```

---

## Defining Parameters on a Middleware

Declare extra parameters on `handle()` after `context` and `next`. Parameters can be required or have default values.

```typescript
import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class ThrottleMiddleware extends Middleware
{
    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number,
        window: string,
    ): Promise<HttpResponse>
    {
        // TODO: check the rate limit using limit and window
        return next();
    }
}
```

The runner always calls `handle(context, next)` — the extra parameters are spread in at dispatch time by the framework. You never call `handle()` manually.

---

## Attaching Parameters with `with()`

Call the static `with(...params)` method on the middleware class. TypeScript infers the accepted parameter types directly from the `handle()` signature, so the wrong types or wrong number of arguments are a compile error.

```typescript
ThrottleMiddleware.with(60, '1m')   // limit: 60, window: '1m'
ThrottleMiddleware.with(5, '1h')    // limit: 5,  window: '1h'
```

`with()` returns a `BoundMiddlewareReference`. This can be used anywhere a normal middleware class or instance reference is accepted:

- `route.middleware(...)`
- `route.afterMiddleware(...)`
- `router.group({ middleware: [...] }, callback)`
- `group.middleware(...)`
- `group.add(key, [...])`

---

## Default Parameter Values

If `handle()` declares default values for a parameter, that parameter becomes optional in `with()`. You can omit it or override it:

```typescript
export class ThrottleMiddleware extends Middleware
{
    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number = 60,
        window: string = '1m',
    ): Promise<HttpResponse>
    {
        return next();
    }
}

// All three are valid:
ThrottleMiddleware                   // use bare class — both defaults apply
ThrottleMiddleware.with(30)          // override limit; window uses default '1m'
ThrottleMiddleware.with(30, '30s')   // override both
```

When you use a bare class reference without `with()`, the JavaScript default parameter mechanism activates at call time. No `with()` is ever required when all parameters have defaults.

---

## `with()` Is Always Optional

Middleware with no extra parameters beyond `context` and `next` never needs `with()`. A bare class reference continues to work exactly as it always has:

```typescript
// No params — with() is never needed. SessionMiddleware comes from voltis/session;
// AuthMiddleware is the app's own, in shared/Interface/Middleware/.
router.get('/dashboard', DashboardController.index)
    .middleware(SessionMiddleware, AuthMiddleware);
```

`with()` is only for middleware that declares extra parameters.

---

## Exclusions with `withoutMiddleware()`

When excluding middleware, always pass the bare class. Parameters are part of a registration's configuration, not part of its identity. `withoutMiddleware(ThrottleMiddleware)` excludes every `ThrottleMiddleware` from the route's stack, regardless of what params any given registration used.

```typescript
// Correct
route.withoutMiddleware(ThrottleMiddleware);

// Also accepted, but unnecessary — params are ignored for exclusions
route.withoutMiddleware(ThrottleMiddleware.with(60, '1m'));
```

---

## Using Parameters in Middleware Group Definitions

`BoundMiddlewareReference` values can be placed inside group definitions:

```typescript
group.add(HttpGroup.Api, [
    ThrottleMiddleware.with(60, '1m'),
    JsonResponseMiddleware,              // bare class — no params needed
]);
```

When the group key is expanded at compile time, each reference (bare class or bound ref) is kept intact and resolved per-request at dispatch time.

---

## Constructor Injection

Middleware classes can declare dependencies in their constructor. The framework resolves them automatically from the service container when a request is dispatched.

```typescript
// Illustrative — assumes a RateLimiterService of your own
import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class ThrottleMiddleware extends Middleware
{
    public constructor(private readonly rateLimiter: RateLimiterService)
    {
        super();
    }

    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number = 60,
        window: string = '1m',
    ): Promise<HttpResponse>
    {
        const key = `throttle:${context.request.clientIp()}`;

        if (await this.rateLimiter.isExceeded(key, limit, window))
        {
            return context.response.text('Too Many Requests', 429);
        }

        return next();
    }
}
```

The `RateLimiterService` is injected via the constructor — the framework resolves it from the container the same way it resolves controller dependencies, per dispatch, against the current request.

**Important:** constructor injection is for service dependencies — process-wide (services, repositories, clients) or [request-scoped](#request-scoped-dependencies-in-middleware) alike. Per-registration *configuration* (a limit, a window, a role name) belongs in `handle()` parameters via `with()`, never in the constructor.

### Registering for Constructor Injection

For the container to inject a dependency, the class must be resolvable. In most cases this is automatic — the framework scans your modules directory and builds a dependency map. No manual binding is required for most services.

For cases where automatic resolution is not possible (e.g. the dependency requires a runtime value at construction), register a factory binding in a module's `register()` hook:

```typescript
public register(container: ServiceContainer): void
{
    container.bindFactory(ThrottleMiddleware, async (context) => {
        const config = await context.resolve(RateLimiterService);
        return new ThrottleMiddleware(config);
    });
}
```

See [Service Container](./service-container.md) for full details on bindings and lifetimes.

## Request-scoped dependencies in middleware

Middleware is a full participant in the [request scope](./facades-and-helpers.md#the-request-scope): resolution runs against the current request's per-request instance store, on both the global and route-level stacks. A constructor-injected **request-scoped** dependency is therefore the *same instance* the route handler, the exception layers, and any request-scoped facade observe within that request — and a fresh one on the next request.

The example app's `CalendarVisit` is such a service: one instance, carrying one visit token, per request. `CalendarModule.register()` registers it with `container.requestScoped(CalendarVisit, CalendarVisit)`, and a middleware can take it in its constructor:

```typescript
// modules/Calendar/Interface/Middleware/VisitTokenMiddleware.ts
import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';
import { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';

export class VisitTokenMiddleware extends Middleware
{
    public constructor(private readonly visit: CalendarVisit)
    {
        super();
    }

    public override async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();

        // The same CalendarVisit the controller and the Visit facade
        // resolve in this request, so the header carries their token.
        return response.setHeader('X-Visit-Token', this.visit.token());
    }
}
```

These rules keep it correct:

- **Leave the middleware class itself unregistered (the default), or transient.** An unregistered middleware constructs per dispatch, so each request's construction receives that request's instances. A middleware registered as a `singleton` is constructed once, so it would pin its *first* request's request-scoped dependencies for every request after — the cross-request leak the scope exists to prevent. The container refuses it: boot validation fails with `CaptiveDependencyError`, and a dispatch that reaches the construction anyway fails with `CaptiveResolutionError`. See [Singletons and Request-Scoped Services](./service-container.md#singletons-and-request-scoped-services).
- **Request-scoped facades work in `handle()` too.** Middleware runs inside the request's scope, so `await Visit.current()` (or a helper twin) resolves the same per-request instance as constructor injection — the natural path when a middleware only occasionally needs the service. Advanced glue can read the frame itself via `RequestScope.currentFrame()`; see [The frame API](./facades-and-helpers.md#the-frame-api).

The request's [unit of work](../database/orm/unit-of-work.md) is not a service of this kind. The framework gives every request its own, and no app registers one: middleware reaches it through the commit methods it inherits from `Middleware` ([Middleware — Committing from Middleware](./middleware.md#committing-from-middleware)).

---

## Parameters vs Constructor Injection

| Concern | Use |
|---------|-----|
| Per-registration configuration (limit, window, role name, etc.) | `handle()` params via `with()` |
| Service dependencies — process-wide or [request-scoped](#request-scoped-dependencies-in-middleware) | Constructor injection |

The two are independent. A middleware can have both:

```typescript
export class ThrottleMiddleware extends Middleware
{
    public constructor(private readonly rateLimiter: RateLimiterService)
    {
        super();
    }

    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number = 60,
        window: string = '1m',
    ): Promise<HttpResponse>
    {
        // rateLimiter — resolved from the container at dispatch
        // limit, window — supplied per-registration via with()
        const key = `throttle:${context.request.clientIp()}`;

        if (await this.rateLimiter.isExceeded(key, limit, window))
        {
            return context.response.text('Too Many Requests', 429);
        }

        return next();
    }
}

// Usage
ThrottleMiddleware.with(60, '1m')
```

---

## Public API Summary

| Export | Kind | Purpose |
|--------|------|---------|
| `Middleware.with(...params)` | static method | Create a `BoundMiddlewareReference` carrying this class and its params |
| `BoundMiddlewareReference` | type | The object produced by `with()` — holds `middlewareClass` and `params` |

---

## Related

- [Middleware](./middleware.md) — the pipeline itself: global, route, and group registration, exclusions, and the onion model.
- [Service Container](./service-container.md) — bindings, the three lifetimes, and factory registrations behind constructor injection.
- [Facades & Helpers — request-scoped facades](./facades-and-helpers.md#request-scoped-facades) — the ambient access path middleware shares one request scope with.
- [The unit of work](../database/orm/unit-of-work.md) — the per-request state the framework keeps itself, reached through the commit methods rather than injection.
