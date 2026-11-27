# Jobs

A job class says what should happen in the background: the work itself, the services it needs, and how it is retried when it fails. A job is one queued piece of that work, the class with the payload it was queued with. This page covers writing the class; [Queueing](./queueing.md) covers putting a job on its queue.

---

## Writing a job

A job class lives in its module's `Application/Jobs/`, is named with a `Job` suffix, and extends the app's shared `Job`, typed to the payload it carries:

```typescript
// modules/Billing/Application/Jobs/RenderInvoicePdfJob.ts
import { Duration } from 'voltis/datetime';
import { Backoff } from 'voltis/job';

import { Job } from '@shared/Application/Jobs/Job';
import type { InvoiceRendererInterface } from '@modules/Billing/Application/Contracts/InvoiceRendererInterface';
import type { InvoiceRepositoryInterface } from '@modules/Billing/Application/Contracts/InvoiceRepositoryInterface';

export class RenderInvoicePdfJob extends Job<{ invoiceId: string }>
{
    public static override readonly queue = 'documents';
    public static override readonly timeout = Duration.ofMinutes(10);
    public static override readonly backoff = Backoff.fixed(Duration.ofMinutes(1));

    public constructor(private readonly invoices: InvoiceRepositoryInterface)
    {
        super();
    }

    public async handle(renderer: InvoiceRendererInterface): Promise<void>
    {
        const invoice = await this.invoices.findOrFail(this.payload.invoiceId);

        invoice.attachPdf(await renderer.render(invoice, this.context.signal));
        this.invoices.stage(invoice);

        await this.commit();
    }
}
```

- **`Job<PayloadType>` types the payload,** the plain data the job reads as `this.payload`. The call that queues the job must pass data of that type ([Queueing](./queueing.md)).
- **`handle()` is the work.** It may be synchronous or asynchronous. When it returns, the attempt has finished; when it throws, the attempt has failed, and the job's exception chain decides whether it is retried ([Failures and retries](./failures-and-retries.md#the-exception-chain)).
- **The statics are the job's defaults:** the queue it goes on, how long an attempt may run, how long it waits between attempts ([The statics](#the-statics)).
- **Extend `@shared/Application/Jobs/Job`,** never `voltis/application`'s `Job` directly, so app-wide job conventions have one home. Every new app ships the shared base.

No generator writes a job class yet: `create:job` is *Not yet implemented*, so write the class by hand, in the shape above.

A job that carries nothing leaves the type out. Its payload is then `null`, and it is queued with the class alone:

```typescript
// modules/Billing/Application/Jobs/PruneDraftInvoicesJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import type { DraftInvoicePrunerInterface } from '@modules/Billing/Application/Contracts/DraftInvoicePrunerInterface';

export class PruneDraftInvoicesJob extends Job
{
    public async handle(drafts: DraftInvoicePrunerInterface): Promise<void>
    {
        await drafts.pruneAbandoned(this.context.signal);
    }
}
```

```typescript
// Illustrative — inside a handler
await this.queue(PruneDraftInvoicesJob);
```

---

## Dependencies

A job takes its services the way a command does, through its constructor and through `handle()`:

- **The constructor's parameters** are resolved by the container.
- **`handle()`'s parameters** are resolved by their declared types too, so a service only `handle()` needs can be asked for there. A parameter typed `JobContext` receives the attempt's context, the same object as `this.context`.
- **Each attempt builds a fresh instance,** and so does the `failed()` hook. Nothing a job sets on itself in one attempt is there in the next.

These rules follow from how a job is built:

- **A job class must be transient.** Its payload and its context live on its instance, so each attempt needs one of its own. A job class bound as a singleton or request-scoped is refused when it is queued, and again when it runs, with `InvalidJobClassError` (`not-transient`): remove the binding.
- **The constructor must not read `this.payload` or `this.context`.** The framework sets both once the instance is built, before `handle()` or `failed()` runs.

A `handle()` that takes parameters must be declared on the job class itself. The container reads parameters only off a class's own methods, so a `handle()` inherited from a base class, taking parameters, fails each attempt with `InvalidJobClassError` (`unreadable-handle-parameters`). One taking none can be inherited.

