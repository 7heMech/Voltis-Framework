# Failures and retries

An attempt at a job fails when its `handle()` throws, when it passes its timeout, or when it cannot start at all because its class or its payload cannot be read. The job channel then decides what happens next: the job waits and is tried again, it fails, or it is dropped. A worker can also be lost while it runs a job, through a crash, a kill or a database it can no longer reach, and the worker that takes the job up afterwards decides from the job's options whether it runs again.

This page covers the exception chain that decides after a failed attempt, retries and their backoff, the `failed()` hook, a lost worker, and `runOnce` for work that must never start twice.

---

## At a glance

- **A failed attempt goes through an exception chain:** the job's own handler, then the handlers mapped in `bootstrap/JobKernel.ts`, then the framework's default, which retries while the job has attempts left and then fails it.
- **A handler decides with a `JobOutcome`:** `retry()`, `fail()` or `drop()`, or `null` to pass the failure to the next layer.
- **An attempt counts as soon as a worker takes the job,** so a job that keeps crashing its worker still uses up its attempts and stops.
- **A retry waits for the job's backoff:** 30 seconds after the first failure by default, doubling each time, up to an hour.
- **`failed()` runs once the job will not be retried,** and can run a second time after a crash, so it must be safe to run twice.
- **A lost worker's job is taken up again** once its lease lapses: run again by default (`LeaseLost.Retry`), or failed without running (`LeaseLost.Fail`).
- **`runOnce` starts `handle()` at most once,** whatever happens to the worker.
- **A failed job is kept** in the failed jobs table until `queue:retry` puts it back ([Inspecting the queue](./inspecting-the-queue.md#queueretry)).

---

## The exception chain

When an attempt fails, its error meets these layers, closest first:

1. **The job's own handler:** the class named by the job's `static exceptionHandler`.
2. **The `JobKernel` mappings:** the `exceptionHandlers` field of `bootstrap/JobKernel.ts`, whose shape [Kernels](../system/kernels.md#jobkernel) shows.
3. **The framework's default:** always last, and always decides.

A handler's `render()` returns a `JobOutcome` to decide, or `null` to pass the failure on:

| `render()` returns | What happens |
|---|---|
| `JobOutcome.retry()` | The job goes back on its queue and waits for its backoff before its next attempt. On the job's last attempt, it fails instead. |
| `JobOutcome.retry(Duration.ofMinutes(5))` | The same, waiting the time given instead of the backoff. |
| `JobOutcome.fail()` | The job fails now, whatever attempts it has left: its `failed()` hook runs, and it moves to the failed jobs table. |
| `JobOutcome.drop()` | The job is removed and nothing records it: no row in the failed jobs table or the finished jobs table, and no `failed()` hook. The worker logs an info line on the `Queue` channel saying the handler dropped it, beside whatever the handler's `report()` logged. |
| `null` | The next layer decides. |

The default retries while the job has attempts left, and fails it on its last. A retry asked for on the last attempt is a failure too, so no handler can keep a job running for ever.

The chain has the shape of the console's ([Exception handling](../console/exception-handling.md)) and of HTTP's, with a `JobOutcome` where they have an exit code or a response. Handlers live in the module's `Application/Jobs/Exceptions/`, since a job in `Application/` cannot import from `Interface/`.

### Mapping a handler in the `JobKernel`

A handler extends `JobExceptionHandler` from `voltis/job`. This one retries a job that a calendar provider rate limited, after the wait the provider asked for:

```typescript
// modules/Calendar/Application/Jobs/Exceptions/ProviderRateLimitedJobExceptionHandler.ts
import { Duration } from 'voltis/datetime';
import { ExceptionReport } from 'voltis/exceptions';
import { JobExceptionHandler, JobOutcome } from 'voltis/job';
import type { JobContext } from 'voltis/job';
import { ProviderRateLimitedException } from '@modules/Calendar/Application/Exceptions/ProviderRateLimitedException';

export class ProviderRateLimitedJobExceptionHandler extends JobExceptionHandler
{
    public override report(_error: unknown, context: JobContext): ExceptionReport
    {
        return ExceptionReport.warn(
            `Job '${context.jobName}' was rate limited on attempt ${context.attempt} of ${context.maxAttempts}.`
        );
    }

    public override async render(error: unknown, _context: JobContext): Promise<JobOutcome>
    {
        const providerWait = error instanceof ProviderRateLimitedException
            ? Duration.ofSeconds(error.retryAfterSeconds)
            : Duration.ofMinutes(5);

        return JobOutcome.retry(providerWait);
    }
}
```

It is mapped to the exceptions it handles in `bootstrap/JobKernel.ts`:

```typescript
// bootstrap/JobKernel.ts
import { JobKernelDefinition } from 'voltis/job';
import type { JobExceptionHandlerMapping } from 'voltis/job';
import { ProviderRateLimitedException } from '@modules/Calendar/Application/Exceptions/ProviderRateLimitedException';
import { ProviderRateLimitedJobExceptionHandler } from '@modules/Calendar/Application/Jobs/Exceptions/ProviderRateLimitedJobExceptionHandler';

export class JobKernel extends JobKernelDefinition
{
    protected override readonly exceptionHandlers: readonly JobExceptionHandlerMapping[] = [
        { exceptions: [ProviderRateLimitedException], handler: ProviderRateLimitedJobExceptionHandler },
    ];
}
```

A mapping covers every job and every queued listener. The handler that runs is the one mapped to the closest registered ancestor of the thrown error, as on every channel, so mapping a base class claims its whole family, and mapping one class twice fails the boot with `DuplicateExceptionMappingError`. Handlers are resolved through the container, in the attempt's request scope, so they can inject services.

### A job's own handler

A job names a handler of its own with its `exceptionHandler` static. It gets every failure of that job first, before the `JobKernel` mappings, and subclasses inherit it:

```typescript
// Illustrative — a static on a job class
public static override readonly exceptionHandler = ChargeInvoiceJobExceptionHandler;
```

Because it sees every failure of its job, it usually checks what it was given and returns `null` for anything it does not handle. It does not run when the attempt failed because the job's class or its payload could not be read, since no job was prepared for that attempt, so the `JobKernel` mappings are the first layer there.

### Reporting

Each failure is logged once, by the first handler whose `report()` runs, as on every channel ([The single-log-entry rule](../core-concepts/exception-handling.md#the-single-log-entry-rule)), and every entry goes on the `Queue` channel naming the job, its id, the attempt, the queue, the connection and the worker, never the payload. With no handler of yours reporting, the default logs at warn while the job will be retried, and at error on its last attempt:

```
Job '<name>' failed on attempt <attempt> of <maxAttempts>, so it will be retried: <message>
Job '<name>' failed on its last attempt, <attempt> of <maxAttempts>, so it will not be retried: <message>
```

The entry's context holds the error itself, so the log writes its stack, its own fields and its cause chain ([Error serialisation](../logging/formatters.md#error-serialisation)).

The base `report()` a handler inherits logs at error level, whatever the outcome. A handler that retries usually overrides `report()` to log at warn, as the example above does, and a job's own handler, which sees every failure of its job, may want to choose the level by what it was given. `ExceptionReport.suppress()` logs nothing at all, the default's entry included.

### A handler that fails

A handler that throws, while it is resolved, in `report()` or in `render()`, never replaces the job's own failure. The crash is logged at error level beside the original error, and the next layer decides. A job's own handler that crashes logs `A job's exception handler crashed, so the next layer decides.`, and a `JobKernel` mapping's logs `A job exception handler crashed, so the framework default decides.`

`JobOutcome.retry()` given a wait it cannot honour, one that is not a `Duration`, has no fixed length (months or years) or is negative, throws `InvalidJobOutcomeError`, which counts as such a crash.

---

## Retries and backoff

- **An attempt counts when a worker takes the job,** before any of its code runs. A job that crashes its worker uses an attempt each time, and stops once they are used ([When a worker is lost](#when-a-worker-is-lost)). A job a stopping worker puts back is the exception: it does not use an attempt ([Workers — Stopping a worker: the drain](./workers.md#stopping-a-worker-the-drain)). A worker a fatal failure stopped puts nothing back, so a job it had to stop keeps its attempt ([Workers — A drain after a fatal failure](./workers.md#a-drain-after-a-fatal-failure)).
- **`maxAttempts` is how many attempts a job gets in all,** 3 by default (`jobs.maxAttempts`), set on the call, the job class or `config/queue.ts` ([Queueing — Options](./queueing.md#options)).
- **The backoff is how long the job waits after a failed attempt** before a worker can take it again, set the same ways, from `Backoff.fixed()` or `Backoff.exponential()` ([Queueing — Backoff](./queueing.md#backoff)).

```typescript
// Illustrative — statics on a job class
public static override readonly maxAttempts: number = 5;
public static override readonly backoff: Backoff = Backoff.exponential({
    from: Duration.ofSeconds(30),
    upTo: Duration.ofMinutes(15),
});
```

The default, `jobs.backoff`, waits 30 seconds after the first failed attempt, then 1 minute, then 2, and so on, up to an hour. A handler's `JobOutcome.retry(wait)` replaces the backoff for that one retry.

The wait runs from the end of the failed attempt, and is stored on the job's row as the time it becomes available again, not kept as a timer, so a retry hours away survives every worker restarting. Until then `queue:stats` counts the job as delayed. [Workers](./workers.md#how-a-worker-picks-its-next-job) explains where a retried job joins its queue's line.

The next attempt can see why the last one failed: `this.context.previousErrorMessage` holds the message of the error the previous failed attempt ended with. It is `null` on a first attempt, and after a stopping worker put the job back. `this.context.attempt` is the attempt's number, the first being 1, and `this.context.maxAttempts` how many the job has.

---

## The `failed()` hook

A job's `failed(error)` runs once the job will not be retried: its last attempt failed, a handler returned `JobOutcome.fail()`, or the worker running it was lost and it will not run again, when the hook receives a [`JobWorkerLostError`](#jobworkerlosterror). It does not run for a job that is retried or dropped, so cleanup after each attempt belongs in `handle()`, in a `try` and `finally`.

```typescript
// modules/Billing/Application/Jobs/RenderInvoicePdfJob.ts
import { JobWorkerLostError } from 'voltis/job';
import { Job } from '@shared/Application/Jobs/Job';
import type { InvoiceDocumentsInterface } from '@modules/Billing/Application/Contracts/InvoiceDocumentsInterface';

export class RenderInvoicePdfJob extends Job<{ invoiceId: string }>
{
    public constructor(private readonly documents: InvoiceDocumentsInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.documents.render(this.payload.invoiceId, this.context.signal);
    }

    public override async failed(error: unknown): Promise<void>
    {
        // Keyed by the job's id, so running this hook a second time records nothing new.
        await this.documents.markRenderFailed(this.payload.invoiceId, {
            jobId: this.context.jobId,
            workerWasLost: error instanceof JobWorkerLostError,
        });
    }
}
```

How it runs:

- **On a fresh instance, in a request scope of its own.** Its constructor's dependencies are injected again, and nothing `handle()` set on its instance carries over. `this.payload` and `this.context` are set, the context being the final attempt's.
- **Only while the worker still holds the job.** The worker confirms its lease on the job first, and runs no hook once the lease is lost: the worker that reclaims the job decides what happens to it then.
- **Under a deadline of its own:** the job's timeout, or 60 seconds for a job with no timeout. `this.context.signal` fires at that deadline. Stopping a worker does not cut a running hook short ([Workers — A `failed()` hook can hold a drain](./workers.md#a-failed-hook-can-hold-a-drain)).
- **Its failure changes nothing.** A hook that throws or passes its deadline is logged at error level, and the job's failure stands:

  ```
  A failed job's failed() hook threw. The job's failure stands.
  A failed job's failed() hook passed its timeout. The job's failure stands.
  ```

- **It is skipped when the job's class or payload cannot be read,** as when its class has moved, with a warning naming the job: `A failed job's failed() hook was skipped: its class or payload could not be read.`

Once the hook has returned, the job moves to the failed jobs table, and the worker logs `` Job '<name>' failed and will not be retried. It is recorded as a failed job, which `queue:failed` lists. ``

### It can run more than once

The guarantees come first: the hook runs only on a job's final failure, and only while the worker still holds the job. It can still run twice:

- **A worker that crashes, or cannot reach the database, after the hook ran** and before it moved the job to the failed jobs table leaves the job in the jobs table.
- **A worker whose lease is lost while the hook runs,** which takes renewals failing for a whole lease, leaves the job the same way.

Another worker reclaims the job once its lease lapses. When the job's attempts are used, or it declares `LeaseLost.Fail`, or it is `runOnce`, that worker fails it without running it and runs `failed()` again, this time with `JobWorkerLostError`. Otherwise, as when a handler failed the job with attempts left, that worker runs the job again, and it may now finish.

So write `failed()` to be safe to run twice, keyed by `this.context.jobId`: the job's id is the same on every attempt, in each run of the hook, and after `queue:retry`.

**The attempt number never passes `maxAttempts`.** A worker that reclaims a job only to fail it without running it adds no attempt, so in `failed()` after the worker running a job's last attempt was lost, `this.context.attempt` is that last attempt: a job with 3 attempts sees attempt 3. The failed jobs table records the same count. A `runOnce` job always sees attempt 1.

---

## When a worker is lost

A worker holds the job it runs by a lease, `worker.lease` (60 seconds by default), which the worker's lease thread renews while the job runs ([Workers — The lease and the lease thread](./workers.md#the-lease-and-the-lease-thread)). A worker that crashes, is killed, or cannot reach the database stops renewing, and so does one a [fatal failure](../system/uncaught-failures.md) stopped while its job was still running. Once the lease lapses, the next worker looking for a job reclaims it. A reclaim that runs the job again counts as its next attempt, and one that fails it without running it adds none. Nobody knows how far the job got, so the reclaiming worker decides by the job's options, in this order:

| The job | The worker that reclaims it |
|---|---|
| Is `runOnce` | Decides as [`runOnce`](#running-at-most-once-runonce) says |
| Was on its last attempt | Fails it without running it, as `outcome-unknown`; `failed()` gets `JobWorkerLostError` with the reason `attempts-used` |
| Declares `LeaseLost.Fail` | Fails it without running it, as `outcome-unknown`; the reason is `lease-lost` |
| Declares `LeaseLost.Retry`, the default | Runs it again as its next attempt, logging a warning that names the worker it was reclaimed from |

`onLeaseLost` is set on the call, the job class or `config/queue.ts` (`jobs.onLeaseLost`):

```typescript
// Illustrative — a static on a job class
public static override readonly onLeaseLost: LeaseLost = LeaseLost.Fail;
```

`LeaseLost.Fail` suits a job that is safe to retry when it knows it failed, since an error it throws is still retried while attempts remain, but not when nobody knows whether it did its work.

**Outcome unknown.** A job failed this way is recorded with `failure_kind` `outcome-unknown`: its worker was lost after it may have started, so it may have done its work. `queue:failed --unknown` lists these, and each is worth checking before `queue:retry` puts it back ([Inspecting the queue](./inspecting-the-queue.md#queuefailed)).

**A stopping worker.** A worker that has to stop its running job, because its drain ran out of time or it was told to stop at once, puts the job back without using an attempt, except a `runOnce` job that had started, and a `LeaseLost.Fail` job whose code is still running 10 seconds after it was told to stop: each of those is failed as `outcome-unknown` ([Workers — Stopping a worker: the drain](./workers.md#stopping-a-worker-the-drain)).

**A lease lost while the job is still running.** When a worker's renewals fail for a whole lease, another worker may reclaim the job while it still runs. The first worker then stops the job through its signal and records nothing, leaving the job to the worker that reclaimed it.

---

## Running at most once: `runOnce`

A job whose work must never start twice declares `runOnce`:

```typescript
// modules/Payouts/Application/Jobs/SendPayoutJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import type { PayoutGatewayInterface } from '@modules/Payouts/Application/Contracts/PayoutGatewayInterface';

export class SendPayoutJob extends Job<{ payoutId: string }>
{
    public static override readonly runOnce: boolean = true;

    public constructor(private readonly gateway: PayoutGatewayInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        // The job's id stays the same through queue:retry, so a forced retry sends the same key.
        await this.gateway.send(this.payload.payoutId, { idempotencyKey: this.context.jobId });
    }
}
```

- **`handle()` starts at most once,** through crashes, lapsed leases, failed attempts and stopping workers. Before it starts, the worker claims the job's one start on its row, in a statement its lease guards, and a worker that cannot make that claim does not run the job.
- **It belongs to the class,** since whether running twice is safe depends on what the job does, not on who queues it.
- **It means one attempt and `LeaseLost.Fail`.** A `maxAttempts` other than 1, or `LeaseLost.Retry`, given beside it on the call or the class is refused when the job is queued, with `QueueOptionInvalidError` naming the option. The defaults in `config/queue.ts` never contradict it.
- **A started job whose worker is lost is failed without running again,** as `outcome-unknown`, its `failed()` hook receiving `JobWorkerLostError` with the reason `run-once-started`.
- **A job whose worker was lost before it started is taken up again,** since it never ran, up to 5 times. The worker that reclaims it a sixth time fails it without running it, recorded as `failed`, with the reason `run-once-reclaims-used`: each reclaim means a worker was lost between taking the job and starting it, which is worth a look.
- **A failure is final.** A handler's `JobOutcome.retry()` is a failure, since the job has one attempt.
- **`queue:retry` leaves it in the failed jobs table** unless `--force` is given, which names the risk ([Inspecting the queue](./inspecting-the-queue.md#queueretry)). A forced retry still starts at most once from there.

**At most once is not exactly once.** A worker lost just after the job's work cannot be told apart from one lost just before it, so a `runOnce` job can fail as `outcome-unknown` having done its work, or having done none of it. To make the work itself safe to repeat, give the system that carries it out a key it can refuse a second request by, such as the job's id, as `SendPayoutJob` does, or record that the work was done in the same database transaction as the work itself, so a second run can see it.

---

## At least once, by default

Every job that is not `runOnce` is delivered at least once. A worker can finish a job's work and be lost before it records that the job finished, and under `LeaseLost.Retry` the worker that reclaims the job runs it again. A worker whose lease lapses while its job still runs can leave the job running in two places for a moment. So write a job to be safe to run twice:

- **Check before acting:** look for what the job would create before creating it, and skip work already done.
- **Write with upserts or unique keys,** so a second run changes nothing.
- **Use `this.context.jobId` as an idempotency key** with any external system that accepts one: it is the same on every attempt of the job.

---

## Errors an attempt meets

Every class is listed with its message and fields on [Errors](./errors.md). These are the ones that shape what happens to a job.

### `JobTimedOutError`

An attempt that passes its timeout ends with `JobTimedOutError`. It goes through the exception chain like any thrown error, so by default the job is retried while it has attempts left. The attempt's signal fires with it as the reason, and the attempt's request scope ends, so any ORM work the job's code tries afterwards, a `commit()` included, is refused. What a worker does about code that keeps running past its timeout is on [Workers — Timeouts](./workers.md#timeouts).

### `JobWorkerLostError`

What `failed()` receives when a worker running the job was lost, or stopped, and the job will not run again. Its `reason` says why:

| `reason` | The job |
|---|---|
| `attempts-used` | Was on its last attempt, and may have done its work |
| `lease-lost` | Declares `LeaseLost.Fail`, and may have done its work |
| `run-once-started` | Is `runOnce` and had started, so may have done its work |
| `run-once-reclaims-used` | Is `runOnce` and never started, after more reclaims than it is allowed |

A job failed for `run-once-reclaims-used` never ran, so it is recorded in the failed jobs table as `failed`; the other reasons are recorded as `outcome-unknown`.

### `JobClassNotFoundError` during a deploy

During a rolling deploy, a worker still on the old code can take a job that only the new code knows: a new job class, or one that moved. Its attempt fails with `JobClassNotFoundError`, an ordinary failed attempt, so the job goes back on its queue and a worker on the new code picks it up while the job has attempts left. A job with no attempts left, or a `runOnce` job, fails instead. Moving or renaming a job class strands the jobs waiting under its old place in the same way ([Jobs — Moving or renaming a job class](./jobs.md#moving-or-renaming-a-job-class)).

---

## Queued listeners

A delivery to a [queued listener](../events/events-and-listeners.md#queued-listeners) fails, retries and lands in the failed jobs table as a job does, through the same chain, with these differences:

- **A listener has no `exceptionHandler` static,** so the `JobKernel` mappings are its first layer. In a handler, `context.jobName` names the listener.
- **A listener has no `failed()` hook.** Its final failure is recorded in the failed jobs table, and nothing else runs.

---

## Framework jobs

The framework's own jobs, such as the hourly prune of finished jobs, fail and retry as an app's do, through the same chain, the app's `JobKernel` mappings included. A mapping that matches what a framework job throws decides for it too: a handler mapped to `JobError` also claims a framework job that passes its timeout, and a catch-all such as `{ exceptions: [JobError, QueueError], handler }` claims every error of the Job and Queue modules ([Errors — Catching both families](./errors.md#catching-both-families)). They show in the failed jobs table and the commands marked as the framework's ([Inspecting the queue](./inspecting-the-queue.md#how-queued-work-shows)).

**A queued mail is the framework job an app's mappings meet most.** Its own handler fails a mail the mail server refused permanently, at once, and passes every other failure on, so the app's mappings decide the rest: a mapping that matches `MailTransportError`, or the `MailError` family, decides that attempt. Whatever a mapping answers, the mail's own reporting follows the outcome: `retry()` tries it again while it has attempts left, `fail()` runs its `failed()` hook, which dispatches `MailFailedEvent` and writes its history row, and `drop()` removes it with neither, since a dropped job's `failed()` never runs ([Mail — Queueing mail](../mail/queueing-mail.md)).

---

## Related

- [Inspecting the queue](./inspecting-the-queue.md) — the failed jobs table, `queue:failed`, `queue:retry` and the outcome-unknown jobs.
- [Workers](./workers.md) — leases, timeouts, the drain, and what a worker does with code that outlives its attempt.
- [Jobs](./jobs.md) — the statics that set a job's attempts, backoff and handler, and moving a job class safely.
- [Kernels](../system/kernels.md#jobkernel) — the `JobKernel` file the mappings are declared in.
- [Exception handling](../core-concepts/exception-handling.md) — the `report()` contract every channel's handlers share.
- [Errors](./errors.md) — every error a job and the queue raise.
- [Mail — Queueing mail](../mail/queueing-mail.md) — the retries a queued mail gets, and the failures its own handler decides.
- [Uncaught failures](../system/uncaught-failures.md) — a worker stopped by a failure no handler caught, and why its stopped job keeps its attempt.
