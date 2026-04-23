# Controllers

Controllers are classes that handle HTTP requests for a specific area of your application. Voltis controllers integrate with the service container, so their dependencies are auto-injected — no boilerplate required.

---

## Creating a Controller

A controller is a class that extends `Controller` from `voltis/http`. Each public method is an **action** that handles one route.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

class UserControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ users: [] });
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ id: context.request.params.id });
    }
}

export const UserController = bindController(UserControllerDefinition);
```

Two things are required:

1. Extend `Controller`.
2. Export the result of `bindController(YourControllerDefinition)` — this creates the action references used to register routes.

Every action must either **return an `HttpResponse`** or declare `Promise<void>` if it has no response body to produce — see [Controller Actions](#controller-actions) below for the full contract. The framework deliberately ignores `context.response` mutations when an action returns void, so the "mutate-then-forget-return" anti-pattern can't silently ship an empty response with your payload missing.

---

## Why `bindController`?

Route definitions need to reference controller actions statically — before any request arrives and before the controller is instantiated. `bindController()` returns a proxy object where each property access produces a typed **controller action reference**:

```typescript
UserController.index    // → ControllerActionReference for "index"
UserController.show     // → ControllerActionReference for "show"
```

These references are passed directly to route registration:

```typescript
router.get("/users", UserController.index);
router.get("/users/:id", UserController.show);
```

At request time, Voltis resolves the controller from the container, injects its dependencies, and calls the named method.

---

## Dependency Injection in Controllers

Controllers support constructor injection. Declare your dependencies and Voltis resolves them automatically from the container — no decorators needed.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { GetEventsHandler } from "@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler";

class CalendarControllerDefinition extends Controller
{
    public constructor(
        private readonly getEventsHandler: GetEventsHandler
    )
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const events = await this.getEventsHandler.handle({});
        return context.response.json({ data: events });
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

`GetEventsHandler` — and its own dependencies — are resolved automatically by the container. You only need to bind interfaces to concrete implementations. Concrete classes with no ambiguity are resolved without any explicit binding.

If the handler depends on an interface (e.g. `CalendarEventRepositoryInterface`), bind it in your module's `register()` method:

```typescript
public register(container: ServiceContainer): void
{
    container.bind("CalendarEventRepositoryInterface", InMemoryCalendarEventRepository);
}
```

---

## Controller Actions

Each public method on a controller can be a controller action. Every action produces its response in one of two shapes.

### Shape 1: Return an `HttpResponse` (recommended)

Declare `Promise<HttpResponse>` as the return type and `return` the response. Every response method on `context.response` (`json`, `text`, `html`, `empty`, `redirect`, etc.) mutates the response **and** returns it, so `return context.response.json(...)` is the idiomatic form — same object, same state, just made explicit.

```typescript
public async index(context: Context): Promise<HttpResponse>
{
    return context.response.json({ status: "ok" });
}
```

This is the recommended shape because:

1. **TypeScript guarantees coverage.** Declaring `Promise<HttpResponse>` makes the compiler verify every code path returns a response — "forgot to return on this branch" becomes a compile error rather than a runtime surprise.
2. **No split between mutation and return.** The mutation (`.json(...)`) and the return live on the same object, so nothing can be silently lost.

### Shape 2: Return nothing (`void`)

If an action genuinely has no response body to produce — a fire-and-forget trigger, a webhook acknowledgement, a handler that just returns a bare 200 — declare `Promise<void>` and don't return:

```typescript
public async triggerBackgroundJob(_context: Context): Promise<void>
{
    await this.backgroundJobQueue.enqueue(/* ... */);
    // no response body needed — framework returns a fresh empty HttpResponse
}
```

When an action returns void, the framework **synthesises a fresh empty `HttpResponse`** (200 OK, no headers, no body). Use this only when you truly want an empty response.

### The Important Rule: Void Returns Ignore `context.response`

When an action returns void, the framework does **not** forward ambient mutations on `context.response` into the final response:

```typescript
// ❌ Footgun — action returns void, so context.response.json(...) is IGNORED.
//    The client receives an empty 200, not the JSON payload.
public async show(context: Context): Promise<void>
{
    context.response.json({ id: context.request.params.id });
}

// ✅ Either return the response explicitly...
public async show(context: Context): Promise<HttpResponse>
{
    return context.response.json({ id: context.request.params.id });
}

