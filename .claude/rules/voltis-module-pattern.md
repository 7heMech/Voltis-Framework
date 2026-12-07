# Voltis Module Pattern Rules

When adding or expanding modules, follow these rules.

## Module organization
- Each module must have a clear purpose
- Each module should be self-contained as much as possible
- Each module may contain its own folders for enums, types, contracts, services, or subfeatures where appropriate
- Each module should include a `main.ts` only when it needs a public entry point for exports

## New feature placement
- Place new code in the most relevant existing module
- Do not create catch-all utility files. (Distinct from the `Utilities` MODULE, which is not a catch-all: it admits only module-agnostic, public value primitives like `Result` / `ByteSize` under the strict criteria in the architecture rules — most helpers stay inside their owning module.)
- Do not place code in `System` unless it is truly application-level or framework bootstrapping logic
- Do not place HTTP-specific logic outside the `Http` module
- Do not place server runtime logic outside the `Server` module

## Import rules
- Prefer importing through a module's public API when appropriate
- Avoid deep imports into internal files of another module unless there is a strong reason
- Keep dependencies flowing in a clean direction
- Lower-level modules should not depend unnecessarily on higher-level orchestration code

## File creation rules
- New files must have focused names that match their responsibility
- Avoid vague names like `Helper`, `Utils`, `Manager` unless the role is truly justified
- Prefer explicit names like `HttpKernel`, `HttpRequest`, `ServerManager`, `Application`

## Abstraction rules
- Add abstractions only when they solve a real framework need
- Do not introduce interfaces, base classes, or wrappers prematurely

## Existing examples
- `src/modules/Http` is the canonical location for HTTP-specific abstractions
- `src/modules/Server` is the canonical location for runtime server concerns
- `src/modules/System` is the canonical location for application bootstrapping and kernel orchestration

Follow these existing patterns when generating new framework code.

## Framework module DI pattern (`FrameworkModule`)

Framework-owned services that need to be injectable in userland (via constructor or method parameters, or explicit `container.resolve(...)` calls) must be registered through the **framework module pattern**, not via AST scan or userland binding methods.

### Rules

- Create a `*FrameworkModule.ts` file at the root of the framework module directory that exposes injectable services (e.g. `Database/DatabaseFrameworkModule.ts`).
- Extend `FrameworkModule` from `@voltis/modules/System/FrameworkModule` (internal import only — do not export from `main.ts`).
- Override `register(container: ServiceContainer)` and call exactly one of:
  - `container.registerFrameworkSingleton(Constructor, instance, 'TypeName')` — for pre-built singleton instances (already used for Router, ConfigRepository, etc.)
  - `container.registerFrameworkSingletonFactory(Constructor, factory, 'TypeName')` — for lazily constructed singletons
  - `container.registerFrameworkTransientFactory(Constructor, factory, 'TypeName')` — for new instance per resolve
  - `container.registerFrameworkRequestScopedFactory(Constructor, factory, 'TypeName')` — for one instance per HTTP request
- Factory callables receive a **`FactoryResolutionContext`** (import `FactoryResolutionContext` from `@voltis/modules/Container/Types/ServiceFactory` in framework modules, or from `voltis/container` in userland). Type the parameter explicitly (e.g. `context: FactoryResolutionContext`). It exposes `resolve`, the underlying `container`, and `requestScopedInstanceStore`. Do not name that parameter `container` — it is not a `ServiceContainer` (and would clash with the `register(container: ServiceContainer)` parameter name); use `context.resolve(...)` for dependencies, and `context.container` only when the full container API is required.
- **Always pass an explicit `typeName` string literal** matching the TypeScript class name as written in userland type annotations. Never rely on `constructor.name` for framework registrations — minifiers mangle it.
- Sub-folders within a module (e.g. `Database/Query/`) do not get their own framework module files. All registrations for a top-level module live in a single `*FrameworkModule.ts`.
- Add an instance of the new `*FrameworkModule` to the `frameworkModules` array in `src/modules/System/FrameworkModules.ts`. `Application` imports that array and passes it to the kernel automatically — no changes to userland call sites or `Application` itself are needed.

