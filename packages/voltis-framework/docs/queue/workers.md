# Workers

A **worker** is a `queue:work` process. It takes jobs from one `database` connection, one at a time, runs each one, and records how it ended, for as long as it is left running. Run as many workers as the work needs: any number can share one connection, and each job is taken by one worker at a time.

This page covers what a worker does, how it picks its next job, timeouts, stopping and recycling, and its logs. Running workers in the background, under a supervisor, is on [The supervisor](./supervisor.md); running them under a process manager is on [Running in production](./production.md).

---

## Running a worker

```bash
bun voltis queue:work
```

The worker runs in the foreground, with its log lines on the terminal, until it is stopped or it ends itself to be replaced. It boots the app, so it needs the app's config and env.

| Option | What it does |
|---|---|
| `--connection=<name>` | The queue connection to take jobs from. Defaults to `queue.default`, which a new app reads from `QUEUE_CONNECTION` |
| `--queue=<names>` | The queues to take jobs from, as a comma list in priority order. Defaults to every queue |
| `--max-jobs=<n>` | Exits once it has taken this many jobs from its queues, so whatever runs it can start a fresh worker. A job on the framework's own queue is not counted ([The `voltis` queue](#the-voltis-queue)). A whole number of at least 1 |
| `--max-seconds=<n>` | Exits once it has run this many seconds, after its running job has finished. A whole number from 1 to 2147483 (about 24 days) |
| `--check` | Checks that a worker could start, then exits without taking a job ([Checking a worker can start](#checking-a-worker-can-start)) |

A `sync` connection has no worker: `queue:work` on one is refused with `QueueDriverNotWorkableError`, naming the connections that would do. An option outside its domain is refused before the worker starts, with exit code `2`.

A worker keeps the code it loaded until it is restarted. [`voltis dev`](../console/dev.md#queue-workers) restarts the server on a change, and no worker, so restart a worker by hand after changing a job, or run jobs on the `sync` connection while developing, where they run inside the server.

`queue:start` also passes `--detached` to the workers it starts. That option is the supervisor's own: it takes the worker's log lines off the terminal, which nobody reads under a supervisor.

---

## What a worker does

Each turn of a worker's loop:

1. **It looks for a ready job** on its queues. With none ready, it waits `worker.pollInterval` (1 second by default) and looks again.
2. **It takes the job with a lease:** the job's row records the worker and a time, `worker.lease` ahead (60 seconds by default), until which no other worker may take it. Taking the job counts an attempt, before any of the job's code runs, so a job that crashes its process every time uses up its attempts rather than being taken again without end.
3. **It runs the attempt,** while a thread of its own renews the lease, so the job keeps it however long it runs.
4. **It settles the job** in one statement, fenced by the lease, so a job the worker no longer holds is never changed by it:

| How the attempt ended | What happens to the job |
|---|---|
| It finished | Moved to the finished jobs table, or removed while `finishedJobs.enabled` is off |
| It failed, with attempts left | Back on its queue, available again once its backoff has passed |
| It failed, on its last attempt | Its `failed()` hook runs, then it is moved to the failed jobs table |
| An exception handler dropped it | Removed |
| A drain stopped it | Back on its queue at once, and the attempt does not count against its attempts |

What decides between a retry and a failure is on [Failures and retries](./failures-and-retries.md#the-exception-chain).

A row the worker cannot run at all, such as one edited by hand into something no job could hold, is moved to the failed jobs table without running and without its hook, with `InvalidJobRowError` naming what was wrong.

### The lease and the lease thread

A worker renews the running job's lease every third of `worker.lease`, from a **lease thread**: a small thread inside the worker, with a database connection of its own, started once when the worker starts. A job's code runs on the worker's main thread, and code that never awaits can block that thread, but not the lease thread. So a lease means "this worker process is alive", not "its main thread is free", and a job that keeps the main thread busy for an hour still keeps its lease for that hour.

When a worker dies holding a job (a crash, a SIGKILL, a host that went away), its lease is no longer renewed. Once it lapses, at most `worker.lease` later, the job is ready again, and the next worker to take it decides what happens to it: it runs the job again, using an attempt, or fails it without running it when it may not run again: as outcome unknown when it was on its last attempt, declared `LeaseLost.Fail` or is a `runOnce` job whose start was claimed, and as failed when it is a `runOnce` job that never started and has used every reclaim it is allowed. [Failures and retries — When a worker is lost](./failures-and-retries.md#when-a-worker-is-lost) covers `onLeaseLost` and `runOnce`, which decide it. A worker that runs a reclaimed job logs a warning first, naming the worker it was reclaimed from; one that fails it logs the failure.

If the lease thread itself dies, the worker renews the running job's lease from its main thread until the job settles, then exits to be replaced, since it takes no job without a lease thread.

---

## How a worker picks its next job

First come, first served, never round robin:

- **The oldest ready job goes first,** ordered by when it became available, then by its id, which is ordered by time too. A job is ready when it is available and no worker holds a lease on it, or the lease on it has lapsed.
- **A delayed or retried job joins the line when it becomes available,** not when it was first queued. A job retried after a backoff of ten minutes is behind every job that became ready in those ten minutes.
- **Two workers never take the same job.** Each worker takes its job with `SELECT … FOR UPDATE SKIP LOCKED`, so a worker skips a row another worker is taking at that moment and takes the next, without waiting for it. This is why any number of workers is safe.
- **A plain `queue:work` takes from every queue, by age alone.** A job's queue does not matter to it.
- **`--queue` is strict priority.** `--queue=documents,default` takes from `documents` while it has a ready job, and reaches `default` only when `documents` has none.

In practice, a busy high-priority queue can keep a worker from ever reaching a lower one. When a queue must never wait behind another, give it a worker of its own: one worker started with `--queue=documents` and another with `--queue=default`.

### The `voltis` queue

`voltis` is the queue the framework keeps for its own jobs, such as the hourly prune of the finished jobs table. Every worker serves it, whatever it was started for:

- A worker started with `--queue` takes from `voltis` first, then from its own queues in the order given.
- A worker of every queue takes `voltis` jobs among the rest, by age.

No application may name it ([Queueing — The `voltis` queue](./queueing.md#the-voltis-queue)), so `--queue=voltis` is refused, with exit code `2`.

**A job on the `voltis` queue does not count towards `--max-jobs`.** The worker runs it beside the jobs it was started for, so a worker run by hand with `--max-jobs=1` to work one job still works that job, even as an hour begins, when the hourly prunes come due. A framework job the app asked for, such as a queued mail, is on the app's queue, and counts.

**A queued mail is not on the `voltis` queue.** The mail was asked for by the app, so it goes on the app's own queue: the app's default queue unless the call, the mail class or `mail.queue.queue` names another ([Mail — Queueing mail](../mail/queueing-mail.md)). A worker started with `--queue` sends mail only when it serves the mail's queue: `--queue=documents` alone leaves mail on `default` waiting.

A worker also queues its connection's scheduled jobs as they come due, from the moment it is taking jobs until it is told to stop, whatever `--queue` says ([Scheduling — How runs are queued](./scheduling.md#how-runs-are-queued)).

---

## Timeouts

Each attempt runs under its job's `timeout`, 5 minutes by default, which a call, the job class or `jobs.timeout` sets ([Queueing — Options](./queueing.md#options)). When it passes:

- **The attempt ends.** The job's abort signal, `this.context.signal`, is aborted with `JobTimedOutError`, and the attempt's request scope ends, so anything the job's code does through the unit of work from then on is refused.
- **The exception chain decides** what happens next, as for any failure: by default, the job is retried while it has attempts left ([Failures and retries](./failures-and-retries.md#the-exception-chain)).

A job with `timeout: null` has no limit, and the lease thread sets no deadline on its attempt.

Pass the signal to anything that can take one, so the job's work stops when its attempt does:

```typescript
// modules/Orders/Application/Jobs/FetchCarrierRatesJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import type { CarrierRatesInterface } from '@modules/Orders/Application/Contracts/CarrierRatesInterface';

export class FetchCarrierRatesJob extends Job<{ orderId: string }>
{
    public constructor(private readonly rates: CarrierRatesInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const response = await fetch(`https://carrier.example/rates/${this.payload.orderId}`, {
            signal: this.context.signal,
        });

        await this.rates.store(this.payload.orderId, await response.json());
    }
}
```

### Setting a longer timeout

A job that needs longer than the default declares its own `timeout` on its class, and every job of that class gets it:

```typescript
// modules/Reports/Application/Jobs/BuildMonthlyReportJob.ts
import { Duration } from 'voltis/datetime';
import { Job } from '@shared/Application/Jobs/Job';

export class BuildMonthlyReportJob extends Job<{ month: string }>
{
    public static override readonly timeout = Duration.ofMinutes(30);

    public async handle(): Promise<void>
    {
        // Build the report for this.payload.month, passing this.context.signal along.
    }
}
```

One call can give one job longer still, over its class's:

```typescript
// Illustrative — inside a handler
await this.queue(BuildMonthlyReportJob, { month: '2026-10' }, {
    timeout: Duration.ofHours(1),
});
```

And `jobs.timeout` in `config/queue.ts` changes the default for every job whose call and class set none. A timeout can be up to about 24 days, the longest a timer can arm, or `null` for no limit.

A longer timeout does not lengthen a worker's drain. A worker that is stopping lets its running job finish for up to `worker.drainTimeout` (30 seconds by default), then stops it, and the job goes back on its queue without the attempt counting against its attempts ([Stopping a worker: the drain](#stopping-a-worker-the-drain)). So a job that runs for many minutes should be able to stop part way and start again safely, or the drain and the orchestrator's grace period have to grow with it ([Running in production — Grace periods](./production.md#grace-periods)).

### When a job ignores its signal

Nothing in a process can stop code that is running on its main thread. A job whose code ignores its signal keeps running after its attempt has ended:

- The worker settles the job as the exception chain decided, then waits up to **10 seconds** for that code to stop.
- If it is still running then, the worker logs a warning and exits with code `0`, to be replaced, rather than let the old code run beside its next job: `Job '<name>' kept running 10000ms after its attempt ended, so the worker exits for recycling.`
- As that worker exits, its lease thread watches it: if the main thread stops answering for `worker.blockedThreadGrace` (30 seconds by default), because the job's code blocks it, the lease thread kills the process, which would otherwise never exit.

### When a job blocks its thread

A job whose code never awaits, such as a long loop of CPU work, blocks the worker's main thread, so even its own timeout cannot fire. The lease thread enforces a deadline instead: **`worker.blockedThreadGrace` past the job's timeout**, 30 seconds by default, it takes the main thread to be blocked, writes one line to stderr, and kills the worker process with SIGKILL:

```
[Voltis][Queue] Job '<name>' (<job id>) is still running 30000ms past its timeout, and the worker's main thread is not responding, so the worker process is being killed. The job's lease will lapse, and another worker will reclaim it.
```

The job's lease then lapses, and another worker reclaims it, as for any worker that died ([Failures and retries](./failures-and-retries.md#when-a-worker-is-lost)). A worker under a process manager or a supervisor is started again. The same kind of deadline covers a job's `failed()` hook, and the statements that settle a job, so a worker whose main thread stops answering while it holds a job is killed rather than left holding it, except during the attempt of a job with no timeout.

A shorter `worker.blockedThreadGrace` frees a blocked job for another worker sooner. A longer one gives a main thread that is slow, rather than blocked, more time before it is killed, such as one on a heavily loaded host. It is at least 2 seconds, since the lease thread asks a stopping worker's main thread to answer once a second.

### Lines lost on a deadline kill

A line a job logs is written on a later turn of the event loop, and a job whose code never waits on anything gives the event loop no turn. When the lease thread kills a job that blocked past its deadline, the lines it logged since its code last waited are lost with the process.

What still records the kill:

- the lease thread's line on stderr, naming the job and its id;
- under `LeaseLost.Fail`, for a `runOnce` job, or for a job that was on its last attempt, the job in the failed jobs table, as `outcome-unknown`;
- otherwise, under the default, `LeaseLost.Retry`, the warning the reclaiming worker logs before it runs the job again.

In long CPU work with no `await`, await `log().flush()` at checkpoints, every so many iterations rather than after every line, since each call waits for a file write. It returns once every line logged so far has been written, and, since it waits on the file, it also gives the job's timeout and abort signal a turn to act:

```typescript
// modules/Reports/Application/Jobs/ScoreCustomersJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import { log } from 'voltis/logging';
import type { CustomerScoresInterface } from '@modules/Reports/Application/Contracts/CustomerScoresInterface';

export class ScoreCustomersJob extends Job<{ customerIds: string[] }>
{
    public constructor(private readonly scores: CustomerScoresInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const customerIds = this.payload.customerIds;

        for (const [index, customerId] of customerIds.entries())
        {
            // Synchronous, CPU-bound work.
            this.scores.score(customerId);

            if ((index + 1) % 1000 === 0)
            {
                log().info(`Scored ${index + 1} of ${customerIds.length} customers.`);

                await log().flush();
                this.context.signal.throwIfAborted();
            }
        }
    }
}
```

`await Bun.sleep(0)` is not a substitute: it gives the event loop one turn, but does not wait for any line to be written.

---

## Stopping a worker: the drain

The first SIGTERM, or Ctrl+C, starts the **drain**:

- The worker takes no more jobs, stops queueing scheduled runs, and lets its running job finish, for up to `worker.drainTimeout` (30 seconds by default).
- A job still running when that time is up is stopped through its abort signal and put back on its queue, and the attempt does not count against its attempts. Some jobs cannot be put back, because how far they got is unknown: a `runOnce` job that had started, and a `LeaseLost.Fail` job whose code is still running 10 seconds after it was stopped. Each is failed instead, as `outcome-unknown`.
- A job the worker had taken but not yet started goes back on its queue, unrun.

A second press, or a second SIGTERM, stops the running job at once, without the drain's wait. Deliveries of one press that arrive within half a second of each other count as one press.

Once its job has settled, the worker returns, and the app's normal shutdown follows, bounded by `app.shutdown.timeoutMs` ([Graceful shutdown](../system/shutdown.md)). A press during that shutdown, after an earlier press, forces the exit, with code `1`.

### A drain after a fatal failure

A fatal failure in the worker's process — an uncaught exception, or an unhandled rejection when `app.unhandledRejections` is `'exit'` — starts the same drain, with one difference: a job still running at the drain's deadline is stopped through its abort signal but not put back on its queue. Its attempt is kept, its lease runs out, and the worker that reclaims it treats it as a job whose worker was lost ([Failures and retries — When a worker is lost](./failures-and-retries.md#when-a-worker-is-lost)). A job that causes the failure itself, put back without counting the attempt, would be run again for ever. The worker then exits with code `1` ([Uncaught failures — A queue worker](../system/uncaught-failures.md#a-queue-worker)).

### A `failed()` hook can hold a drain

A job that fails for the last time during a drain runs its `failed()` hook, and neither `worker.drainTimeout` nor a second press cuts a running hook short. So a hook holds the drain for up to its own deadline: the job's timeout, 5 minutes by default, or 60 seconds for a job with no timeout.

Keep a `failed()` hook small and quick. An orchestrator whose grace period must cover the drain has to allow for the longest hook, or it kills the worker during the hook with SIGKILL, and the job's row keeps its lease until it lapses and another worker reclaims it ([Running in production — Grace periods](./production.md#grace-periods)).

---

## How a worker ends

A worker that ends for any reason but a failure exits with code `0`, recycles included, so a process manager starts a fresh one without treating it as a crash. A worker a fatal failure stopped exits with code `1`, whatever else ended it, so it is treated as a crash.

| Why it ended | The `reason` it logs | Exit code |
|---|---|---|
| It was asked to stop: SIGTERM, Ctrl+C, or its supervisor went away | `stopped` | `0` |
| A [fatal failure](../system/uncaught-failures.md) in its process stopped it: an uncaught exception, or an unhandled rejection when `app.unhandledRejections` is `'exit'` | `stopped-after-fatal-failure` | `1` |
| It took `--max-jobs` jobs | `max-jobs` | `0` |
| It ran for `--max-seconds` | `max-runtime` | `0` |
| A job's code kept running 10 seconds after its attempt ended | `job-outlived-timeout` | `0`, or `1` when a fatal failure had stopped the worker |
| Its lease thread died, and its running job has settled | `lease-thread-lost` | `0` |
| It could not start, or could not go on: an unknown or `sync` connection, missing or mismatched tables, a lease thread that could not start, or a database the app had already closed | — | `1` |
| A press forced the exit during its shutdown, or the shutdown itself failed | — | `1` |
| An option outside its domain | — | `2` |
| Its lease thread killed it, past a deadline | — | none: SIGKILL |

When a stop after a fatal failure ends with a job's code still running, the worker's ending line names both causes: the job that outlived its attempt, and the fatal failure, with `stoppedAfterFatalFailure: true` in its context.

Each recycle and stop is logged on the `Queue` channel, with how many jobs the worker took from its queues (`jobsTaken`), how many it took from the framework's own (`frameworkJobsTaken`), and how long it ran. `--max-jobs` and `--max-seconds` are for recycling a worker on purpose, such as one whose memory grows over many jobs: each is counted per worker, never across workers.

---

## Checking a worker can start

`--check` boots the app and checks that a worker could start on its connection, then exits without taking a job:

```bash
bun voltis queue:work --check --connection=database
```

It checks the connection is a `database` one, its tables are installed and are the queue's, and the lease thread starts and reaches the database. It exits `0` when a worker could start, printing `A queue worker can start on the '<connection>' connection: its tables are ready and its lease thread reached the database.`, and `1` naming what would stop one.

A database that cannot be reached fails the check at once, with `QueueStoreUnreachableError`, where a worker would wait for it. That makes `--check` a deploy step: run it from the new release before stopping the old workers, as `queue:restart` does ([The supervisor](./supervisor.md#queuerestart)).

---

## Database outages

A worker that cannot reach its database does not exit. It logs a warning on the `Queue` channel and tries again, waiting 1 second after the first failure, doubling after each failure in a row, up to 30 seconds:

```
The queue worker could not reserve its next job on queue connection '<connection>', and takes no jobs until it can. It tries again in <n> ms, waiting longer after each failure in a row, up to 30000 ms.
```

- **A worker starting during an outage** waits the same way before its first job.
- **A job whose outcome cannot be recorded** is retried with the same backoff for up to one lease. After that the worker gives up on the job and records nothing for it: its lease lapses, and a worker reclaims it and decides what happens to it.
- **A lease renewal that fails** is logged as a warning, naming the job and how long its lease has left. The job keeps running. If renewals keep failing for a whole lease, another worker may reclaim the job while it still runs here.

What ends a worker instead is what waiting cannot fix: missing or mismatched tables, which only a deploy can create or reshape, and a database the app has already closed.

So a worker that is running is not always taking jobs. What that means for a health check is on [Running in production — Database outages and health checks](./production.md#database-outages-and-health-checks).

---

## Entry files

A worker's lease thread starts from the same entry file as the worker: the thread runs that file again, and the file must hand the thread over before it boots anything. The entries Voltis ships do:

- **`bun voltis queue:work`** hands over through the `voltis` command itself, whatever your `main.ts` does.
- **`bun main.ts queue:work`**, and the compiled bundle (`bun dist/main.compiled.js queue:work`), hand over through `app.runFromCommandLine()`, which a new app's `main.ts` calls.

A hand-written entry that boots the app without calling `runFromCommandLine()` would load every module a second time inside the worker, and could start a second HTTP server there. The boot is refused instead, on the lease thread, with `LeaseThreadBootRefusedError`:

```
A queue worker's lease thread tried to boot the application, and was refused. The thread re-runs the entry file that started the worker, and that file must hand the thread over before it boots anything; otherwise the thread would load every module again, and could start a second HTTP server. Call `app.runFromCommandLine()` from the entry file, or start the worker with `bun voltis queue:work`: both hand the thread over first.
```

The worker reports it as the reason of a `LeaseThreadStartError`, takes no job, and exits with code `1`. `queue:start` runs its workers from the app's entry, so it needs an entry that hands over too ([The supervisor — Which entry file runs](./supervisor.md#which-entry-file-runs)). [Serve and production](../console/serve-and-production.md#programmatic-entry-points) shows `runFromCommandLine()`.

---

## Logs

A worker logs on the `Queue` channel: as it starts taking jobs, as each job starts (at debug) and settles, as it reclaims a job another worker left, as it stops, and on every outage and renewal failure. Its lines about a job carry, in their context:

- `worker`: the worker's id, `<host>:<pid>:<random>`, which its leases also record;
- `job` and `jobId`: the job class's name and the job's id;
- `queue` and `attempt`;
- `waitMs`: how long the job waited for its first worker, from when it became available, so a `delay` is not counted.

Every line a job's own code logs, and its `failed()` hook's, carries the job's id as its request id, while the request-id processor is on, as it is by default. The worker's own lines about the job carry the id in their context instead, as `jobId`. So one job's lines can be found across a log file shared by a server and several workers by its id, and each worker's lines by its `worker` id.

Workers and the server can write to one log file, each rotating it in turn without losing or tearing a line: [Transports — Sharing a log file across processes](../logging/transports.md#sharing-a-log-file-across-processes).

Each worker is a process of its own, with its own database pools, plus one connection for its lease thread. [Running in production — Capacity](./production.md#capacity) adds those up.

---

## Related

- [The supervisor](./supervisor.md) — `queue:start`, which keeps workers running in the background and restarts one that crashes.
- [Running in production](./production.md) — process managers, grace periods and capacity for workers.
- [Failures and retries](./failures-and-retries.md) — what decides a retry or a failure, and what a reclaiming worker does with a job.
- [Connections and drivers](./connections-and-drivers.md) — the `worker.*` settings and the tables a worker takes jobs from.
- [Inspecting the queue](./inspecting-the-queue.md) — what is waiting, running and failed, and how long the oldest job has waited.
- [Transports](../logging/transports.md) — the log files workers share with the server.
- [Uncaught failures](../system/uncaught-failures.md) — the failures that stop a worker with exit `1`, and what is logged for each.
- [Mail — Queueing mail](../mail/queueing-mail.md) — the queue a queued mail goes on, and the worker that sends it.
