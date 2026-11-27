# Queueing

Queueing a job puts it on its queue, with the plain data it needs: `await this.queue(Job, payload, options)`. The job's connection decides what happens next: the `database` driver stores it for a worker, and the `sync` driver runs it at once, inside the call.

```typescript
// modules/Billing/Application/Actions/IssueInvoice/IssueInvoiceHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { Invoice } from '@modules/Billing/Domain/Entities/Invoice';
import { RenderInvoicePdfJob } from '@modules/Billing/Application/Jobs/RenderInvoicePdfJob';
import type { IssueInvoiceAction } from '@modules/Billing/Application/Actions/IssueInvoice/IssueInvoiceAction';
import type { InvoiceRepositoryInterface } from '@modules/Billing/Application/Contracts/InvoiceRepositoryInterface';

export class IssueInvoiceHandler extends Handler
{
    public constructor(private readonly invoices: InvoiceRepositoryInterface)
    {
        super();
    }

    public async handle(action: IssueInvoiceAction): Promise<string>
    {
        const invoice = Invoice.issue(action.customerId, action.lines);

        this.invoices.stage(invoice);
        await this.commit();

        await this.queue(RenderInvoicePdfJob, { invoiceId: invoice.getId() });

        return invoice.getId();
    }
}
```

The payload's type comes from the job class, so a call passing the wrong shape does not compile, and a job declared with no payload is queued with the class alone.

---

## The ways to queue

| From | Use | Reaches |
|---|---|---|
| `Handler`, `Service`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber`, `Job` | `await this.queue(Job, payload, options)` | The application's queue, through a `protected` method of the base |
| Any class the container builds | An injected `QueueManager`: `await this.queues.push(Job, payload, options)` | The same queue |
| A route closure, or glue code with no constructor | `await Queue.push(Job, payload, options)`, or `await queue().push(Job, payload, options)` | The same queue |

```typescript
// Illustrative — a class the container builds, injecting the queue
import { QueueManager } from 'voltis/queue';

export class InvoiceDocuments
{
    public constructor(private readonly queues: QueueManager)
    {
    }

    public async renderLater(invoiceId: string): Promise<void>
    {
        await this.queues.push(RenderInvoicePdfJob, { invoiceId: invoiceId });
    }
}
```

```typescript
// Illustrative — in a route closure
import { Queue } from 'voltis/queue';