### Lifecycle hooks: `register` vs `boot`

`FrameworkModule` exposes two hooks. The canonical contract lives in the JSDoc on `packages/voltis-framework/src/modules/System/FrameworkModule.ts` — this section is the prescriptive companion that tells contributors which hook to use for what.

The hooks run in this order, twice each (once for every framework module, then once for every userland module):

1. `register(container)` — wire injectable services on the container. Runs **after** the validated env tree and userland `config/*.ts` files have been merged into the global config tree, and **before** userland `<Name>Module.config()` contributions are collected.
2. `boot(container)` — one-shot post-config work. Runs **after every config source has been merged**, including userland `Module.config()` contributions. The base class default is a no-op.

**Always declare `boot()` on every `FrameworkModule` subclass**, even when it has no work to do. A bare `public override boot(_container: ServiceContainer): void {}` (or async) with a short comment is the required shape. The hook should be visible and ready in every module so future post-config work has an obvious home — discovering "this module doesn't have a boot hook" should never block a contributor. The base class still defaults to a no-op so adding the override is purely a documentation / readiness convention, not a behavioural change.

#### What `register()` is for

`register()` is the primary hook. Use it to do all wiring in one place.

It MAY read:
- The validated env tree (anything in `env.schema.ts`).
- Anything declared in userland `config/*.ts` files (e.g. `hashing.*`, `validation.*`, `datetime.*`).

The typical pattern, in this order:

1. **Validate required keys eagerly.** Loop over a `REQUIRED_*_CONFIG_KEYS` constant and throw a module-specific `*ConfigMissingError` for the first missing key. Fail loud at boot — never let a missing key surface later as an opaque `undefined`-traversal failure inside a driver constructor or service method.
2. **Read the typed config namespace** via `config.getOrFail<ConfigShape>("namespace")`.
3. **Construct services** against the typed shape (drivers, managers, clients, etc.).
4. **Publish any global accessor** (`setGlobalXxx(manager)`) before container registration so that any subsequent framework module's `register()` or `boot()` can use the static facade (`Hash.*`, `Log.*`, etc.) without a container round-trip. The standard mechanism is a module-private `GlobalServiceSlot` wrapped by a `Global<X>Accessor.ts` — see [`voltis-facades-and-helpers.md`](./voltis-facades-and-helpers.md) for the anatomy. **First confirm a global accessor is the right tool at all** — see the global-accessor decision rule under *Hard rules* in [`voltis-di-system.md`](./voltis-di-system.md): a global is an escape hatch for consumers with *no DI wiring path*, not a default; if the consumer is wired (or constructed by something wired), thread the dependency through the construction path instead.
5. **Register on the container** with an explicit `typeName` string literal.

#### What `boot()` is for

`boot()` is the optional second hook, reserved for work that genuinely needs the fully-assembled config tree or is an eager side effect rather than wiring. Use it for:

- Validating config keys that are only contributed by userland `<Name>Module.config()` hooks. Rare for framework-owned namespaces in practice, but the right place when it happens.
- Eager side effects that depend on the fully-merged tree — e.g. the Hashing module's Argon2id calibration step keys off a userland-overridable flag and triggers real work, not service construction.
- Eager pre-resolutions or warm-ups that don't belong in a constructor.

If a module has no eager config-dependent setup, still declare `boot()` as an explicit no-op override (see the always-declare rule above). The override is required for readiness even though the base class already defaults to a no-op — keeping the hook visible in every module means future post-config work has an obvious place to land without a churn diff.

#### What `register()` may NOT read

