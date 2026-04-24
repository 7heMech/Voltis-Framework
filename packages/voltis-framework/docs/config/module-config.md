# Module Config Hook

Modules can contribute their own configuration defaults to the global config tree via the `config()` hook on the `Module` base class.

---

## The hook

```typescript
import { Module } from 'voltis/system';
import type { ConfigModuleContribution } from 'voltis/config';
import { calendarConfig } from '@modules/Calendar/config/calendar';

export class CalendarModule extends Module
{
    public override config(): ConfigModuleContribution
    {
        return {
            calendar: calendarConfig,
        };
    }

    public register(container) { /* ... */ }
}
```

Return a plain object. Each top-level key becomes a config namespace merged into the global tree. The example above exposes `config('calendar.defaultView')`, `config('calendar.maxEventsPerPage')`, and so on.

`config()` is optional. Returning `null` (the default on the base class) means "this module contributes no config".

A module can return multiple namespaces in one call:

```typescript
public override config(): ConfigModuleContribution
{
    return {
        calendar: calendarConfig,
        calendarIntegrations: calendarIntegrationsConfig,
    };
}
```

---

## When it runs

The Config boot sequence looks like this:

```
ConfigBootstrapper.bootstrap(basePath)
    -> validate env.schema.ts against Bun.env
    -> load userland config/*.ts files into the ConfigRepository
Kernel.boot()
    -> register ConfigRepository + Application as framework singletons
    -> discover + load userland modules
    -> ModuleRegistrar.collectConfigContributions(configRepository)   <-- config() hook runs here
    -> ModuleRegistrar.registerAll(container)                         <-- register() runs after config
    -> validateGraph()
    -> ModuleRegistrar.bootAll(container)                             <-- boot() runs last
```

Crucially, `config()` runs **before** `register()` on any module. That means:

- When a module's `register()` runs, every other module's config contributions are already merged into the global config.
- Bindings can branch on config values without ordering concerns (`if (config('database.default') === 'postgres') { container.bind(...) }`).
- Modules never observe a partially-built config tree.

---

## Namespacing and collisions

Namespaces (the top-level keys returned by `config()`) must be single segments — no dots. If two modules return the same top-level namespace, the later module's contribution wins (registration order is deterministic based on module discovery order). Prefer unique namespaces for every module.

Userland `config/*.ts` files also occupy this same tree. A module returning `{ app: { ... } }` would overwrite the values loaded from `config/app.ts`. Avoid namespace collisions — it's rarely what you want, and Voltis does not currently warn about them.

---

## Reading module config

Use the standard `config()` helper anywhere at runtime:

```typescript
import { config } from 'voltis/config';

const defaultView = config<string>('calendar.defaultView', 'month');
```

Module config has no special accessor — it lives on the same tree as app-level `config/*.ts` and is read identically.

---

## When to use module config vs userland config

| Put config here | When |
|---|---|
| **`modules/<Module>/config/<module>.ts` + `Module.config()` hook** | The module ships with sensible defaults that most apps won't need to override. The module owns the shape. |
| **Userland `config/<name>.ts`** | The app owns the values. Examples: `app.ts`, `database.ts`, `mail.ts`, `cors.ts`. |
| **Both** | Rare, but valid: module ships defaults; userland `config/<module>.ts` overrides specific keys. Implement a small merge in the module's `config()` hook if needed. |

For MVP there is no built-in "override module config from userland" merge — the latest registration wins. If you need override behaviour, do the merge explicitly inside the module's `config()` hook:

```typescript
public override config(): ConfigModuleContribution
{
    const userlandOverrides = /* read something from disk, or another resolved source */;
    return {
        calendar: { ...calendarConfig, ...userlandOverrides },
    };
}
```

This keeps the merge logic local and obvious rather than hidden in framework-level conventions.
