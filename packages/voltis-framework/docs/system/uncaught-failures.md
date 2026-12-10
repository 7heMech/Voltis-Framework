# Uncaught Failures

Most failures in a Voltis app are caught: an error thrown by code a request, a command or a job awaits reaches that channel's exception handlers, which log it and answer with a 500, an exit code or a retry. Some failures escape every handler, because no code of yours was waiting for them. This page is about those: what the framework does with each one, where its record goes, and what you can set.

The short version:

- **An uncaught exception ends the process.** It is logged as fatal, requests already in flight finish, and the process exits with code `1`.
- **An unhandled rejection is logged as an error, and the process carries on.** The `app.unhandledRejections` setting can make it end the process instead.
- **Nothing is lost.** A failure no log transport wrote is written to stderr.

---

## What the kernels catch, and what escapes them

A kernel catches what the code it runs awaits. Two kinds of failure never reach it:

- **An uncaught exception** is a throw from code the runtime calls directly, not from code of yours that is awaited: a timer's callback, an event listener, a callback from `node:fs` or another Node API.
- **An unhandled rejection** is a promise that rejects with nothing awaiting it and nothing catching it.

```typescript
// Illustrative — inside a controller action
// Caught: the action awaits it, so the HTTP kernel's handlers answer with a 500.
await this.orders.place(order);

// An unhandled rejection: nothing awaits the promise, so its failure reaches no handler.
void this.receipts.send(order);

// An uncaught exception: the runtime calls the timer's callback, after the action has returned.
setTimeout(() =>
{
    throw new Error('The nightly export could not start.');
}, 1_000);
```

The same holds in a command and in a job: an attempt's exception chain sees what `handle()` awaits, and nothing it started without awaiting.

---

## What happens to each

| Failure | Logged | Then |
|---|---|---|
| An uncaught exception | At `fatal` on the `Application` channel | A graceful shutdown, then exit `1` |
| An unhandled rejection, `app.unhandledRejections` is `'log'` (the default) | At `error` on the `Application` channel | The process continues |
| An unhandled rejection, `app.unhandledRejections` is `'exit'` | At `fatal` on the `Application` channel | As an uncaught exception |
| A failure the framework had already contained | At `error` on the `Container` channel | The process continues |

**Why an uncaught exception always ends the process.** The throw interrupted whatever was calling that code, part-way through. Nothing can tell what it left half done: a shared value half changed, a lock never released, a library's internal state broken. A process in that state may go on serving wrong answers, so the framework shuts it down gracefully and exits with code `1` for a process manager to start a fresh one. There is no setting for this.

**Why an unhandled rejection continues by default.** An async function that threw stopped at a clean point, as an error a kernel catches does: the work it stood for did not finish, and the code that started it was never told, but nothing was interrupted half-way. Logging it and carrying on is the same treatment a request's own error gets. Ending the process for one would also let any client that reaches a route with a missing `await` restart your server at will.

**A failure the framework contained** is one it caught where it had no caller to hand it to, such as a listener that threw while a request's scope was being disposed. It is logged and the process continues, under either setting.

### A second fatal failure

A fatal failure that arrives while the shutdown the first one started is still running ends the process at once, with code `1`. A second failure means the shutdown itself cannot be trusted to finish, and waiting on it could hang the process. Both failures are logged, and under `serve` the console prints `Force quit — a second fatal failure during shutdown; exiting immediately (see logs).`

A fatal failure during a shutdown that something else started, such as a `SIGTERM`, lets that shutdown finish, then makes the process exit with code `1` rather than `0`.

---

## `app.unhandledRejections`

The one setting, in `config/app.ts`:

```typescript
// Illustrative — an excerpt of config/app.ts
export const appConfig = {
    // ...

    /**
     * What a served application or a queue worker does when a promise is
     * rejected and nothing handles it: a call that was not awaited, whose
     * rejection nothing caught.
     * 'log': the rejection is logged as an error and the process continues.
     * 'exit': it is treated as an uncaught exception always is: logged as
     * fatal, then a graceful shutdown and exit code 1.
     */
    unhandledRejections: 'log',
};
```