`register()` runs **before** userland `<Name>Module.config()` contributions are merged. If a framework module ever needs a value contributed by a userland module's `config()` hook, that work belongs in `boot()`. In practice this rarely matters because framework-owned namespaces live in userland `config/*.ts` files rather than module `config()` hooks — but it is why `boot()` exists as a second hook.

#### Why this split

Keeping wiring colocated in `register()` (validate + construct + register together) matches the Laravel service-provider shape, keeps the global-accessor pattern viable from the earliest possible moment, and makes the lazy-factory closure pattern unnecessary for the common case. The alternative — "`register()` is pure wiring, `boot()` reads config" — was considered and rejected because it forces every config-dependent service into a lazy factory closure and worsens both the global-accessor pattern and test ergonomics. Eager construction in `register()` is the preferred shape; don't reopen this decision without a strong reason.

#### Canonical example

```typescript
export class HashingFrameworkModule extends FrameworkModule
{
    public override register(container: ServiceContainer): void
    {
        // Fail-loud validation runs first so a missing key surfaces
        // with a clear module-specific error rather than later as
        // opaque `undefined`-traversal failures.
        for (const requiredKey of REQUIRED_HASHING_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new HashingConfigMissingError(requiredKey);
            }
        }

        const hashingConfig = config.getOrFail<HashingConfigShape>("hashing");
        const manager = new HashManager(hashingConfig, /* drivers… */);

        setGlobalHashManager(manager);                            // global accessor live immediately
        container.registerFrameworkSingleton(HashManager, manager, "HashManager");
    }

    public override async boot(_container: ServiceContainer): Promise<void>
    {
        // Calibration depends on a userland-overridable flag; runs
        // here, not in register(), because it's an eager side effect
        // rather than service wiring.
        if (config.getOrFail<HashingConfigShape>("hashing").argon2id.calibrate?.enabled === true)
        {
            await getGlobalHashManager().calibrate(/* … */);
        }
    }
}
```

For a module with no eager post-config work, declare a no-op `boot()` anyway:

```typescript
public override boot(_container: ServiceContainer): void
{
    // No post-config work required.
}
```

`DateTimeFrameworkModule` is the canonical example of using `boot()` purely for post-merge config-key validation; `HashingFrameworkModule` is the canonical example of triggering eager side effects from `boot()`. Either shape is fine — but the override itself is always present.

### What not to do

- Do not scan framework source files with the AST compiler to generate a framework dependency map.
- Do not use `container.bind`, `container.singleton`, `container.bindFactory*` for framework-owned services — those methods are for userland bindings only and will throw if the type name collides with a framework-reserved name.
- Do not export `FrameworkFactoryRegistry` or `FrameworkModule` from any `main.ts` barrel — they are internal framework types.
- Do not use the lazy-factory pattern (`registerFrameworkSingletonFactory`) just to avoid reading config in `register()` — the new lifecycle makes eager construction the preferred pattern.

### Second live exemplar — the Database module

`Database/DatabaseFrameworkModule.ts` (registered in `System/FrameworkModules.ts`) is the shipped second exemplar beside Hashing, and it demonstrates the two registration shapes Hashing does not: a **lazy singleton factory** and a **request-scoped factory**. The real file is canonical; the load-bearing shapes:

```typescript
// Database/DatabaseFrameworkModule.ts — abridged; the real file is canonical.
setGlobalDatabaseManager(manager);   // slot first — DB.* / db() usable by later modules

container.registerFrameworkSingleton(
    DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
    manager,
    "DatabaseManager"
);

// LAZY: register() succeeds under `default: null` — resolving the
// default connection is what throws DatabaseNotConfiguredError.
container.registerFrameworkSingletonFactory(
    DatabaseConnection as unknown as ServiceConstructor<DatabaseConnection>,
    () => manager.connection(),
    "DatabaseConnection"
);

container.registerFrameworkRequestScopedFactory(
    DatabaseRequestState,
    () => new DatabaseRequestState(),
    "DatabaseRequestState"
);
```

