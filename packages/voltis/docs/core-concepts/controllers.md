# Controllers

Controllers are classes that handle HTTP requests for a specific area of your application. Voltis controllers integrate with the service container, so their dependencies are auto-injected — no boilerplate required.

---

## Creating a Controller

A controller is a class that extends `Controller` from `voltis/http`. Each public method is an **action** that handles one route.

```typescript
import { Context, Controller, bindController } from "voltis/http";

class UserControllerDefinition extends Controller
{
    public async index(context: Context): Promise<void>
    {
        context.response.json({ users: [] });
    }

    public async show(context: Context): Promise<void>
    {
        context.response.json({ id: context.request.params.id });
    }
}

export const UserController = bindController(UserControllerDefinition);
```

Two things are required:

1. Extend `Controller`.
2. Export the result of `bindController(YourControllerDefinition)` — this creates the action references used to register routes.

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
import { Context, Controller, bindController } from "voltis/http";
import { GetEventsHandler } from "@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler";

class CalendarControllerDefinition extends Controller
{
    public constructor(
        private readonly getEventsHandler: GetEventsHandler
    )
    {
        super();
    }

    public async index(context: Context): Promise<void>
    {
        const events = await this.getEventsHandler.handle({});
        context.response.json({ data: events });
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

Each public method on a controller can be a controller action. Actions receive a `Context` object as their first parameter (provided by the framework), then any additional DI-resolved dependencies.

```typescript
public async index(context: Context): Promise<void>
{
    context.response.json({ status: "ok" });
}
```

### Accessing Request Data

Use `context.request` to read headers, body, route parameters, and query strings:

```typescript
public async show(context: Context): Promise<void>
{
    const id = context.request.params.id;
    context.response.json({ id });
}

public async store(context: Context): Promise<void>
{
    const body = await context.request.json();
    // validate and process...
    context.response.json({ created: true }, 201);
}
```

### Writing Responses

Use `context.response` to write the response:

```typescript
context.response.json({ data: [] });            // JSON response (200)
context.response.json({ error: "not found" }, 404); // JSON with status code
context.response.text("Hello, world!");          // Plain text
context.response.html("<h1>Hello</h1>");         // HTML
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

You are not required to use controllers for every route. Voltis supports plain function handlers inline:

```typescript
router.get("/health", (context) => {
    context.response.json({ status: "ok" });
});
```

Plain handlers and controller actions can coexist in the same route group. Use plain handlers for simple responses and controllers for anything that needs dependency injection or shared logic.

---

## Naming Convention

The recommended naming convention:

- The **internal class** (before wrapping) is named `<Name>ControllerDefinition` (or any private name).
- The **exported constant** is named `<Name>Controller` — the one you reference in routes.

```typescript
class CalendarControllerDefinition extends Controller { ... }

export const CalendarController = bindController(CalendarControllerDefinition);
```

This keeps the export clean (`CalendarController.index`) while making it clear the definition class itself is not exported directly.

---

## Controller Lifetime

Controllers are resolved from the container on every request. Their default lifetime depends on how the class is bound:

- If not explicitly bound → resolved as **transient** (a new instance per request handling).
- If bound as `singleton` → one instance is shared across all requests (avoid stateful fields).
- If bound as `requestScoped` → one instance per request, disposed after the request completes.

For most controllers, the default (transient) behaviour is correct.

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

import { Context, Controller, bindController } from "voltis/http";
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

    public async index(context: Context): Promise<void>
    {
        const orders = await this.getOrdersHandler.handle({});
        context.response.json({ data: orders });
    }

    public async show(context: Context): Promise<void>
    {
        const id = context.request.params.id;
        // ... resolve and return a single order
        context.response.json({ id });
    }

    public async store(context: Context): Promise<void>
    {
        const body = await context.request.json();
        await this.createOrderHandler.handle({ ...body });
        context.response.json({ created: true }, 201);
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
