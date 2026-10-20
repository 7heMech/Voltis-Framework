# Modules

Modules are the building blocks of a Voltis application. Each module owns a slice of your domain — its services, controllers, routes, and bindings — and is responsible for wiring that slice into the application at startup.

---

## What is a Module?

A module is a class that extends `Module` from `voltis/system`. It has three lifecycle hooks:

- `config()` — *(optional)* declare config defaults that are merged into the global config tree before `register()` runs.
- `register(container)` — bind your services and interfaces to the container.
- `boot(container)` — use already-registered services (e.g. register routes, set up listeners).

Voltis auto-discovers module files at boot. You do not need to manually import or register your modules anywhere.

---

## Auto-Discovery

At startup, Voltis scans two locations for module entry files:

```
modules/<ModuleName>/<ModuleName>Module.ts   ← feature modules
shared/<Prefix>Module.ts                     ← shared module
```

For example:

```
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
- Feature modules must be one level deep: `modules/<Name>/<Name>Module.ts`. Each `modules/<Name>/` directory must contain **exactly one** `*Module.ts` file.
- The shared module entry is only `shared/<Prefix>Module.ts` placed **directly** under `shared/` (not in a subdirectory). The rest of `shared/` may contain many other source files; they are not Voltis module entry files for boot. At most one such `*Module.ts` may exist at the `shared/` root (two would violate the one-entry-per-parent-directory rule).
- The exported module class must extend `Module` from `voltis/system`.

---

## Creating a Module

```typescript
import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";

export class CalendarModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // Bind services and interfaces here
    }

    public async boot(container: ServiceContainer): Promise<void>
    {
        // Register routes, start listeners, etc.
    }
}
```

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
- Bind interfaces to concrete implementations.
- Register singletons, transients, or request-scoped services.

```typescript
public register(container: ServiceContainer): void
{
    container.bind("CalendarEventRepositoryInterface", CalendarEventRepository);
    container.singleton("CalendarAnalyticsService", CalendarAnalyticsService);
}
```

Do **not** resolve services in `register()`. Services from other modules may not be bound yet.

---

## The `boot()` Hook

`boot()` runs after all modules have finished `register()`. It receives the same container and can resolve any bound service.

Use `boot()` to:
- Resolve the `Router` and register routes.
- Subscribe to events.
- Perform post-registration setup.

```typescript
public async boot(container: ServiceContainer): Promise<void>
{
    const router = await container.resolve(Router);

    router.group("/calendar", (group) => {
        group.get("/", CalendarController.index);
        group.get("/:id", CalendarController.show);
        group.post("/", CalendarController.store);
        group.delete("/:id", CalendarController.destroy);
    });
}
```

`boot()` may be `async`. Voltis awaits each module's `boot()` in sequence before starting the server.

---

## The `shutdown()` Hook

`shutdown()` is the teardown counterpart to `boot()`. It runs during [graceful shutdown](../system/shutdown.md), receives the same container, and is where a module releases the resources it owns:

```typescript
public async shutdown(container: ServiceContainer): Promise<void>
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
7. Validate the dependency graph.
8. Call `boot(container)` on **all** modules (in discovery order).
9. Compile the route table.
10. Start the server.

This ordering guarantees:

- Every module's `register()` sees a fully-built config tree — including other modules' contributions.
- All bindings are available before any module boots.
- All routes are registered before the server accepts requests.

