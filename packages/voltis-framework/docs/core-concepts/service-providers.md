# Service Providers

Service providers are a way to group related container bindings — and optional post-registration setup — into a named class. They are an organisational tool: you do not need to use them, and you should not reach for them until a module's `register()` method is growing large enough to benefit from extraction.

---

## When to Use a Service Provider

Use a service provider when:

- A module's `register()` body is growing large and a group of bindings belong together conceptually.
- A set of bindings is complex enough to deserve its own named class and test coverage.
- You want to isolate a specific infrastructure concern (e.g. all third-party sync adapter bindings) from the rest of the module wiring.

Do not use one for a single one-liner binding. A direct `container.bind(...)` in `register()` is always valid and is often the right choice.

---

## Defining a Service Provider

Extend `ServiceProvider` from `voltis/system` and implement `register()`. Override `boot()` only when you need post-registration work:

```typescript
// modules/Calendar/Infrastructure/Providers/CalendarServiceProvider.ts

import { ServiceProvider } from "voltis/system";
import type { ServiceContainer } from "voltis/container";

import { GoogleCalendarAdapter } from "@modules/Calendar/Infrastructure/Services/GoogleCalendarAdapter";

export class CalendarServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind("CalendarSyncServiceInterface", GoogleCalendarAdapter);
    }
}
```

The binding names a contract the Application layer depends on, `CalendarSyncServiceInterface` in the module's `Application/Contracts/`, and the Infrastructure class that implements it. The token is the contract's name as a string, so the provider imports only the implementation; a constructor typed to the contract receives an instance of the bound class ([Modules — contracts belong to the Application layer](./modules.md#contracts-belong-to-the-application-layer)).

---

## The `register()` Contract

`register()` is for **bindings only**. The same rules apply as `Module.register()`:

- Call `container.bind(...)`, `container.singleton(...)`, `container.bindFactory(...)`, etc.
- Do **not** call `container.resolve()` — other modules may not have finished registering their bindings yet, and resolution is not safe during the registration phase.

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

```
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

import { Module } from "voltis/system";
import type { ServiceContainer } from "voltis/container";
import { Router } from "voltis/http";

import { CalendarServiceProvider } from "./Infrastructure/Providers/CalendarServiceProvider";
import { CalendarEventRepository } from "./Infrastructure/Persistence/CalendarEventRepository";
import { registerCalendarRoutes } from "./Interface/Routes/calendar.routes";

export class CalendarModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [CalendarServiceProvider]);
        container.bind("CalendarEventRepositoryInterface", CalendarEventRepository);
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

`registerServiceProviders` and direct `container.bind(...)` calls can sit side by side in `register()`. The order is entirely determined by how you write the method body — the framework does not enforce any sequencing between them. By convention, call `registerServiceProviders` first so providers execute before any inline bindings, but the ordering is up to you.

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
3. Any direct `container.bind(...)` calls in `Module.register()` run.
4. *(All other modules complete their `register()` phase before any `boot()` begins.)*
5. `Module.boot(container)` is called.
6. `bootServiceProviders(container)` runs: each provider's `boot(container)` is `await`ed in declaration order.
7. The rest of `Module.boot()` continues.

---

## Related Reading

- [Modules](./modules.md) — module lifecycle, hooks, and auto-discovery.
- [Service Container](./service-container.md) — binding and resolution.