The `as unknown as ServiceConstructor<…>` casts bridge strict constructor-signature variance — the container only uses the classes as lookup tokens and never calls `new` on them itself (the HashManager registration uses the same shape). Deep Database-module conventions live in the module-scoped rules at `packages/voltis-framework/src/modules/Database/CLAUDE.md`, auto-loaded when working inside that module.

### Framework jobs — a framework module's own background work

A framework module can ship a job of its own, which an app gets with no wiring: `Queue/FrameworkJobs/PruneFinishedJobsJob.ts`, registered in `QueueFrameworkModule`'s `register()`, and `Session/FrameworkJobs/PruneExpiredSessionsJob.ts`, registered in `SessionFrameworkModule`'s `boot()` since Session comes before Queue, are the shipped examples. The rules:

- **The class** extends the `Job` base, declares a `displayName`, and takes its dependencies through its constructor. Its `handle()` takes no parameters: method injection reads scanned metadata, and a framework class has none.
- **Registration is two explicit calls** in the module's `boot()`, or for the Queue module itself in its `register()`: `container.registerFrameworkTransientFactory(TheJob, factory, "TheJob")`, then `frameworkJobs.register(container, TheJob, "TheJob")` on the `FrameworkJobRegistry`. Both names are string literals. Every module but Queue comes before it in `FrameworkModules`, and reaches the registry through the container, which only an asynchronous hook can await. The registry refuses a job with no transient factory, a name or a class used twice, a class that is not a job, and a job whose `exceptionHandler` has no framework factory of its own: a handler is a framework class too, which a built app can build only from its factory.
- **It is queued and scheduled through `FrameworkJobQueue`** (`Queue/FrameworkJobs/`), never `QueueManager.push()`. The Queue module takes it from the manager once per boot in its `register()` (`connectFrameworkJobs()`, refused a second time) and registers it on the container with the typeName `"FrameworkJobQueue"`, so a framework module resolves it in its `boot()`. Nothing an application reaches the queue through has it: not the `Queue` facade, the `queue()` helper, the bases' `queue()` or an injected `QueueManager`.
- **`push(TheJob, payload?, options?)` queues it** on the reserved `voltis` queue, which every worker serves, and refuses a `queue` option. Its row carries `kind: "framework"` and the key `voltis#TheJob`.
- **`pushToApplicationQueue(TheJob, payload?, options?)` queues it on a queue of the application's**, chosen as an app's job's is (the call, the class, `queue.defaultQueue`), with `voltis` refused as a name. It is for work the application asked for, which belongs where its workers expect it: the Mail module's two delivery jobs carry a queued mail this way, and the Auth module's `SendAuthMailJob` an auth email. The row is still of the `framework` kind and found by its registered key.
- **`schedule(declaredBy)` schedules it**, with the builder a module's `schedule()` hook gets, before the kernel closes schedule registration. Name the time zone on the entry rather than depend on the app's.
- **Its settings live in `config/queue.ts`** (or the owning module's config file), never in a userland kernel file or hook: the framework declares its jobs in its own code.
- **It follows the normal flow in every other way**: the exception chain, the app's `JobKernel` handlers included, `failed()`, `onLeaseLost`, and the history tables and commands, where it is marked as the framework's.

## Public API Export Discipline

When updating a module `main.ts` public export file, only export symbols that are clearly intended for userland and are part of the deliberate public API (userland).

Do not export internal framework types, helper utilities, registrars, compiler internals, matcher internals, result objects, or type-level plumbing unless there is a strong and explicit user-facing need.

Before adding an export, check:
1. Is this something a framework user is expected to import directly?
2. Is this a stable public concept, not just an internal implementation detail?
3. Are framework internals already able to import it directly from its own file instead of through `main.ts`?

If the answer is no, do not export it from the module public API.

Prefer a minimal, intentional public surface.
Framework internals should not shape the public API by accident.
We want to be specific about which public facing API we expose to userland.
