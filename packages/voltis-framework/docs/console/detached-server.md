# Detached server management

Run the HTTP server as a background OS process — no `screen`, `tmux`, or `nohup` — and manage it from the same terminal afterwards:

```bash
bun voltis server:start     # spawn the server detached, confirm it is serving, return the terminal
bun voltis server:status    # is it running? pid, uptime, requests served, live HTTP probe
bun voltis server:stop      # graceful SIGTERM shutdown, bounded, with SIGKILL escalation
bun voltis server:restart   # stop the running instance, then start again
```

All four commands operate on the app in the **current working directory** — the instance's on-disk record lives under that app's `storage/framework/`, so run them from the application root. They are [bootless](./serve-and-production.md#the-two-dispatch-tiers) by necessity, not convenience: `server:stop` / `server:status` must keep working even when the app's current code would not boot, and `server:start` has no business paying a full boot just to spawn a child that boots anyway — the single-instance guard arms inside the child's own `Application.run()`, not in the CLI.

## Why it exists

`voltis serve` owns the foreground story: the terminal is the dev server console. On a bare VPS there is no terminal to hold — the classic workaround is wrapping the process in `screen` or `nohup`, which detaches it but leaves you with nothing: no record of what is running, no stats, no safe way to stop it.

`server:start` replaces that with a first-class lifecycle: the server runs in its own session (it survives the terminal closing), publishes a pid file and a status snapshot, and hands `stop` / `status` everything they need to manage it later — including the graceful-shutdown budget the server itself resolved at boot.

This page is about the HTTP server. Queue workers have detached commands of their own: `queue:start`, `queue:stop`, `queue:restart` and `queue:status`. Unlike `server:start`, `queue:start` runs a supervisor that restarts a worker that crashes, so the *No supervision* limitation below describes the server only. They are taught on [The supervisor](../queue/supervisor.md).

One deliberate boundary: **under a process supervisor — systemd, Docker, Kubernetes — do not use `server:start`.** Supervisors expect to own a foreground process; give them `bun main.ts` (or the compiled bundle) directly and let them manage restarts. The detached commands are for hosts where *you* are the supervisor.

## `server:start`

Spawns the app entry as a detached child (`serve --detached` in its own session), waits until the child publishes its status record, probes it over real HTTP, and prints the checklist:

```
Starting detached server from 'main.ts'...

Server running — pid 43210
HTTP responding at http://127.0.0.1:3000/ — 200, 12ms
Entry: main.ts
Log: /srv/app/storage/logs/app.log
Console capture: /srv/app/storage/logs/server-console.log

Manage it with

  bun voltis server:status
  bun voltis server:stop
```

The probe proves the listener answers real traffic — any HTTP status counts as responding (a new app's `/` is its `Welcome` module's route, but an app that has removed it may well answer `404`; the probe is about the listener, not your routes). A probe that cannot reach a confirmed-up server prints a warning and still exits `0`: the instance *is* running; verify reachability from where it matters.

### Which entry file is spawned

The default is **always `main.ts`** — development parity, and no stale bundle ever silently shadowing fresh source. Running something else is an explicit choice:

```bash
bun voltis server:start                          # spawns main.ts
bun voltis server:start --dist                   # spawns dist/main.compiled.js (build it first)
bun voltis server:start --entry custom/entry.ts  # spawns any entry, resolved against the app root
```

`--entry` and `--dist` together is contradictory input and fails as invalid (exit `2`) before anything is spawned. A missing entry fails before any spawn too — with a `bun voltis build` hint when `--dist` asked for a bundle that does not exist. The chosen entry is always printed in the checklist and recorded in the status file, so what is actually running is never a mystery.

### A boot failure never detaches

`server:start` is all-or-nothing: **exit `0` means a serving instance; exit `1` means nothing is left running** — unless the command reports a timed-out child it could not confirm terminated, and says to check for a survivor. If the child dies during boot — a config error, a failed env validation — the command surfaces the child's fatal output in *your* terminal and cleans up:

```
Starting detached server from 'main.ts'...
The server exited during boot (exit code 1) — nothing is left running.
Child output:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 Voltis · Fatal error during application boot
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 Environment variable validation failed (1 issue):
 - APP_PORT: expected a decimal number, received "abc"
 ...
Full output: /srv/app/storage/logs/server-console.log
```

The same contract covers the readiness window (30 seconds — generous, because a cold TypeScript boot compiles the dependency map first): a child that never becomes ready is terminated (SIGTERM, then SIGKILL), its instance files are removed, and the command exits `1`. Only output from *this* launch attempt is shown — a previous run's noise never muddies the diagnosis.

## `server:status`

Read-only, and scriptable by exit code: `0` means serving, non-zero means not.

**Running** — the full picture, including a live HTTP probe made at the moment you ask:

```
╭─ Voltis Server ─────────────────────────────────────────────╮
│                                                             │
│   Status      running — pid 43210                           │
│   App         My Application (production)                   │
│   Address     http://127.0.0.1:3000/                        │
│   HTTP        responding (200, 9ms)                         │
│   Uptime      2h 14m                                        │
│   Requests    18452 served, 3 active                        │
│   Heartbeat   12s ago                                       │
│   Entry       /srv/app/main.ts                              │
│   Log         /srv/app/storage/logs/app.log                 │
│                                                             │
╰─────────────────────────────────────────────────────────────╯
```

The counters come from the status snapshot the server refreshes every 30 seconds, so they can be up to one heartbeat stale; the HTTP probe is always live. A heartbeat much older than that gets its own warning — the process is alive but may be wedged.

**Stopped cleanly** — `Server is not running.`, exit `1`. A graceful shutdown removes its instance files when its HTTP drain ends, its first step, so no files means a shutdown got at least that far; a process forced down after the drain leaves none either.

**Exited uncleanly** — the state that makes crashes visible. The pid file is present but its process is dead; since a graceful stop would have cleaned up, the last instance crashed or was force-killed:

```
Server is not running — the instance lock names pid 43210, which is dead.
A graceful shutdown removes its instance files, so the last instance exited
uncleanly — it crashed or was force-killed.

Started: 2026-08-02T09:14:07.512Z
Last heartbeat: 44s ago
Requests served by then: 18452
Log: /srv/app/storage/logs/app.log
Console capture: /srv/app/storage/logs/server-console.log

Clean up the stale files with

  bun voltis server:stop
```

The forensics come free from the final heartbeat snapshot. The wording is deliberately honest — "crashed **or was force-killed**" — because a `kill -9`, a double-Ctrl+C force exit, and a genuine crash before the shutdown's drain has finished all leave identical evidence. An [uncaught exception](../system/uncaught-failures.md) reads this way too: the server shuts down gracefully and exits `1`, but leaves its files in place, with one last snapshot, so this state reports it. `server:status` never mutates the files; sweeping them is `server:stop`'s job.

## `server:stop`

Sends `SIGTERM` and waits out the server's own [graceful shutdown](../system/shutdown.md) — the full sequence: HTTP drain, shutdown callbacks, module hooks, container disposal:

```
Server stopped — pid 43210, 151ms.
```

- **The default wait is self-calibrating.** The server records its resolved `app.shutdown.timeoutMs` in the status file at start, and `server:stop` waits that budget plus a 5-second buffer — so a tuned shutdown budget is honoured without `stop` ever reading your config. With no status file to consult, the fallback wait is 35 seconds. `--timeout <ms>` overrides either.
- **SIGKILL escalation is identity-corroborated.** If the wait expires, `stop` escalates to `SIGKILL` **only** when the status snapshot proved at stop time that the pid is really this app's server (matching pid, fresh heartbeat). Operating systems recycle pids, and a stale lock could — rarely — point at an unrelated process; an uncorroborated survivor gets `SIGTERM` only, an explanation, and the manual `kill -9` command to run if you are certain. Worst case for a recycled pid is one polite `SIGTERM`.
- **Stopping a stopped server is success.** `server:stop` when nothing is running exits `0` — the goal state already holds — and sweeps any stale instance files it finds while it is there.
- Liveness is always judged against the **process**, never the files: the dying server deletes its own record mid-sequence, so file absence proves nothing about whether the pid is still finishing its drain.

## `server:restart`

`server:stop` then `server:start` as one coherent narrative, with the same `--entry` / `--dist` / `--timeout` options passing through. Not running yet? It says so and starts fresh. The `--entry` + `--dist` conflict, an invalid `--timeout` and a missing entry file — `main.ts`, the `--entry` path, or the `--dist` bundle not yet built — are all refused **before** the stop half, so a restart can never stop a healthy server and then refuse to start again — and a stop that cannot guarantee the old instance is gone aborts the restart rather than colliding with the single-instance guard.

## The instance files

Both live under the app's `storage/framework/` and exist only while an instance runs (or after an unclean exit):

| File | Contents | Written | Removed |
|---|---|---|---|
| `server.pid` | The instance's pid, plain text — `kill $(cat server.pid)` works | After a successful bind | When the HTTP server stops, at the end of the shutdown's drain step |
| `server.status.json` | pid, started-at, heartbeat timestamp, bound host/port/url, app name and environment, requests served, active requests, the resolved shutdown budget, the entry, the log file paths | After a successful bind, refreshed every 30s | When the HTTP server stops, at the end of the shutdown's drain step |

[`voltis dev`](./dev.md) keeps files of its own beside these while it runs: its lock, `dev.pid`, and the marker it writes to reload the open pages, `vite.reload`, beside `vite.hot`, the address the Vite development server's plugin writes. It removes them as it stops, and refuses to start while a server started another way runs from the same directory, as a second server would be refused.

The first status write doubles as `server:start`'s readiness signal — it only happens after the listener has genuinely bound. Both files are written by the *server process itself*, whichever way it was started; the commands only ever read them (and sweep them when stale). A force exit, a `SIGKILL` or a crash before the drain completes leaves the files behind by design — that leftover is exactly what `server:status` reads as the unclean-exit state, and stale detection reclaims it on the next start.

## The single-instance guard

One app directory serves at most once, **however the second attempt is launched**. The guard arms inside `Application.run()` itself — before the listener binds — so a detached instance, a foreground `voltis serve`, and a raw `bun main.ts` all refuse identically when a live instance already holds the lock:

```
ServerAlreadyRunningError: Another instance of this application is already
running — process 43210 holds the instance lock at
'/srv/app/storage/framework/server.pid'. Inspect it with 'bun voltis
server:status', stop it with 'bun voltis server:stop', or remove the lock
file if you are certain that process is not this application.
```

A *stale* lock — the recorded process is dead — never blocks a start: it is logged as a warning and overwritten, which is how the files left behind by a crash or force-exit self-heal. The guard also means `storage/framework/` must be writable wherever the app runs; an unwritable directory fails the start loudly rather than running unrecorded.

## Where output goes when detached

A detached child's terminal is nobody's terminal, so its output model changes deliberately:

- **Structured logs are unaffected** — everything flows to your configured file transports (`storage/logs/app.log` and friends) exactly as in the foreground. The console log transport is replaced with a null transport for the detached child only; your `config/logging.ts` is untouched.
- **At least one file-backed transport is required.** A config whose only transports are consoles would leave the detached child logging to nothing at all once the console is suppressed — so the boot fails loudly instead, and `server:start` surfaces the error (with the fix spelled out) in your terminal and exits `1`. A detached server with nowhere to log is a misconfiguration, not a mode; add a `file` or `rotating-file` transport, or serve in the foreground.
- **`storage/logs/server-console.log` is the safety net**, not a log file. The child's raw stdout/stderr are redirected there to catch the output that *cannot* go through the logger: fatal boot errors that strike before file logging is configured, and the few deliberately-raw lines the shutdown sequence writes after the logger has closed. It stays empty while a healthy instance runs, and each graceful stop appends the shutdown's progress lines — anything else in it is always worth reading, and it is what `server:start` tails into your terminal when a boot fails. The line the framework writes for a failure no log transport wrote lands here too ([Uncaught failures — Stderr](../system/uncaught-failures.md#stderr-the-last-line-of-defence)). It is append-only and never rotated.

Nothing else changes: the graceful-shutdown machinery, the request pipeline, and every config setting behave identically to a foreground `serve`.

## Exit codes

| Command | `0` | `1` | `2` |
|---|---|---|---|
| `server:start` | Serving instance confirmed | Refused (already running), boot failed, or readiness timed out — nothing left running, unless it reports a child it could not confirm terminated | Invalid input (`--entry` + `--dist`) |
| `server:status` | Running | Not running (cleanly stopped or unclean exit) | — |
| `server:stop` | Stopped, or was not running | Could not stop (survived signals, or identity uncorroborated) | Invalid `--timeout` |
| `server:restart` | Stopped (if needed) and started | Either half failed | Invalid input |

## Limitations

- **No supervision.** The framework does not watch or restart a crashed instance — `server:status` makes the crash visible, but bringing it back is yours (or a supervisor's — see the boundary above). An uncaught exception ends the server with exit `1`, so a server that must come back on its own runs in the foreground under a process manager with a restart limit ([Uncaught failures — A served application](../system/uncaught-failures.md#a-served-application)).
- **One instance per app directory.** The lock is the app root; named multi-instance management is not supported, yet.
- **macOS and Linux.** The lifecycle is built on POSIX sessions and signals; Windows is not a supported platform for Voltis.

---

## Related

- [`voltis dev`](./dev.md) — the command to develop with, which runs its own server and refuses to start beside one `server:start` began.
- [Serve and production](./serve-and-production.md) — the foreground `voltis serve`, the bootless vs application dispatch tiers, and running commands from a compiled bundle.
- [Graceful shutdown](../system/shutdown.md) — the full teardown sequence `server:stop`'s SIGTERM triggers, and the `app.shutdown.*` settings its default wait is derived from.
- [Uncaught failures](../system/uncaught-failures.md) — the failures that end a server with exit `1`, and the unclean exit `server:status` reports after one.
- [Production builds](../deployment/production-builds.md) — `voltis build` and the `dist/main.compiled.js` bundle that `--dist` spawns.
- [Config and env in production](../deployment/config-and-env-in-production.md) — what must be deployed beside the bundle, and the writable-`storage/` requirement.
- [HTTP server](../servers/http.md) — the listener the detached instance binds, and `app.hostname` / `app.port`.
- [Output](./output.md) — the console verbs the checklists and status box are rendered with.
- [The supervisor](../queue/supervisor.md) — `queue:start`, `queue:stop`, `queue:restart` and `queue:status`, the detached commands for queue workers.
