# The supervisor

Run a set of [workers](./workers.md) in the background, keep them running, and manage them from the same terminal afterwards:

```bash
bun voltis queue:start --workers=3   # start a supervisor and 3 workers, confirm they are taking jobs, return the terminal
bun voltis queue:status              # is it running? each worker's state, pid and restarts
bun voltis queue:stop                # stop the workers, letting their running jobs finish
bun voltis queue:restart             # check new workers can start, then stop the running ones and start them again
```

`queue:start` starts the **supervisor**: a background process that starts the workers, restarts one that crashes, replaces one that recycles, and stops them all when it is told to. These commands operate on the app in the current working directory, whose `storage/` holds the supervisor's record, so run them from the application root.

---

## When to use it

The supervisor is for a host where you are the one keeping processes running: a single server, a small VPS, a development machine where workers should run in the background.

Under a process manager (Docker, systemd, Kubernetes), do not use it: give the manager one `queue:work` per container or unit instead. [Running in production — Choosing how workers run](./production.md#choosing-how-workers-run) covers the choice, and why the two do not mix.

---

## `queue:start`

Starts the supervisor as a background process in its own session, so it survives the terminal closing, and waits until every worker it starts is taking jobs:

```
Starting 3 queue worker(s) from 'main.ts'...

Queue workers running — supervisor pid 51320, 3 worker(s)
Worker 1: pid 51334
Worker 2: pid 51335
Worker 3: pid 51336
Entry: main.ts
Console capture: /srv/app/storage/logs/queue-console.log


Manage them with

  bun voltis queue:status
  bun voltis queue:stop
```

| Option | What it does |
|---|---|
| `--workers=<n>` | How many workers to keep running. Defaults to 1 |
| `--connection=<name>` | The queue connection the workers take jobs from. Defaults to the default connection |
| `--queue=<names>` | The queues the workers take jobs from, as a comma list in priority order. Defaults to every queue |
| `--max-jobs=<n>` | Recycles each worker once it has taken this many jobs from its queues. A job on the framework's own queue is not counted ([Workers — The `voltis` queue](./workers.md#the-voltis-queue)) |
| `--max-seconds=<n>` | Recycles each worker once it has run this many seconds, after its running job |
| `--entry=<path>` | The entry file to run, relative to the app root. Defaults to `main.ts` |
| `--dist` | Runs the compiled bundle, `dist/main.compiled.js`, instead of `main.ts` |

The worker options are passed on to each worker's `queue:work`, and judged by the same rules, so a mistake is refused here, with exit code `2`, before anything is started. [Workers — Running a worker](./workers.md#running-a-worker) has what each one does.

Only one supervisor runs from an app directory. A second `queue:start` while one is running is refused, naming its pid.

### All or nothing

`queue:start` either hands back running workers or stops what it started:

- **A worker that exits before it is ready fails the start.** The supervisor stops the workers it has started and exits, and `queue:start` prints the captured output in your terminal and exits `1`:

  ```
  The queue workers could not start (the supervisor exited with code 1) — nothing is left running.
  Child output:
  <the output the supervisor and its workers wrote during this start>
  Full output: /srv/app/storage/logs/queue-console.log
  ```

- **Workers that are not all ready within 60 seconds** are stopped again, and the start fails. The window is long because each worker boots the app, compiling its dependency map on a cold start, and opens its lease thread's connection before it is ready.
- **Nothing is left running unless the output says so.** `queue:start` checks that every worker the supervisor recorded has gone. A worker it could not stop is named, with its pid and a `ps -p` command to inspect it. A status file it could not read, or one naming another supervisor, is named too, and then the output does not say that nothing is left running, since the workers that file records could not be checked.

What makes a worker fail as it starts is anything `queue:work` would fail on: a `sync` connection, missing tables, an entry that does not boot, or a lease thread that cannot start. A worker that is started detached also needs a log transport other than the console, such as a `rotating-file` one, since its terminal is nobody's: an app whose `config/logging.ts` has console transports only fails the start, and the captured output says what to add.

### Which entry file runs

The supervisor and its workers run from `main.ts` unless you choose otherwise:

```bash
bun voltis queue:start --workers=3                          # main.ts
bun voltis queue:start --workers=3 --dist                   # dist/main.compiled.js (build it first)
bun voltis queue:start --workers=3 --entry=custom/entry.ts  # any entry, relative to the app root
```

`--entry` and `--dist` together are refused, with exit code `2`. A missing entry fails before anything is started, with a `bun voltis build` hint when `--dist` asked for a bundle that does not exist. The entry must hand each worker's lease thread over before it boots anything, as `runFromCommandLine()` does ([Workers — Entry files](./workers.md#entry-files)).

---

## Restarts

Once a slot's first worker has reported that it is taking jobs, the supervisor never gives up on that slot:

- **A worker that exits with code `0` after it was ready** recycled as planned (`--max-jobs`, `--max-seconds`, a job that outlived its attempt, a lost lease thread), and is replaced at once.
- **Any other exit is a crash,** a signal included, as when a worker's lease thread killed it past a job's deadline, or a worker a [fatal failure](../system/uncaught-failures.md) stopped, which exits with code `1`. The replacement starts after a wait of 1 second, doubling after each crash in a row, up to 60 seconds. A worker that was taking jobs for 30 seconds before it exited resets the wait. While it waits, the slot is shown as `failing`, with when its next worker starts.

So a worker that keeps failing, such as one whose boot fails, is restarted at most once a minute once the wait has grown, never as fast as it can exit, and runs again once the cause is gone. Before a slot's first worker is ready, any exit fails the whole start instead.

---

## `queue:stop`

Sends SIGTERM to the supervisor, which drains every worker: each takes no more jobs and lets its running job finish, for up to its `worker.drainTimeout`, then shuts down ([Workers — Stopping a worker: the drain](./workers.md#stopping-a-worker-the-drain)). `queue:stop` waits for that, and reports:

```
Queue workers stopped — supervisor pid 51320, 2140ms.
```

| Option | What it does |
|---|---|
| `--timeout=<ms>` | How long to wait for the supervisor to stop its workers, and then for any worker left behind, before SIGKILL. A positive whole number of milliseconds |

- **The default wait is the supervisor's own.** Each worker reports how long its stop may take: its `worker.drainTimeout`, the 10 seconds it may then wait for the code of a job the drain stopped, the app's `app.shutdown.timeoutMs`, and a margin. The supervisor records the longest, so `queue:stop` honours a tuned drain without reading your config. With no status file to read, it waits 82 seconds, which covers the default settings.
- **A `failed()` hook is not counted.** A job that fails for the last time during the drain runs its `failed()` hook, which the drain never cuts short ([Workers — A `failed()` hook can hold a drain](./workers.md#a-failed-hook-can-hold-a-drain)), but the supervisor waits only for the worker's reported stop, then kills a worker still running one with SIGKILL. The job's row keeps its lease until it lapses, and another worker then reclaims it ([Failures and retries — When a worker is lost](./failures-and-retries.md#when-a-worker-is-lost)). Keep `failed()` hooks short.
- **A supervisor that does not stop in time is killed** with SIGKILL, and so is each of its workers still running, but only when the status file vouches for the pid: it names the same pid, and its heartbeat, which the supervisor rewrites every 10 seconds, is recent. Operating systems reuse pids, so a pid nothing vouches for gets SIGTERM only, and the report gives the `kill -9` command to run if you are certain.
- **A supervisor that was killed has its recorded workers stopped.** A worker whose supervisor has gone stops itself ([Workers stop themselves when their supervisor is gone](#workers-stop-themselves-when-their-supervisor-is-gone)), but `queue:stop` does not rely on that: each worker the status file records that is still running gets SIGTERM, all at once, and the same wait.
- **Stopping workers that are not running is a success.** With nothing running, `queue:stop` exits `0`, removing the files a supervisor that was killed or crashed left behind.
- **Running `queue:stop` again while a stop is under way** tells each worker to stop its running job at once, as a second Ctrl+C does for a worker in a terminal.

A stop that leaves something running fails, and says so before it names anything: a worker that survived SIGKILL, with its pid and a `ps -p` command; a supervisor it would not kill; a status file that cannot be read, or that names another supervisor, which it keeps for you to look at. The instance files are kept while anything they name is still running, so `queue:status` still shows it.

---

## `queue:restart`

Stops the running workers and starts them again. A running worker keeps the code it booted with, so run it after every deploy ([Running in production — Restart the workers on every deploy](./production.md#restart-the-workers-on-every-deploy)):

```bash
bun voltis queue:restart
```

- **It starts what was running.** The worker count, connection, queues, recycle limits and entry file come from the running supervisor's record, and each option given here replaces one of them. It takes every option `queue:start` takes, and `--timeout`, which `queue:stop` takes. With nothing running, it starts fresh from the options given.
- **Every option and the entry are checked first,** so a restart never stops the running workers and then refuses an option.
- **While workers are running, it checks that the new ones can start before it stops anything.** It runs `queue:work --check` from the new entry with the new options, which boots the app and checks a worker could start ([Workers — Checking a worker can start](./workers.md#checking-a-worker-can-start)): an unknown or `sync` connection, missing tables, an entry that no longer boots, or a lease thread that cannot reach the database stops the restart there, and the running workers keep taking jobs. The check's output goes to the capture log, and is shown when it fails.
- **A stop that cannot confirm every worker gone aborts the restart,** and nothing is started.

The check boots the app as a worker would, but a worker can still fail as it starts for a reason that comes up only then. That fails the start after the old workers have stopped, as `queue:start` fails, so check `queue:status` after a restart in a deploy script, or rely on its exit code.

Between the stop and the start, no worker is running, and jobs queued meanwhile wait for the new workers.

---

## `queue:status`

Read-only, and scriptable by exit code: `0` means the supervisor is running.

**Running** — each worker's state, pid and restarts, from the supervisor's status file:

```
╭─ Voltis Queue ─────────────────────────────────────────────────────────────╮
│                                                                            │
│   Status       running — supervisor pid 51320                              │
│   Workers      3 (2 running, 1 failing)                                    │
│   Connection   database                                                    │
│   Queues       every queue                                                 │
│   Recycle      after 1000 job(s), or after 3600s                           │
│   Uptime       2h 14m                                                      │
│   Heartbeat    4s ago                                                      │
│   Entry        /srv/app/main.ts                                            │
│   Worker 1     running — pid 51334, 0 restart(s)                           │
│   Worker 2     running — pid 51402, 1 restart(s), last exit: code 0        │
│   Worker 3     failing — restarts in 7s, 4 restart(s), last exit: code 1   │
│   Capture      /srv/app/storage/logs/queue-console.log                     │
│                                                                            │
╰────────────────────────────────────────────────────────────────────────────╯
```

A worker's state is `starting` until it reports it is taking jobs, then `running`; `failing` while its slot waits to restart it; and `stopping` and `stopped` while the supervisor stops. Its last exit is an exit code, or the signal that ended it. The details can be up to one heartbeat old, and a heartbeat much older than that gets its own warning: the supervisor is alive but may be stuck.

**Stopped cleanly** — `Queue workers are not running.`, exit `1`. A supervisor that stopped its workers removed its files.

**Exited uncleanly** — the lock names a supervisor whose process is dead, so it was killed or crashed. `queue:status` says so, shows when it started and its last heartbeat, names each of its workers still running (they are stopping themselves), and points at `queue:stop` to clean up. Exit `1`.

Every value it shows comes from the status file, which is user-writable state, so each is checked to its domain when it is read and sanitised where it is shown. A status file that cannot be read is named with the reason, never taken for a missing one.

---

## The instance files

| File | Holds | Written | Removed |
|---|---|---|---|
| `storage/framework/queue.pid` | The supervisor's pid, as plain text: the lock that lets one supervisor run from an app directory | When the supervisor starts | When it has stopped every worker |
| `storage/framework/queue.status.json` | The supervisor's pid, when it started, its heartbeat, the entry, its stop budget, the options it was started with, and each worker slot's pid, state, restarts, next restart and last exit | When the supervisor starts, whenever a worker changes state, and every 10 seconds | When it has stopped every worker |
| `storage/logs/queue-console.log` | The raw output of the supervisor and its workers, and of `queue:restart`'s check | Appended to while they run | Never: it is not rotated |

The status file is written whole, to a temporary file that is then renamed, so a reader never sees half of one. A supervisor that was killed or crashed leaves both instance files behind, which is how `queue:status` tells an unclean exit from a clean one. The next `queue:stop` removes them, and the next `queue:start` replaces them. Something other than a regular file at either path, such as a directory, fails these commands with `QueueInstanceFileError`, naming the path.

### Where output goes

- **Each worker's log lines go to the app's log files,** through its configured transports, as a foreground worker's do. Its console transports are switched off, since nobody reads its terminal.
- **The supervisor's own lines go to `queue-console.log`:** workers starting, becoming ready, recycling, crashing and being restarted, and its own start and stop. It boots nothing, so it has no file transports of its own.
- **`queue-console.log` also catches what a worker cannot log,** such as a fatal error during its boot, and the line a worker writes to stderr for a failure no log transport wrote ([Uncaught failures — Stderr](../system/uncaught-failures.md#stderr-the-last-line-of-defence)). It is what `queue:start` and `queue:restart` show you when a start fails.

---

## Workers stop themselves when their supervisor is gone

Each worker has a channel back to its supervisor. When the supervisor dies (it was killed with SIGKILL, or crashed), the channel closes, and each worker logs that its supervisor has gone and drains, as if it had been sent SIGTERM: nothing would replace it when it recycled, and nothing would stop it with the others. So no worker outlives its supervisor for longer than its own stop. `queue:status` then shows the unclean exit, and `queue:stop` removes the files.

---

## In a process list

The supervisor and its workers are `bun` processes running the app's entry, with their command lines:

- the supervisor's holds `queue:start --supervise`, followed by its options;
- each worker's holds `queue:work --detached`, followed by its options.

So they can be found by command line, the supervisor with `pgrep -f "queue:start --supervise"` and its workers with `pgrep -f "queue:work --detached"`. `--supervise` and `--detached` are the supervisor's own options: never pass them yourself.

---

## They run without booting the app

`queue:start`, `queue:stop`, `queue:restart` and `queue:status` run on the bootless tier: no config, no `.env` and no app. They work when the app's current code would not boot, which is when stopping the workers matters most, and they work the same through `bun voltis`, `bun main.ts` and the compiled bundle. The supervisor runs bootless too: it reads no config, and each worker boots the app itself. [Serve and production — The two dispatch tiers](../console/serve-and-production.md#the-two-dispatch-tiers) has the rule, including what it means for exception handling.

---

## Exit codes

| Command | `0` | `1` | `2` |
|---|---|---|---|
| `queue:start` | Every worker is taking jobs | Refused (already running), a missing entry, a worker that failed before it was ready, or a start that timed out; nothing is left running unless the output names it | Invalid input: an option outside its domain, or `--entry` with `--dist` |
| `queue:status` | The supervisor is running | Not running: stopped cleanly, exited uncleanly, or a supervisor running without its lock | — |
| `queue:stop` | Stopped, or nothing was running | Something it named is still running, a pid it would not signal or kill, or a status file it could not check | An invalid `--timeout` |
| `queue:restart` | Stopped, if anything was running, then started | The new workers could not start, so nothing was stopped; the stop could not confirm every worker gone, so nothing was started; or the start failed | Invalid input |

Each command also exits `1` when an instance file cannot be used (`QueueInstanceFileError`), or when it is run outside a Voltis app.

---

## Limitations

- **Nothing supervises the supervisor.** A supervisor that is killed is not started again, and its workers stop themselves. `queue:status` makes it visible; starting it again is yours. When that matters, use a process manager instead ([Running in production](./production.md#choosing-how-workers-run)).
- **It does not survive a reboot** of the host. Run `queue:start` again once the host is up.
- **One supervisor per app directory.** The lock is the app root's.
- **macOS and Linux.** It is built on POSIX sessions and signals; Windows is not a supported platform for Voltis.

---

## Related

- [Workers](./workers.md) — what each worker the supervisor starts does, how it drains, and why it exits.
- [Running in production](./production.md) — choosing between the supervisor and a process manager.
- [Detached server management](../console/detached-server.md) — the HTTP server's own `server:start`, `server:stop`, `server:restart` and `server:status`.
- [Serve and production](../console/serve-and-production.md) — the bootless tier these commands run on, and running commands from a compiled bundle.
- [Graceful shutdown](../system/shutdown.md) — the shutdown each worker runs after its drain, and `app.shutdown.timeoutMs`.
- [Uncaught failures](../system/uncaught-failures.md) — the failures that stop a worker with exit `1`, which the supervisor restarts after its crash wait.