At shutdown the order unwinds: the HTTP listener drains first, then `shutdown(container)` runs on all modules in **reverse** discovery order (step 3 of the [shutdown sequence](../system/shutdown.md#the-shutdown-sequence)), followed by the framework's own teardown.

---

## Full Module Example

```typescript
// modules/Calendar/CalendarModule.ts

import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";
import { Router } from "voltis/http";

import { CalendarEventRepository } from "./Infrastructure/Persistence/CalendarEventRepository";
import { CalendarController } from "./Interface/Controllers/CalendarController";
import { registerCalendarRoutes } from "./Interface/Routes/calendar.routes";

export class CalendarModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bind("CalendarEventRepositoryInterface", CalendarEventRepository);
    }

    public async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerCalendarRoutes(router);
    }
}
```

```typescript
// modules/Calendar/Interface/Routes/calendar.routes.ts

import type { Router } from "voltis/http";
import { CalendarController } from "../Controllers/CalendarController";

export function registerCalendarRoutes(router: Router): void
{
    router.group("/calendar", (group) => {
        group.get("/", CalendarController.index);
        group.get("/:id", CalendarController.show);
        group.post("/", CalendarController.store);
        group.delete("/:id", CalendarController.destroy);
    });
}
```

---

## Suggested Module Structure

While Voltis does not enforce a directory layout beyond the module file discovery rule, the following structure is recommended for domain-driven organisation:

```
modules/
  Calendar/
    CalendarModule.ts
    Application/
      Actions/
        CreateEvent/
          CreateEventAction.ts
          CreateEventHandler.ts
      Queries/
        GetEvents/
          GetEventsQuery.ts
          GetEventsHandler.ts
      Contracts/
        CalendarEventReadModelInterface.ts
        CalendarEventRepositoryInterface.ts
        CalendarSyncServiceInterface.ts
      DTOs/
        CalendarEventDTO.ts
      Services/
        CalendarVisit.ts
    Domain/
      Entities/
        CalendarEvent.ts
      ValueObjects/
        EventDate.ts
    Infrastructure/
      Persistence/
        Schema/
          CalendarEventsTable.ts
        CalendarEventRepository.ts
        InMemoryCalendarEventReadModel.ts
      Services/
        GoogleCalendarAdapter.ts
      Providers/
        CalendarServiceProvider.ts
    Interface/
      Controllers/
        CalendarController.ts
      Routes/
        calendar.routes.ts
      Middleware/
        CalendarAuthMiddleware.ts
      Facades/
        Calendar.ts
```

`Interface/Facades/` holds slot-backed static facades over the module's services — singleton or request-scoped — bound in the module's `boot()` hook and scaffolded by `create:facade` — see [Facades & Helpers](./facades-and-helpers.md).

### Domain model, rows and tables

Voltis does not require ORM model classes. The domain entities and value objects under `Domain/` form the application's domain model — the M in MVC — while the `table()` declarations under `Infrastructure/Persistence/Schema/` describe the database structure, with `shared/Infrastructure/Persistence/Schema/` holding the tables no single module owns.

Between them sits the repository. A concrete repository extends one of the app's two shared bases in `shared/Infrastructure/Persistence/`, each over the framework's own from `voltis/database`: a `TableRepository` hands back the table's rows, typed by the declaration (`InferRow<typeof calendarEvents>`), as tracked objects, and an `AggregateRepository` maps each row to a domain aggregate root and back, through `toDomain()` and `toRow()`. `bun voltis create:repository` scaffolds either, with `--aggregate` for an aggregate repository ([Generators](../console/generators.md)). A row is never a hand-written class, and nothing under a module is named `Model`.

`Schema/` is the one place tables are declared — `bun voltis create:table` scaffolds one there ([Schema files](../database/schema/schema-files.md)), and `bun voltis schema:validate` checks every declaration in it against the others ([Validating schemas](../database/schema/validating-schemas.md)). The database itself is kept in step by hand until DDL and migrations ship ([Declaring tables — the database must match the declaration](../database/schema/declaring-tables.md#the-database-must-match-the-declaration)). The whole of it is the [Schema](../database/schema/index.md) section.

### Aggregates belong to a module

An aggregate — its root, the parts it owns, and its repository — belongs to the one module whose rules it carries: the root in that module's `Domain/Entities/`, the repository in its `Infrastructure/Persistence/`, and the repository's contract in its `Application/Contracts/`. Nothing under `shared/` is an aggregate.

- **Why.** An aggregate is a consistency boundary: one owner holds its rules and is the only code that changes it. Shared between modules, it would have no single owner, and its rules would spread into every module that touched it.
- **What `shared/` holds instead.** The base classes every module's classes extend — `shared/Domain/AggregateRoot.ts` is the class a root extends, not an aggregate — app-wide wiring such as middleware, the tables no single module owns, and thin contracts several modules depend on ([App-wide contracts](#app-wide-contracts)).
- **An aggregate several modules need gets a module of its own** — an `Audit` module for audit entries, say. Other modules refer to it by its id, and read or change it through the owning module's application services, so its rules stay in one place.
- **A shared table is still fine.** A table no single module owns is declared in `shared/Infrastructure/Persistence/Schema/`, and a table repository reads and writes its rows: `bun voltis create:repository AuditLog --shared --table=audit-log`.

A root that needs another module's aggregate holds that aggregate's id, never the aggregate itself:

```typescript
// modules/Billing/Domain/Entities/Invoice.ts
import { Identity } from 'voltis/domain';

import { AggregateRoot } from '@shared/Domain/AggregateRoot';

// Billing's aggregate. The customer belongs to the Customers module, so
// an invoice holds the customer's id, not the Customer itself.
export class Invoice extends AggregateRoot<number>
{
    // Private, so an invoice is only ever made by the two factories below.
    private constructor(identity: Identity<number>, private readonly customerId: number)
    {
        super(identity);
    }

    // A new invoice: its id stays pending until the commit that inserts it.
    public static create(customerId: number): Invoice
    {
        return new Invoice(Identity.pending(), customerId);
    }

    // An invoice loaded from storage, rebuilt by its repository's toDomain().
    public static reconstitute(id: number, customerId: number): Invoice
    {
        return new Invoice(Identity.of(id), customerId);
    }

    public getCustomerId(): number
    {
        return this.customerId;
    }
}
```

`bun voltis create:repository --aggregate` refuses `--shared` for this reason ([Generators](../console/generators.md)).

### Contracts belong to the Application layer

A contract is the interface a repository, a read model or a service implements. A module keeps its contracts in `Application/Contracts/`, beside the handlers and services that depend on them, while the classes that implement them live in `Infrastructure/`: `CalendarEventRepository`, in `Infrastructure/Persistence/`, implements `CalendarEventRepositoryInterface`. The module's service provider binds each contract to its implementation, and the container injects that implementation wherever a constructor asks for the contract.

- **Why here.** A contract states what a use case needs, so it belongs to the layer that uses it. Every dependency between the two layers then points one way: Application depends on its own contracts and never imports `Infrastructure/`, while Infrastructure implements those contracts and imports the types they name, such as the DTOs a read model returns. A read model's contract sits beside those DTOs.
- **A contract speaks its caller's language.** Its methods take and return domain types and Application DTOs, never the database layer's types (a row type, a query builder), so it stays a contract rather than a mirror of one implementation.
- **A tier-1 controller needs no contract.** It injects its table repository directly: a table repository hands back plain rows, with no domain to protect.

```typescript
// modules/Calendar/Application/Queries/GetEvents/GetEventsHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { GetEventsQuery } from './GetEventsQuery';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import type { CalendarEventReadModelInterface } from '@modules/Calendar/Application/Contracts/CalendarEventReadModelInterface';

export class GetEventsHandler extends Handler
{
    public constructor(private readonly calendarEvents: CalendarEventReadModelInterface)
    {
        super();
    }

    public async handle(query: GetEventsQuery): Promise<CalendarEventDTO[]>
    {
        return this.calendarEvents.events(query.fromDate, query.toDate);
    }
}
```

The module's service provider binds the contract to the class that implements it: `container.bind('CalendarEventReadModelInterface', InMemoryCalendarEventReadModel)`. Another implementation, such as a database-backed read model, replaces it by changing that one binding, and the handler never changes ([Service Providers](./service-providers.md)).

A repository's contract does not restate the repository's verbs. It extends `AggregateRepositoryContract` from `voltis/application`, which declares `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()` in terms of the root and its key, and adds only the module's own finders:

```typescript
// modules/Calendar/Application/Contracts/CalendarEventRepositoryInterface.ts
import type { AggregateRepositoryContract } from 'voltis/application';
import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';

export interface CalendarEventRepositoryInterface extends AggregateRepositoryContract<CalendarEvent>
{
    findByTitle(title: string): Promise<readonly CalendarEvent[]>;
}
```

- **Nothing is restated.** Every `AggregateRepository` implements `AggregateRepositoryContract`, so `CalendarEventRepository` satisfies this contract by writing only `findByTitle()`. Declaring `implements CalendarEventRepositoryInterface` on the repository has the compiler check that it does.
- **The key type** is the root's id type: `string` for `CalendarEvent`. A composite key passes its key object as the second argument, as in `AggregateRepositoryContract<Seat, { readonly hallId: number; readonly seatNo: number }>`.
- **Left out on purpose:** `all()` and `query()`, since a screen reads through a read model; `hardDelete()`; and the verbs a table's options add (`restore()`, `versionOf()`, `expectVersion()`). A contract that needs one declares it, in the repository's own signature. Declare an option's verb only when the table has that option: on a table without it the verb is a compile error, but that check does not reach through a contract, so a call there fails at runtime instead.
- **Scaffolding.** `bun voltis create:repository --aggregate` lists the contract's steps among its next steps: declaring it in `Application/Contracts/` while it is missing, binding it, and injecting it in place of the repository class ([Generators](../console/generators.md)).

#### App-wide contracts

A contract several modules depend on has two homes, and which to use is a choice, made by how much the capability owns:

- **A thin contract can go in `shared/`.** One interface and one adapter, with no rules or data of its own — a mailer that only wraps an SMTP client, say — fits the shared application layer, `shared/Application/Contracts/`. Its implementation lives in `shared/Infrastructure/Services/`, and the shared module's `register()` (`shared/SharedModule.ts`) binds the two, as a module's service provider does for its own contracts. A module's handler imports it as `@shared/Application/Contracts/MailerInterface`, and the container injects the bound implementation.
- **A capability with substance gets a module of its own.** Once it has rules or data of its own — templates, a log of what was sent, retries, unsubscribe rules, its own configuration — it is a module like any other (`modules/Mail/`), owning them as a module owns its aggregates. Other modules depend on the contracts in its `Application/Contracts/`, or on its application services. A shared contract that grows can move into a module of its own: its consumers change only the import path.
- **Either way, a consuming module depends only on the contract or service,** never on the providing module's Domain or Infrastructure, and the provider binds its own contracts. Keep dependencies between modules one-way: if `Billing` depends on `Mail`, `Mail` does not depend on `Billing`.
- **The shared folders are optional.** An app creates them with its first shared contract.
- **An aggregate's repository contract never lives in `shared/`.** An aggregate belongs to one module ([Aggregates belong to a module](#aggregates-belong-to-a-module)), so its repository's contract lives in that module's `Application/Contracts/`.

---

## What Happens If Module Discovery Fails?

If a module file contains a syntax error, does not export a class that extends `Module`, or a module directory contains multiple `*Module.ts` files, Voltis will **fail at boot** with a clear error message and terminate the process. The server will not start in an inconsistent state.

---

## Accessing `Application` inside a module

`Application` is a framework singleton bound into the container at boot. When a module genuinely needs environment-mode checks or other `Application`-level API during its lifecycle, prefer DI over reaching for a global helper:

1. **`Module.boot(container)`** — modules already receive the `ServiceContainer`:

    ```typescript
    import { Application } from 'voltis/system';

    public async boot(container: ServiceContainer): Promise<void>
    {
        const application = await container.resolve(Application);
        if (application.isProduction()) { /* ... */ }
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
