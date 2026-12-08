# Jobs and Queues

Some work should not happen inside the request that asks for it: booking a delivery with a courier, rendering a report, calling a slow provider. A **job** says what should happen, with the plain data it needs. The **queue** decides when and where it runs: at once, inside the call, or later, in a separate worker process that takes jobs one at a time and retries the ones that fail.

Delivery is at least once. A worker can crash, or lose its hold on a job, after the job's work is done and before that is recorded, so another worker runs it again. Write a job so that running it twice does no harm, or declare it `runOnce`, which trades that for at most once ([Failures and retries — Running at most once](./failures-and-retries.md#running-at-most-once-runonce)).

---

## At a glance

- **A job is a class with a payload of plain data.** It extends the app's shared `Job` base, takes services through its constructor and its `handle()`, and reads its data as `this.payload`. See [Jobs](./jobs.md).
- **`await this.queue(Job, payload)` queues one,** from any base that runs application work, the `Queue` facade or the `queue()` helper. See [Queueing](./queueing.md).
- **A job exists only if every transaction around the call stands.** Inside a transaction it goes in with it, or waits for its COMMIT, so a rollback drops it. See [Queueing — Queueing inside a transaction](./queueing.md#queueing-inside-a-transaction).
- **A connection's driver decides where a job runs.** The `sync` driver runs it at once, inside the call; the `database` driver stores it for a worker. See [Connections and drivers](./connections-and-drivers.md).
- **Any number of workers is safe.** Each job is taken by one worker at a time, and a job whose worker crashed is taken up again once its lease lapses. See [Workers — How a worker picks its next job](./workers.md#how-a-worker-picks-its-next-job).
- **A failed attempt is retried** while the job has attempts left, then the job lands in the failed jobs table, where `queue:retry` can put it back. See [Failures and retries](./failures-and-retries.md).
- **Scheduled jobs run once per run,** however many workers are running. See [Scheduling — How runs are queued](./scheduling.md#how-runs-are-queued).
- **Each attempt runs as a request of its own,** with its own scope and unit of work, and its reads go to the write side, since a job is usually queued because of a write. See [Where jobs run](./where-jobs-run.md).
- **An email needs no job class.** The Mail module's `queue()` queues a mail as a job of the framework's own, on the app's queue. See [Mail — Queueing mail](../mail/queueing-mail.md).

---

## The drivers

| | `sync` | `database` |
|---|---|---|
| **Where a job runs** | Inside the call that queues it, in the same process | In a worker process, `queue:work` |
| **When** | At once (a `delay` is ignored, with a warning) | When a worker takes it, after any `delay` |
| **Attempts** | One: a failure comes back to the caller | As many as the job allows, with a backoff between them |
| **Needs** | Nothing | The queue's tables, and a worker running |
| **Schedules** | Not run | Run by every worker, once per run |
| **For** | Development, tests, and apps with nothing slow to do | Production work that should not hold up a request |

A new app's `config/queue.ts` uses `sync` by default and reads `QUEUE_CONNECTION` from the environment, so moving to workers is a setting, not a code change: install the tables, set `QUEUE_CONNECTION=database`, and start a worker. See [Connections and drivers — The config file](./connections-and-drivers.md#the-config-file).

---

## A quick tour

A job books an order's delivery with the courier, whose API can be slow:

```typescript
// modules/Orders/Application/Jobs/BookOrderDeliveryJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import type { CourierInterface } from '@modules/Orders/Application/Contracts/CourierInterface';

export class BookOrderDeliveryJob extends Job<{ orderId: string }>
{
    public constructor(private readonly courier: CourierInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.courier.bookDelivery(this.payload.orderId, this.context.signal);
    }
}
```

The handler that places the order queues it once the order is written:

```typescript
// Illustrative — PlaceOrderHandler.handle
this.orders.stage(order);
await this.commit();

await this.queue(BookOrderDeliveryJob, { orderId: order.getId() });
```

Under `sync` the delivery is booked before `queue()` resolves. To run it in the background instead, create the queue's tables once, point the app at the `database` connection, and start a worker:

```bash
bun voltis queue:install-tables --connection=database
```

```bash
QUEUE_CONNECTION=database bun voltis queue:work
```

[`queue:stats`](./inspecting-the-queue.md#queuestats) then shows what is waiting, running and failed, and how long the oldest job has waited.

---

## The commands

| Command | Does | Page |
|---|---|---|
| `queue:install-tables` | Creates the tables a database connection keeps its jobs in; `--print` shows the SQL | [Connections and drivers](./connections-and-drivers.md#installing-the-tables) |
| `queue:work` | Runs one worker in the foreground; `--check` checks one could start | [Workers](./workers.md#running-a-worker) |
| `queue:start` | Starts N workers in the background, under a supervisor that restarts them | [The supervisor](./supervisor.md#queuestart) |
| `queue:stop` | Stops them, letting their running jobs finish | [The supervisor](./supervisor.md#queuestop) |
| `queue:restart` | Checks new workers can start, then stops the running ones and starts them again | [The supervisor](./supervisor.md#queuerestart) |
| `queue:status` | Shows the workers `queue:start` started, and each one's state | [The supervisor](./supervisor.md#queuestatus) |
| `queue:stats` | Shows what a connection holds now: waiting, running, failed, scheduled | [Inspecting the queue](./inspecting-the-queue.md#queuestats) |
| `queue:failed` | Lists failed jobs | [Inspecting the queue](./inspecting-the-queue.md#queuefailed) |
| `queue:retry` | Puts failed jobs back on their queues: by id, every one of a class, or all | [Inspecting the queue](./inspecting-the-queue.md#queueretry) |

---

## Where the files live

```tree
bootstrap/
  JobKernel.ts                      ← the job channel's exception handler mappings
config/
  queue.ts                          ← connections, and the defaults a job gets
shared/
  Application/
    Jobs/Job.ts                     ← the app's base for jobs
  SharedModule.ts                   ← schedule(): app-wide scheduled jobs
modules/Orders/
  OrdersModule.ts                   ← schedule(): the module's scheduled jobs
  Application/
    Jobs/
      BookOrderDeliveryJob.ts       ← jobs, named <Name>Job
      Exceptions/
        DeliveryJobExceptionHandler.ts ← a job's own exception handler
```

A job class extends `shared/Application/Jobs/Job.ts`, never the framework's `Job` directly, so app-wide job conventions have one home. Every new app ships it ([Project structure](../getting-started/project-structure.md)).

`voltis/queue` exports the `Queue` facade, the `queue()` helper, `QueueManager`, the queue's errors, `JobFailureKind`, and the types `config/queue.ts` and the `schedule()` hook are written against. `voltis/job` exports what a job's code uses, `Backoff`, `LeaseLost`, `JobOutcome`, `JobContext`, `JobExceptionHandler` and the job's errors, and `JobKernelDefinition`, which `bootstrap/JobKernel.ts` extends. The `Job` base comes from `voltis/application`.

---

## What it is not

Each of these is *Not yet implemented*, with what to do today:

- **Not a test fake.** `Queue.fake()`, to assert that a job was queued without running it, does not exist yet. Keep jobs thin and test their logic where it lives ([Testing](./testing.md#asserting-that-a-job-was-queued)).
- **Not a generator.** `create:job` does not exist yet: write the class by hand, as on [Jobs](./jobs.md#writing-a-job).
- **No command queues a job by name.** `queue:push` does not exist yet: write an app command whose `handle()` queues the job ([Jobs](./jobs.md#queueing-a-job-from-the-command-line)).
- **Not unique jobs.** Two `queue()` calls are two jobs, even for the same work: guard against doing the work twice inside the job, keyed by its data.
- **No stable names for moved classes.** A job is found again by its class's place in the code, so moving or renaming a job class strands the jobs already waiting under the old place: let the queue drain first ([Jobs](./jobs.md#moving-or-renaming-a-job-class)).
- **One job at a time per worker.** Run more workers for more throughput ([Workers](./workers.md)).
- **No rate limits.** A job calling a rate-limited API retries on the API's refusal, using an attempt each time: an exception handler can wait as long as the API asks before the retry ([Failures and retries](./failures-and-retries.md#mapping-a-handler-in-the-jobkernel)).
- **Not an outbox.** A job that waits for a transaction's COMMIT is pushed once the COMMIT stands, so a process that dies between the two loses it. A job that joins the transaction has no such gap ([Queueing — After the COMMIT](./queueing.md#after-the-commit)).
- **No custom drivers, and no Redis or SQS driver.** `sync` and `database` are the drivers there are ([Connections and drivers](./connections-and-drivers.md#drivers-not-yet-implemented)).
- **No command deletes failed jobs.** They are kept until the app removes them, with the SQL on [Inspecting the queue](./inspecting-the-queue.md#failed-jobs-are-kept).

---

## Reading order

1. [Jobs](./jobs.md) — writing a job class: its payload, its context, its statics, and where it lives.
2. [Queueing](./queueing.md) — the ways to queue, the options, what a payload may hold, and queueing inside transactions.
3. [Connections and drivers](./connections-and-drivers.md) — `config/queue.ts`, the `sync` driver, and the `database` driver with its tables.
4. [Workers](./workers.md) — `queue:work`: how a worker takes, runs and finishes jobs, timeouts, the drain, and logs.
5. [The supervisor](./supervisor.md) — `queue:start`, `queue:stop`, `queue:restart` and `queue:status`.
6. [Failures and retries](./failures-and-retries.md) — the exception chain, backoff, `failed()`, a lost worker, and `runOnce`.
7. [Inspecting the queue](./inspecting-the-queue.md) — the tables as a history, `queue:failed`, `queue:retry` and `queue:stats`.
8. [Scheduling](./scheduling.md) — the `schedule()` hook, its builder, time zones, and how runs are queued.
9. [Where jobs run](./where-jobs-run.md) — a job's request scope, its unit of work, its reads, and what it may carry.
10. [Running in production](./production.md) — process managers, grace periods, capacity and deploys.
11. [Testing](./testing.md) — testing jobs, queued listeners and the code that queues them.
12. [Errors](./errors.md) — every error the queue and its jobs raise, and the ones other modules raise for queued work.

---

## Related

- [The application layer](../core-concepts/application-layer.md) — the bases that carry `queue()` and the commit methods.
- [Events and listeners](../events/events-and-listeners.md) — queued listeners, whose deliveries run as jobs.
- [Kernels](../system/kernels.md) — the `JobKernel` file, where the job channel's exception handlers are mapped.
- [Modules](../core-concepts/modules.md) — the lifecycle the `schedule()` hook is part of.
- [Transactions](../database/transactions.md) — the transactions a queued job stands or falls with.
- [Mail — Queueing mail](../mail/queueing-mail.md) — queueing a mail, which the Mail module runs as a job of its own.