// ✅ ...or, if you really meant void, don't touch context.response.
public async trigger(_context: Context): Promise<void>
{
    await this.jobs.enqueue(/* ... */);
}
```

This is a deliberate design choice. Under a "fall back to `context.response`" rule, a forgotten `return` after `context.response.json(...)` would silently ship the mutated payload and the bug would never surface. Under the current rule, the payload is visibly missing on the first request — the bug announces itself immediately.

### What's *not* allowed

Returning anything other than an `HttpResponse` or `void` is a type error at the route registration site — `bindController` filters method return types, so `router.get("/x", MyController.badAction)` fails to compile if `badAction` returns a plain object, a string, etc. The runtime invoker also guards against bypass paths (methods cast through `unknown`, `any` returns, etc.) with a clear error message naming the action and the received type.

### Returning A Fresh `HttpResponse` Instance

Actions aren't required to return `context.response`. If you have a reason to construct a completely separate response (for example, wrapping an upstream fetch result, returning a cached response from elsewhere, or using a pre-built response builder), you can:

```typescript
public async show(context: Context): Promise<HttpResponse>
{
    return new HttpResponse()
        .setHeader("X-Source", "cache")
        .json(cachedPayload);
}
```

The invoker uses your returned value verbatim, so nothing relies on implicit `context.response` state.

### Method Parameter Injection

Action parameters follow the same DI rules as constructor parameters, with one addition: the framework itself provides the `Context` object.

- **A parameter typed `Context`** is auto-injected by the framework with the current request's context. Injection is **by type, not position** — if you name the parameter `ctx` or `request`, it still works as long as the declared type is `Context`.
- **A parameter typed as any other DI-resolvable class or interface** is resolved from the container the same way constructor dependencies are (concrete classes auto-resolve, interfaces need a binding in a module's `register()`).
- **Primitive parameters** (`string`, `number`, `boolean`, etc.) are **not** supported on action methods and will throw at resolve time. Read primitive values from the request instead:

```typescript
// ❌ Don't do this — required primitive method params throw
public async show(context: Context, id: string): Promise<HttpResponse> { /* … */ }

// ✅ Read primitives from the request
public async show(context: Context): Promise<HttpResponse>
{
    const id = context.request.params.id;
    return context.response.json({ id });
}
```

See [Service Container — Notes on Primitive Parameters](./service-container.md#notes-on-primitive-parameters) for the full rule.

### Accessing Request Data

Use `context.request` to read headers, body, route parameters, and query strings:

```typescript
public async show(context: Context): Promise<HttpResponse>
{
    const id = context.request.params.id;
    return context.response.json({ id });
}

public async store(context: Context): Promise<HttpResponse>
{
    const body = await context.request.json();
    // validate and process...
    return context.response.json({ created: true }, 201);
}
```

### Writing Responses

Every response method on `context.response` returns the response itself, so pair each one with a `return`:

```typescript
return context.response.json({ data: [] });            // JSON response (200)
return context.response.json({ error: "not found" }, 404); // JSON with status code
return context.response.text("Hello, world!");          // Plain text
return context.response.html("<h1>Hello</h1>");         // HTML
return context.response.empty();                         // 204 No Content
return context.response.redirect("/login");              // 302 redirect
```

---

## Registering Controller Routes

Register controller actions inside your module's `boot()` hook or inside a route registration function called from `boot()`:

```typescript
// CalendarModule.ts
public async boot(container: ServiceContainer): Promise<void>
{
    const router = await container.resolve(Router);
    registerCalendarRoutes(router);
}
```

```typescript
// Interface/Routes/calendar.routes.ts
import type { Router } from "voltis/http";
import { CalendarController } from "../Controllers/CalendarController";

export function registerCalendarRoutes(router: Router): void
{
    router.group("/calendar", (group) => {
        group.get("/",        CalendarController.index);
        group.get("/:id",     CalendarController.show);
        group.post("/",       CalendarController.store);
        group.delete("/:id",  CalendarController.destroy);
    });
}
```

---

## Plain Function Handlers vs Controllers

You are not required to use controllers for every route. Voltis supports plain function handlers inline — they follow the same return contract as controller actions:

```typescript
router.get("/health", (context) => {
    return context.response.json({ status: "ok" });
});
```

Plain handlers and controller actions can coexist in the same route group. Use plain handlers for simple responses and controllers for anything that needs dependency injection or shared logic.

---

## Naming Convention

The recommended naming convention:

- The **internal class** (before wrapping) is named `<Name>ControllerDefinition`.
- The **exported constant** is named `<Name>Controller` — the one you reference in routes.

```typescript
class CalendarControllerDefinition extends Controller { ... }

