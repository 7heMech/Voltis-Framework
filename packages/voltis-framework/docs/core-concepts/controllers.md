# Controllers

Controllers are classes that handle HTTP requests for a specific area of your application. Voltis controllers integrate with the service container, so their dependencies are auto-injected — no boilerplate required.

---

## Creating a Controller

A controller is a class that extends `Controller` from `voltis/http`. Each public method is an **action** that handles one route.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class UserControllerDefinition extends Controller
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

These are required:

1. Extend `Controller`.
2. **`export` the definition class.** The class registry produced by `voltis build` discovers controllers by following static export paths, so the definition class needs an export form the bundler can see — `export class …` is the simplest. (See [Why must the definition class be exported?](#why-must-the-definition-class-be-exported) below.)
3. Export the result of `bindController(YourControllerDefinition)` — this creates the action references used to register routes.

Every action must **return `context.response`** — see [Controller Actions](#controller-actions) below for the full contract. Every request has exactly one response object (`context.response`) and actions must return that instance. For actions with no response body, use `return context.response.empty()` (defaults to 204 No Content) or its `noContent()` alias. Pinning the contract to `context.response` guarantees that framework decorators such as CORS headers (written during the middleware unwind) always reach the final response.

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

export class CalendarControllerDefinition extends Controller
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

If the handler depends on a contract (e.g. `CalendarEventRepositoryInterface`), the module's [service provider](./service-providers.md) binds it to the class that implements it:

```typescript
// Illustrative — CalendarServiceProvider's register(), in modules/Calendar/Infrastructure/Providers/CalendarServiceProvider.ts
public register(container: ServiceContainer): void
{
    container.bind("CalendarEventRepositoryInterface", CalendarEventRepository);
}
```

Where contracts live and where they are bound is set out on [Module structure](../architecture/module-structure.md).

---

## Controller Actions

Every public method on a controller is a controller action, and every action must return `context.response`. No exceptions: void returns, fresh `HttpResponse` returns, and other return shapes are all rejected. This one rule eliminates a whole class of bugs (mutations that commit without a return, silent header loss, double-send overwrites) and keeps the mental model tiny: "return is the only way to commit a response".

### Returning A Response

Declare `Promise<HttpResponse>` as the return type and return `context.response`. Every response method on `context.response` (`json`, `text`, `html`, `empty`, `redirect`, etc.) mutates the response **and** returns `this`, so `return context.response.json(...)` is the idiomatic form — one statement that both sets the body and returns the response instance.

```typescript
public async index(context: Context): Promise<HttpResponse>
{
    return context.response.json({ status: "ok" });
}
```

Declaring `Promise<HttpResponse>` lets TypeScript verify every branch returns — "forgot to return on this branch" becomes a compile error rather than a runtime surprise.

### Responses With No Body

For actions that genuinely have no response body — `DELETE` endpoints, fire-and-forget triggers, webhook acknowledgements — use `context.response.empty()`. It defaults to `204 No Content` and you can pass an explicit status if you want a different one:

```typescript
public async destroy(context: Context): Promise<HttpResponse>
{
    await this.service.delete(context.request.params.id);
    return context.response.empty();          // 204 No Content (default)
}

public async putIdempotent(context: Context): Promise<HttpResponse>
{
    await this.service.update(context.request.params.id, await context.request.json());
    return context.response.empty(200);       // 200 OK with no body
}
```

There is also a `noContent()` alias which is semantically identical to `empty()` (both produce a 204 with an empty body). `empty()` is the preferred canonical name; `noContent()` is useful when the semantic intent reads more clearly in context:

```typescript
// Both produce a 204 No Content — pick whichever reads better.
return context.response.empty();
return context.response.noContent();
```

### The Important Rule: No Void Returns, No Fresh `HttpResponse`, No Hidden Mutations

Every action must explicitly return `context.response`. The framework rejects every other shape at compile time or runtime:

```typescript
// ❌ Compile error — Promise<HttpResponse> requires every path to return.
public async show(context: Context): Promise<HttpResponse>
{
    context.response.json({ id: context.request.params.id });
    // missing return
}

// ❌ Filtered out of BoundControllerActions — void-returning methods can't be
//    referenced by the router. Passing `MyController.show` to router.get(...)
//    fails to compile.
public async show(context: Context): Promise<void>
{
    context.response.json({ id: context.request.params.id });
}

// ❌ Runtime error — the action returned a different HttpResponse instance.
public async show(_context: Context): Promise<HttpResponse>
{
    return new HttpResponse().json({ id: 42 });
}

// ✅ Correct — return context.response explicitly.
public async show(context: Context): Promise<HttpResponse>
{
    return context.response.json({ id: context.request.params.id });
}
```

Why this is enforced so strictly:

- **No hidden control flow.** The return is the only way to commit a response. There's no "if you mutated context.response, the framework will use that" rule to remember. If you didn't return it, it didn't happen.
- **No double-send bugs.** Mutations like `context.response.json(payload1)` followed by `context.response.json(payload2)` in a later branch can never be "both" — you return exactly one response.
- **No silent decorator loss.** Framework middleware (CORS, response timing, tracing) writes to `context.response` on the way out of the onion. Pinning handler returns to that single instance guarantees every decorator lands on the final response.

### Building A Response From External Data

If you need to build a response from external data (wrapping an upstream `fetch` result, serving a cached payload), copy the data onto `context.response` rather than constructing a new instance:

```typescript
// Illustrative — a controller action that forwards an upstream response
import { HttpStatus, type Context, type HttpResponse } from "voltis/http";

public async proxy(context: Context): Promise<HttpResponse>
{
    const upstream = await fetch("https://example.com/data");
    return context.response
        .setStatus(upstream.status as HttpStatus)
        .setBody(await upstream.text())
        .setContentType(upstream.headers.get("content-type") ?? "application/octet-stream");
}
```

### What's *not* allowed

- **Returning `void` (forgot a return, or declared `Promise<void>`).** Compile error on `Promise<HttpResponse>`. Filtered out of `BoundControllerActions` for void declarations — route registration fails to compile. Runtime error if a bypass slips through.
- **Returning a fresh `HttpResponse` instance** (any `HttpResponse` that isn't `context.response`). Runtime error naming the action.
- **Returning any other type** (objects, strings, numbers, etc.). Filtered out at compile time; runtime guard covers bypass paths.

### Method Parameter Injection

Action parameters follow the same DI rules as constructor parameters, with one addition: the framework itself provides the `Context` object.

- **A parameter typed `Context`** is auto-injected by the framework with the current request's context. Injection is **by type, not position** — if you name the parameter `ctx` or `request`, it still works as long as the declared type is `Context`.
- **A parameter typed as any other DI-resolvable class or interface** is resolved from the container the same way constructor dependencies are (concrete classes auto-resolve, interfaces need a binding, which a module's [service provider](./service-providers.md) makes).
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
return context.response.view(HomeView);                 // A server-rendered view, escaped
return context.response.html("<h1>Hello</h1>");         // HTML from a string, sent as it is
return context.response.empty();                         // 204 No Content
return context.response.redirect("/sign-in");              // 302 redirect
```

---

## Writing Data — the Commit Methods

`Controller` carries the commit methods — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` — as do `Service`, `Handler`, `Middleware`, `Command`, `Listener`, `Subscriber` and `Job`. They reach the request's [unit of work](../database/orm/unit-of-work.md), so an action that changes rows through a [table repository](../database/orm/table-repositories.md) stages them and writes them with `this.commit()`:

```typescript
// Illustrative — PostController's store action, over the PostRepository from Table repositories
public async store(context: Context): Promise<HttpResponse>
{
    const input = await context.request.validate(StorePostRequest);

    const post = this.posts.make({
        authorId: input.authorId,
        title: input.title,
        slug: input.slug,
        body: input.body,
    });

    this.posts.stage(post);   // no SQL yet
    await this.commit();      // one INSERT

    return context.response.json({ data: { id: this.posts.persisted(post).id } }, HttpStatus.CREATED);
}
```

- **`this.commit()` writes everything staged in the request's unit of work**, whoever staged it: the action itself, or a service or handler it called. A command called in-process keeps a unit of work of its own, so what it stages is not in the action's. Nothing staged is written until a commit runs. When a request ends without failing and writes are still staged, nothing staged is written, and the request-end report logs a warning with the count of staged writes per table. A request that failed reports nothing: a throw that leaves the action or reaches the kernel, even one an exception handler rendered, a disconnect or a shutdown leaves its staged writes abandoned on purpose. A middleware's own throw that an outer middleware catches and answers does not fail the request ([Request lifecycle — How a scope ends](../architecture/request-lifecycle.md#how-a-scope-ends--scopeoutcome)).
- **When the action hands the work to a handler,** as the Orders module's `OrderController` below does, the handler stages and commits, and the action only shapes the response.
- **The commit methods are `protected`.** Only the controller and its subclasses call them. The type `bindController()` returns offers only public methods that return a response, so a route that names a commit method does not compile.
- **An action cannot take one of the base's names.** `Controller` declares the [helper methods](./exceptions.md#controller-helper-methods) (`abort()`, `notFound()`, `badRequest()` …) and the commit methods (`commit()`, `clear()` …), `dispatch()` and `queue()`, so an action named after one of them does not compile: its signature does not match the base's (TS2416), and under `noImplicitOverride`, which a new app's `tsconfig.json` sets, it also lacks `override` (TS4114).

What each method does, inside a request and outside one, is on [The application layer](./application-layer.md); the commit itself is taught on [The unit of work](../database/orm/unit-of-work.md).

`Controller` carries `dispatch()` too, which announces an event now: `await this.dispatch(new OrderViewedEvent(id))` resolves once its listeners have run. `this.commit({ events: [...] })` announces one once the commit's writes stand instead ([Events](../events/index.md)).

---

## Registering Controller Routes

Register controller actions inside your module's `boot()` hook or inside a route registration function called from `boot()`:

```typescript
// Illustrative — CalendarModule's boot(), in modules/Calendar/CalendarModule.ts
public override async boot(container: ServiceContainer): Promise<void>
{
    const router = await container.resolve(Router);
    registerCalendarRoutes(router);
}
```

```typescript
// modules/Calendar/Interface/Routes/calendar.routes.ts
import type { Router } from "voltis/http";
import { CalendarController } from "@modules/Calendar/Interface/Controllers/CalendarController";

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

A plain handler receives the `Context` and nothing else. It has no constructor, so nothing is injected into it, and `context` has no method that resolves a service. It reaches a service through a [facade or helper](./facades-and-helpers.md#when-to-use-one) (`Hash`, `db()`, `config()`), and a request-scoped service through a [request-scoped facade](./facades-and-helpers.md#request-scoped-facades), which gives the instance the rest of the request shares:

```typescript
// Illustrative — assumes the example app's request-scoped `Visit` facade.
router.get("/calendar/visit", async (context) => {
    return context.response.json({ token: await Visit.token() });
});
```

`app().container.resolve(...)` is not a way round this inside a request. Called with no store, it refuses to build a request-scoped service, with `RequestScopedResolutionWithoutStoreError`: the instance would be a second one, which nothing else in the request sees ([Request-scoped services](./service-container.md#containerrequestscoped--request-scoped)).

When a plain handler starts to need services of its own, make it a controller action: the controller declares them in its constructor, and the container provides them.

---

## Naming Convention

The recommended naming convention:

- The **definition class** is named `<Name>ControllerDefinition` and is exported.
- The **bound action reference** is named `<Name>Controller` — the value you reference in routes.

```typescript
export class CalendarControllerDefinition extends Controller { ... }

export const CalendarController = bindController(CalendarControllerDefinition);
```

The `Definition` suffix marks the class as the raw, unbound shape — userland code reads `CalendarController.index` for routes and only reaches the bare class when something genuinely needs the constructor (tests, extension, container introspection). Both exports stay inside the controller's own file, so the convention is purely a naming distinction rather than a public-API surface.

### Why must the definition class be exported?

`voltis build` produces a bundled, minified production binary. The bundler tracks reachability through static `import …` graphs, and the framework's compiled class registry — the source of truth for runtime DI lookups in production — can only include classes the bundler can statically reach. A non-exported class has no static export path, so the registry cannot bind it; any controller wired via `bindController(NonExportedDefinition)` would silently fail at first request.

Exporting the definition class is the prod-safe contract:

- `export class XControllerDefinition` (recommended).
- `export { XControllerDefinition };` (also works).
- `export const definition = XControllerDefinition;` (a value alias also works — the bundler treats this as a static export path).

If the export is missing, Voltis fails fast at the first DI resolution with a message that names the class and tells you which export form to add — there is no silent prod failure.

---

## Inherited Actions

Controllers can extend an intermediate base class that defines shared actions. The child does not need to redeclare the inherited methods — route references still resolve correctly.

```typescript
export abstract class AuthenticatedControllerDefinition extends Controller
{
    public async healthcheck(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ ok: true });
    }
}

export class AdminControllerDefinition extends AuthenticatedControllerDefinition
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
- If bound as `requestScoped` → one instance per request, released when the request's scope ends.

For most controllers, the default (transient) behaviour is correct.

---

## Error Handling

If an action throws, the framework catches it and renders an error response — JSON for an API client, an HTML error page for a browser. Typed exception classes — `NotFoundException`, `ForbiddenException`, and others from `voltis/http`, plus `ValidationException` from `voltis/validation` — are rendered with the matching HTTP status and a machine-readable `code`. An error no handler maps answers with a `500`.

A missing row needs no exception of your own. A repository's `findOrFail()` throws [`EntityNotFoundError`](../database/errors.md#entitynotfounderror) when no row matches (by default: a per-call `notFound`, or the repository's own `notFoundError()`, can throw an error of yours instead — see [Not found](../database/orm/table-repositories.md#not-found)), and unless a handler of yours maps it first, the default handler answers it with a `404` and a generic body — the error's message, which names the table and the statement, never reaches the client:

```typescript
// Illustrative — PostController's show action, over the PostRepository from Table repositories
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);   // 404 when no row matches

    return context.response.json({ data: PostResource.make(post) });
}
```

The row goes out through a [resource](./http/resources.md), which names the fields a response sends, rather than straight to `json()`. A service or handler that needs a missing row reported the same way calls `findOrFail()` too: application and domain code never throws an HTTP exception ([Domain and Application Exceptions](./domain-exceptions.md)).

The controller also exposes shorthand helpers for the most common cases:

```typescript
// Illustrative — PostController's destroy action; an earlier middleware stored canDeletePosts on the context
public async destroy(context: Context): Promise<HttpResponse>
{
    if (context.get<boolean>('canDeletePosts') !== true)
    {
        this.forbidden('Insufficient permissions.');
    }

    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.findOrFail(id);

    this.posts.remove(post);
    await this.commit();

    return context.response.empty();
}
```

See [Exceptions](./exceptions.md) for the full list of exception classes and helper methods, and [Exception Handling](./exception-handling.md) for how to attach a per-controller handler, and for the default answers to the ORM's not-found and stale-save errors.

---

## Not Yet Supported

The following controller features are deliberately deferred and will be added in future releases:

- **Controller-level middleware** — declaring middleware once on a controller class that applies to every action. Today, attach middleware at the route or route-group level. See [Middleware](./middleware.md).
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

A controller over the Orders module's application layer: it validates the input, hands it to a handler, and shapes the response. The handlers own the work — `PlaceOrderHandler` stages the order and commits it ([The application layer](./application-layer.md)), and `GetCustomerOrdersHandler` answers from a read model:

```typescript
// modules/Orders/Interface/Controllers/OrderController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { PlaceOrderAction } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';
import { PlaceOrderHandler } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler';
import { GetCustomerOrdersHandler } from '@modules/Orders/Application/Queries/GetCustomerOrders/GetCustomerOrdersHandler';
import { GetCustomerOrdersQuery } from '@modules/Orders/Application/Queries/GetCustomerOrders/GetCustomerOrdersQuery';
import { PlaceOrderRequest } from '@modules/Orders/Interface/Requests/PlaceOrderRequest';

export class OrderControllerDefinition extends Controller
{
    public constructor(
        private readonly placeOrder: PlaceOrderHandler,
        private readonly getCustomerOrders: GetCustomerOrdersHandler,
    )
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const customerId = await context.request.paramAs('customerId', v.number().integer().positive());
        const orders = await this.getCustomerOrders.handle(new GetCustomerOrdersQuery(customerId));

        return context.response.json({ data: orders });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(PlaceOrderRequest);
        const orderId = await this.placeOrder.handle(new PlaceOrderAction(input.customerId, input.lines));

        return context.response.json({ data: { id: orderId } }, HttpStatus.CREATED);
    }
}

export const OrderController = bindController(OrderControllerDefinition);
```

---

## Related

- [Service Container](./service-container.md) — how dependencies are resolved.
- [Facades & Helpers](./facades-and-helpers.md) — how a plain handler reaches a service, a request-scoped one included.
- [Modules](./modules.md) — where to register bindings and route registrations.
- [Routing](./routing.md) — full routing reference.
- [Middleware](./middleware.md) — applying middleware to controller routes.
- [Exceptions](./exceptions.md) — throwable HTTP exception classes and controller helper methods.
- [Exception Handling](./exception-handling.md) — per-controller handlers and the full exception flow.
- [The application layer](./application-layer.md) — the commit methods a controller shares with services, handlers, middleware and commands.
- [Table repositories](../database/orm/table-repositories.md) — the repository a tier-1 controller reads and stages rows through.
- [Resources](./http/resources.md) — shaping a row or an entity into a response.
- [Service Providers](./service-providers.md) — where a module binds the contracts its handlers depend on.