| Value | An unhandled rejection is |
|---|---|
| `'log'` (the default, and what a new app ships) | Logged at `error`, and the process continues |
| `'exit'` | Logged at `fatal`, then a graceful shutdown and exit `1` |

Any other value fails the boot with `InvalidUnhandledRejectionPolicyError`, naming the setting and the two values it takes, so a misspelt policy is never read as one you did not choose. An app that has not booted yet takes the default.

Choose `'exit'` when a promise left unhandled should count as a crash, and a process manager starts a fresh process after one.

---

## Where the record goes

Each record goes through the logger, so it reaches every transport `config/logging.ts` names, with its secrets hidden under the [masking rules](../logging/masking.md), like any other record. Its context holds:

- **`origin`:** `uncaught-exception` or `unhandled-rejection`. A contained failure's record, on the `Container` channel, has none.
- **`error`:** what was thrown, with its name, message, stack and cause, as the log writes any error.

An uncaught exception thrown by code that ran inside a request is logged in that request's context, so with the [request id processor](../logging/processors.md) on, its record carries that request's id. An unhandled rejection's record carries none: the runtime reports a rejection outside the code that started it.

```json
{
    "ts": "2026-12-10T09:14:07.512Z",
    "level": "fatal",
    "channel": "Application",
    "message": "An exception was thrown and nothing caught it, so the process is no longer in a known state. It shuts down and exits with code 1.",
    "context": {
        "origin": "uncaught-exception",
        "error": { "name": "Error", "message": "The nightly export could not start.", "stack": ["…"] }
    },
    "extra": { "requestId": "0193f8c2-…" }
}
```

A fatal record is written immediately, by every transport that can, before the shutdown it starts can close the logger. A record of a failure the process continues after is an ordinary error record: it goes through the logger's queue, in order with the records around it.

### A transport that cannot write immediately

A transport that sends records over a network, such as one that reports to an error tracker, cannot write a record before the logger moves on. It still receives every record on this page:

- **A failure the process continues after** reaches it from the queue, as any error record does.
- **A fatal record** is handed to it from the queue as well, once the transports that can write at once have written it. The graceful shutdown waits for the queue to empty before the process exits, so the transport has been handed the record, and its request awaited, by then ([Transports — Writing a record immediately](../logging/transports.md#writing-a-record-immediately)).

What to know about the fatal case:

- **The record of a second fatal failure does not reach such a transport.** The process exits at once, before the queue hands it on. That record is in the log files and on the console, which wrote it immediately.
- **Neither does a record whose turn has not come, or whose request has not finished, when the shutdown is cut short** by a second signal or a kill. A shutdown its watchdog ends gives the logger a short time to finish first.
- **With no transport that can write at once, the stderr line is written as well,** though the transport receives the record a moment later. The line covers a process that ends first, so the same failure can show both on stderr and in the error tracker.
- **The record waits in the same queue as every other,** so it is handed on behind the records already there, and can be dropped if the queue overflows `queue.maxSize`.

---

## Stderr: the last line of defence

A failure that no transport wrote is written to stderr as one line: the record's message, then `What failed:` and the error. This happens when:

- **the log level drops the record,** as `LOG_LEVEL=silent` or a `fatal` minimum does for an unhandled rejection;
- **no transport takes it:** the only transport is a `null` one, or every transport takes only higher levels;
- **every transport failed** while writing it, as on a full disk or a log folder that cannot be written;
- **for a record written immediately, no transport could write it:** each one answered that it cannot write before returning, as a transport that sends records over a network does. A fatal record is always written immediately, and so is any record written once a shutdown has begun;
- **the logger itself failed** while writing it, in which case a second line names the logger's failure.

```
An exception was thrown and nothing caught it, so the process is no longer in a known state. It shuts down and exits with code 1. What failed: Error: The nightly export could not start.
```

The line is escaped as a log line is, so a failure's message can neither add a line of its own nor drive the terminal that shows it, and its secrets are hidden under the same masking rules. If masking the line fails, the error's text is left out rather than written unmasked.

An unhandled rejection or a contained failure logged before any shutdown goes through the logger's queue, so when every transport fails on it, the line is the logger's own, the one it writes for any error record no transport took ([Transports — When every transport fails](../logging/transports.md#when-every-transport-fails)).

Stderr is where the runtime would have printed the failure had the framework not been listening, and where it goes depends on how the process runs:

| The process | Its stderr |
|---|---|
| In a terminal | The terminal |
| Under systemd | The journal, systemd's own log store ([Reading the journal](#reading-the-journal-under-systemd)) |
| In a container | The container's log (`docker logs`) |
| A detached server (`server:start`) | `storage/logs/server-console.log` ([Detached server management](../console/detached-server.md#where-output-goes-when-detached)) |
| A worker the queue supervisor started | `storage/logs/queue-console.log` ([The supervisor](../queue/supervisor.md#where-output-goes)) |

An error tracker or an alert can be fed from there as well as from the log files, so a failure that never reached a transport still reaches whoever watches for one.

The logger keeps the same rule for the application's own records. An `error` record that a transport failed on, and that no transport took, is written to stderr by the logger itself, and so is a `fatal()` record that no transport wrote immediately, before `fatal()` returns or exits ([Transports — When every transport fails](../logging/transports.md#when-every-transport-fails)).

### Reading the journal under systemd

systemd is the service manager on most Linux servers, Ubuntu included: it starts the server from a unit file, such as the one under [A served application](#a-served-application), and keeps track of the process. A service it runs has no terminal, so systemd captures everything the process writes to stdout and to stderr and keeps it in its own log store, the journal, each line with its time and the unit it came from. Nothing in the application is set up for this: it is what systemd does for every service by default.

So on a server run this way, "check stderr" means reading the journal, with `journalctl`. For a unit file named `my-app.service`:

```bash
# Everything the service wrote, oldest first
journalctl -u my-app

# The last 100 lines, then each new line as it is written
journalctl -u my-app -n 100 -f

# What it wrote in the last hour
journalctl -u my-app --since "1 hour ago"

# Only the lines about failures no log transport wrote
journalctl -u my-app | grep -e "What failed:" -e "No transport wrote"
```

`systemctl status my-app` shows the last few of those lines as well, beside whether the service is running and the exit code of its last run, which is the quickest look after a crash.

The journal holds stdout too, so the console transport's lines are there beside the stderr lines. The log files under `storage/logs/` are separate and are still written: the journal is where to look for what never reached them.

---

## Which processes listen

The framework listens for uncaught failures in the processes that run for a long time:

- **A served application:** `bun voltis serve`, `bun main.ts`, the built bundle, or any entry that calls `app.run()`.
- **A queue worker:** `queue:work`, run in the foreground or by the supervisor.
- **A long-running command of your own** that takes termination requests through `app.onTerminationRequest()` ([below](#a-long-running-command-of-your-own)).

The listeners are bound beside the `SIGTERM` and `SIGINT` handlers, and removed with them once the shutdown settles. Everywhere else, the runtime's own handling applies, which prints the failure to stderr and exits with code `1`:

- **A one-shot command,** which ends on its own and exits with its own code.
- **The bootless commands,** which boot no application: the queue supervisor, `voltis dev`, the `server:*` commands, `build` and the generators.
- **Anything before `run()` binds its listeners:** a failure the boot awaits is reported by the boot itself ([Application boot](./application-boot.md)), and one that escapes it gets the runtime's handling.

---

## A served application

After an uncaught exception, a served application:

1. writes the fatal record;
2. runs the [graceful shutdown](./shutdown.md): its HTTP drain lets the requests already in flight finish, within the drain window, and refuses new ones;
3. exits with code `1`.

It leaves its pid and status files in `storage/framework/` in place, so `bun voltis server:status` reports that the last instance exited uncleanly, with its last snapshot, rather than that it stopped cleanly ([Detached server management — `server:status`](../console/detached-server.md#serverstatus)).

Nothing in the framework starts the server again: the process manager does. Give it a restart limit, so a server that fails as it starts is not restarted for ever:

```ini
# Illustrative — the [Unit] and [Service] sections of a systemd unit
[Unit]
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Restart=on-failure
RestartSec=2
```

Under Docker, `restart: on-failure:5` stops after five attempts to restart it. A detached server (`server:start`) has no supervisor at all ([Detached server management — Limitations](../console/detached-server.md#limitations)).

---

## A queue worker

After an uncaught exception, a queue worker stops as a drain does, with one difference: a job the drain has to stop keeps its attempt.

- **It takes no more jobs,** and lets its running job finish, for up to `worker.drainTimeout`.
- **A job still running at the drain's deadline** is stopped through its abort signal and is not put back on its queue: nothing is recorded for it, so its lease runs out and the worker that reclaims it treats it as a job whose worker was lost, with the attempt counted ([Failures and retries — When a worker is lost](../queue/failures-and-retries.md#when-a-worker-is-lost)). A job put back without counting the attempt, as an operator's stop does, could cause the same failure for ever.
- **It exits with code `1`**, logging the reason `stopped-after-fatal-failure`, so the supervisor or a process manager treats it as a crash and waits before starting a fresh one ([Workers — How a worker ends](../queue/workers.md#how-a-worker-ends)).

---

## A long-running command of your own

A command that runs until it is told to stop, as `queue:work` does, takes the application's termination requests with `onTerminationRequest()` on the booted application. Its listener hears each `SIGTERM` or `SIGINT` (with `isRepeat` set on every press after the first), and the first fatal failure:

```typescript
// modules/Reports/Interface/Commands/WatchReportsCommand.ts
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';
import { defineSignature } from 'voltis/console';
import { TerminationCause } from 'voltis/system';

export class WatchReportsCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('reports:watch');

    public static readonly description = 'Watch for report requests until told to stop.';

    // It runs for as long as the process does, so it opens no scope of its own.
    public static override readonly runsInRequestScope: boolean = false;

    public async handle(): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail('reports:watch needs a booted application.');
        }

        const stopRequested = Promise.withResolvers<void>();

        application.onTerminationRequest((request) =>
        {
            if (request.cause === TerminationCause.FatalFailure)
            {
                this.io.warn('A fatal failure ended the run; stopping now.');
            }

            stopRequested.resolve();
        });

        await stopRequested.promise;

        return ConsoleCommand.SUCCESS;
    }
}
```

The command stops its work and returns. After a fatal failure the process exits with code `1` whatever the command returned, so a supervisor never reads the run as a clean stop. A fatal failure during the shutdown that follows the command is not handed to the listener: the process exits with code `1` once that shutdown settles.

`onTerminationRequest()` is called once per run, and is refused once a shutdown has begun. A command that traps signals itself with `this.trap()` ([Writing commands — Trapping signals](../console/commands.md#trapping-signals)) hears no fatal failure, and the runtime's own handling applies to its uncaught failures, as it does for a command that takes neither.

---

## Work that outlives its request

The commonest source of both kinds of failure is work a request starts and does not await: a `void` call, a promise left in a variable, a timer. It escapes the kernel's handlers, and, once the request has ended, the framework refuses what such work reaches for: a commit, a facade read, a row the request loaded. Nothing awaits that refusal either, so it arrives as an unhandled rejection.

Await what a request starts. For work that should happen after a request, use the homes built for it:

- **After a commit stands:** `afterCommit()`, or the events declared on `commit({ events })` ([The application layer](../core-concepts/application-layer.md)).
- **In the background, with retries:** queue a job ([Jobs and queues](../queue/index.md)).

---

## In tests

The test runner takes uncaught failures in its own process for itself: a test that leaves a rejection unhandled fails, even while it serves an application in-process, so the framework's listener never hides one from your suite.

---

## Related

- [Exception handling](../core-concepts/exception-handling.md) — what the HTTP kernel's handlers catch, and what reaches them.
- [Graceful shutdown](./shutdown.md) — the sequence a fatal failure runs, and the exit codes it ends with.
- [Transports](../logging/transports.md) — what a transport answers when asked to write a record immediately, and the stderr line for an error record every transport failed on.
- [Workers](../queue/workers.md) — how a worker stops after a fatal failure, and the reason it logs.
- [Detached server management](../console/detached-server.md) — `server:status` after a fatal failure, and where a detached server's stderr goes.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the checklist lines for `app.unhandledRejections` and a process manager's restart limit.