export const CalendarController = bindController(CalendarControllerDefinition);
```

This keeps the export clean (`CalendarController.index`) and — deliberately — means **the definition class is not exported by name**. Only the wrapped `CalendarController` crosses the module boundary. This is the recommended shape: it prevents userland from accidentally constructing the controller directly and bypassing the container's dependency injection.

Voltis's dependency map retains metadata for non-exported classes specifically to support this pattern, so constructor injection works transparently even though the class itself never appears in a named export.

---

## Inherited Actions

Controllers can extend an intermediate base class that defines shared actions. The child does not need to redeclare the inherited methods — route references still resolve correctly.

```typescript
abstract class AuthenticatedControllerDefinition extends Controller
{
    public async healthcheck(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ ok: true });
    }
}

class AdminControllerDefinition extends AuthenticatedControllerDefinition
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ admin: true });
    }
}

export const AdminController = bindController(AdminControllerDefinition);

// Both work:
router.get("/admin",       AdminController.index);         // declared on child
router.get("/admin/health", AdminController.healthcheck);  // inherited from base
```

Inherited actions receive the request `Context` as normal. If the dependency map doesn't contain parameter metadata for an inherited method, the invoker falls back to invoking it with `[context]` — which covers the common "inherited action only takes Context" case without requiring changes.

---

## Controller Lifetime

Controllers are resolved from the container on every request. Their default lifetime depends on how the class is bound:

- If not explicitly bound → resolved as **transient** (a new instance per request handling).
- If bound as `singleton` → one instance is shared across all requests (avoid stateful fields).
- If bound as `requestScoped` → one instance per request, disposed after the request completes.

For most controllers, the default (transient) behaviour is correct.

---

## Error Handling

If an action throws (synchronously or via a rejected promise), the HTTP kernel catches the error, logs it, and returns a generic `500 Internal Server Error` response. The controller instance is not reused across requests by default, so a thrown error does not pollute subsequent handling.

```typescript
public async show(context: Context): Promise<HttpResponse>
{
    const event = await this.repository.findById(context.request.params.id);

    if (event === null)
    {
        throw new Error("Event not found");  // → 500 with the framework's default handler
    }

    return context.response.json(event);
}
```

Per-controller and per-action exception handlers are on the roadmap (see [Not Yet Supported](#not-yet-supported)). Until then, prefer returning an explicit status from the action itself for recoverable error cases (e.g. `return context.response.json({ error: "not found" }, 404)`), and reserve `throw` for genuine server-side faults.

---

## Not Yet Supported

The following controller features are deliberately deferred and will be added in future releases:

- **Controller-level middleware** — declaring middleware once on a controller class that applies to every action. Today, attach middleware at the route or route-group level. See [Middleware](./middleware.md).
- **Controller-level exception handlers** — declaring a single `handleException()` on a controller that catches errors from any of its actions. Today, the framework's global 500 handler catches unhandled exceptions.
- **Route parameter auto-binding** — injecting URL params (`/users/:id`) directly into method arguments. Today, read them from `context.request.params.id`.

None of these block shipping your application — they are ergonomic additions.

---

## Imports Reference

All controller-related imports come from `voltis/http`:

```typescript
import { Controller, bindController } from "voltis/http";
import type { Context } from "voltis/http";
```

---

## Full Example

```typescript
// modules/Orders/Interface/Controllers/OrderController.ts

import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { GetOrdersHandler } from "@modules/Orders/Application/Queries/GetOrders/GetOrdersHandler";
import { CreateOrderHandler } from "@modules/Orders/Application/Commands/CreateOrder/CreateOrderHandler";

class OrderControllerDefinition extends Controller
{
    public constructor(
        private readonly getOrdersHandler: GetOrdersHandler,
        private readonly createOrderHandler: CreateOrderHandler
    )
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const orders = await this.getOrdersHandler.handle({});
        return context.response.json({ data: orders });
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const id = context.request.params.id;
        // ... resolve and return a single order
        return context.response.json({ id });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const body = await context.request.json();
        await this.createOrderHandler.handle({ ...body });
        return context.response.json({ created: true }, 201);
    }
}

export const OrderController = bindController(OrderControllerDefinition);
```

---

## Related

- [Service Container](./service-container.md) — how dependencies are resolved.
- [Modules](./modules.md) — where to register bindings and route registrations.
- [Routing](./routing.md) — full routing reference.
- [Middleware](./middleware.md) — applying middleware to controller routes.
