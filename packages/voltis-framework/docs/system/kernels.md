# Kernels

Voltis distinguishes between two kinds of "kernels":

- **Runtime kernels** live inside the framework and own each channel's runtime — booting modules, dispatching HTTP requests, running console commands, and so on. You don't subclass them; you don't import them from userland for everyday work.
- **Kernel definitions** live in your app's `bootstrap/` directory. They are declarative configuration that the runtime kernels read at boot — global middleware lists, exception handler mappings, and any future per-channel concerns.

Userland writes one class per channel — `HttpKernel`, `JobKernel`, `ConsoleKernel` — each extending the matching framework abstract. The framework reads what you've declared and wires it into the application.

## Bootstrap layout

A freshly scaffolded Voltis app has this shape under `bootstrap/`:

```
bootstrap/
  App.ts            ← creates the App and registers the kernels
  HttpKernel.ts     ← HTTP channel definition
  JobKernel.ts      ← Job channel definition
  ConsoleKernel.ts  ← Console channel definition
```

Each kernel definition file holds one class with the same name as the file. The class extends a channel-specific framework abstract that owns the wiring — userland only declares fields.

## `HttpKernel`

The HTTP kernel definition declares three things:

- `globalBeforeMiddleware` — middleware that runs before every request handler.
- `globalAfterMiddleware` — middleware that runs after every request handler.
- `exceptionHandlers` — mappings of exception classes to handlers (see [Exception handling](../core-concepts/exception-handling.md)).

> **Definition vs runtime.** The class you write here is `HttpKernel extends HttpKernelDefinition` — a declarative configuration container. The framework also has an internal class called `HttpKernel` (the real HTTP runtime kernel that dispatches requests through middleware, controllers, and exception handlers). The two live in separate namespaces and never collide at the import site: userland imports `HttpKernelDefinition`; the runtime `HttpKernel` is framework plumbing you don't touch. Worth knowing the split exists so the source tree makes sense if you go reading it.

```typescript
// bootstrap/HttpKernel.ts

import type { ExceptionHandlerMapping, MiddlewareReference } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';
import { ValidationException } from 'voltis/validation';
import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        RequestLoggingMiddleware,
    ];

    protected override readonly globalAfterMiddleware: readonly MiddlewareReference[] = [
        // ResponseTimeMiddleware, etc.
    ];

    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        {
            exceptions: [ValidationException],
            handler: ValidationExceptionHandler,
        },
    ];
}
```

Two things to notice:

1. Each field uses the `protected override readonly` modifier. The base class declares the fields with empty defaults — your subclass overrides only the ones you need to populate.
2. You never write a `register()` method. The framework abstract owns it: it iterates each declared field and calls the matching fluent method on `Application`. When the framework adds a new HTTP-channel concern in a future version, the abstract picks it up — every existing app gets the new behaviour for free.

### Opting routes out of global middleware

Middleware declared on `globalBeforeMiddleware` and `globalAfterMiddleware` runs for every request by default. Individual routes can opt out via `.withoutMiddleware()`:

```typescript
router.get('/health', (context) => context.response.empty())
    .withoutMiddleware(RequestLoggingMiddleware);
```

