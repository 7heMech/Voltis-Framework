# Serve and production

How the CLI dispatches in development, how `serve` runs the HTTP server, and how the same commands work from a compiled production bundle.

## `voltis serve`

```bash
bun voltis serve
```

Boots the application, binds the HTTP server, and prints the startup summary:

```
╭─ Voltis ───────────────────────────────────────────────────╮
│                                                            │
│   Local      http://127.0.0.1:8080/                        │
│   Env        development                                   │
│   Version    voltis 0.0.0 · bun 1.4.2                      │
│   Database   primary — PostgreSQL 18.6 — connected (3ms)   │
│   Queue      sync — sync driver                            │
│                                                            │
│   Press Ctrl+C to stop                                     │
│                                                            │
╰────────────────────────────────────────────────────────────╯
```

The `Database` row is always there: the database boot check's verdict for each configured connection, with a row per side for a connection split into read and write sides; one `<name> — bootCheck off` row per connection when `database.bootCheck` is `'off'`; or `not configured` when the app configures none ([The serve startup box](../database/monitoring.md#the-serve-startup-box)).

The `Queue` row names the default queue connection and its driver, so you can see whether jobs go to a worker or run inside the request that queues them ([Connections and drivers](../queue/connections-and-drivers.md)).

Serve is the one command that calls `Application.run()` in *your* terminal — every other application-tier command boots the app but never binds a socket, and the [bootless commands](#the-two-dispatch-tiers) never boot it. Ctrl+C triggers the framework's [graceful shutdown](../system/shutdown.md).

`serve` runs outside any request scope: it declares [`runsInRequestScope = false`](./commands.md#commands-that-run-outside-a-request-scope), since its `handle()` never settles and a scope around it would stay open for the whole process. Each HTTP request the server dispatches gets a request scope of its own from the HTTP kernel, with its own unit of work. Code the process runs outside any request — a module's `boot()` hook, or a timer or listener set there — has no unit of work: staging there is refused with [`UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror) (`no-scope`). Work of that kind runs through `container.runInScope()`, a request of its own ([Where state lives](../database/orm/where-state-lives.md)).

To run the server as a **background process** instead — spawned detached, managed afterwards with `server:status` / `server:stop` — see [Detached server management](./detached-server.md).

## `voltis dev`

```bash
bun voltis dev                       # the app's `dev` script
bun voltis dev --vite-port=5183      # the Vite development server on another port
```

The command to develop with. It starts `serve` as a process of its own and starts it again each time the application's source changes, so a change shows without a restart by hand:

- **What restarts the server:** a change under `modules/`, `shared/`, `config/`, `bootstrap/` or `public/`, or to `main.ts`, `env.schema.ts` or `.env`. The server is sent one `SIGTERM`, so it finishes the requests it is handling and shuts down as it does on Ctrl+C, and is then started again.
- **What does not:** browser code under `modules/<Name>/resources/` and `shared/resources/`, the front-end build in `public/build/`, and a file whose name starts with a dot or ends with `~`, as an editor's swap file does.
- **With a front end:** when the application's root holds a Vite config file, `dev` also runs the Vite development server, and the pages open in a browser reload once the restarted server is listening. With no Vite config file it runs the server alone and says so.
- **The Vite development server's port** is the one the Vite config names, or 5173. `--vite-port` gives it another, a whole number from 1 to 65535, for a machine where that port is taken: a container that publishes it, or a second application. Vite ending as it starts ends `dev`, and its own message says when the port is in use.
- **A server that fails to start** is left stopped, with its error on the terminal, until the next change starts it again.
- **Ctrl+C stops both.** One `dev` runs per application directory, and it refuses to start while a server started another way runs from the same directory.
- **Queue workers are not restarted.** A worker started with `queue:work` or `queue:start` keeps the code it loaded until it is restarted. On the `sync` queue connection jobs run inside the server, so the restart covers them.

`dev` runs the application from its source, so it needs `main.ts`: it is not a way to run a production bundle.

## What Ctrl+C does

`serve` attaches the framework's shutdown reporter before starting the server, so one Ctrl+C runs the full [graceful shutdown sequence](../system/shutdown.md#the-shutdown-sequence) with a live narrative:

```
  Shutting down — press Ctrl+C again to force quit
  ⠙ Draining HTTP requests — 3 in flight…
  ✔ HTTP drained (412ms) — 3 request(s) were in flight
  ✔ Shutdown callbacks complete (2ms)
  ✔ Modules stopped (5ms)
  ✔ Shutdown complete in 0.5s
```

- **The spinner shows the live in-flight count** while requests drain; it only appears when there is actually work in flight, and degrades to plain lines in non-TTY and production-bundle contexts like every other console component.
- **A second Ctrl+C forces the exit** — `Force quit — second SIGINT received during shutdown; exiting immediately.` and exit code 1. (One press never force-quits by accident: signal echoes from the process group and the CLI wrapper are recognised and ignored.)
- **Failures stay visible.** A failed step prints a `⚠` warning naming the step and continues; a timed-out run prints `✗ Shutdown timed out after 30.0s during '<step>' — forcing exit` on stderr.
- **`--quiet` silences the happy path** — errors and warnings still emit on stderr.
- The log lines keep interleaving on the terminal — the reporter lines carry the operator-only extras (the force-quit hint, live counts), the log carries the channel-stamped record.

Exit codes: `0` for a clean shutdown; `1` when a step failed, the watchdog fired, or the exit was forced.

## The two dispatch tiers

`bin/voltis` routes every invocation through one of two tiers, and so does the app's own entry (`bun main.ts <command>`, or the compiled bundle):

- **Bootless** — `build`, `compile`, `dev`, `key:generate`, `key:rotate`, `schema:validate`, the `create:*` generators, the [`server:*` lifecycle commands](./detached-server.md), and the queue supervisor's commands (`queue:start`, `queue:stop`, `queue:restart`, `queue:status`) run with no config, no `.env`, and no `Application` at all. `dev` only supervises: the server it starts boots the app, and `dev` keeps watching while the app's current code does not boot. This is what lets `voltis build` run in CI, `key:generate` run before the app is even bootable, and `server:stop` and `queue:stop` stop processes whose current code no longer boots, whether they are run through `bun voltis`, `bun main.ts` or the bundle. The supervisor `queue:start` spawns runs bootless too, from the app's entry (the compiled bundle under `--dist`): it reads no config and no env, and each worker it starts boots the app itself, so the deploy still needs what a booting app needs, its `config/*.ts` files among them. Bootless commands dispatch before the command manifest is even compiled, so a broken userland command declaration (a duplicate name, a non-literal signature) can never block the recovery tier. With nothing booted, a failure in one meets only the framework's [default handler](./exception-handling.md#the-default-handler), never the handlers your `ConsoleKernel` declares.
- **Application** — `serve`, the queue's job commands (`queue:install-tables`, `queue:work`, `queue:failed`, `queue:retry`, `queue:stats`), the session's commands (`session:install-table`, `session:prune`, `session:revoke`) and every userland command boot the app first (config, container, modules), then dispatch. Run these from inside a project directory; outside one, the CLI explains rather than guessing.

Bare `voltis`, `voltis list`, and `--help` render entirely from the command manifest — your command classes are never loaded or instantiated just to be listed.

## Commands in production bundles

`voltis build` produces a single `dist/main.compiled.js` whose entry is **argv-aware**:

```bash
bun dist/main.compiled.js                          # no arguments → serve
bun dist/main.compiled.js calendar:sync --dry-run  # dispatch a command
bun dist/main.compiled.js key:rotate --force       # deploy-time rotation
```

Two build-time artefacts make this work:

- **The command manifest is embedded** in the bundle, so discovery, listing, and dispatch need no source tree and no filesystem scan. A bundle built by an older wrapper that lacks the embedded manifest never falls back to scanning (the source tree is not deployed beside it): it logs a loud warning at dispatch, and running a userland command explains that commands are unavailable until the app is rebuilt with a current `voltis build`.
- **The console UX libraries** (`ora`, `cli-progress`, `listr2`, `@clack/prompts`, `figlet`) are marked external and are not installed in production. Spinners, progress bars, and task lists [degrade to plain lines](./output.md#degradation); prompts follow [non-interactive semantics](./prompts.md#non-interactive-runs-never-hang) — which production command usage (deploy scripts, `--force` flags) is anyway.

`schema:validate` is the one built-in command a bundle cannot serve: it reads the app's schema files from source, so it runs in development and in CI. An app root with neither a `modules/` nor a `shared/` tree — a deployed bundle's, usually — is refused with a message saying so ([Validating schemas](../database/schema/validating-schemas.md)).

The build pipeline itself — `voltis compile`, `voltis build`, `--minify`, what must ship next to `dist/` — is covered in [Production builds](../deployment/production-builds.md).

## Boot logs and command output

Booting an application narrates (module discovery, dependency-graph validation, route compilation). That narrative belongs on the terminal when you are *watching a server start* — and not in the middle of a one-shot command's output, where it would bury the result and contaminate piped stdout.

The console channel resolves this with a per-run policy:

- **One-shot commands** cap the console log transport at warnings by default — the command's own output is all you see, while failures stay visible.
- `-v` restores the INFO boot narrative; `-vv` and above restore everything.
- `--quiet` tightens the cap to errors only.
- **`serve` and `queue:work` are the exception** — their terminal is their console, the dev server's or the worker's, so the full narrative always shows. Started detached (`serve --detached`, `queue:work --detached`), they write nothing to the console at all: the log files keep the record.

File log transports are never capped: the complete boot narrative always lands in the log files regardless of what the terminal shows.

## Programmatic entry points

The argv-aware entry (`main.ts` in your app, and the compiled bundle) is **one call** on the `Application`:

```ts
const app = createApplication(import.meta.dir);

process.exit(await app.runFromCommandLine());
```

`runFromCommandLine(argv?)` owns the whole sequence — an empty argv dispatches `serve`; a [bootless command](#the-two-dispatch-tiers) dispatches at once, with nothing booted and so nothing to shut down; any other command gets boot (with the log policy above), dispatch, and the graceful shutdown; then the exit code — so its ordering and failure semantics evolve as framework updates rather than as edits to every app's `main.ts`. The failure semantics it guarantees: a boot failure exits `1` (the fatal banner has already printed); a dispatch failure prints its message and *still runs the shutdown* — a failed command drains database pools and flushes the log transports carrying the failure's own log lines; a teardown failure exits non-zero even when the command succeeded. `serve` never settles the returned promise — its signal handlers own teardown and exit, so the `process.exit` only fires for one-shot commands.

For embedders that need to interleave their own work between the stages, the granular calls stay public: `bootForCommand(argv)` (which is `boot()` plus the console log policy — plain HTTP entry points keep calling `boot()`), `handleCommand(argv)`, and `shutdown()`. `runFromCommandLine` is their blessed composition. It also hands a queue worker's lease thread over: the thread re-runs the entry file that started the worker, and `runFromCommandLine()` passes it to the worker before anything boots. An entry built from the granular calls cannot do that, so a worker started from one fails at its start, its lease thread refused with `LeaseThreadBootRefusedError` ([Workers](../queue/workers.md)). For invoking commands from *inside* the running app, see [`callCommand`](./commands.md#calling-commands-from-application-code): a command called that way from inside a request runs as part of it, with a unit of work of its own, unless it declares `runsInRequestScope = false` ([A command called in-process](./commands.md#a-command-called-in-process)).

---

## Related

- [Detached server management](./detached-server.md) — `server:start` / `server:stop` / `server:status` / `server:restart`: the background-process counterpart to the foreground `serve` on this page.
- [Production builds](../deployment/production-builds.md) — the `build` / `compile` commands and everything a deployed bundle needs.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the files that must ship alongside `dist/`.
- [Output](./output.md#degradation) — exactly how each UX component behaves without its library.
- [Application boot](../system/application-boot.md) — what the boot narrative is narrating.
- [Graceful shutdown](../system/shutdown.md) — what Ctrl+C on `serve` actually does.
- [Where state lives](../database/orm/where-state-lives.md) — what runs outside a request scope in the serve process, and `container.runInScope()` for work of its own.
- [Workers](../queue/workers.md) — `queue:work`, the other application-tier command whose terminal is its console, and the entry file its lease thread starts from.
- [The supervisor](../queue/supervisor.md) — the queue's bootless commands, and the supervisor `queue:start` runs from the app's entry.
