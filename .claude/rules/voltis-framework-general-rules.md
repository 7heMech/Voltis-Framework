# Module architecture and importing
1. When working internally on the framework core within modules, always import using the @voltis alias which can be found inside the framework tsconfig file under paths.

So for example, we import the kernel like this:
import { Kernel } from "@voltis/modules/System/Kernel";

And we should not do internal framework imports like:
import { HttpKernel } from "../Http/HttpKernel";

# TypeScript generic naming

Generic parameter names must be descriptive. Single-letter names and T-prefixed names are both prohibited.

**Prohibited:**
- Single letters: `T`, `K`, `V`, `E`, `R`
- T-prefixed names: `TId`, `TValue`, `TEntity`, `TModel`, `TKey`

These are opaque abbreviations that require the reader to infer meaning from context.

**Naming approach — in order of preference:**

1. **A precise descriptive name** when it clearly communicates the role on its own:
   - `RouteHandler`, `MiddlewareClass`, `EventPayload`
2. **A role word + `Type` suffix** when the suffix is needed for clarity:
   - `IdType`, `ValueType`, `EntityType`, `ResponseType`
3. **`Type` alone** only when the generic is truly general-purpose with no more specific meaning

```ts
// Good — precise name, no suffix needed
function dispatch<RouteHandler>(handler: RouteHandler): void {}

// Good — Type suffix adds clarity
export abstract class Entity<IdType> {}
export abstract class Repository<EntityType, ModelType> {}
public async json<ResponseType = unknown>(): Promise<ResponseType> {}

// Bad — single letter or T-prefix
export abstract class Entity<TId> {}
public async json<T = unknown>(): Promise<T> {}
```

The goal is always readability. Use whatever name makes the generic parameter's role immediately obvious to the reader. The `Type` suffix is a useful default — not a hard requirement.

The only exception is standard utility types where single-letter generics are a TypeScript ecosystem convention (e.g. `Record<K, V>` in type definitions). These are rare and must be justified.

# Naming conventions

Avoid using underscore prefixes for variables or class properties (e.g. `_value`, `_request`).

Instead:
- Use `private` or `protected` access modifiers for class fields
- Use clear, descriptive names without prefixes

Preferred:
```ts
private originalRequest: Request;
```

### One nuance (worth knowing)

Underscores are still sometimes used for (this is okay):
- unused params:
```ts
(_, index) => {}
```

Avoid underscore prefixes for variables and class properties.
Use TypeScript access modifiers (`private`, `protected`) instead.
Allow `_` only for intentionally unused parameters.

# Module exports

Use named exports only.

- Do not use `export default`
- Always export using named exports

Preferred:
```ts
export class Context {}
export function createServer() {}
```

# Avoid using TypeScript `enum`

Prefer `as const` objects with derived union types instead.
- Use PascalCase for the object (HttpMethod)
- Reuse the same name for the type (HttpMethod)
- Keep values as string literals unless there is a strong reason otherwise

Example:
```ts
export const HttpMethod = {
  GET: "GET",
  POST: "POST",
} as const;

export type HttpMethod = typeof HttpMethod[keyof typeof HttpMethod];
```

## Why

- Enums generate runtime JavaScript code, increasing bundle size
- Enums are not tree-shake friendly
- Enums are less flexible than plain objects
- `as const` patterns align better with modern TypeScript and JavaScript
- Objects + union types provide the same type safety with simpler semantics

## When enums are allowed (rare)

Only use enum if:

- reverse mapping is explicitly required, or
- working with legacy TypeScript code that already uses enums

Otherwise, prefer as const.

# Add TODO comments for unfinished features/code

When generating code or features which have been planned for later, make sure to add a simple TODO
comment. Sometimes you might add code as a starting point or lay out methods ready for future development but,
so that we don't miss anything, make sure to include a simple TODO comment and make sure to remove these
when features are fully implemented/finished.

# Config module — use it when building new features

The Config module is fully operational. Any new framework module or userland feature that needs runtime values, tuning options, or environment-specific settings should use it. The key rules are:

- **Never use `process.env` or `Bun.env` directly** — not in framework code and not in userland. Use `env()` inside `config/*.ts` files and `config()` everywhere else.
- **New modules that expose user-facing settings** should have a corresponding `config/<module>.ts` file in userland (e.g. `config/server.ts`, `config/logging.ts`) and read their values via `config('server.*')` at boot time.
- **A missing required config file must fail the boot loudly — never silently default.** Every `config/*.ts` file is part of the app contract, so a framework module that reads a config namespace validates that its file/keys are present and throws a module-specific `*ConfigMissingError` when they are absent (mirror `HttpFrameworkModule` / `HashingFrameworkModule` and their `REQUIRED_*_CONFIG_KEYS` constant — `register()` for register-time wiring, `boot()` for post-config validation — and keep the fail-loud table in `docs/deployment/config-and-env-in-production.md` in sync, plus add the now-required file to every full-`Application.boot()` test fixture). A hardcoded constant standing in for a missing required file (e.g. a `DEFAULT_PORT = 80` fallback that silently ignores `APP_PORT` / `APP_HOSTNAME`) is the anti-pattern this prevents. Last-resort hardcoded defaults are acceptable only for genuinely optional values *within a present file* (e.g. `app.name`), never as a substitute for a required file's presence.
- **New `env.schema.ts` entries** should be added alongside any new env var that a module introduces — `optional: true` for vars that are only needed when the module is actively configured, required or with a sensible `default` for vars every app will use.
- **Module-level config defaults** belong in the module's `config()` hook, not hardcoded inside the module class. Register them under a unique namespace matching the module name.
- **Do not read `config()` inside a `Module.config()` hook at the top level** — that hook provides static defaults; it does not call `config()` for its own values. Reading `config('env.*')` inside the hook IS fine since the validated env is already in the tree by then.
