# Graceful Shutdown

When a Voltis application receives a termination signal — `SIGTERM` from an orchestrator, or `SIGINT` from `Ctrl+C` in development — or meets an [uncaught exception](./uncaught-failures.md), the framework runs a coordinated, bounded shutdown sequence before the process exits: it drains in-flight HTTP work (a queue worker [drains its running job](#draining-a-queue-worker) first), runs your cleanup hooks, tears down modules and the container, flushes the logger, and exits with the right code. The same sequence is available programmatically as `await app.shutdown()` for embedded and test use.

The design goals, in order:

- **Never lose work silently.** In-flight requests get a real window to finish; terminated work is logged.
- **Never hang.** Every run races a tunable watchdog — a hung hook or a stalling log sink cannot hold the process open until the orchestrator's `SIGKILL`.
- **Always say what happened.** Every step is timed and recorded into a typed report; failures name the step (and the exact hook) responsible.

## The shutdown sequence

`app.shutdown()` runs six steps, always in this order:

| # | Step | What it does |
|---|---|---|
| 1 | `http-drain` | Stops the HTTP listener and drains in-flight requests — stream-aware, bounded by the [drain window](#configuration). |
| 2 | `app-callbacks` | Runs [`app.onShutdown(...)`](#one-off-cleanup-apponshutdown) callbacks in registration order. |
| 3 | `userland-module-hooks` | Runs your modules' [`shutdown()` hooks](#module-shutdown-hooks) in **reverse** registration order. |
| 4 | `framework-module-hooks` | Runs the framework modules' own `shutdown()` hooks, also in reverse order. |
| 5 | `container-dispose` | Releases the [service container's](#container-disposal) held instances. |
| 6 | `logger-close` | Flushes the async log queue and closes every transport — always last, so every earlier step could log. |

Step names are stable string literals — they appear exactly as above in log lines, in the [shutdown report](#the-shutdown-report), and on the error types, in development and minified production builds alike.

Two properties of the sequence are worth internalising:

- **Every step always runs.** Teardown is best-effort: one failing hook must not leave connection pools open or the logger unflushed, so a failure is logged and recorded, and the sequence continues. The *first* failure is then surfaced as a typed rejection **after** the run completes — see [Failure and timeout semantics](#failure-and-timeout-semantics).
- **Teardown mirrors boot.** Boot runs framework modules → userland modules → your app's runtime; shutdown unwinds in the opposite direction: app-level callbacks first, then userland modules, then framework modules. Your cleanup code always runs while everything it might depend on is still alive.

## Signal handling

`Application.run()` registers handlers for both termination signals:

| Signal | Sent by | Result |
|---|---|---|
| `SIGTERM` | Orchestrators (Kubernetes, systemd, container runtimes) | Graceful shutdown, then exit `0` (clean) or `1` (failed / timed out) |
| `SIGINT` | `Ctrl+C` in a terminal | Same as `SIGTERM` |

On the first signal the handler logs `Received SIGTERM; beginning graceful shutdown...` at `INFO` on the `Application` channel, runs the sequence, and exits with the outcome's code.

Do **not** wire your own `SIGTERM` / `SIGINT` handlers in `main.ts` — the framework installs them automatically, and a second handler would race the framework's ordering. For cleanup, use a [module `shutdown()` hook](#module-shutdown-hooks) or [`app.onShutdown(...)`](#one-off-cleanup-apponshutdown) instead.

### A second signal forces the exit

A repeat signal while a shutdown is already running is treated as the operator insisting: the framework announces the force quit (one synchronous stderr line, or the console reporter's `Force quit` line when serving) and calls `process.exit(1)` immediately, abandoning whatever the sequence was still doing.

One subtlety makes this safe to use from a terminal: a single `Ctrl+C` is delivered to the whole foreground process group **and** re-forwarded by wrapper processes (`bun voltis serve` runs your app under one), so the same physical key press can land as several signal deliveries within milliseconds. Deliveries inside a short duplicate-delivery window (500ms) are recognised as echoes of the first press and ignored — one `Ctrl+C` always gets the graceful path, and only a genuinely separate second press forces the exit.

### A fatal failure takes the same path

`run()` also listens for failures no handler caught. An uncaught exception, or an unhandled rejection when `app.unhandledRejections` is `'exit'`, is logged at `fatal` and starts this same sequence, and the process then exits with code `1` whatever the sequence's outcome. A second fatal failure while the sequence runs forces the exit at once, as a second signal does, and a fatal failure during a shutdown a signal started makes that shutdown end with code `1` rather than `0`. What counts as a fatal failure, and what is only logged, is on [Uncaught failures](./uncaught-failures.md).

### Exit codes

| Outcome | Exit code |
|---|---|
| Clean shutdown | `0` |
| A step failed (sequence still completed) | `1` |
| Watchdog fired (sequence abandoned) | `1` |
| Second signal during shutdown (forced) | `1` |
| A fatal failure was seen, whatever the sequence's outcome | `1` |
| A second fatal failure during shutdown (forced) | `1` |

## Draining HTTP requests

The `http-drain` step is stream-aware — it distinguishes new arrivals, finite in-flight work, and infinite streams, and handles each correctly.

### New arrivals are refused

The instant the drain begins, the listener stops accepting connections and every **idle keep-alive connection** that has served a request is closed, so no new request can start on a connection that was sitting between requests. A request can still reach the server after that — most often one whose bytes were already on the wire when the drain began — and the server answers it `503 Service Unavailable` with `Retry-After: 1`, `Connection: close` and `Cache-Control: no-store`, before any framework work runs. `Connection: close` makes the client's transport drop the connection after the refusal; `Retry-After: 1` tells well-behaved clients and load balancers the condition is retryable — against the replacement instance in a rolling deploy.

### Event streams are ended proactively

Server-sent event streams never end on their own — that is their design — so waiting for them would hold shutdown open forever. Instead the drain ends every open SSE connection immediately: each stream receives a best-effort final comment frame (`: server shutting down`) and a **clean close**. A clean close is a complete SSE response, and `EventSource` clients auto-reconnect by protocol — after a deploy, the reconnect lands on the replacement process. See [Server-sent events — server shutdown](../core-concepts/http/server-sent-events.md#what-happens-on-server-shutdown).

### Finite work gets the drain window

Everything else in flight — buffered handlers, streamed downloads, `request.bodyStream()` uploads — gets the **drain window** (`app.shutdown.httpDrainTimeoutMs`, default 10 seconds) to finish naturally. The window is **one shared budget for all in-flight requests collectively**, not a per-request allowance: a drain with thirty in-flight requests still ends at most 10 seconds after it began. While the drain waits, it polls the live in-flight count — that is what feeds the `Draining HTTP requests — 3 in flight…` spinner on `voltis serve`.

A window of `0` skips the wait entirely: new work is refused and in-flight work is terminated immediately.

### The drain ends when the work does

The window is a ceiling, never a fixed wait: the drain is over as soon as no request is in flight. One kind of connection would otherwise hold it open, and the drain closes it itself: a connection that **holds no request**. That is a connection a client opened and has sent nothing on, which a browser keeps as a spare beside the one it uses, or one whose request has only partly arrived. The runtime's own graceful stop waits for such a connection until its idle timeout, about 35 seconds after the connection last carried anything, which is why stopping a server a browser had just visited once took seconds with nothing to wait for. On Linux a spare connection never reaches the server: the runtime's listener has the operating system hold a new connection back until it carries data, so it cannot hold the drain open, and the operating system resets it if the client later sends a request on it, which a client treats as it does a connection the drain closed.

So once the drain finds no request in flight at two polls in a row, a quarter of a second apart, it closes whatever connections are left. No response is cut short, since none is being written: a request counts as in flight until its response has been sent in full, and a stream until it ends. A request whose bytes were already arriving has that quarter of a second to reach the server and get its `503`; one that has not arrived by then finds its connection closed, which a client or load balancer retries as it would the `503`. The close is logged at `debug` on the `Server` channel, and never as a terminated request.

### At the deadline, remaining work is terminated

When the window expires, the drain terminates whatever is left:

- **Buffered requests** have their request signal aborted with the framework's server-shutdown reason. A handler that unwinds because of that abort is *not* treated as an application failure — no error-level log, no exception-handler dispatch. Its still-connected client receives the same **`503` + `Retry-After: 1`** as the refusal path, because a drain-killed request is retryable by definition. (Contrast: a handler unwound by a **client disconnect** produces an empty `500` placeholder — nobody is left on that socket to read anything, so the status is bookkeeping only.)
- **Finite streams** (downloads, NDJSON exports) are errored server-side rather than closed, so the framework never stamps a cut-off body as complete — the client sees the transfer fail (the connection is reset; `curl` exits non-zero), never a normal end of body it could mistake for a whole download.
- **A handler that ignores its aborted signal** cannot be cancelled — JavaScript has no preemption. Aborted handlers get one further grace second to unwind and answer; after that, every connection still open is force-closed and the drain logs a warning naming how many requests were still pending. The handler itself runs on until it finishes, but its client is released and shutdown moves on. The [overall watchdog](#failure-and-timeout-semantics) remains the hard backstop.

The grace second always comes before the force-close, so a handler that respects its signal is never cut off mid-answer: its client receives the retryable `503` + `Retry-After: 1` rather than a reset connection.

### What the drain means for your handlers

Handlers that respect [`request.signal`](../core-concepts/http/streaming.md#the-client-disconnect-signal) get graceful termination for free — the same abort signal that fires on client disconnect fires on shutdown, so upstream `fetch` calls, database queries, and stream producers wired to it stop promptly. Handlers that ignore the signal still work; they just rely on finishing within the drain window.

## Draining a queue worker

A queue worker (`queue:work`) serves no HTTP, so it has a drain of its own, which runs **before** the shutdown sequence starts. The worker takes `SIGTERM` and `SIGINT` itself; once its drain ends, it runs the same sequence as above, as any one-shot command does, and its `http-drain` step has no listener to stop, so it completes at once. This section is the outline: [Workers — Stopping a worker: the drain](../queue/workers.md#stopping-a-worker-the-drain) has the detail.

### The first signal stops new work

- **The worker takes no more jobs,** and queues no more scheduled runs. A job it had taken but not yet started goes back on its queue, unrun. A scheduled run that comes due while no worker is running is queued once, when a worker next starts.
- **Its running job gets the drain window** to finish: `worker.drainTimeout` in `config/queue.ts`, 30 seconds by default. A worker runs one job at a time, so the window is that job's.

### At the drain's deadline, the job is stopped

- **The job's abort signal, `this.context.signal`, is aborted,** and the job goes back on its queue without the attempt counting against its attempts. A job that passes its signal to what it awaits stops there, as a handler that respects `request.signal` does in the HTTP drain.
- **A job whose progress is unknown is failed instead of put back,** as `outcome-unknown`: a `runOnce` job that had started, and a `LeaseLost.Fail` job whose code is still running 10 seconds after it was stopped ([Failures and retries](../queue/failures-and-retries.md)).
- **A job whose code ignores its signal** cannot be cancelled, as for an HTTP handler: the worker waits up to 10 seconds more for it, then shuts down.
- **A `failed()` hook is never cut short.** A job that fails for the last time during the drain runs its hook for up to the job's timeout (5 minutes by default), or 60 seconds for a job with no timeout, and neither the drain window nor a second signal stops it ([Workers — A `failed()` hook can hold a drain](../queue/workers.md#a-failed-hook-can-hold-a-drain)).

A second signal during the drain stops the running job at once, without the drain's wait; deliveries within 500ms of each other count as one press, as for `serve`. A further signal once the shutdown sequence has started forces the exit with code `1`.

### Then the shutdown sequence runs

Once its job has settled, the worker runs the sequence above: the Queue module's `shutdown()` hook closes the queue, the Database module's drains the connection pools the jobs used, and the logger flushes last. The worker exits with code `0`, logging the reason `stopped`, or with `1` when a signal forced the exit, the sequence failed, or a fatal failure stopped it, which it logs as the reason `stopped-after-fatal-failure` ([Workers — How a worker ends](../queue/workers.md#how-a-worker-ends)). A job that drain has to stop keeps its attempt ([Uncaught failures — A queue worker](./uncaught-failures.md#a-queue-worker)).

### Budgeting a worker's stop

The watchdog starts only with the sequence, so `app.shutdown.timeoutMs` does not bound a worker's drain. In the worst case, a stopping worker takes all of these, one after another:

| Phase | Bounded by | Default |
|---|---|---|
| The running job finishing | `worker.drainTimeout` | 30 seconds |
| A job that ignores its abort signal | A fixed wait | 10 seconds |
| A `failed()` hook | The job's timeout, or 60 seconds for a job with none | 5 minutes |
| The shutdown sequence | `app.shutdown.timeoutMs` | 30 seconds |

An orchestrator's grace period must cover the lot: more than 70 seconds with the defaults, before any `failed()` hook ([Running in production — Grace periods](../queue/production.md#grace-periods)). A worker killed during its drain loses nothing that was stored, but its running job keeps its lease until the lease lapses, up to `worker.lease` (60 seconds by default) later, and then another worker takes it up ([Failures and retries — When a worker is lost](../queue/failures-and-retries.md#when-a-worker-is-lost)).

Under a process manager, run the entry directly (`bun main.ts queue:work`) rather than through `bun voltis`, which is a wrapper process: a `SIGTERM` sent to the wrapper reaches the worker, but a `SIGKILL` sent to the wrapper alone leaves the worker running ([Running in production — Run the entry, not `bun voltis`](../queue/production.md#run-the-entry-not-bun-voltis)).

### Workers under the supervisor

`queue:stop` sends `SIGTERM` to the supervisor, which sends it on to every worker, so each drains as above, and waits for them. Its default wait is the longest stop any of its workers reported: that worker's `worker.drainTimeout`, the 10 seconds it may then wait for the code of a job the drain stopped, `app.shutdown.timeoutMs` and a margin, after which it sends `SIGKILL`. A worker whose supervisor dies drains as though it had been sent `SIGTERM`, so no worker outlives its supervisor by more than its own stop ([The supervisor — `queue:stop`](../queue/supervisor.md#queuestop)).

### The queue in the server process

The HTTP server's own shutdown needs no queue drain:

- **A job on the `sync` driver** runs inside the call that queues it, so it finishes, or is stopped, with the request the `http-drain` step drains.
- **A job on the `database` driver** is a row the push wrote: a worker runs it, whenever the server stops.
- **The Queue module's `shutdown()` hook** runs first among the framework modules' hooks and closes the queue, so a push from work that outlived the drain throws [`QueueClosedError`](../queue/errors.md#queueclosederror).

## Configuration

Shutdown tuning lives in an optional `shutdown` block inside the already-required `config/app.ts` — no new config file, and both keys have framework defaults, so the block itself is optional:

| Key | Default | Meaning |
|---|---|---|
| `app.shutdown.httpDrainTimeoutMs` | `10000` | The HTTP drain window — one shared budget, in milliseconds, for **all** in-flight requests collectively to finish. `0` disables the window (refuse and terminate immediately). |
| `app.shutdown.timeoutMs` | `30000` | The overall shutdown ceiling — the tunable force-exit budget for the **whole** sequence, watchdog-enforced. |

```typescript
// config/app.ts
import { env } from 'voltis/config';

export const appConfig = {
    // ...name, port, key, etc.
    shutdown: {
        httpDrainTimeoutMs: env<number>('APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS'),
        timeoutMs: env<number>('APP_SHUTDOWN_TIMEOUT_MS'),
    },
};
```

The `create-voltis` template ships this block backed by two env vars — `APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS` and `APP_SHUTDOWN_TIMEOUT_MS` — declared `optional: true` in `env.schema.ts`, so deployments tune shutdown without touching code. An unset variable leaves its key `undefined`, and the framework default above applies.

Validation is fail-loud at boot. A present value must be a safe integer of milliseconds: the drain window accepts `>= 0`, the overall ceiling accepts `1` to `2147483647` (the largest delay a JavaScript timer can honour — larger values would silently clamp and misfire, so they are rejected as config errors). A malformed value throws `InvalidShutdownTimeoutError` naming the key, the received value, and the requirement. One coherent-but-suspicious pairing — a drain window *larger* than the overall ceiling — boots with a warning, because the watchdog would cut the drain short.

### Tuning guidance

- **Keep your orchestrator's grace period above `timeoutMs`.** Under Kubernetes, `terminationGracePeriodSeconds` (default 30s) is the time between `SIGTERM` and `SIGKILL`. If it is at or below your `timeoutMs`, the orchestrator kills the process before the framework's own watchdog can conclude, log, and exit — you lose the diagnosis. Set the grace period comfortably above `timeoutMs` (for the defaults: 35–40s), or lower `timeoutMs`. A queue worker's grace period must cover its drain as well, which needs far more ([Budgeting a worker's stop](#budgeting-a-workers-stop)).
- **The drain window shares the ceiling.** Everything after the drain — your hooks, the database pool drain, the logger flush — runs inside `timeoutMs - httpDrainTimeoutMs` in the worst case. The defaults leave 20 seconds for teardown after a fully-consumed drain; keep that headroom in mind when raising the drain window.
- **`httpDrainTimeoutMs: 0` is for tests and emergency restarts,** where terminating in-flight work immediately is acceptable. Production deployments should give real traffic a real window.

## Module `shutdown()` hooks

Every userland module can override `shutdown()` — the teardown counterpart to `boot()`:

```typescript
// modules/Billing/BillingModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { StripeEventBuffer } from '@modules/Billing/Infrastructure/Services/StripeEventBuffer';

export class BillingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // ...bindings
    }

    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        // Flush buffered work, close connections, stop timers.
        const eventBuffer = await container.resolve(StripeEventBuffer);
        await eventBuffer.flushPendingEvents();
    }
}
```

The contract:

- **Reverse registration order.** The last module to boot is the first to shut down, so dependents tear down before their dependencies.
- **The HTTP drain has already finished.** Every request the drain could terminate has ended, and no new work can arrive. One caveat: a handler that ignored its abort signal may still be executing (the drain logs how many it abandoned), so a resource closed here can surface as an error inside such an already-abandoned request.
- **Framework services are still fully alive.** Userland hooks run *before* the framework modules' own hooks and *long* before the logger closes, so your hook can resolve services, use the framework's facades, and `log()` freely.
- **Continue-on-error.** A throwing hook is logged (`error` level, naming the module), recorded in the report, and the remaining modules still tear down. The failure surfaces at the end as a `ShutdownStepFailedError`.
- **Typical work:** closing client connections, flushing buffers, stopping background timers or pollers, releasing file handles.

Framework modules have the same hook, run after userland's in their own reverse order. Most are explicit no-ops today — placeholders for the resources future modules will own — with the Database module's hook as the first real occupant: it drains every instantiated connection pool concurrently, sizing the drain's in-use grace to what remains of the shutdown ceiling when its turn comes — the coordinator hands every framework hook that live budget — and gives the drain its own line in the shutdown narrative (see [the shutdown drain](../database/pooling.md#the-shutdown-drain)). The Queue module's hook comes first, and closes the queue, so a later push is refused. The Mail module's hook comes after the Database module's drain, and closes each mailer the process built, so a mailer with `pool` on ends its open connections to the mail server; from there a `send()` or `queue()` is refused with [`MailClosedError`](../mail/errors.md). The Events module's hook closes the event dispatcher, after the Mail module's: nothing is buffered, so there is nothing to flush, and from there a dispatch is refused with [`EventDispatcherClosedError`](../events/errors.md#eventdispatcherclosederror). Your modules' hooks and `app.onShutdown(...)` callbacks may still dispatch ([Events — At shutdown](../events/where-deliveries-run.md#at-shutdown)). The one deliberate exception: the Logging module's hook never closes the logger — the coordinator owns the logger's lifecycle as the sequence's final step, because "last among module hooks" is not "last overall".

## One-off cleanup: `app.onShutdown()`

For app-level cleanup that doesn't belong to any module, register a callback:

```typescript
// Illustrative — bootstrap/App.ts; flushAnalyticsBuffer() stands for cleanup of your own
import { App } from 'voltis/system';

export function createApplication(basePath: string)
{
    const application = new App({ basePath: basePath, kernels: { /* ... */ } });

    application.onShutdown(async () => {
        await flushAnalyticsBuffer();
    });

    return application;
}
```

- Callbacks run in **registration order**, as the `app-callbacks` step — after the HTTP drain, **before** any module hook. That ordering is deliberate: teardown mirrors boot, and app-level cleanup may still need everything the modules are about to tear down (a callback flushing work can still use the database pools that `DatabaseFrameworkModule.shutdown()` is about to drain).
- `onShutdown` is fluent (returns the application) and accepts sync or async callbacks.
- A throwing callback is logged, recorded, and does not stop the remaining callbacks or steps.
- Registration is allowed any time **before** shutdown begins — including from a module's `boot()` via the `app()` helper. Registering after shutdown has started throws.

If you find one growing into real resource management, promote it to a module `shutdown()` hook — callbacks are for wiring-level odds and ends, hooks are for owned resources.

## Watching progress: `app.onShutdownProgress()`

Observers are the *watching* counterpart to `onShutdown`'s *doing* — a live feed of the sequence for presentation. `voltis serve` attaches the framework's console reporter automatically; embedders can attach their own:

```typescript
import type { ShutdownObserver } from 'voltis/system';
```

| Method | Fires |
|---|---|
| `shutdownStarted()` | Once, when the sequence begins. |
| `stepStarted(step)` | *(optional)* At each step's leading edge. |
| `drainProgress(pendingRequests)` | On each drain poll tick, with the live in-flight count. |
| `stepFinished(record)` | After each step, with its outcome and duration. |
| `shutdownFinished(report)` | Once, with the full [report](#the-shutdown-report) — the last ordinary notification. |
| `forcedExit(signalName)` | On a second signal, immediately before `process.exit(1)`. |

The contract for implementors: every method is called synchronously on the shutdown path and is guarded — a throwing observer is reported to stderr and never breaks the shutdown itself. After `stepStarted("logger-close")` the logger is being torn down, so observers must write to the terminal or stderr rather than `log()`. `forcedExit` is followed immediately by `process.exit(1)`, so only synchronous output survives it.

Observers are additive presentation, never load-bearing: with none attached, the sequence is still fully narrated by the logger (`Application` channel for lifecycle, `Server` channel for the drain).

## The shutdown report

`app.shutdown()` resolves with a typed record of the run:

```typescript
// Illustrative — app is the Application your createApplication() returns
import type { ShutdownReport, ShutdownStepRecord } from 'voltis/system';

const report: ShutdownReport = await app.shutdown();

report.outcome;      // "clean" — a rejection carries "failed" / "timed-out" reports
report.durationMs;   // total wall time
report.steps;        // one ShutdownStepRecord per step: step, outcome, durationMs,
                     // detail (the hook/callback it was on), error (when failed)
```

Each step record's `outcome` is `"completed"`, `"failed"`, or `"skipped"` — a shutdown of an application that never booted records the kernel-dependent steps (drain, module hooks, container) as `skipped` rather than pretending they ran. On failed and timed-out runs the report travels on the error instead — see below.

## Failure and timeout semantics

`app.shutdown()` has exactly three endings, and the signal handler maps them to exit codes mechanically, except that once a fatal failure has been seen the exit code is `1` whichever ending the sequence had:

- **Clean** — resolves with the report. Exit `0`.
- **A step failed** — the sequence still ran to completion (best-effort teardown), then rejects with `ShutdownStepFailedError`: the first failure's step and detail, the underlying error as `cause`, and the full report attached (later failures are in the step records). Exit `1`.
- **The watchdog fired** — the run exceeded `timeoutMs`. The sequence is abandoned and `shutdown()` rejects with `ShutdownTimedOutError`, naming the step — and, where known, the exact hook — still in flight (`stepInFlight`, `stepDetail`, `timeoutMs`, partial report). Before rejecting, the framework writes the diagnosis to the log and flushes the logger best-effort (bounded by a one-second grace) so the "timed out during X" line reaches disk even though the sequence never closed the logger cleanly. Exit `1`.

All three error types are importable from `voltis/system` (`ShutdownError` is the family's base):

```typescript
// Illustrative — app is the Application your createApplication() returns
import { ShutdownStepFailedError, ShutdownTimedOutError } from 'voltis/system';

try
{
    await app.shutdown();
}
catch (error)
{
    if (error instanceof ShutdownTimedOutError)
    {
        console.error(`Hung during '${error.stepInFlight}' (${error.stepDetail ?? 'no detail'})`);
    }
}
```

One caveat for embedded callers: a hung step cannot be cancelled — JavaScript offers no preemption — so after a timeout its promise is left dangling and may keep the event loop alive. A server process exits regardless (the signal handler calls `process.exit(1)`); an embedded caller that must outlive a timed-out shutdown should be aware the hung work may still be running.

## Container disposal

The `container-dispose` step calls `ServiceContainer.dispose()`: the container releases every held instance — framework singletons and userland singleton instances — while keeping its *recipes* (bindings, factories, the dependency map). Resolving from — or registering on — a disposed container throws `ContainerDisposedError`, which turns any use-after-shutdown bug into a loud, named failure instead of work quietly running against half-torn-down services.

Request-scoped stores are not the container's concern here: the HTTP drain completed in the `http-drain` step, and each request's scoped store was disposed by the kernel when that request finished.

## What it looks like on `voltis serve`

`serve` attaches the console shutdown reporter before it starts the server, so `Ctrl+C` produces an operator-readable narrative alongside the log lines:

```
  Shutting down — press Ctrl+C again to force quit
  ⠙ Draining HTTP requests — 3 in flight…
  ✔ HTTP drained (412ms) — 3 request(s) were in flight
  ✔ Shutdown callbacks complete (2ms)
  ✔ Modules stopped (5ms)
  ✔ Shutdown complete in 0.5s
```

On a timed-out run the final line becomes `✗ Shutdown timed out after 30.0s during 'userland-module-hooks' (BillingModule) — forcing exit`, and a second `Ctrl+C` prints `Force quit — second SIGINT received during shutdown; exiting immediately.` Under `--quiet` the happy path is silent and failures still emit on stderr; in non-TTY and production-bundle contexts the spinner degrades to plain lines. See [Serve and production](../console/serve-and-production.md#what-ctrlc-does).

## Embedded and programmatic use

`app.shutdown()` deliberately never calls `process.exit()` — the exit decision belongs to the operator-facing layer (the signal handler), not the framework core. That keeps the framework embeddable:

- **Tests** drive full shutdowns without killing the test process.
- **Embedded callers** (CLI tools, harnesses, multi-app runners) call `await app.shutdown()`, inspect the report or catch the typed rejection, and carry on.
- **Idempotency**: concurrent and repeated `shutdown()` calls — including a signal racing a programmatic call — coalesce onto one sequence and share its outcome. A signal that lands while a programmatic sequence is mid-flight also chains the process exit onto it (`0` clean, `1` failed), so an orchestrator's `SIGTERM` is honoured even when the application started the shutdown itself.
- **Process hygiene**: once the sequence settles, the `SIGTERM`/`SIGINT` listeners and the uncaught-failure listeners `run()` registered are removed — a process that boots several applications in turn (embedded hosts, test harnesses) never accumulates listeners over disposed apps.
- **A never-served boot** is fine: with no listener bound, the drain has nothing to do and completes immediately. A never-*booted* application is fine too — the kernel-dependent steps are recorded `skipped` and the framework defaults stand in for the unresolved config.
- **`app.serverUrl` / `app.serverPort` stay readable during the drain** (in-flight requests are still being served) and throw once the drain completes.

## Limitations

The honest list of what the shutdown lifecycle does not cover yet:

- **No worker step in the sequence.** A queue worker drains before the sequence starts, so the watchdog does not bound its drain, and no single setting bounds a worker's whole stop ([Budgeting a worker's stop](#budgeting-a-workers-stop)).
- **No kernel-level hooks.** `KernelDefinition` has `boot()` but deliberately no `shutdown()` — teardown belongs to module hooks and `onShutdown` callbacks for now.
- **No readiness-probe integration.** The framework does not expose a "draining" health endpoint for load balancers to poll; orchestrator endpoint removal and the drain run independently.
- **Cluster / multi-worker shutdown** is out of scope until the multi-worker request model lands (post-v1).

---

## Stopping from outside the process

Everything on this page is triggered the same way from another terminal: [`bun voltis server:stop`](../console/detached-server.md#serverstop) sends the `SIGTERM` this page describes to the recorded instance — foreground or detached — waits out the app's own resolved `timeoutMs` (self-reported through the instance status file, so `stop` never reads your config), and escalates to `SIGKILL` only when the process's identity is corroborated. A force-exit or `SIGKILL` skips the teardown steps above and leaves the instance files behind; `server:status` reads exactly that leftover as its unclean-exit state. A fatal failure runs the teardown but leaves the files on purpose, so it reads the same way.

---

## Related

- [Uncaught failures](./uncaught-failures.md) — the failures that start this sequence without a signal, and the exit code they end it with.
- [Detached server management](../console/detached-server.md) — `server:stop` / `server:status`: driving and observing this shutdown sequence from outside the process.
- [HTTP server](../servers/http.md) — the listener the drain stops, and the `app.serverPort` / `app.serverUrl` accessors.
- [Modules — the `shutdown()` hook](../core-concepts/modules.md#the-shutdown-hook) — the module lifecycle the `userland-module-hooks` step runs.
- [Server-sent events — server shutdown](../core-concepts/http/server-sent-events.md#what-happens-on-server-shutdown) — the proactive clean close and client auto-reconnect.
- [Response streaming](../core-concepts/http/streaming.md#what-happens-on-server-shutdown) — how finite streams experience the drain deadline.
- [Logger — graceful shutdown](../logging/index.md#graceful-shutdown) — the queue flush and transport close behind the `logger-close` step.
- [Serve and production](../console/serve-and-production.md) — the operator-facing shutdown output on `voltis serve`.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the `APP_SHUTDOWN_*` env vars and the orchestrator grace-period checklist item.
- [Application boot](./application-boot.md) — the boot sequence this page tears back down.
- [Workers](../queue/workers.md) — a queue worker's drain, which runs before this sequence starts.
- [The supervisor](../queue/supervisor.md#queuestop) — `queue:stop`, which drains every worker `queue:start` started.
- [Running in production — Grace periods](../queue/production.md#grace-periods) — sizing an orchestrator's grace period for a worker's whole stop.
- [Mail — Configuration](../mail/configuration.md) — the pooled connections the Mail module's hook closes.
