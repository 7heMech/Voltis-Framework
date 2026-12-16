# Voltis HTTP

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before adding or changing a route, a controller, a request class, a resource, a middleware or an exception handler. A request reaches a controller action through a named route, its input is validated by a request class, and its answer is shaped by a resource.

Each of these files lives in the module's `Interface/` layer, as `voltis-app-structure.md` lays out, or in `shared/Interface/` when it serves the whole app; write each with its generator (`create:controller`, `create:request`, `create:resource`, `create:middleware`). Global middleware, input transforms and exception handler mappings are fields of the HTTP kernel, `bootstrap/HttpKernel.ts`.

## Routes

```ts
// modules/Orders/Interface/Routes/orders.routes.ts
import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { OrderController } from '@modules/Orders/Interface/Controllers/OrderController';

export function registerOrdersRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get('/data/orders', OrderController.index).name('orders.index');
        group.post('/action/orders', OrderController.store).name('orders.store');
    });
}
```

- **`HttpGroup.Web`** starts the session, checks the CSRF token on every request that can change something, and loads the signed-in user. Every route a browser calls with the visitor's session goes in it.
- **`HttpGroup.Auth`** refuses a visitor who is not signed in, and nothing else. It goes beside the web group, `[HttpGroup.Web, HttpGroup.Auth]`; alone it fails with `AuthNotStartedError`, a 500. **`HttpGroup.Api`** is for routes another program calls, with no session and no CSRF check. `shared/SharedModule.ts` fills all three; a feature module never registers them again.
- **A group** takes `prefix`, `name` and `middleware`, and nests. A route names a bound action (`OrderController.index`) or a closure, which has no constructor, so nothing is injected into it.
- **A Vue page reads from `/data/…` and changes through `/action/…`,** and its own address answers with the shell: `voltis-front-end.md` covers those routes.
- **Name every route** with `.name('orders.index')`, and build links and redirects from the name. A parameter is `:id`, read as text from `context.request.params.id`, and never empty, since `/orders//edit` matches no parameter; keep a constraint such as `'/orders/:id(\\d+)'` to one character class with one repetition, since a pattern that can backtrack lets any visitor slow the whole server.

## Controllers

```ts
// modules/Orders/Interface/Controllers/OrderController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';
import { StoreOrderRequest } from '@modules/Orders/Interface/Requests/StoreOrderRequest';
import { OrderResource } from '@modules/Orders/Interface/Resources/OrderResource';

export class OrderControllerDefinition extends Controller
{
    public static readonly displayName: string = 'OrderController';

    public constructor(private readonly orders: OrderRepository)
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const page = await this.orders.query()
            .where(orders.customerId.eq(context.auth.userOrFail().id))
            .orderBy(orders.id.desc())
            .paginate(context.request, { defaultSize: 20 });

        return context.response.json(OrderResource.page(page));
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(StoreOrderRequest);
        const order = this.orders.make({
            customerId: context.auth.userOrFail().id, sku: input.sku, quantity: input.quantity, note: input.note ?? null,
        });

        this.orders.stage(order);
        await this.commit();

        return context.response.json(OrderResource.make(this.orders.persisted(order)), HttpStatus.CREATED);
    }
}

export const OrderController = bindController(OrderControllerDefinition);
```

- **Export the definition class,** or a production build cannot find it, and export `bindController(...)` as `<Name>Controller` for the routes to name. An action cannot take a base member's name, such as `commit`, `queue`, `abort` or `notFound`.
- **Every action takes `context` and returns `context.response`** on every branch, typed `Promise<HttpResponse>`: never a new `HttpResponse`, a plain object or nothing. `context.response.empty()` answers with no body.
- **Dependencies are constructor parameters,** a class or a contract interface. **On tier 1** the action stages through a table repository and calls `this.commit()`, as above; **on tier 2** it calls a handler, which commits, and only shapes the answer (`voltis-application-layer.md`).
- **`context`** holds `request`, `response`, `redirect`, `session`, `user` (`AuthUser | null`; `context.auth.userOrFail()` gives the user or answers `401`), and `get()` / `set()` for values a middleware hands on. The session and the user need the web group. `Context` resolves no services.
- **Redirect** with `context.redirect.route('orders.show', { id })`, `.to('/orders')` or `.back({ fallback: '/orders' })`, which stay on the app's own origin. `.away(url)` and `context.response.redirect(url)` write the URL as given: never pass them a value the visitor sent. `.with(...)`, `.withErrors(...)` and `.withInput(...)` flash to the session.

