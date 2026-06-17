# Graceful Shutdown

When a Voltis application receives a termination signal — `SIGTERM` from an orchestrator like Kubernetes, or `SIGINT` from `Ctrl+C` in development — the framework runs a coordinated shutdown sequence before the process exits. This page describes exactly what that sequence does today.

> **Scope of this page.** Voltis's shutdown lifecycle is intentionally minimal in this release. It stops the HTTP listener — gracefully, letting in-flight requests finish — and drains the logging queue before exiting with the correct code. Several production-grade concerns remain **not yet implemented** — module-level cleanup hooks, container disposal, shutdown timeouts. The honest list is in [Limitations of the current shutdown sequence](#limitations-of-the-current-shutdown-sequence) below. Expect this page to expand as those features land.

## Signal handlers

`Application.run()` registers handlers for two signals using `process.once()` (single-fire registration so duplicate signals don't trigger duplicate sequences):

| Signal | When | Exit code |
|---|---|---|
| `SIGTERM` | Sent by orchestrators (Kubernetes, SystemD, container runtimes) requesting graceful termination | 0 on clean shutdown, 1 if shutdown rejected |
| `SIGINT` | Sent by `Ctrl+C` in interactive sessions | 0 on clean shutdown, 1 if shutdown rejected |

When either signal arrives, the handler:

1. Logs an `INFO`-level entry — `"Received SIGTERM; beginning graceful shutdown..."` — on the `Application` channel so the operator can see the signal was received.
2. Calls `Application.shutdown()` (described below) and awaits its completion.
3. Calls `process.exit(0)` on a clean shutdown, or `process.exit(1)` if `shutdown()` rejected.

You should **not** wire your own SIGTERM/SIGINT handlers in `main.ts` — the framework does it automatically, and adding your own may interfere with the shutdown ordering.

## The shutdown sequence

`Application.shutdown()` is the framework's single entry point for tearing down the app. The current sequence:

1. **Idempotency check** — if a shutdown is already in flight, return the same promise so the second caller awaits the first. Multiple SIGTERM/SIGINT signals or programmatic `app.shutdown()` calls coalesce into a single sequence.
2. **Log the shutdown line** at `WARN` level on the `Application` channel. The choice of `WARN` (not `FATAL`) is deliberate — graceful shutdown is an expected operator action, not an unrecoverable failure. `FATAL` would misclassify the event in monitoring and alerting.
3. **Stop the HTTP listener** — `await`s the server's graceful stop: it stops accepting new connections and waits for in-flight requests (and open WebSocket connections) to finish before returning. A boot that never called `run()` has no listener, so this is a no-op. See [HTTP listener stop](#http-listener-stop) below.
4. **Drain the logger** — `await this.logger.close()` does the real teardown work. See [Logger drain](#logger-drain) below.

That is the complete current sequence.

## HTTP listener stop

Stopping the listener delegates to Bun's graceful `server.stop()`: the server stops accepting new connections, then **waits for every in-flight request (and open WebSocket) to complete** before the stop resolves. New traffic is refused immediately; work already in progress is allowed to finish.

Two consequences worth knowing:

- A boot that only called `boot()` (never `run()`) has no bound listener, so the stop is a safe no-op — `shutdown()` behaves identically whether or not the server was serving.
- The drain is **unbounded** — there is no shutdown timeout yet (see the limitations below), so a request that never completes holds shutdown open until the OS sends `SIGKILL`. Keep handlers short and well-behaved.

## Logger drain

`Logger.close()` is the only piece of shutdown that runs substantive cleanup. It does:

1. `await this.flush()` — drains the async log queue (every queued record that hasn't been written yet) and awaits every transport's `flush()` method.
2. `await Promise.all(transports.map(t => t.close()))` — runs each transport's `close()` method. `FileTransport` releases its open WriteStream handle; `ConsoleTransport` is a no-op; `RotatingFileTransport` closes the current rotation file.

This ordering matters: the queue is fully written **before** transports are closed, so the `WARN`-level "shutting down" line emitted in step 2 of the shutdown sequence is persisted to disk before file writers are torn down. Without that ordering, your final log entry — the one that says you're shutting down — would be lost.

## Idempotency

`Application.shutdown()` stores its in-flight promise in a private `activeShutdown: Promise<void> | null` field. Subsequent calls return the same promise instead of starting a second sequence. This protects against:

- Both `SIGTERM` and `SIGINT` arriving in quick succession (e.g., a `Ctrl+C` followed by an orchestrator's `SIGTERM`).
- Programmatic `app.shutdown()` calls overlapping with a signal-triggered shutdown.
- Test harnesses or embedded callers triggering shutdown more than once.

The promise is never reset to `null` — once shutdown has started, every subsequent call observes the same promise.

## Embeddability — why `shutdown()` doesn't call `process.exit()`

`Application.shutdown()` deliberately does **not** call `process.exit()` itself. The signal handler calls it after `shutdown()` resolves. This split exists so:

- **Tests** can drive shutdown without killing the test process.
- **Embedded callers** (CLI tools, harness processes, multi-app runners) can call `app.shutdown()` and continue doing their own work afterwards.
- **The exit code** is a concern of the operator-facing layer (the signal handler), not the framework core.

If you call `Application.shutdown()` programmatically from your own code, the framework will tear itself down — but your process keeps running until you explicitly exit.

## Limitations of the current shutdown sequence

Several concerns are **not yet handled** by the current shutdown sequence. Be aware of these when deploying a Voltis app to production:

- **No module-level shutdown hooks.** Neither `FrameworkModule` nor userland `Module` has a `shutdown()` lifecycle method. Modules that hold resources — database connections, queue workers, timers, background tasks — have no framework-provided hook to clean those up.
- **No container disposal.** `ServiceContainer` has no `dispose()` method; singleton instances are never released explicitly.
- **No shutdown timeout.** The HTTP drain and the logger close are both unbounded — if an in-flight request never completes, or a transport's `close()` hangs (for example, a network log sink that cannot drain), the process hangs until the operating system sends `SIGKILL` — typically 30 seconds later under Kubernetes' default `terminationGracePeriodSeconds`.
- **No registration API for one-off cleanup.** To add custom shutdown work today, you would need to subclass `Application` — there is no `app.onShutdown(callback)` hook yet.

These are tracked together as deferred work and will be addressed in a future release. In the meantime:

- Keep request handlers short and idempotent where possible.
- For Kubernetes deployments, the default `terminationGracePeriodSeconds` (30s) is your effective shutdown ceiling — the framework cannot enforce a shorter one and does not coordinate around it.
- If you have userland resources that absolutely must close gracefully (a database connection pool, a queue worker), be aware that the framework will not invoke them today.

---

## Related

- [HTTP server](../servers/http.md) — the listener that shutdown stops, plus the `app.serverPort` / `app.serverUrl` accessors for the bound address.
- [Logger — graceful shutdown](../logging/index.md#graceful-shutdown) — the underlying drain that the framework calls during shutdown.
- [Kernels](./kernels.md) — the boot side of the lifecycle. The kernel's `register()` and `boot()` hooks are documented today; the symmetric `shutdown()` hook does not yet exist.
- [Application boot](./application-boot.md) — the full boot sequence this shutdown path tears back down.
