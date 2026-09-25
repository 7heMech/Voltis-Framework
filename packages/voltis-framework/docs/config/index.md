# Configuration

Voltis's Config module gives your app a single, typed, validated source of truth for every runtime setting — environment variables, application defaults, module-level config, and everything in between. It also bans scattered `process.env` access in favour of a small, explicit surface: `env()`, `config()`, and `app().config()`.

---

## At a glance

- Declare environment variables in `env.schema.ts` at your app root. They are typed, validated, coerced (strings → numbers/booleans/enums), and verified at boot.
- Put configuration into `config/*.ts` files at your app root. Each file's name becomes a namespace (`config/app.ts` → `config('app.*')`, `config/database.ts` → `config('database.*')`).
- Modules contribute their own defaults via a `config()` hook on the `Module` class.
- Read config anywhere at runtime through the global `config()` helper.
- Read env vars only inside config files via the `env()` helper.
- Never read `process.env` or `Bun.env` in userland code.

---

## Declaring environment variables

Voltis validates `Bun.env` against a schema you define once, in a dedicated file:

```typescript
// env.schema.ts
import { defineEnvSchema } from 'voltis/config';

export const envSchema = defineEnvSchema({
    APP_NAME:     { type: 'string',  default: 'My App' },
    APP_ENV:      { type: 'enum',    values: ['development', 'production', 'test'] as const, default: 'development' },
    APP_DEBUG:    { type: 'boolean', default: false },
    APP_PORT:     { type: 'number',  default: 3000 },
    SECRET_KEY:   { type: 'string',  allowEmpty: false },
    DATABASE_URL: { type: 'string',  optional: true },
});
```

Field types for MVP: `string`, `number`, `boolean`, `enum`. Each field accepts:

- `default` — used when the variable is missing from `Bun.env`.
- `optional: true` — field may be absent entirely; resolved value becomes `undefined`.
- `allowEmpty: false` — string fields only. Rejects explicit empty values such as `SECRET_KEY=`.
- neither — required. Boot aborts with a clear banner listing every missing or invalid variable.

An explicitly empty value, such as `MAIL_PASSWORD=`, is treated as a provided value by default. String fields resolve to `""`; non-string fields must still pass their type validation.

See [env.md](./env.md) for coercion rules, `.env` file precedence, and validation error format.

---

## Writing config files

Anything you want to read at runtime goes in a `config/*.ts` file:

```typescript
// config/app.ts
import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';

export const appConfig = {
    name: env<string>('APP_NAME', 'My App'),
    environment: env<ApplicationEnvironment>('APP_ENV', 'development'),
    debug: env<boolean>('APP_DEBUG', false),
    port: env<number>('APP_PORT', 3000),
};
```

- The filename becomes the namespace. `config/app.ts` exports end up under `config('app.*')`.
- Each file must have exactly one named export. The value of that export becomes the namespace's contents.
- Top-level namespaces must be unique. If `app` is already registered, another config contribution cannot register `app` again — boot fails with `ConfigNamespaceCollisionError`.
- Namespaces and dot-notation key segments cannot use `__proto__`, `constructor`, or `prototype`; those names are blocked to prevent prototype pollution.
- Use `env()` inside config files to pull validated environment values. `env()` throws if called anywhere else.