## Request input and validation

```ts
// modules/Orders/Interface/Requests/StoreOrderRequest.ts
import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { StoreOrderInput } from '@modules/Orders/Interface/Requests/StoreOrderInput';

export class StoreOrderRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            sku:      v.string().required().max(40),
            quantity: v.number().required().integer().between(1, 99),
            note:     v.string().nullish().max(500),
        });
    }
}

// Fails to compile, naming the field, when StoreOrderInput and the schema drift apart.
export type StoreOrderInputMatchesRequest = InputMatchesRequest<StoreOrderInput, StoreOrderRequest>;
```

- **Request input is frozen.** Never assign to `request.body`, `request.query` or what `request.json()` returns: validate into a new object, or keep a computed value in a local. App-wide normalisation is an input transform on the kernel; a new app has `TrimStrings` and `ConvertEmptyStringsToNull`.
- **`context.request.validate(StoreOrderRequest)`** returns only the fields the schema declares, typed by it: pass that on, never the raw body. Let `schema()`'s return type be inferred, since annotating it erases the payload's type. One value is read with `await context.request.paramAs('id', v.number().integer().positive())`, `query.as(...)` or `body.as(...)`, each throwing the same `ValidationException`.
- **A request class is built with `new`** and takes no constructor dependencies. A check that needs a service or the database is a custom rule in `Infrastructure/Validation/Rules/`, or a database rule.
- **A failure** is answered `422`: `{ "code": "validation_failed", "message": "422 The given data was invalid.", "errors": { "sku": ["…"] } }`, keyed by dot paths (`lines.0.sku`). A form a browser posts on a route with a session is sent back to the form instead.
- **`<Name>Input.ts`** is the plain type of what a page sends, for browser code to import, so it imports nothing (`voltis-front-end.md`).

## Resources and pages of rows

```ts
// modules/Orders/Interface/Resources/OrderResource.ts
import type { InferRow } from 'voltis/database';
import { Resource } from 'voltis/http';
import type { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';
import type { OrderJson } from '@modules/Orders/Interface/Resources/OrderJson';

export class OrderResource extends Resource<InferRow<typeof orders>>
{
    public toJson(order: InferRow<typeof orders>): OrderJson
    {
        return { id: order.id, sku: order.sku, quantity: order.quantity, note: order.note };
    }
}
```

- **Every row, entity or user a response sends goes through a resource.** `response.json(row)` sends every column; `toJson()` sends only the fields it names. Its input is a table's row on tier 1, a DTO on tier 2, and `AuthUser` for a user; a domain entity is shaped into a DTO first.
- **`toJson()` is synchronous and returns `<Name>Json`,** the type the page reads. A resource has no constructor dependencies: resolve anything else first and pass it in with the input.
- **`make(value)`** shapes one value (`null` passes through), **`collection(values)`** a list, and **`page(page)`** a page, keeping its `meta` and `links`. Never `values.map(OrderResource.make)` or `page.through(OrderResource.make)`: each throws `ResourceInvocationError` at the first row, and an empty list hides it.
- **`paginate(context.request, { defaultSize, maxSize })`**, on a repository's `query()` or the query builder, reads `size`, `after` and `before` for a keyset page, ordered by columns that are never null (the primary key is added as the tie-breaker). **`paginateByOffset(context.request, { withTotal: true })`** reads `page` and `size`. A size out of range is a `422`, and a cursor that was tampered with a `400`, with no code of yours.