router.post('/invoices/:id/render', async (context) =>
{
    await Queue.push(RenderInvoicePdfJob, { invoiceId: context.request.params.id });

    return context.response.noContent();
});
```

A class injecting `QueueManager` names the field `queues`, because every base already has a method named `queue`; for the same reason, a class extending one of the bases cannot declare an instance member named `queue`. A job's or a listener's `static queue`, which names the queue it goes on, is no conflict.

The bases' `queue()`, an injected `QueueManager`, the `Queue` facade and the `queue()` helper all reach one manager, built fresh on each boot, so a push behaves the same whichever is used. On `QueueManager`, `push()` is for your code; its other methods are the framework's own wiring and the queue's commands.

### What the call waits for

Always await the call. What it resolves after depends on the connection and the transactions around it:

| The job's connection | No transaction around the call | Inside a transaction |
|---|---|---|
| `database` | The job is stored | The job is in the transaction, or waiting for its COMMIT ([below](#queueing-inside-a-transaction)) |
| `sync` | The job has run, and its failure is thrown here, after its `failed()` hook has run | The job is waiting for the COMMIT, where it runs |

A job one of its exception handlers drops is not a failure to the caller. The `sync` driver's own rules are on [Connections and drivers — The `sync` driver](./connections-and-drivers.md#the-sync-driver).

### With nothing booted

A base's `queue()` needs no wiring: with no application booted, as in a handler's unit test, it queues nothing and checks nothing, as `dispatch()` delivers to nobody ([Testing — The logic, with nothing booted](./testing.md#the-logic-with-nothing-booted)).

The `Queue` facade and the `queue()` helper fail loud instead, with `GlobalServiceNotBoundError`, as every facade does before boot:

```
Queue.* / queue() / QueueManager was used before the Queue module finished its boot. Ensure the Application has been instantiated (and 'config/queue.ts' exists) before queueing jobs through the facade.
```

---

## What a push checks

Everything is checked at the push, before anything is stored or run, and the same under every driver, so a mistake that shows under `sync` in development is the same mistake a worker would meet in production:

| Refusal | Fires when |
|---|---|
| `InvalidJobClassError` | A worker could not find the job's class again, or run it ([Jobs — Where a job class must be](./jobs.md#where-a-job-class-must-be)) |
| `QueueClosedError` | The application has shut its queue down: the push came from work that outlived the shutdown |
| `RequestScopeEndedError` | The calling work outlived its request, so nothing awaits it |
| `QueueOptionInvalidError` | An option, from the call or the class, is outside its domain ([below](#options)) |
| `JobPayloadError` | The payload holds a value a queue cannot carry ([below](#what-a-payload-may-hold)) |
| `UnknownQueueConnectionError` | The connection named is not in `config/queue.ts` |
| `QueuePushInManualTransactionError`, `TransactionSettledError`, `SavepointScopeConflictError` | The transactions around the call cannot decide the job's fate ([below](#queueing-inside-a-transaction)) |

Each refusal throws to the code that queued the job, and nothing is stored or run. [Errors](./errors.md) has each one's fields and message.

---

## Options

A call can say where the job goes and how it runs. Each option comes from the first of these that gives it: the call, then the job class's static of the same name, then `config/queue.ts`.

```typescript
// Illustrative — inside a handler
await this.queue(SendInvoiceReminderJob, { invoiceId: invoiceId }, {
    queue: 'reminders',
    delay: Duration.ofDays(3),
    maxAttempts: 5,
});
```

| Option | Takes | When neither the call nor the class gives it |
|---|---|---|
| `queue` | A queue name: not empty, with no whitespace, commas, control characters or invisible formatting characters, and not `voltis` | `defaultQueue` (`'default'`) |
| `connection` | The name of an entry under `queue.connections` | `default`, which a new app reads from `QUEUE_CONNECTION` (`'sync'` when it is unset) |
| `delay` | A `Duration` of a fixed length, so not months or years, and not negative | No delay: `config/queue.ts` has no `delay` setting |
| `timeout` | A `Duration` of a fixed length, longer than zero and no longer than a timer can arm (about 24 days), or `null` for no limit | `jobs.timeout` (5 minutes) |
| `backoff` | A `Backoff`, from `Backoff.fixed()` or `Backoff.exponential()` | `jobs.backoff` (30 seconds, doubling after each failed attempt, up to an hour) |
| `maxAttempts` | A whole number from 1 to 2147483646 | `jobs.maxAttempts` (3) |
| `onLeaseLost` | `LeaseLost.Retry` or `LeaseLost.Fail` | `jobs.onLeaseLost` (`LeaseLost.Retry`) |

The values in brackets are a new app's, and the framework's own when a setting is left out. The type of the options is `QueueOptions`, from `voltis/queue`. What each option does once the job runs is on the page that owns it: `timeout` on [Workers](./workers.md#timeouts), `backoff` and `maxAttempts` on [Failures and retries](./failures-and-retries.md#retries-and-backoff), `onLeaseLost` on [Failures and retries](./failures-and-retries.md#when-a-worker-is-lost), and `connection` on [Connections and drivers](./connections-and-drivers.md#several-connections).

- **`runOnce` and `exceptionHandler` come from the job class alone** ([Jobs — The statics](./jobs.md#the-statics)). Beside `runOnce`, a `maxAttempts` other than 1 or an `onLeaseLost` of `LeaseLost.Retry`, from the call or the class, is refused rather than quietly overruled.
- **A queued listener's options come from its class's statics and `config/queue.ts`,** since no call queues its deliveries, and are checked at boot ([Events and listeners — Queued listeners](../events/events-and-listeners.md#queued-listeners)).
- **`timeout: null` means no limit:** the attempt runs as long as the job's code does, and the worker sets no deadline for it.
- **A wait must end by 13 September 275760,** the latest time the queue can store: the delay, and the longest wait the backoff gives before the job's last retry, counted from the end of the delay. Only a wait of more than 270,000 years reaches it, but a value that would is refused rather than stored as a job that could never run.

A value outside its domain is refused with `QueueOptionInvalidError`, naming the job, the option and what it must be:

```
Job 'SendInvoiceReminderJob' cannot be queued: its 'maxAttempts' option must be a whole number from 1 to 2147483646.
```

The class's `queue`, `delay`, `timeout`, `backoff`, `maxAttempts` and `onLeaseLost` statics are checked on every push, even when the call overrides them, so a mistake in a class shows the first time it is queued. Its `connection` is checked only when it is the one used, and its `exceptionHandler` only when an attempt fails. A refusal of a value the class declares says so, so it is never looked for in the call:

```
Job 'RenderInvoicePdfJob' cannot be queued: its 'timeout' option (declared on its class) must be null for no limit, or a Duration of a fixed length, so not months or years, longer than zero and no longer than a timer can arm (about 24 days).
```

### Backoff

A `Backoff`, from `voltis/job`, says how long a job waits between attempts:

```typescript
// Illustrative
Backoff.fixed(Duration.ofMinutes(5));                                              // five minutes before every retry
Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) });  // 30 seconds, then 1 minute, then 2, up to an hour
```

- **`fixed(every)`** waits the same each time. A zero `Duration` retries at once.
- **`exponential({ from, upTo })`** waits `from` after the first failed attempt and doubles the wait after each one, stopping at `upTo`. `from` must be longer than zero, and `upTo` at least as long as `from`.
- **Every wait has a fixed length,** so a `Duration` in months or years is refused. Each is refused as the `Backoff` is built, with `InvalidBackoffError`.

When a backoff's wait begins, and how a job's exception handler can choose another wait for one retry, are on [Failures and retries](./failures-and-retries.md#retries-and-backoff).

### The `voltis` queue

`voltis` is the queue the framework keeps for its own jobs, such as the one that prunes the finished jobs table, and every worker serves it ([Workers — The `voltis` queue](./workers.md#the-voltis-queue)). No application may name it: it is refused as a queue on a call, a job class, a queued listener, `defaultQueue` and `--queue`. Any other name needs no declaring, since a queue is a name its jobs carry. A queued mail is the exception among the framework's jobs: it goes on one of the app's queues, chosen as a job's is ([Mail — Queueing mail](../mail/queueing-mail.md)).

### An unknown connection

`connection` names an entry under `queue.connections` in `config/queue.ts`. A name the file does not declare is refused with `UnknownQueueConnectionError`, which lists the names that are:

```
No queue connection named 'reports' is configured. Configured connections: sync, database.
```

---

## What a payload may hold

A payload is plain data. It is checked at the push and stored as JSON, then read back by a worker, perhaps days later and in another process, so it may hold only what survives that trip unchanged:

- **plain objects** and **arrays**,
- **strings**,
- **finite numbers**, **booleans** and **`null`**,
- the datetime values **`Instant`**, **`LocalDateTime`**, **`LocalDate`** and **`LocalTime`**, from `voltis/datetime`, which come back as the same values.

Anything else is refused with `JobPayloadError`, naming where in the payload and why, never the value itself:

```typescript
// Illustrative — inside a handler
await this.queue(TagInvoiceJob, { invoiceId: invoiceId, tags: new Set(['overdue']) });
```

```
A job's payload cannot carry payload.tags: it is a Map or a Set. Send an array or a plain object instead.
```

A path names each step into the payload, as in `payload.lines[2].sku`. A key that is not a plain name is shown as `[<key>]`, since it may be data. Every reason the error can give, in its `reason` field:

| `reason` | What the payload holds | Instead |
|---|---|---|
| `undefined` | A value that is `undefined` | Leave the key out, or use `null` |
| `not-finite` | `NaN` or an infinity | A finite number, or `null` |
| `bigint` | A `bigint` | Its digits, as a string |
| `date` | A JavaScript `Date` | An `Instant` |
| `collection` | A `Map` or a `Set` | An array or a plain object |
| `function` | A function | Nothing: a job's behaviour is its class |
| `symbol` | A symbol | A string |
| `class-instance` | Any other class instance: a value object, a `ZonedDateTime`, a `Duration`, a `Uint8Array` | Its plain value, rebuilt inside the job: a value object's own value, a `ZonedDateTime`'s `Instant` and zone name, a `Duration`'s fields from `toFields()` |
| `request-owned` | A row or an entity the ORM handed out, or a document or a collection read off one | Its id, loaded inside the job, or a plain copy from `copyOf()` |
| `cycle` | An object that refers back to itself | A tree of plain data |
| `too-deep` | Objects and arrays nested more than 512 levels deep | A flatter shape |
| `sparse-array` | An array with holes | An array with every index set, `null` where nothing belongs |
| `array-property` | An array with a property of its own beside its elements, such as `list.label` | The elements alone, with the property beside the array in an object |
| `symbol-key` | An object with a symbol key | String keys |
| `accessor` | A getter or a setter | The value itself |
| `lone-surrogate` | A string or a key holding half of a UTF-16 pair, which has no UTF-8 form | Well-formed text |
| `nul` | A string or a key holding a NUL character, which the database cannot store in a document | Text without it |
| `dangerous-key` | An own `__proto__` key, or a `constructor` key holding an object with a `prototype` key | Other key names |
| `reserved-key` | The key `$voltis`, which the queue uses to tag datetime values | Another key name |

A row's values copied with `copyOf()` pass only when each of them is a value a payload may hold: a `bytea` column's bytes, for one, are a `Uint8Array`. Carrying the id is usually better anyway, since the job then reads the row as it is when the job runs ([Where jobs run — What a job carries](./where-jobs-run.md#what-a-job-carries)).

What a job reads back is the payload it was queued with, with these harmless changes:

- **Every object's keys come back sorted,** by code unit, at every depth, with keys that read as array indexes (`'2'`, `'10'`) first in numeric order, as JavaScript always orders them. A database column reorders keys, so the `sync` driver sorts them too, and a job reads them in one order under either driver.
- **`-0` comes back as `0`.**

A stored payload is checked again as a worker reads it. One it cannot read, because a newer version of the app queued it (`unknown-tag`) or the row was edited by hand (`malformed-temporal`, `dangerous-key`), fails that attempt with `JobPayloadError`, like any failed attempt. For a queued listener, an event whose stored form is broken is `malformed-event`.

The rules are the same under every driver, since the `sync` driver runs the payload through the same check and the same JSON round trip as the `database` driver, so a payload that works in development works on a worker. An event a [queued listener](../events/events-and-listeners.md#queued-listeners) hears follows them too, field by field, its refusals naming the event, as in `UserRegisteredEvent.user`. So does a value stored in the [session](../session/using-the-session.md#what-a-value-may-hold): they are the framework's plain-data rules, set out on [PlainDataCodec](../utilities/plain-data-codec.md).

---

## Queueing inside a transaction

A job exists only if every transaction around the call stands. Where it goes depends on the transactions open around the call:

- **It joins the transaction** when that is the only one open around the call, on the database connection the job's queue connection stores its jobs on, read-write, with no stream open. The job's row is then written by a statement of that transaction: it is stored with the COMMIT, and a rollback, of the transaction or of the savepoint scope the job was queued in, removes it.
- **Otherwise it waits for the COMMIT** of the innermost transaction around the call. That covers a transaction on another connection, transactions open on more than one connection, a read-only transaction, a transaction with a stream open, and every transaction under the `sync` driver, which stores nothing. A rollback before that COMMIT drops the job, whether it is the transaction's own, that of a savepoint scope the job was queued in, or that of an attempt `retries` runs again, so the job is queued once, by the attempt that commits.

At that COMMIT the job is placed again, from where the code that committed runs: it joins the next transaction out when it can, waits for that one's COMMIT when it cannot, and is pushed, or under `sync` run, once no transaction is left around it. So a job never outlives a transaction around the call that queued it.

```typescript
// Illustrative — inside a handler, on the database connection the queue stores its jobs on
await this.transactional(async () =>
{
    this.invoices.stage(invoice);
    await this.commit();

    await this.queue(RenderInvoicePdfJob, { invoiceId: invoice.getId() });   // stored with the COMMIT, or not at all
});
```

Queued after a `commit()` outside any transaction, as in the handler at the top of this page, the job is stored by its own statement once the writes stand. Queued inside the transaction, the writes and the job stand or fall together.

On the `database` driver a push is a write, so it moves the request's later reads on that connection to the write side, as any write does ([Read/write splitting — Sticky read-your-writes](../database/read-write-splitting.md#sticky-read-your-writes)).

### What the transactions refuse

| Refusal | Fires when |
|---|---|
| `QueuePushInManualTransactionError` | A `beginTransaction()` handle is open anywhere in the request. A handle is not ambient, so nothing can tell whether the calling code is part of it. Outside any request scope handles are not tracked, so this refusal cannot happen there |
| [`TransactionSettledError`](../database/errors.md#transactionsettlederror) (`queue push`) | Work a transaction started and did not await queues a job after that transaction has settled, even inside a transaction the work opened itself |
| [`SavepointScopeConflictError`](../database/errors.md#savepointscopeconflicterror) | On the `database` driver, a job queued from outside an open savepoint scope, such as a `Promise.all` sibling of one, which would write its row inside that savepoint (`outside-open-scope`). Under `sync` nothing is written, so such a job waits for the COMMIT. Under either driver, a job queued by work a savepoint scope started and did not await, once that scope has rolled back (`scope-ended`) |

```
Job 'RenderInvoicePdfJob' cannot be queued while a beginTransaction() handle is open in the request: nothing can tell whether it should stand or fall with it. Settle the handle first, or use db().transaction(...), whose queued work stands or falls with it.
```

For `TransactionSettledError` and `SavepointScopeConflictError` the fix is the one the Database module gives: await everything a transaction or a savepoint scope starts before its work returns ([Transactions](../database/transactions.md)).

### After the COMMIT

A job that waited is pushed by a hook of the transaction, once its COMMIT stands, in turn with the transaction's other after-commit hooks:

- **A hook has no caller to throw to.** A push that fails there, such as one that cannot reach the database, is logged once on the `Queue` channel and goes no further, whatever `database.transactions.afterCommitHookFailure` says, and one job's failure never stops another job's hook:

  ```
  Work queued inside a transaction could not be placed after its COMMIT, so it will not run.
  ```

- **A `sync` job run there that fails** is reported once, by its own exception chain, and goes no further: the transaction has already committed, so nothing is thrown to the code that opened it.
- **A process that dies between the COMMIT and the push loses the job.** The COMMIT stands first, so a crash, or a kill, in that moment leaves the writes without their job. An outbox that would close this window, writing the job in the transaction and pushing it after, is *Not yet implemented*. A job that joined the transaction has no such window: its row was committed with the rest.

---

## Related

- [Jobs](./jobs.md) — writing the job class: its payload, its context and its statics.
- [Connections and drivers](./connections-and-drivers.md) — what `sync` and `database` do with a job once it is queued.
- [Where jobs run](./where-jobs-run.md) — what a job may carry, and the request scope it runs in.
- [Transactions](../database/transactions.md) — the transactions a queued job stands or falls with.
- [Dispatching](../events/dispatching.md) — the event-side sibling: delivering an event now rather than queueing work.
- [Errors](./errors.md) — every refusal on this page, with its fields and message.
- [PlainDataCodec](../utilities/plain-data-codec.md) — the plain-data rules a payload follows, shared with queued events and session values.
- [Mail — Queueing mail](../mail/queueing-mail.md) — queueing a mail, which goes on the app's queues though it is one of the framework's jobs.
