# Modules

Modules are the building blocks of a Voltis application. Each module owns a slice of your domain — its services, controllers, routes, and bindings — and is responsible for wiring that slice into the application at startup.

---

## What is a Module?

A module is a class that extends `Module` from `voltis/system`. Its lifecycle hooks:

- `config()` — *(optional)* declare config defaults that are merged into the global config tree before `register()` runs.
- `register(container)` — bind your services and interfaces to the container, directly or through the module's service providers. Every module declares it.
- `middleware(context)` — *(optional)* register the module's middleware groups and aliases ([Middleware Groups and Aliases](./middleware-groups.md)).
- `events(events)` — *(optional)* wire the module's reactions to events ([below](#the-events-hook)).
- `schedule(schedule)` — *(optional)* declare the jobs the module runs on a timetable ([below](#the-schedule-hook)).
- `boot(container)` — *(optional)* use already-registered services (e.g. register routes).
- `shutdown(container)` — *(optional)* release what the module owns during graceful shutdown ([below](#the-shutdown-hook)).

Voltis auto-discovers module files at boot. You do not need to manually import or register your modules anywhere.

---

## Auto-Discovery

At startup, Voltis scans two locations for module entry files:

```tree
modules/<ModuleName>/<Prefix>Module.ts       ← feature modules
shared/<Prefix>Module.ts                     ← shared module
```

For example:

```tree
modules/
  Calendar/
    CalendarModule.ts    ← discovered
  Orders/
    OrdersModule.ts      ← discovered
  Billing/
    BillingModule.ts     ← discovered
shared/
  SharedModule.ts        ← discovered
```

Rules:
- Feature modules must be one level deep: `modules/<Name>/<Prefix>Module.ts`, by convention named after the folder (`modules/Orders/OrdersModule.ts`). Each `modules/<Name>/` directory must contain **exactly one** `*Module.ts` file.
- The shared module entry is only `shared/<Prefix>Module.ts` placed **directly** under `shared/` (not in a subdirectory). The rest of `shared/` may contain many other source files; they are not Voltis module entry files for boot. At most one such `*Module.ts` may exist at the `shared/` root (two would violate the one-entry-per-parent-directory rule).
- The exported module class must extend `Module` from `voltis/system`.

---

## Creating a Module

A module is written by hand, since no generator writes one yet (`create:module` is *Not yet implemented*): a folder under `modules/`, and in it one class named after the folder.

```typescript
// modules/Calendar/CalendarModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';

export class CalendarModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // Register service providers, and bind the module's services
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        // Register routes, etc.
    }
}
```

`register()` is abstract on `Module`, so every module declares it; the other hooks have defaults, so overriding one takes the `override` keyword, which the app's `tsconfig.json` requires (`noImplicitOverride`).

Import from:

| Import | Provides |
|---|---|
| `voltis/system` | `Module` base class |
| `voltis/container` | `ServiceContainer` type |
| `voltis/http` | `Router`, `Context`, `Controller`, etc. |

---

## The `register()` Hook

`register()` is called for **all** modules before any `boot()` is called. This means every module's bindings are available when `boot()` runs — safe to resolve any registered service.

Use `register()` to:
- Register the module's service providers, which bind its contracts to the classes that implement them.
- Register singletons, transients, or request-scoped services.

```typescript
// Illustrative — from the example app's CalendarModule
public register(container: ServiceContainer): void
{
    this.registerServiceProviders(container, [CalendarServiceProvider]);
    container.singleton(GetEventsHandler, GetEventsHandler);
}
```

A feature module's contracts — the interfaces in its `Application/Contracts/` — are bound in its service provider, `Infrastructure/Providers/<Name>ServiceProvider.ts`. That is a convention: a `container.bind(...)` in `Module.register()` resolves the same way, and the shared module binds the app-wide contracts in its own `register()`. `registerServiceProviders()` runs each provider's `register()`, and `bootServiceProviders()`, called from the module's `boot()`, runs each provider's `boot()`; calling either twice on one module throws. A concrete class needs no binding at all. See [Service Providers](./service-providers.md) and [Module structure — Where contracts are bound](../architecture/module-structure.md#where-contracts-are-bound).

Do **not** resolve services in `register()`. Services from other modules may not be bound yet.

---

## The `events()` Hook

`events(events)` is where a module wires its reactions to events: which listeners hear what, which subscribers it runs, and which of its domain events it publishes to other modules. It runs once, after every module's `register()` and before any `boot()`, and must not be `async`.

```typescript
// Illustrative — in a LoyaltyModule
public override events(events: EventRegistrar): void
{
    events.listen(OrderPlacedEvent, AwardLoyaltyPoints);
    events.subscribe(LoyaltyMilestones);
}
```

`EventRegistrar` is a type from `voltis/events`. Registration closes once every module's hook has returned, so the listeners never change while the application runs, and a listener's dependencies must be bound in `register()`: the boot checks them before any `boot()` hook runs. See [Events — Registering](../events/registering.md).

---

## The `schedule()` Hook

`schedule(schedule)` is where a module declares the jobs it runs on a timetable. It runs once, after every module's `events()` and before any `boot()`, and must not be `async`.

```typescript
// Illustrative — in a CalendarModule
public override schedule(schedule: Schedule): void
{
    schedule.job(SyncCalendarJob, { provider: 'google' }).everyFiveMinutes();
    schedule.job(SendDigestJob, { audience: 'subscribers' }).dailyAt('09:00').timezone('Europe/London');
}
```

`Schedule` is a type from `voltis/queue`. `job()` takes what a `queue()` call takes: the job class, its payload, then its options. An entry is read in the time zone it names, or in the application's `app.timezone`. Registration closes once every module's hook has returned, so the schedule never changes while the application runs, and a mistake in an entry fails the boot. A queue worker (`bun voltis queue:work`) queues each run as it comes due, so an entry on a queue connection no worker serves, such as a `sync` connection, never runs. A schedule that belongs to no one module goes in `SharedModule`'s hook. See [Scheduling](../queue/scheduling.md).

---

## The `boot()` Hook

`boot()` runs after all modules have finished `register()`. It receives the same container and can resolve any bound service.

Use `boot()` to:
- Resolve the `Router` and register routes.
- Perform post-registration setup.

```typescript
// Illustrative — a CalendarModule's boot(), with CalendarController bound by bindController()
public override async boot(container: ServiceContainer): Promise<void>
{
    const router = await container.resolve(Router);

    router.group('/calendar', (group) =>
    {
        group.get('/', CalendarController.index);
        group.get('/:id', CalendarController.show);
        group.post('/', CalendarController.store);
        group.delete('/:id', CalendarController.destroy);
    });
}
```

`boot()` may be `async`. Voltis awaits each module's `boot()` in sequence before starting the server.

---

## The `shutdown()` Hook

`shutdown()` is the teardown counterpart to `boot()`. It runs during [graceful shutdown](../system/shutdown.md), receives the same container, and is where a module releases the resources it owns:

```typescript
// Illustrative — CalendarSyncScheduler is a class of the module's own
public override async shutdown(container: ServiceContainer): Promise<void>
{
    const syncScheduler = await container.resolve(CalendarSyncScheduler);
    syncScheduler.cancelPendingTimers();
}
```

The contract:

- **Reverse registration order.** The last module to boot is the first to shut down, so dependents tear down before their dependencies.
- **The HTTP drain has already completed** — every request the drain could terminate has ended; a handler that ignored its abort signal may still be running (the drain logs how many it abandoned).
- **Framework services are still fully alive.** Userland hooks run before the framework's own teardown and well before the logger closes, so `shutdown()` can resolve services and `log()` freely.
- **Continue-on-error.** A throwing hook is logged and recorded, and the remaining modules still tear down; the failure surfaces afterwards as a typed `ShutdownStepFailedError`.

Use `shutdown()` for resources the module owns: closing client connections, flushing buffers, stopping background timers or pollers. For one-off app-level cleanup that belongs to no module, use [`app.onShutdown(...)`](../system/shutdown.md#one-off-cleanup-apponshutdown) instead. The default is a no-op — modules with nothing to release simply don't override it.

---

## Module Lifecycle Order

At startup, Voltis runs the following steps in order:

1. Load and validate environment variables against `env.schema.ts`.
2. Load userland `config/*.ts` files into the global config tree.
3. Scan and discover all `*Module.ts` files.
4. Load and instantiate each module class.
5. Call `config()` on **all** modules and merge their contributions into the global config tree.
6. Call `register(container)` on **all** modules (in discovery order).
7. Call `events(events)` on **all** modules (in discovery order), registering their listeners, subscribers and publications; registration then closes.
8. Call `schedule(schedule)` on **all** modules (in discovery order), declaring their scheduled jobs; registration then closes.
9. Validate the dependency graph below every class binding, every registered listener and subscriber, and every scheduled job ([Boot-time validation](./service-container.md#boot-time-dependency-graph-validation)).
10. Call `middleware(context)` on **all** modules, registering their middleware groups and aliases.
11. Call `boot(container)` on **all** modules (in discovery order).
12. Compile the route table.
13. Start the server.

Discovery order is the order of the modules' file paths, compared character code by character code, so every `modules/` module comes before `shared/SharedModule.ts`. It is the same in development and in a production build.

This ordering guarantees:

- Every module's `register()` sees a fully-built config tree — including other modules' contributions.
- All bindings are available before any module boots.
- Every listener is registered before any module boots, so an event dispatched from `boot()` reaches the listeners of every module.
- All routes are registered before the server accepts requests.

At shutdown the order unwinds: the HTTP listener drains first, `app.onShutdown(...)` callbacks run, then `shutdown(container)` runs on all modules in **reverse** discovery order (the `userland-module-hooks` step of the [shutdown sequence](../system/shutdown.md#the-shutdown-sequence)), followed by the framework's own teardown.

---

## Full Module Example

The Orders module registers its service provider, which binds the module's contracts, publishes its domain event, and registers its routes:

```typescript
// modules/Orders/OrdersModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import { Router } from 'voltis/http';
import { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';
import { OrdersServiceProvider } from '@modules/Orders/Infrastructure/Providers/OrdersServiceProvider';
import { registerOrderRoutes } from '@modules/Orders/Interface/Routes/orders.routes';

export class OrdersModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [OrdersServiceProvider]);
    }

    public override events(events: EventRegistrar): void
    {
        events.publish(OrderPlaced, OrderPlacedEvent);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        const router = await container.resolve(Router);
        registerOrderRoutes(router);
    }
}
```

```typescript
// modules/Orders/Infrastructure/Providers/OrdersServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';
import { OrderSummaryReadModel } from '@modules/Orders/Infrastructure/Persistence/OrderSummaryReadModel';

// The module's composition root: one binding per contract the Application layer depends on.
export class OrdersServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('OrderRepositoryInterface', OrderRepository);
        container.bind('OrderSummaryReadModelInterface', OrderSummaryReadModel);
    }
}
```

```typescript
// modules/Orders/Interface/Routes/orders.routes.ts
import type { Router } from 'voltis/http';
import { OrderController } from '@modules/Orders/Interface/Controllers/OrderController';

export function registerOrderRoutes(router: Router): void
{
    router.get('/customers/:customerId/orders', OrderController.index).name('orders.index');
    router.post('/orders', OrderController.store).name('orders.store');
}
```

A module whose classes are all concrete binds nothing: the Blog module, whose controller injects a table repository, has an empty `register()` and only registers its routes in `boot()`. Every module still declares `register()`, which `Module` leaves abstract.

---

## Module Structure

Beyond the files it discovers — the module entry, console commands in `Interface/Commands/`, and table declarations in `Infrastructure/Persistence/Schema/` for `schema:validate` — and the folders its generators write into, Voltis does not depend on a module's layout. Modules follow one convention: the layer folders `Domain/`, `Application/`, `Infrastructure/` and `Interface/`, each used when the module needs it, with dependencies pointing inward toward the domain. [Module structure](../architecture/module-structure.md) has the tree, what each layer holds, which layer may import which, and the generators that write each file. `Interface/Facades/` is the layer's home for slot-backed static facades over the module's services — singleton or request-scoped — bound in the module's `boot()` hook and scaffolded by `create:facade` ([Facades & Helpers](./facades-and-helpers.md)).

### Domain model, rows and tables

Voltis does not require ORM model classes. The entities and value objects under a module's `Domain/` are the domain model — the M in MVC — while the `table()` declarations under `Infrastructure/Persistence/Schema/` describe the database, with `shared/Infrastructure/Persistence/Schema/` holding the tables no single module owns. Between them sits a repository: a table repository hands out a table's rows as tracked objects, and an aggregate repository maps rows to aggregate roots and back. A row is never a hand-written class, and nothing under a module is named `Model`. The whole of it is on [The domain model — The domain model, rows and tables](./domain-model.md#the-domain-model-rows-and-tables), [Schema](../database/schema/index.md) and the [ORM](../database/orm/index.md).

### Aggregates belong to a module

An aggregate — its root, the entities it owns, and its repository — belongs to the one module whose rules it carries, and nothing under `shared/` is an aggregate; an aggregate several modules need gets a module of its own, and `create:repository --aggregate` refuses `--shared`. The reasoning, and a two-module example, are on [Module structure — Aggregates belong to a module](../architecture/module-structure.md#aggregates-belong-to-a-module). [Aggregate repositories](../database/orm/aggregate-repositories.md) covers the repository itself.

### Contracts belong to the Application layer

A module keeps the interfaces its handlers and services depend on in its `Application/Contracts/`, implements them in `Infrastructure/`, and binds them in its service provider. Why they live there, and how a repository's contract extends `AggregateRepositoryContract`, are on [Module structure — Contracts belong to the Application layer](../architecture/module-structure.md#contracts-belong-to-the-application-layer).

### App-wide contracts

A contract several modules depend on lives in `shared/Application/Contracts/` when it is thin, bound in the shared module's `register()`, or in a module of its own once it owns rules or data: see [Module structure — App-wide contracts](../architecture/module-structure.md#app-wide-contracts).

---

## What Happens If Module Discovery Fails?

If a module file contains a syntax error, does not export a class that extends `Module`, or a module directory contains multiple `*Module.ts` files, Voltis will **fail at boot** with a clear error message and terminate the process. The server will not start in an inconsistent state.

---

## Accessing `Application` inside a module

`Application` is a framework singleton bound into the container at boot. When a module genuinely needs environment-mode checks or other `Application`-level API during its lifecycle, prefer DI over reaching for a global helper:

1. **`Module.boot(container)`** — modules already receive the `ServiceContainer`:

    ```typescript
    // Illustrative — the boot() hook of a module class
    import { Application } from 'voltis/system';

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const application = await container.resolve(Application);

        if (application.isProduction())
        {
            // ...
        }
    }
    ```

2. **Constructor injection** — a service inside the module can declare `Application` as a constructor parameter and let the container wire it.

3. **`app()` — last resort** — a synchronous global `app()` helper exists in `voltis/system`, but reach for it only in bootstrap code or short scripts where neither of the above is convenient.

Container resolution is async by design. There is no `app(Token)` overload — use `await container.resolve(Token)` or `await app().container.resolve(Token)` explicitly.

---

## Module configuration

A module can ship config defaults via the optional `config()` hook. See [Module config hook](../config/config-module.md) for the full contract, merge semantics, and how module config interacts with userland `config/*.ts`.

---

## Related

- [Service Container](./service-container.md) — how binding and resolution works.
- [Service Providers](./service-providers.md) — how to group and organise bindings into named provider classes.
- [Controllers](./controllers.md) — how to write and register controllers.
- [Routing](./routing.md) — how to register routes inside a module's `boot()`.
- [Configuration](../config/index.md) — how `env()`, `config()`, and the module `config()` hook fit together.
- [Application boot](../system/application-boot.md) — the authoritative boot timeline these module hooks run within.
- [Graceful shutdown](../system/shutdown.md) — the full teardown sequence the `shutdown()` hook runs inside, including `app.onShutdown(...)` for cleanup that belongs to no module.
- [Framework modules](../architecture/framework-modules.md) — the framework-side counterpart to a userland module, with the same `register()` / `boot()` / `shutdown()` hook names.
- [Schema](../database/schema/index.md) — the `table()` declarations under `Infrastructure/Persistence/Schema/`, the rows a repository maps, and `schema:validate`.
- [Module structure](../architecture/module-structure.md) — the layers inside a module, which may import which, and where contracts live and are bound.
- [Domain-driven design and MVC](../architecture/ddd-and-mvc.md) — why a module is laid out this way, and a module as roughly a bounded context.
- [Project structure](../getting-started/project-structure.md) — the app around its modules: `bootstrap/`, `config/`, `shared/` and the `Welcome` module a new app starts with.
- [The domain model](./domain-model.md) — the entities, aggregate roots and value objects under a module's `Domain/`.
- [Events](../events/index.md) — what a module wires in its `events()` hook, and how events reach its listeners.
- [Scheduling](../queue/scheduling.md) — what a module declares in its `schedule()` hook: the builder, time zones, and how a worker queues each run.
