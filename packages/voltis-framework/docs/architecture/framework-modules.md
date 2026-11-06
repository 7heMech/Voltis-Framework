# Framework Modules — Architecture

A **framework module** is how a framework-owned subsystem (Hashing, Encryption,
DateTime, Database, and future modules like Mail) registers its services so
they are injectable in userland. It is the framework-side counterpart to a
userland [`Module`](../core-concepts/modules.md), and it is internal: contributors
extend it when building framework features, but it is never exported to userland.

> This is a contributor-facing page. If you are building an application, you want
> [Modules](../core-concepts/modules.md) — the userland `Module` with the same
> `register()` / `boot()` / `shutdown()` hooks.

## The contract

A `FrameworkModule` exposes three lifecycle hooks:

```ts
public abstract register(container: ServiceContainer): void;
public boot(container: ServiceContainer): void | Promise<void>;                                    // default: no-op
public shutdown(container: ServiceContainer, shutdownBudget?: ShutdownBudget): void | Promise<void>; // default: no-op
```

They run as **two full passes, never interleaved**: every framework module's
`register()` runs, then every framework module's `boot()`. Position in the
[`FrameworkModules`](#registering-the-module) array only affects ordering within
a pass, never `register`-vs-`boot`.

### `register()` — wire services

`register()` is the primary hook and does all wiring. By the time it runs, the
validated env tree and all userland `config/*.ts` files are merged, so it **may
read `config(...)`** for any of those values. It may **not** read userland
`Module.config()` contributions — those are collected *between* the register and
boot passes (see [Application boot](../system/application-boot.md) for the exact
ordering, and [Loading sequence](../config/loading-sequence.md) for the config view).

The canonical shape: validate required keys (fail loud), read the typed config
namespace, construct services, publish any global accessor (a module-private
`GlobalServiceSlot` behind a `Global<X>Accessor.ts` wrapper — or its
request-scoped sibling `RequestScopedServiceSlot`, bound a token/container
recipe rather than an instance — see
[Dependency injection](./dependency-injection.md#the-global-accessor-escape-hatch-globalserviceslot)),
then register on the container.

### `boot()` — eager post-config work

`boot()` runs after **every** config source is merged, including userland
`Module.config()`. Use it only for work that genuinely needs the fully-assembled
tree or is an eager side effect (the Hashing module's Argon2id calibration is the
canonical case), not for wiring. **Always declare `boot()` on every subclass**,
even as an explicit no-op — the hook should be visibly ready for future
post-config work. The base class defaults it to a no-op, so this is a readiness
convention, not a behavioural requirement.

### `shutdown()` — reverse-order teardown

`shutdown()` runs during [graceful shutdown](../system/shutdown.md), in reverse
registration order and **after** every userland module's hook — app modules can
still use framework services during their own teardown. By the time it runs, the
HTTP listener has stopped and in-flight requests have drained — though a
handler that ignored its abort signal may still be running (the drain logs
how many it abandoned). Use it to release
the resources the module owns (the Database module's connection-pool drain is
the first real occupant — see [the shutdown
drain](../database/pooling.md#the-shutdown-drain)); hooks are continue-on-error, and the
logger is still fully usable — the shutdown coordinator closes it *after* all
hooks, which is also why the Logging module's own hook must never close it. The
same declare-even-as-a-no-op readiness convention as `boot()` applies.

The optional `shutdownBudget` is the run's **live remaining allowance** of the
overall shutdown ceiling (`app.shutdown.timeoutMs`): a hook that *waits* on
anything — a drain grace, a worker join — sizes its wait against
`shutdownBudget.remainingMs()` so it can never be the step the watchdog names
(the Database drain clamps its in-use grace this way); a hook that only
releases resources ignores it. It is optional because direct callers (tests)
may shut a module down with no shutdown run in flight.

## The registration verbs

Register services with exactly one of these, **always passing an explicit
`typeName` string literal** matching the TypeScript class name as written in
userland type annotations:

| Method | Lifetime |
|---|---|
| `registerFrameworkSingleton(Constructor, instance, "TypeName")` | one pre-built instance |
| `registerFrameworkSingletonFactory(Constructor, factory, "TypeName")` | one lazily-constructed instance |
| `registerFrameworkTransientFactory(Constructor, factory, "TypeName")` | a new instance per resolve |
| `registerFrameworkRequestScopedFactory(Constructor, factory, "TypeName")` | one instance per HTTP request |

The explicit `typeName` is non-negotiable: minifiers mangle `constructor.name`,
so the framework never relies on it for registration. See
[Production builds](../deployment/production-builds.md) for the full
minification-safety rationale.

Factory callables receive a **`FactoryResolutionContext`** (not a
`ServiceContainer`) exposing `resolve`, the underlying `container`, and
`requestScopedInstanceStore`. Type the parameter explicitly and resolve
dependencies through `context.resolve(...)`.

## Registering the module

Add an instance to the `frameworkModules` array in
`src/modules/System/FrameworkModules.ts`. `Application` imports that array and
passes it to the kernel automatically — no other call site changes.

Position in the array matters where one module uses another. The Events module
sits before the Database module: Database's `register()` reads the dispatcher
through the `Events` facade to connect the unit of work, and at shutdown, which
runs the array in reverse, the dispatcher closes after Database's hook. The
Queue module sits after Database, so the queue closes first, while a job still
running can still query.

```ts
import type { FactoryResolutionContext } from "@voltis/modules/Container/Types/ServiceFactory";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { config } from "@voltis/modules/Config/Helpers/config";

class WidgetRegistry
{
    public constructor(public readonly maxWidgets: number) {}
}

class WidgetBuilder
{
    public constructor(public readonly registry: WidgetRegistry) {}
}

export class WidgetFrameworkModule extends FrameworkModule
{
    public override register(container: ServiceContainer): void
    {
        // Eager construction against typed config is the preferred shape.
        const registry = new WidgetRegistry(config.getOrFail<number>("widgets.max"));

        container.registerFrameworkSingleton(WidgetRegistry, registry, "WidgetRegistry");

        container.registerFrameworkTransientFactory(
            WidgetBuilder,
            async (context: FactoryResolutionContext) =>
                new WidgetBuilder(await context.resolve(WidgetRegistry)),
            "WidgetBuilder"
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        // No post-config work required.
    }
}
```

## How it differs from a userland `Module`

| | `FrameworkModule` (this page) | userland `Module` |
|---|---|---|
| Who writes it | framework contributors | app developers |
| Registers | framework-owned services | app interface → concrete bindings |
| API | `registerFramework*` with `typeName` | `container.bind*` |
| Discovery | listed in `FrameworkModules.ts` | auto-discovered from `modules/` |
| Exported to userland | no (internal) | n/a |

The two never collide: the `registerFramework*` methods reject a `typeName` that
clashes with a userland binding, and userland `bind*` methods are for userland
only.

---

## Related

- [Dependency injection](./dependency-injection.md) — the four resolution paths a framework registration feeds, and why registries are identity-keyed.
- [Modules](../core-concepts/modules.md) — the userland counterpart with the same `register()` / `boot()` / `shutdown()` hook names.
- [Application boot](../system/application-boot.md) — where framework `register()` and `boot()` run in the overall boot timeline.
- [Graceful shutdown](../system/shutdown.md) — the sequence framework `shutdown()` hooks run inside, as the `framework-module-hooks` step.
- [Loading sequence](../config/loading-sequence.md) — the config-tree view, including what `register()` may and may not read.
- [Production builds](../deployment/production-builds.md) — why every framework registration needs an explicit `typeName` string literal.
