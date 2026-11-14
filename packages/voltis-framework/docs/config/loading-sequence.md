# Loading sequence

The Voltis config tree is assembled in stages during application boot. Knowing the order is useful when:

- Debugging "why is `config('foo.bar')` undefined at this point?"
- Writing a module `config()` hook that depends on another namespace
- Adding a framework module that needs to read user-provided config eagerly

This page traces every stage in the order it runs, names the file and method responsible, and ends with a quick-reference table of what each hook can read.

## Overview

| Phase | Owner | What runs |
|---|---|---|
| 1 | `ConfigBootstrapper.bootstrap()` | env schema → validate `.env` → publish env → load `config/*.ts` files → publish repository |
| 2 | `Application.boot()` | each registered kernel definition's `boot()` lifecycle hook |
| 3 | `SystemKernel.boot()` | every `FrameworkModule.register()` |
| 4 | `SystemKernel.boot()` | every userland `Module.config()` hook (contributions merged into the tree) |
| 5 | `SystemKernel.boot()` | every `FrameworkModule.boot()` — the "post-config" pass |
| 6 | `SystemKernel.boot()` | every userland `Module.register()`, then `Module.events()`, then `Module.schedule()`, then `Module.boot()` |

The tree is fully assembled at the end of Phase 4. Phases 5 and 6 read from a complete tree.

## Phase 1 — `ConfigBootstrapper`

Runs inside `Application.boot()`, before any other framework work. Implemented in [`ConfigBootstrapper.bootstrap()`](../../src/modules/Config/ConfigBootstrapper.ts):

1. **Load `env.schema.ts`** from the project root via `EnvSchemaLoader.load(basePath)`. If no schema file exists, the validated env starts as an empty frozen object.
2. **Validate `.env` against the schema** via `EnvSchemaValidator.validate(...)` — coerces types, applies defaults, rejects required values that are missing or empty. Validation errors throw and halt boot.
3. **Publish the validated env** via `setGlobalValidatedEnv(...)` so the `env()` helper can read from it.
4. **Create `ConfigRepository`** and register the validated env under the reserved `env` namespace via `registerInternal(...)`. The repository instance now holds the `env` namespace, **but the global `config()` helper still throws** — `getGlobalConfigRepository()` raises `ConfigNotBootstrappedError` — `"config() was called before the Config module finished bootstrapping..."` — until step 6 publishes the repository. Keep using `env()` inside `config/*.ts` files; `config()` is not yet usable.
5. **Load userland `config/*.ts` files**, alphabetically by filename:
   - Each file's basename becomes its namespace (`config/app.ts` → `app.*`, `config/database.ts` → `database.*`).
   - Each file must export exactly **one** named value (not `default`); that value is registered under the namespace. Files with zero or multiple non-default exports throw at boot.
   - This is the only phase where `env()` is callable. The bootstrapper wraps the loop in `startConfigFileLoadingPhase()` / `endConfigFileLoadingPhase()`; outside that window, `env()` throws `EnvAccessError`. That is what enforces "`env()` lives in `env.schema.ts` and `config/*.ts`, nowhere else".
6. **Publish the repository** via `setGlobalConfigRepository(...)`. The `config()` helper is now usable from anywhere in the framework.

By the end of Phase 1, the tree contains the `env` namespace plus one namespace per `config/*.ts` file.

## Phase 2 — Kernel definitions' `boot()` hook

After the bootstrapper returns, `Application.boot()` iterates the registered kernel definitions and awaits each one's `boot()` method. The default is a no-op; userland rarely overrides it. The full Phase 1 tree is available here. See [Kernels — the `boot()` lifecycle hook](../system/kernels.md#the-boot-lifecycle-hook).

## Phase 3 — Framework modules' `register()`

`SystemKernel.boot()` calls `register(container)` on every `FrameworkModule` in `frameworkModules` order. The Phase 1 tree is available, so framework modules typically:

- Validate that their required config keys exist (loop over a `REQUIRED_*_CONFIG_KEYS` constant and throw a module-specific `*ConfigMissingError` for any missing key).
- Read the typed config namespace via `config.getOrFail<Shape>("namespace")`.
- Construct services against the typed shape and register them on the container.

Framework modules **cannot** see namespaces contributed by userland module `config()` hooks at this point — those run in Phase 4.

## Phase 4 — Userland modules' `config()` hooks

`ModuleRegistrar.collectConfigContributions(configRepository)` iterates every discovered userland module and calls its `config()` method. Each returned record of `{ namespace: value }` entries is merged into the tree.

After this phase, the config tree is **complete** — no further namespaces are added.

Two rules apply inside `config()` hooks:

- **`env()` throws here.** The config-file loading phase has long since ended. The hook is a static default-provider, not a runtime config consumer.
- **`config()` is best treated as off-limits, with one carve-out.** Reading `config('env.*')` is the supported pattern — the validated env is fully in the tree by this phase. Anything else is either unsafe or convention-discouraged: another userland module's contributed namespace may or may not be in the tree yet (module iteration order is not part of the public contract), and reading namespaces declared in `config/*.ts` files is technically possible but discouraged because `config()` hooks describe **defaults**, not runtime reads. Provide static values, or read env. If you need values from elsewhere, do it in `register()` or `boot()`.

## Phase 5 — Framework modules' `boot()`

`SystemKernel.boot()` calls `boot(container)` on every `FrameworkModule` (default: no-op). This is the post-config pass — the full tree is available, including every userland module's contributions. It is the right place for **eager work that depends on user-provided config**:

- `DateTimeFrameworkModule.boot()` — validates user-contributed datetime config keys.
- `HashingFrameworkModule.boot()` — runs the optional Argon2id calibration step when the userland flag is set.

If your framework module has no post-config work, declare `boot()` as an explicit no-op anyway. The override is a documentation convention so future contributors have an obvious place to land config-dependent work without a churn diff.

## Phase 6 — Userland modules' `register()` and `boot()`

`SystemKernel.boot()` then runs userland module hooks in this order:

1. `Module.register(container)` — DI bindings. Reads from the full tree.
2. `Module.events(events)` — listeners, subscribers and publications ([Events — Registering](../events/registering.md)).
3. `Module.schedule(schedule)` — the jobs the module runs on a timetable ([Scheduling](../queue/scheduling.md)).
4. Dependency graph validation.
5. `Module.middleware(...)` — middleware group and alias registration.
6. `Module.boot(container)` — eager post-registration work. Reads from the full tree.

Every step sees a complete, immutable config tree.

## What each hook can and cannot read

| Hook | `env()` available | `config('env.*')` | `config('user-namespace.*')` | `config('module-namespace.*')` |
|---|---|---|---|---|
| Inside `env.schema.ts` | n/a (schema declaration only) | n/a | n/a | n/a |
| Inside `config/*.ts` files (Phase 1) | ✓ | ✗ (global helper throws `ConfigNotBootstrappedError` — repository not published yet; use `env()` instead) | ✗ (same — throws `ConfigNotBootstrappedError`) | n/a |
| Kernel definition `boot()` (Phase 2) | ✗ | ✓ | ✓ | ✗ (not yet contributed) |
| `FrameworkModule.register()` (Phase 3) | ✗ | ✓ | ✓ | ✗ (not yet contributed) |
| Userland `Module.config()` (Phase 4) | ✗ | ✓ | ⚠ technically yes, discouraged | ✗ unsafe — order-dependent |
| `FrameworkModule.boot()` (Phase 5) | ✗ | ✓ | ✓ | ✓ |
| Userland `Module.register()` / `events()` / `schedule()` / `boot()` (Phase 6) | ✗ | ✓ | ✓ | ✓ |
| Any code after boot completes | ✗ | ✓ | ✓ | ✓ |

"User-namespace" = a namespace declared by a `config/*.ts` file. "Module-namespace" = a namespace contributed by a userland module's `config()` hook.

## Common pitfalls

- **Calling `env()` outside `env.schema.ts` or `config/*.ts`** — throws `EnvAccessError` immediately. Move the read into a `config/*.ts` file and consume the resulting `config('namespace.*')` value at runtime.
- **Reading `config()` at module scope** — a top-level `const port = config('app.port')` runs when its file is first imported, which can be before the Config module has published the repository, and then throws `ConfigNotBootstrappedError`. Read inside a function, a constructor or a hook instead. `schema:validate` imports schema files with no booted application at all, and reports a file that does this as needing one ([Validating schemas — bootless imports](../database/schema/validating-schemas.md#bootless-imports)).
- **Reading another module's namespace in your `Module.config()` hook** — even if the value happens to be there in your tests, it is not guaranteed. Move that logic to `register()` or `boot()`.
- **Adding eager config-dependent side effects in `FrameworkModule.register()`** that should see userland module contributions — they cannot. Move them to `FrameworkModule.boot()` (Phase 5).

---

## Related

- [Configuration overview](./index.md) — the user-facing API for declaring and reading config.
- [Environment variables](./env.md) — `env.schema.ts` declarations, field types, validation rules.
- [Module config hook](./config-module.md) — the `Module.config()` contribution shape and namespacing rules.
- [Kernels — the `boot()` lifecycle hook](../system/kernels.md#the-boot-lifecycle-hook) — where Phase 2 fits in the kernel lifecycle.
- [Application boot](../system/application-boot.md) — the full boot timeline these six config phases sit inside.
- [Framework modules](../architecture/framework-modules.md) — the `register()` / `boot()` hooks that run in Phases 3 and 5.
- [Scheduling](../queue/scheduling.md) — the `schedule()` hook that runs in Phase 6, between `events()` and `boot()`.