## Middleware

- **A middleware** extends `Middleware` and implements `handle(context, next)`, returning `next()` or `context.response`. To refuse, throw an HTTP exception or return `context.response.json(…, status)`. Inside `try`, write `return await next()`, or the `catch` never sees a throw from below.
- **Attach it by class:** `.middleware(...)` on a route, `middleware: [...]` on a group, or `globalBeforeMiddleware` on the HTTP kernel for every request. `.withoutMiddleware(...)` removes one, and `<Name>Middleware.with(...)` passes parameters to one.
- **Code after `await next()` does not run when a later layer throws;** `context.onResponseFinalised()` sees every request's final response. Never commit in a middleware: commit where the work is done.
- **Roles and permissions are not built yet.** Guard such a route with a middleware of your own that reads a column of the users table.

## Exceptions

```ts
// modules/Orders/Interface/Exceptions/OrderExceptionHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import { OrderAlreadyShippedException } from '@modules/Orders/Domain/Exceptions/OrderAlreadyShippedException';

export class OrderExceptionHandler extends HttpExceptionHandler
{
    public static readonly displayName: string = 'OrderExceptionHandler';

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.info(error instanceof Error ? error.message : 'An order rule was broken.');
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof OrderAlreadyShippedException)
        {
            return context.response.json({ code: 'order_already_shipped', message: error.message }, HttpStatus.CONFLICT);
        }

        return null;
    }
}
```

- **`Domain/` and `Application/` throw a `DomainException` or `AppException` subclass,** never an HTTP exception. One that no handler maps is answered `500`.
- **Map it on `bootstrap/HttpKernel.ts`:** `{ exceptions: [OrderAlreadyShippedException], handler: OrderExceptionHandler }` in `exceptionHandlers`. The closest mapped ancestor wins, and a class is mapped once. For one controller, extend `ControllerExceptionHandler` and set `protected static override exceptionHandler` on the definition; it runs first.
- **`render()` returns a response, or `null` to pass the error on. `report()` returns `ExceptionReport.error()`, `warn()`, `info()` or `suppress()`;** left as it is, it logs at error, so the handler above logs a refusal the customer can act on at info.
- **In a controller,** throw `NotFoundException`, `ForbiddenException` and the others from `voltis/http`, or call `this.notFound()` or `this.forbidden()`, which never return. `RecordNotFoundError` is already a `404`, `EntityNotFoundError` from `findOrFail()` included, and `StaleEntityError` a `409`.
- **The client is told what was wrong with its request, never how the server works.** Keep the detail in the log: `new HttpException(status, code, message, { clientMessage })`.

## Mistakes to avoid

- A handler that builds `new HttpResponse()`, or misses `return context.response` on a branch.
- A row, an entity or `context.user` handed straight to `response.json()`.
- A lookup by id alone of a record that belongs to a user: scope the query to `context.auth.userOrFail()`, or any visitor can read any record.
- `HttpGroup.Auth` without `HttpGroup.Web`, or a browser's route outside the web group, which leaves it with no CSRF check.
- Writing to request input, or passing the raw body on in place of the validated payload.

## Read next

- `../../docs/core-concepts/routing.md`: groups, parameters, names and the fallback route.
- `../../docs/core-concepts/controllers.md`: actions, injection and the return rule.
- `../../docs/validation/form-requests.md`: request classes, the `422` and `InputMatchesRequest`.
- `../../docs/core-concepts/http/resources.md`: `make()`, `collection()` and `page()`.
- `../../docs/pagination/paginating-requests.md`: what a request may ask for, and what it is refused.
- `../../docs/core-concepts/middleware-groups.md`: the web, auth and API groups, and groups of your own.
- `../../docs/core-concepts/exception-handling.md`: handlers, `ExceptionReport` and the default answers.
