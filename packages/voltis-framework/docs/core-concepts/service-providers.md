# Service Providers

A service provider groups a module's container bindings — and any post-registration setup they need — into a named class. Its main job is to be the module's composition root: it binds each contract the module's Application layer depends on to the Infrastructure class that implements it, so the module class registers the provider and its own concrete services, and binds no contract itself.

---

## When to Use a Service Provider

Use a service provider when:

- The module's Application layer depends on contracts — a repository, a read model, an adapter for an outside service. The provider binds each one. `create:repository --aggregate` prints this step for the contract it asks you to declare ([Generators](../console/generators.md)).
- A set of bindings is complex enough to deserve its own named class and test coverage.
- You want to isolate a specific infrastructure concern (e.g. all third-party sync adapter bindings) from the rest of the module wiring.

A module with no contracts needs no provider: a tier-1 module whose controllers inject a concrete table repository binds nothing, since the container resolves a concrete class without a binding. The framework does not require a provider either — a `container.bind(...)` in `Module.register()` resolves the same way — but by convention a module's contracts are bound in its provider, so every module keeps that wiring in one place ([Module structure](../architecture/module-structure.md)).

---

## Defining a Service Provider

Extend `ServiceProvider` from `voltis/system` and implement `register()`. Override `boot()` only when you need post-registration work:

```typescript
// modules/Calendar/Infrastructure/Providers/CalendarServiceProvider.ts

import { ServiceProvider } from "voltis/system";
import type { ServiceContainer } from "voltis/container";

import { CalendarEventRepository } from "@modules/Calendar/Infrastructure/Persistence/CalendarEventRepository";
import { InMemoryCalendarEventReadModel } from "@modules/Calendar/Infrastructure/Persistence/InMemoryCalendarEventReadModel";
import { GoogleCalendarAdapter } from "@modules/Calendar/Infrastructure/Services/GoogleCalendarAdapter";

// The module's composition root: one binding per contract the
// Application layer depends on.
export class CalendarServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind("CalendarEventRepositoryInterface", CalendarEventRepository);
        container.bind("CalendarEventReadModelInterface", InMemoryCalendarEventReadModel);
        container.bind("CalendarSyncServiceInterface", GoogleCalendarAdapter);
    }
}
```

Each binding names a contract the Application layer depends on — `CalendarEventRepositoryInterface`, `CalendarEventReadModelInterface` and `CalendarSyncServiceInterface`, in the module's `Application/Contracts/` — and the Infrastructure class that implements it. The token is the contract's name as a string, so the provider imports only the implementations; a constructor typed to the contract receives an instance of the bound class ([Module structure](../architecture/module-structure.md)).

---

## The `register()` Contract

`register()` is for **bindings only**. The same rules apply as `Module.register()`:

- Call `container.bind(...)`, `container.singleton(...)`, `container.bindFactory(...)`, etc.
- Do **not** call `container.resolve()` — other modules may not have finished registering their bindings yet, and resolution is not safe during the registration phase.
- Bind here what an event listener or subscriber injects: the boot checks their dependencies after every `register()` and before any `boot()` ([Events — Registering](../events/registering.md#what-the-boot-checks)).

---

## The `boot()` Contract

`boot()` runs after every module (and every provider) has completed `register()`. At this point the full binding graph is available and resolution is safe:

```typescript
public override async boot(container: ServiceContainer): Promise<void>
{
    const service = await container.resolve(SomeService);
    service.initialise();
}
```

Override `boot()` only when you need it. The default implementation is a no-op so simple providers that only bind can omit it entirely.

`boot()` may be `async`. Voltis awaits each provider's boot in declaration order before continuing.

---

## File Placement

Service providers live inside the module they belong to, under `Infrastructure/Providers/`, beside the implementations they bind:

```tree
modules/Calendar/
  Infrastructure/
    Providers/
      CalendarServiceProvider.ts
```

Naming: `<ModuleName>ServiceProvider.ts`.

---

## Registering Providers in a Module

Providers are not auto-discovered. You register them explicitly in the module file using two protected helpers that `Module` provides:

- `this.registerServiceProviders(container, [...])` — call inside `Module.register()`.
- `await this.bootServiceProviders(container)` — call inside `Module.boot()`.

Each helper must be called **exactly once** per module instance. Calling either more than once throws an error.

```typescript
// modules/Calendar/CalendarModule.ts

import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';

import { CalendarServiceProvider } from '@modules/Calendar/Infrastructure/Providers/CalendarServiceProvider';
import { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';
import { registerCalendarRoutes } from '@modules/Calendar/Interface/Routes/calendar.routes';

export class CalendarModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [CalendarServiceProvider]);

        // The module's own concrete services; the provider binds the contracts.
        container.requestScoped(CalendarVisit, CalendarVisit);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);
        const router = await container.resolve(Router);
        registerCalendarRoutes(router);
    }
}
```

### Direct bindings and providers coexist

`registerServiceProviders` and direct registrations can sit side by side in `register()` — the example app's `CalendarModule` registers its provider, then its own concrete services. The order is entirely determined by how you write the method body — the framework does not enforce any sequencing between them. By convention, call `registerServiceProviders` first so providers execute before any inline bindings, but the ordering is up to you.

### Class reference vs pre-built instance

The definitions list accepts either form:

```typescript
// Class reference — the helper calls new CalendarServiceProvider()
this.registerServiceProviders(container, [CalendarServiceProvider]);

// Pre-built instance — the helper uses it directly (useful when a provider needs constructor args)
this.registerServiceProviders(container, [new CalendarServiceProvider(someConfig)]);
```

---

## Lifecycle Order

For a single module the phases are:

1. `Module.register(container)` is called.
2. `registerServiceProviders(container, [...])` runs: each provider's `register(container)` is called in declaration order.
3. Any direct registrations in `Module.register()` run.
4. *(All other modules complete their `register()` phase before any `boot()` begins.)*
5. `Module.boot(container)` is called.
6. `bootServiceProviders(container)` runs: each provider's `boot(container)` is `await`ed in declaration order.
7. The rest of `Module.boot()` continues.

---

## Related

- [Modules](./modules.md) — module lifecycle, hooks, and auto-discovery.
- [Service Container](./service-container.md) — binding and resolution.
- [Module structure](../architecture/module-structure.md) — where a module's contracts live, and why its provider binds them.
- [Generators](../console/generators.md) — `create:repository --aggregate`, whose next steps bind its contract in the provider.