> **Heads-up on `env()` defaults.** If you pass a second argument like `env<number>('APP_PORT', 3000)`, that fallback only applies when the key is **not declared in `env.schema.ts`**. The schema default always wins for keys the schema knows about. See [Value precedence](./env.md#value-precedence) for the full resolution order.

### Module config files

A module declares its own defaults via the `config()` hook on its module class and typically keeps the underlying object in `modules/<Module>/config/<module>.ts`:

```typescript
// modules/Calendar/config/calendar.ts
export const calendarConfig = {
    defaultView: 'month',
    maxEventsPerPage: 100,
};

// modules/Calendar/CalendarModule.ts
import { Module } from 'voltis/system';
import type { ConfigModuleContribution } from 'voltis/config';
import { calendarConfig } from '@modules/Calendar/config/calendar';

export class CalendarModule extends Module
{
    public override config(): ConfigModuleContribution
    {
        return { calendar: calendarConfig };
    }

    public register(container) { /* ... */ }
}
```

Module contributions merge into the global tree under the top-level key(s) returned. Duplicate top-level names fail boot instead of silently overwriting existing config. See [config-module.md](./config-module.md) for namespace rules and the full hook contract.

---

## Reading config at runtime

The recommended accessor is the global `config()` helper. It takes a dot-notation key and an optional default:

```typescript
import { config } from 'voltis/config';

const port = config<number>('app.port');              // number | undefined
const timezone = config<string>('app.timezone', 'UTC'); // string (falls back to 'UTC' if missing)

config.has('database.connections.default');           // boolean
config.set('app.timezone', 'America/Chicago');        // in-memory override
config.getOrFail<string>('app.name');                 // throws ConfigKeyMissingError if missing
```

`config.set()` only updates the in-memory store. It never writes back to disk. No `.all()` is provided — reach for specific keys.

Before boot there is nothing to read. Until the Config module has published the repository, `config()` throws `ConfigNotBootstrappedError`:

```
config() was called before the Config module finished bootstrapping. Ensure the Application has started booting before reading config at runtime.
```

The class is exported from `voltis/config`, so code that may run without a booted application — a file a bootless command imports, a standalone script — can catch it by reference rather than by message. Its `helperName` property, a `ConfigHelperName` (`'config'` or `'env'`), names the helper whose read came too early. `env()` has a guard of its own: called outside the config-loading phase, it throws `EnvAccessError`.

### Reading env values via config

Validated env values are also accessible via `config('env.<VAR>')`:

```typescript
const port = config<number>('env.APP_PORT');
```

Both produce the same value. Using `config('app.port')` is preferred when you have an `appConfig` — it's the stable, semantic key. Reach for `config('env.*')` only when you genuinely want the raw environment variable.

---

## Accessing the Application

Environment-mode checks (`isProduction()`, `isDevelopment()`, `isTesting()`) live on the `Application` class, not as standalone helpers. Preferred access paths, in priority order:

1. **`Module.boot(container)`** — modules receive the `ServiceContainer` directly. Resolve `Application` through it:

    ```typescript
    import { Application } from 'voltis/system';

    public async boot(container: ServiceContainer): Promise<void>
    {
        const application = await container.resolve(Application);
        if (application.isProduction()) { /* ... */ }
    }
    ```

2. **Constructor injection** — userland services can declare `Application` as a dependency and resolve it via the container in the normal way.

3. **`app()` — last resort** — a synchronous, zero-argument global helper that returns the `Application` instance. Use for bootstrap code or short scripts:

    ```typescript
    import { app } from 'voltis/system';

    if (app().isTesting()) {
        // skip expensive startup
    }
    ```

`app()` does not take a token. Container resolution is async by design — `await container.resolve(Token)` and `app().container.resolve(Token)` are the only sanctioned paths. Don't collapse these into a single overload.

---

## Set semantics

```typescript
config.set('app.timezone', 'America/Chicago'); // OK
config.set('', 'x');                           // throws — empty key not allowed
config.set('app.__proto__.polluted', true);     // throws — protected key segment
```

`set()` creates missing intermediate objects as needed, so `config.set('nested.new.value', 1)` works even if `nested.new` doesn't exist yet. It never writes back to `config/*.ts` on disk.

By default, `set()` refuses to clobber an existing non-object value while walking a deeper path:

```typescript
config.set('app.port', 80);
config.set('app.port.secure', true); // throws ConfigSetError
```

That second call would have to replace the number at `app.port` with an object, which is almost always a bug. If you genuinely want to replace the existing value, opt in explicitly with a named option:

```typescript
config.set('app.port.secure', true, { overwrite: true });
```

Use `{ overwrite: true }` sparingly. It exists for intentional migrations or runtime overrides, not as the default behaviour.

---

## Banned: `process.env` and `Bun.env` in userland

The whole point of `env.schema.ts` + `env()` + `config()` is to make "what this app needs to run" visible and verified in one place. Reading `process.env` or `Bun.env` directly in userland code bypasses validation and typing.

- Declare the variable in `env.schema.ts`.
- Read it via `env()` inside a `config/*.ts` file.
- Read the resulting config at runtime via `config()` or `app().config()`.

---

## See also

- [Environment variables and `.env` files](./env.md)
- [Module config hook](./config-module.md)
- [Loading sequence](./loading-sequence.md) — when each part of the tree becomes available during boot
- [Modules overview](../core-concepts/modules.md)
- [Facades & Helpers](../core-concepts/facades-and-helpers.md) — `config()` and `env()` alongside the framework's other global helpers