The route still runs through every other global middleware — only the named ones are skipped. Useful for health checks, internal probes, and any endpoint where a cross-cutting concern would add cost without value. See [Excluding global middleware for a single route](../core-concepts/middleware.md#excluding-global-middleware-for-a-single-route) for the full rules, including how exclusions interact with `MiddlewareGroup` expansion and resolved-identity matching.

## Exception handler resolution

When an exception escapes a request handler, the runtime walks three layers in order. The first layer whose `render()` returns an `HttpResponse` produces the response; layers above that point still get a chance to `report()`, but the exception is logged exactly once. Mappings declared on `HttpKernel.exceptionHandlers` feed the middle layer.

1. **Per-controller handlers** — declared via `protected static override exceptionHandler = MyControllerExceptionHandler;` on a controller class. They run first and only see exceptions thrown inside that controller's actions. Useful when one controller has rendering or reporting needs distinct from the rest of the app.
2. **Global handlers (from `HttpKernel.exceptionHandlers`)** — the layer the kernel field feeds. Mappings registered here apply to exceptions thrown anywhere in the request lifecycle. Dispatch walks the thrown exception's prototype chain and runs the handler mapped to the **closest registered ancestor** — specific classes automatically beat their base classes regardless of registration order. Each exception class can appear in at most one mapping; duplicates are rejected at boot with `DuplicateExceptionMappingError`.
3. **Framework default** — always runs as the safety floor when no upstream layer produced a response. Renders the standard error envelope and reports the exception if no upstream handler already did.

`render()` and `report()` are independent contracts on every handler:

- `report()` always fires when a handler matches, so the exception is logged exactly once — even when an upstream layer already produced a response or when `render()` returns `null` to fall through.
- `render()` either returns an `HttpResponse` (dispatch stops and that response is sent) or returns `null` to delegate rendering to the next layer. Logging-style handlers — audit trails, structured monitoring — typically override only `report()` and let the framework default handle the response shape.

If a handler crashes inside `render()` or `report()`, the request never hangs — but the response depends on which layer the crashed handler is on:

- **Per-controller handler crash** — the crash is logged at ERROR on the `HTTP` channel and the **original exception escalates** to the global handlers and the framework default. The per-controller layer is not the last line of defense, so a buggy controller-scoped handler does not break the request lifecycle — the request gets the response shape the original exception would have produced without the crashed handler in place. Operators always see the ERROR-level crash entry naming the bad handler. They typically also see a normal entry for the original exception — written by this handler's own `report()` if it ran first, or by the downstream layer that picks up the escalated exception otherwise. The single-entry case is when `report()` returned `ExceptionReport.suppress()` and the crash happened later (in `render()`, or via a misshapen response): only the crash entry is written, because the handler's deliberate suppression is honoured all the way through.
- **Global handler crash** — the framework falls back to a **negotiated** 500 (an HTML error page for a browser, the standard `{ code, message }` envelope for an API client — the same shape as every other error), and the crash is logged at ERROR on the `HTTP` channel. The global layer is the last escalation point, so there is no further layer to absorb the failure — but the fallback render still negotiates, and carries its own safety floor so it can never itself throw.

See [Exception handling](../core-concepts/exception-handling.md) for the full handler class hierarchy (`HttpExceptionHandler`, `ControllerExceptionHandler`), the `ExceptionReport` contract, and the rules for writing domain vs application exceptions.

## `ConsoleKernel`

The console kernel definition customises the [console channel](../console/index.md). Commands are auto-discovered from the conventional paths, so every field is optional:

```typescript
// bootstrap/ConsoleKernel.ts
import type { CommandClass, ConsoleExceptionHandlerMapping } from 'voltis/console';
import { ConsoleKernelDefinition } from 'voltis/console';

export class ConsoleKernel extends ConsoleKernelDefinition
{
    // Explicit command classes OUTSIDE the scanned paths (e.g. shipped by a
    // package). Auto-discovered commands never need listing here.
    protected override readonly commands: readonly CommandClass[] = [];

    // Console-channel exception handlers — the CLI analogue of HttpKernel's
    // exceptionHandlers field, with identical prototype-chain dispatch.
    protected override readonly exceptionHandlers: readonly ConsoleExceptionHandlerMapping[] = [];

    // Shorthand aliases, expanded before command resolution.
    protected override readonly aliases: Readonly<Record<string, string>> = {};
}
```

A fourth field, `discoverCommands`, defaults to `true` and disables the auto-discovery scan when set `false`. The fields are covered in depth in [Console configuration](../console/configuration.md#the-userland-consolekernel).

## `JobKernel`

The job channel's definition. Each attempt at a job runs in a request scope of its own, and the `JobKernel` declares how the channel answers a job's failure, through the same `exceptionHandlers` field the other kernels have. An empty subclass is a valid kernel.

```typescript
// bootstrap/JobKernel.ts
import { JobExceptionHandler, JobKernelDefinition, JobOutcome } from 'voltis/job';
import { Duration } from 'voltis/datetime';

class RateLimitedError extends Error {}

class RateLimitedJobExceptionHandler extends JobExceptionHandler
{
    public override async render(): Promise<JobOutcome>
    {
        return JobOutcome.retry(Duration.ofMinutes(5));
    }
}

export class JobKernel extends JobKernelDefinition
{
    protected override readonly exceptionHandlers = [
        { exceptions: [RateLimitedError], handler: RateLimitedJobExceptionHandler },
    ];
}
```

A handler's `render()` returns a `JobOutcome` — `JobOutcome.retry()`, `JobOutcome.fail()` or `JobOutcome.drop()` — or `null` to pass through. A job can also name a handler of its own. With no handler claiming a failure, the job retries until its attempts are used, then fails.

A job is queued with `this.queue()`, and on the shipped `sync` connection it runs at once. Queue workers are *Not yet implemented*, so background work that must not hold up a request runs as a [console command](../console/commands.md) instead, called by a cron entry or a deploy script as `bun voltis <command>`, whose `handle()` runs in a request scope of its own (unless the command declares `runsInRequestScope = false`), so the unit of work's `commit()` and the request-scoped services work there as in an HTTP request. Work the app starts itself outside any request, such as a warm-up at boot, opens a scope with `container.runInScope(work)` (see [Facades & Helpers](../core-concepts/facades-and-helpers.md#out-of-band-work-containerruninscope) and [ORM — Where state lives](../database/orm/where-state-lives.md)).

## Wiring it up — `App.ts`

`bootstrap/App.ts` is a single declarative `App` construction. Kernels are passed via the typed `kernels` constructor option, which has named slots for each channel:

```typescript
// bootstrap/App.ts

import { App } from 'voltis/system';
import { ConsoleKernel } from '@bootstrap/ConsoleKernel';
import { HttpKernel } from '@bootstrap/HttpKernel';
import { JobKernel } from '@bootstrap/JobKernel';

export function createApplication(basePath: string)
{
    return new App({
        basePath: basePath,
        kernels: {
            http: new HttpKernel(),
            job: new JobKernel(),
            console: new ConsoleKernel(),
        },
    });
}
```

The shape is fully type-checked. TypeScript will reject `kernels: { http: new JobKernel() }` at compile time — a `JobKernel` cannot land in the `http` slot, and so on. Each slot is optional, so you can omit channels you aren't yet using.

When `Application` is constructed, it walks each registered slot in order (`http`, `job`, `console`) and calls `kernel.register(this)` on each one. The HTTP kernel definition's `register()` then funnels its declared middleware and exception handler arrays into the existing fluent methods on `Application` — `app.middleware(...)`, `app.afterMiddleware(...)`, `app.exceptionHandlers(...)` — so the runtime sees a fully wired application by the time `app.boot()` is called.

## The `boot()` lifecycle hook

Every `KernelDefinition` subclass has an optional `boot()` method that runs after configuration is loaded but before the system kernel takes over module discovery and registration. The default is a no-op; override it when you need to do channel-specific work that depends on configuration:

```typescript
export class HttpKernel extends HttpKernelDefinition
{
    public override async boot(): Promise<void>
    {
        // e.g. precompute something derived from config('http.*')
    }
}
```

Most apps never override this. Default to leaving it alone unless you have a specific reason.

`KernelDefinition` deliberately has no `shutdown()` hook. Teardown belongs to the [graceful shutdown](./shutdown.md) lifecycle — module `shutdown()` hooks for owned resources, `app.onShutdown(...)` for one-off app-level cleanup — which covers every current channel without per-kernel machinery.

## Why this shape

- **Framework-owned wiring.** Userland doesn't know which fluent method on `Application` corresponds to which declared field. Adding a new HTTP-channel concern in a framework version bump means updating one abstract — every existing userland kernel picks it up automatically.
- **Per-channel separation.** HTTP middleware lives only on the HTTP kernel definition; console exception handlers live only on `ConsoleKernel`. The shared base (`KernelDefinition`) has no channel-specific surface, so the channels never bleed into each other.
- **Typed slots.** Naming the slots `http`, `job`, `console` makes intent explicit and prevents the kind of mistake an unordered array would allow ("did I put the right kernel in the right place?"). The compiler answers that question for you.

## Related reading

- [Middleware](../core-concepts/middleware.md) — how middleware references registered on `HttpKernel.globalBeforeMiddleware` and `globalAfterMiddleware` are resolved.
- [Exception handling](../core-concepts/exception-handling.md) — the handler types you can register on `HttpKernel.exceptionHandlers`.
- [Console](../console/index.md) — the channel the `ConsoleKernel` definition configures.
- [Request logging](../logging/request-logging.md) — where `RequestLoggingMiddleware` typically lives in a real app.
- [Request lifecycle](../architecture/request-lifecycle.md) — what the runtime kernel does on every request once boot is complete.
- [Application boot](./application-boot.md) — where kernel definitions' `register()` and `boot()` run in the overall boot sequence.
- [Graceful shutdown](./shutdown.md) — the teardown lifecycle; why kernel definitions have no `shutdown()` hook of their own.
