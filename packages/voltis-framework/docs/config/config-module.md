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

### `env()` is not available inside `config()` hooks

The `env()` helper is only open during the config-file loading phase (while `config/*.ts` files are being imported). By the time module `config()` hooks run, that window has closed and calling `env()` throws `EnvAccessError`.

This is intentional — env vars are already coerced, validated, and stored in the config tree by the time modules run. Read them through `config('env.*')` instead:

```typescript
// ❌ This throws EnvAccessError — env() is not available here
public override config(): ConfigModuleContribution
{
    return {
        calendar: {
            apiKey: env<string>('CALENDAR_API_KEY'), // throws!
        },
    };
}

// ✅ Use config('env.*') to read validated env values inside config() hooks
public override config(): ConfigModuleContribution
{
    return {
        calendar: {
            apiKey: config<string>('env.CALENDAR_API_KEY'),
        },
    };
}
```

If an env variable does not exist in your `env.schema.ts`, `config('env.CALENDAR_API_KEY')` will return `undefined`. Declare it in the schema first (with a default or as optional) so it is present in the validated snapshot.

---

## Namespacing and collisions

Namespaces (the top-level keys returned by `config()`) must be single segments — no dots. They must also be unique across the whole app.

Namespaces cannot be `__proto__`, `constructor`, or `prototype`. Those names are blocked to prevent prototype pollution, and the same protection applies to every segment passed to `config.set()`.

If a namespace has already been registered, registering it again throws `ConfigNamespaceCollisionError` during boot. The error message names the first source that registered the namespace, so you know exactly where to look:

```
Cannot register config namespace 'calendar' because it was already registered by config/calendar.ts.
Top-level config namespaces must be unique.
```

For example, if `config/app.ts` has already registered the `app` namespace, a module returning `{ app: { ... } }` fails boot with a message naming `config/app.ts` as the original owner.

This is intentional. Silent top-level overwrites are hard to debug, while duplicate namespace names are easy to detect at boot. Prefer unique namespaces for every app-level config file and every module contribution.

### Reserved namespaces

The `env` namespace is reserved by the Voltis framework. It is registered at boot time by the framework itself to hold validated environment variable values, making them accessible via `config('env.*')`. Attempting to register `env` from a `config/env.ts` file or from a module's `config()` hook will throw at boot with a clear error explaining that the name is reserved:

```
Cannot register config namespace 'env' — it is reserved by the Voltis framework.
```

The full list of reserved namespaces is: `env`.

Do not create a `config/env.ts` file or return `{ env: ... }` from a module's `config()` hook.

### Hyphens are allowed

Dots are forbidden but hyphens are valid namespace characters. A module that wants a two-word namespace can use `calendar-settings` rather than trying to use a dot:

```typescript
// modules/CalendarSettings/CalendarSettingsModule.ts
public override config(): ConfigModuleContribution
{
    return { "calendar-settings": calendarSettingsConfig };
}
```

Access it via `config()` using the same hyphenated key:

```typescript
config<string>('calendar-settings.defaultView')
```

Prefer camelCase (`calendarSettings`) when file naming conventions allow it — it avoids the need for quoted keys in some contexts. Hyphens are available when you need them, but are not the default convention.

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
| **Both** | Rare, but valid only when the module owns the merge. Do not register the same top-level namespace twice. Implement a small merge in the module's `config()` hook and return one final namespaced object. |

For MVP there is no built-in "override module config from userland" merge. Duplicate top-level namespaces fail boot. If you need override behaviour, do the merge explicitly inside the module's `config()` hook and return one final namespace:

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