A job class is resolved when an attempt runs, so a wiring error below it, such as a contract with no binding, fails that attempt rather than the boot. The exception is a job a module's `schedule()` hook declares: the boot checks its dependencies, as it does a listener's ([Scheduling — What is checked at boot](./scheduling.md#what-is-checked-at-boot)).

---

## The payload — `this.payload`

`this.payload` is the data the job was queued with, typed by `PayloadType`. It is plain data, read back from where the queue stored it, so a job reads what a payload can hold: plain objects, arrays, strings, finite numbers, booleans, `null`, and the datetime values `Instant`, `LocalDateTime`, `LocalDate` and `LocalTime`. Anything else is refused at the push, before the job exists: these are the framework's [plain-data rules](../utilities/plain-data-codec.md). [Queueing — What a payload may hold](./queueing.md#what-a-payload-may-hold) has every rule, and the small changes a payload goes through on its way back.

Carry ids, and load what the job works on inside `handle()`: a row read when the job was queued may have changed by the time it runs, and an object the ORM handed out belongs to the request that read it ([Where jobs run — What a job carries](./where-jobs-run.md#what-a-job-carries)).

---

## The attempt's context — `this.context`

`this.context` is the attempt's `JobContext`, the job channel's sibling of an HTTP request's `Context` and a command's `CommandContext`:

| Field | Holds | Use it for |
|---|---|---|
| `jobName` | The job class's name, as its source declares it, which a production build does not change | Log lines and messages |
| `jobId` | The job's id, the same on every attempt, and kept when `queue:retry` puts a failed job back | An idempotency key: a payment provider, or a table of your own, can refuse a second run of the same job |
| `attempt` | This attempt's number, the first being 1 | Deciding what to do on a later attempt. In `failed()` after a worker was lost, it is the attempt that worker was running ([Failures and retries](./failures-and-retries.md#it-can-run-more-than-once)) |
| `maxAttempts` | How many attempts the job has | Telling whether this attempt is the last |
| `queue` | The queue the job was taken from | Log lines |
| `connection` | The queue connection it was taken from | Log lines |
| `queuedAt` | When the job was queued, the same on every attempt | Work that may have gone stale. A job with a `delay` was queued before its delay began, so this says how old the work is, not how long it waited for a worker |
| `signal` | An `AbortSignal` that fires when this attempt should stop: it passed its timeout, its worker is stopping and the time it allows the job has run out, its worker was told to stop at once, or its worker lost the job's lease | Passing to whatever the job awaits, or checking in a long loop, so the job stops when asked ([Workers — Timeouts](./workers.md#timeouts)) |
| `previousErrorMessage` | Why the previous attempt failed, or `null` on a first attempt | Deciding how to try again |

```typescript
// Illustrative — inside a job's handle()
if (this.context.queuedAt.isBefore(Clock.now().minus(Duration.ofHours(1))))
{
    return;   // a reminder more than an hour old is no longer worth sending
}

await this.payments.capture(this.payload.orderId, {
    idempotencyKey: this.context.jobId,
    signal: this.context.signal,
});
```

The context also carries a state map for the attempt — `set()`, `get()`, `has()`, `delete()`, and `state`, the `Map` itself — which the job and its exception handlers share. Each attempt starts with an empty one.

---

## The statics

A job class declares its defaults as statics. The call that queues a job can override most of them, and `config/queue.ts` fills in what neither declares ([Queueing — Options](./queueing.md#options)):

| Static | Sets | Behaviour on |
|---|---|---|
| `queue` | The queue the job goes on | [Workers](./workers.md#how-a-worker-picks-its-next-job), which choose the queues they take from |
| `connection` | The queue connection it goes on, a name from `config/queue.ts` | [Connections and drivers](./connections-and-drivers.md#several-connections) |
| `maxAttempts` | How many attempts it gets | [Failures and retries](./failures-and-retries.md#retries-and-backoff) |
| `backoff` | How long it waits between attempts, a `Backoff` | [Queueing](./queueing.md#backoff) |
| `timeout` | How long one attempt may run, a `Duration`, or `null` for no limit | [Workers](./workers.md#timeouts) |
| `delay` | How long it waits before its first attempt | [Queueing](./queueing.md#options) |
| `onLeaseLost` | `LeaseLost.Retry` or `LeaseLost.Fail`: what happens when its worker is lost | [Failures and retries](./failures-and-retries.md#when-a-worker-is-lost) |
| `runOnce` | `true` when `handle()` must start at most once | [Failures and retries](./failures-and-retries.md#running-at-most-once-runonce) |
| `exceptionHandler` | The job's own exception handler, which decides its failures first | [Failures and retries](./failures-and-retries.md#a-jobs-own-handler) |

`runOnce` and `exceptionHandler` belong to the class alone: whether running twice is safe, and how a failure is handled, depend on what the job does, not on who queues it. Every other static can be given on the call instead, and the call wins.

Each static is declared with `override`, since the base declares it, and most are checked whenever the job is queued: a value outside its domain is refused even when the call overrides it ([Queueing — Options](./queueing.md#options)).

```typescript
// Illustrative — the statics of a job that charges a card
public static override readonly connection = 'database';
public static override readonly runOnce = true;
public static override readonly exceptionHandler = PaymentJobExceptionHandler;
```

---

## Inside `handle()`

Like every base that runs application work, a job carries these `protected` methods:

- **The commit methods** — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()`. Each attempt runs in a request scope of its own, with a unit of work of its own, so `await this.commit()` writes everything the attempt staged ([The application layer — The commit methods](../core-concepts/application-layer.md#the-commit-methods)).
- **`dispatch()`** delivers an application event to its listeners now, in the attempt's scope ([Dispatching](../events/dispatching.md)).
- **`queue()`** queues another job, under the same rules as any other call ([Queueing](./queueing.md)). On a sync connection that job runs inside this one's `handle()`, and a chain of sync jobs each queueing the next is limited in depth ([Connections and drivers — The `sync` driver](./connections-and-drivers.md#the-sync-driver)).

What an attempt's scope means for a job's reads, its objects and work it leaves running is on [Where jobs run](./where-jobs-run.md).

---

## When it fails

A failed attempt goes through the job's [exception chain](./failures-and-retries.md#the-exception-chain): its own `exceptionHandler`, then the mappings in `bootstrap/JobKernel.ts`, then the framework's default, which retries while attempts remain. A job that will not be retried runs its [`failed(error)` hook](./failures-and-retries.md#the-failed-hook):

```typescript
// Illustrative — inside a job class
public override async failed(error: unknown): Promise<void>
{
    await this.billingAlerts.notifyRenderFailed(this.payload.invoiceId, this.context.jobId);
}
```

The chain, the hook, and what happens when a worker is lost while the job runs are on [Failures and retries](./failures-and-retries.md).

---

## Where a job class must be

A worker finds a job's class again from the row it reads, perhaps days later, in another process, or in a production build. So when a job is queued, its class is checked first, and refused with `InvalidJobClassError`, naming the class and the reason, when a worker could not find it or run it:

| `reason` | The class |
|---|---|
| `not-a-job` | Does not extend `Job` |
| `not-transient` | Is bound as a singleton or request-scoped |
| `unexported` | Is not exported from its file: declare it as `export class`, or a production build would not register it |
| `unscanned` | Is not in a file under `modules/` or `shared/`, such as a class declared in `bootstrap/` or in a test file |
| `ambiguous` | Shares its name with another class, in development ([below](#class-names-across-modules)) |

### Class names across modules

In development, the framework finds a scanned class by its name. Two different classes with the same name, anywhere under `modules/` or `shared/`, cannot be told apart that way, so queueing a job whose class shares its name with any other class there is refused with `InvalidJobClassError` (`ambiguous`), before anything is stored:

```
'ImportJob' cannot run as a job: another class under modules/ or shared/ has the same name, and a worker could not tell which one to load. Rename one of them.
```

The same check applies wherever the queue finds a class again by its name:

- **A queued listener** with such a name fails the boot, refused by the queue as it is registered (`unqueueable-listener`, on [`ListenerRegistrationError`](../events/errors.md#listenerregistrationerror)).
- **The event a queued listener hears** is refused at the dispatch, before any of the event's listeners runs.
- **A scheduled job** fails the boot, with `ScheduleDefinitionError` (`unqueueable-job`) ([Scheduling](./scheduling.md#what-is-checked-at-boot)).

For a push, a queued listener and the event it hears, the refusal comes before anything runs. One case in development is not caught: a job class declared outside `modules/` and `shared/`, which development does not scan, that shares its name with a scanned job is scheduled as that job, so its runs run the scanned job. Keep job classes under `modules/` or `shared/`. A production build finds a class by the class itself, so there the same two classes are accepted, and each runs as itself. To keep development and production alike, give jobs, queued listeners and the events they hear names that are unique across the app: `ImportProductsJob` and `ImportCustomersJob`, not two `ImportJob`s in two modules. One job class that several modules queue is a single class, and is not affected.

### Moving or renaming a job class

A queued job names its class by a key made from the class's file and its name, so the key changes when the class moves to another file or is renamed. A worker running the new code knows no class for the old key, so each job already waiting under it fails its attempt with `JobClassNotFoundError`:

- **It is an ordinary failed attempt,** retried while the job has attempts left, so during a rolling deploy a worker still on the old code can pick the job up and run it.
- **A job on its last attempt, or a `runOnce` job, ends in the failed jobs table** instead. Once no worker runs the old code, every job left under the old key uses its remaining attempts and ends there too.
- **Its `failed()` hook does not run,** since there is no class to build, and the worker logs a warning instead ([Failures and retries — The `failed()` hook](./failures-and-retries.md#the-failed-hook)).
- **`queue:retry` puts such a job back under the same old key,** so it fails again.

So move or rename a job class only once no job for it is waiting: [`queue:stats`](./inspecting-the-queue.md#queuestats) shows what each queue holds. The same holds for a queued listener's class and for the event class it hears. Stable names that survive a move are *Not yet implemented*.

---

## Queueing a job from the command line

No framework command queues a job by name yet (`queue:push` is *Not yet implemented*). Today, write an app command whose `handle()` queues the job, taking the payload from an argument or an option, as the example app's `calendar:sync` does for its `SyncCalendarJob`:

```typescript
// modules/Billing/Interface/Commands/RenderInvoiceCommand.ts
import { defineSignature } from 'voltis/console';
import type { Input } from 'voltis/console';

import { RenderInvoicePdfJob } from '@modules/Billing/Application/Jobs/RenderInvoicePdfJob';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

export class RenderInvoiceCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('billing:render-invoice')
        .argument('invoice', { description: 'The id of the invoice whose PDF to render again' });

    public static readonly description = 'Queue the PDF of one invoice to be rendered again.';

    public async handle(input: Input<typeof RenderInvoiceCommand.signature>): Promise<number>
    {
        const invoiceId = input.argument('invoice');

        await this.queue(RenderInvoicePdfJob, { invoiceId: invoiceId });

        return this.succeed(`The PDF of invoice '${this.io.sanitise(invoiceId)}' was queued to be rendered.`);
    }
}
```

```bash
bun voltis billing:render-invoice inv_2041
```

- **On a `sync` connection** the job runs inside the command, before `queue()` resolves, so a failure comes back to the command as the job's own exception, after its `failed()` hook has run, and the command exits through its [exception chain](../console/exception-handling.md).
- **On a `database` connection** the command stores the job and exits, and a worker runs it, retrying a failed attempt as the job declares.

To run a failed job again, `queue:retry` puts it back on its queue: it is the framework command that queues existing work again ([Inspecting the queue](./inspecting-the-queue.md#queueretry)).

---

## Related

- [Queueing](./queueing.md) — the ways to queue a job, its options, and what a payload may hold.
- [Failures and retries](./failures-and-retries.md) — the exception chain, `failed()`, a lost worker and `runOnce`.
- [Where jobs run](./where-jobs-run.md) — an attempt's request scope, its unit of work, and its reads.
- [The application layer](../core-concepts/application-layer.md) — the bases a job shares its commit methods, `dispatch()` and `queue()` with.
- [The service container](../core-concepts/service-container.md) — how a job's constructor and `handle()` dependencies are resolved, and lifetimes.
- [Writing commands](../console/commands.md) — the command that queues a job from the command line.
- [Mail — Queueing mail](../mail/queueing-mail.md) — a queued mail, which needs no job class of its own, and the statics a mail class shares with a job.
