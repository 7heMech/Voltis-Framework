# Framework Modules — Architecture

A **framework module** is how a framework-owned subsystem (Hashing, Encryption,
DateTime, Database, Queue, Mail and the rest) registers its services so they
are injectable in userland. It is the framework-side counterpart to a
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
import type { FactoryResolutionContext } from "#voltis/modules/Container/Types/ServiceFactory";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import { config } from "#voltis/modules/Config/Helpers/config";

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

## A framework module's own jobs

> This is framework-level wiring. An app never registers a framework job, and needs nothing from this section to run one: what an app sees of them, the prune jobs on the reserved `voltis` queue, and a queued mail's delivery job and a queued auth email's job on the app's own queue, each marked as the framework's in the queue's tables and commands, is on [Inspecting the queue](../queue/inspecting-the-queue.md#how-queued-work-shows). Read on to see how the framework wires one in.

A framework module can ship background work of its own, which an app runs with no wiring of its own. The framework ships these: the Queue module's `PruneFinishedJobsJob`, which removes rows from the finished jobs table once they pass their retention; the Session module's `PruneExpiredSessionsJob`, which deletes expired sessions; the Mail module's `DeliverQueuedMailOnceJob` and `DeliverQueuedMailJob`, which send a mail queued with `queue()`, and `PruneMailHistoryJob`, which removes rows from the mail history once they pass its retention; and the Auth module's `SendAuthMailJob`, which sends a queued auth email, and `PruneAuthTokensJob`, which deletes the reset links, magic links and verification codes that have expired, and the changes of email address that waited too long to be confirmed.

- **The class** extends the `Job` base (`#voltis/modules/Application/Job`), declares a `displayName`, and takes its dependencies through its constructor. Its `handle()` takes no parameters: the container injects a method's parameters from scanned metadata, and the framework's classes are not scanned.
- **Registration is two calls**, each naming the class with a string literal: a transient framework factory on the container, then the class on the `FrameworkJobRegistry`, which finds a framework job again by that name. The registry refuses a class with no transient framework factory, a name or a class registered twice, and a class that is not a job. The Queue module's own registration:

  ```ts
  container.registerFrameworkTransientFactory(
      PruneFinishedJobsJob as unknown as ServiceConstructor<PruneFinishedJobsJob>,
      () => new PruneFinishedJobsJob(manager, settings),
      "PruneFinishedJobsJob"
  );

  frameworkJobs.register(container, PruneFinishedJobsJob, "PruneFinishedJobsJob");
  ```

  Another module resolves the registry from the container (typeName `"FrameworkJobRegistry"`), which the Queue module registers in its `register()`. Every other module comes before Queue in `FrameworkModules.ts`, and resolving from the container must be awaited, so it registers its jobs in `boot()`, as the Session and Mail modules do.

  A job that names an `exceptionHandler` needs a framework factory for the handler too, registered first. The handler is a framework class, which a built app can build only from its factory, so the registry refuses a job whose handler has none.
- **It is queued and scheduled through `FrameworkJobQueue`** (typeName `"FrameworkJobQueue"`), never through `QueueManager.push()`. Nothing an application reaches the queue through can queue a framework job: not the `Queue` facade, the `queue()` helper, the bases' `queue()` or an injected `QueueManager`. `push(Job, payload?, options?)` queues it on the reserved `voltis` queue, which every worker serves, under the key `voltis#<Name>`, and refuses a `queue` option. `pushToApplicationQueue(Job, payload?, options?)` queues it on a queue of the application's instead, chosen as an app's job's is (the call, the class, then `defaultQueue`): it is for work the application asked for, such as a queued mail, so the workers the app runs for its own queues run it. `schedule(declaredBy)` hands back the builder a module's `schedule()` hook gets, for entries declared before the kernel closes schedule registration, in `register()` or `boot()`. Name the time zone on such an entry rather than depend on the app's.
- **Its settings live in `config/queue.ts`**, or in the owning module's config file: the framework declares its jobs in its own code, never in an app's kernel files or hooks.
- **Otherwise it is a job like any other.** It goes through the job channel's exception chain, the app's `JobKernel` mappings included, with `failed()` and `onLeaseLost`, and it appears in the queue's tables and commands marked as the framework's ([Inspecting the queue](../queue/inspecting-the-queue.md)).

## A framework module's own events

> This is framework-level wiring. An app listens to a framework event like any other, and needs nothing from this section to do so: see [Dispatching — Framework events](../events/dispatching.md#framework-events).

A framework module can announce what it does with events of its own, such as the session's `SessionUserAttachedEvent` and the mail module's `MailSentEvent`. Each extends `FrameworkEvent` from the Events module, and application code can listen to one but never dispatch one.

- **The dispatcher comes from a seam that closes.** A framework module takes a `FrameworkEventDispatcher` from the event dispatcher's `connectFrameworkEvents()` in its `register()`. The system kernel closes the seam once the last framework module has registered, before any userland module loads, so a later call is refused and application code can never obtain one. It is not registered on the container.
- **A module that needs it registers after Events** in `FrameworkModules.ts`, since the seam belongs to the Events module's dispatcher. A kernel built without the Events module hands the module `FrameworkEventDispatcher.withoutDispatcher()`, which delivers to nobody.
- **Its `dispatch()` never throws.** A framework event reports work that already stands, so a listener's failure, and a dispatch the dispatcher refuses, are logged on the `Events` channel, never thrown to the code that did the work.
- **A framework event is never queued.** A queued listener registered for one fails the boot, since a worker finds a queued event's class only among the application's scanned classes.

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
- [Jobs and Queues](../queue/index.md) — the queue a framework job runs on, its workers, and the `voltis` queue every worker serves.
- [Mail](../mail/index.md) — the module whose delivery jobs go on the app's own queues and whose events this page's sections describe.
