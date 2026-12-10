# Where jobs run

Each attempt at a job runs as a request of its own: on a worker, and under the `sync` driver too, where it runs inside the call that queued it. This page covers what that means: the scope an attempt gets, a `sync` job inside its caller, where its reads go, what it may carry, work it leaves running, commands it calls, and the processes and connection pools it uses.

---

## Each attempt is a request of its own

The job channel opens a request scope for each attempt, with no parent, as the HTTP kernel does for a request and the console for a command run from the command line. So:

- **Its request-scoped services are its own.** A request-scoped service is built once for the attempt and shared by everything in it, and a [request-scoped facade](../core-concepts/facades-and-helpers.md#request-scoped-facades) works inside a job as it does in a request.
- **Its unit of work is its own.** `await this.commit()` writes what the attempt staged, through whichever repository staged it. A `beginTransaction()` handle left open when the attempt ends is rolled back, with a warning, as it is at the end of any request ([Transactions — The leak net](../database/transactions.md#the-leak-net)).
- **It belongs to no caller's request.** The request, command or job that queued it shares nothing of its scope with it, under every driver.
- **Nothing carries from one attempt to the next.** Each attempt has a fresh scope and a fresh instance of the job class.

Other parts of a job's run have scopes of their own: its `failed()` hook, on a fresh instance once the job will not be retried ([Failures and retries](./failures-and-retries.md#the-failed-hook)), and the exception chain of an attempt that passed its timeout, whose own scope ended at the timeout ([below](#work-that-outlives-an-attempt)).

A [queued listener](../events/events-and-listeners.md#queued-listeners)'s delivery runs the same way: each attempt at it is a request scope of its own, in which the container resolves the listener and calls its `handle()`. A listener that runs inside the dispatch, not queued, runs in its caller's scope instead ([Where deliveries run](../events/where-deliveries-run.md)).

Every line an attempt logs carries the job's id as its request id, so one job's lines can be found together ([Workers — Logs](./workers.md#logs)).

---

## A `sync` job inside its caller

On a `sync` connection a job runs inside the call that queued it, in the same process. It is still a request of its own, and it runs in a clean async context, so it inherits nothing the calling code's async context carries:

- **Not the caller's transaction.** Queued inside a transaction, the job runs only once the COMMIT stands ([Queueing](./queueing.md#queueing-inside-a-transaction)), and its own statements never join a transaction of its caller's.
- **Not the caller's request-scoped services, nor its unit of work.** What the caller staged is not the job's to commit, and the job's `commit()` writes only what the job staged.
- **Not the caller's objects.** A row or an entity the caller loaded belongs to the caller's request, so the job is refused it with `RequestOwnedObjectError` (`other-request`), as any other request would be ([below](#what-a-job-carries)).
- **Not the caller's read routing.** The job's writes do not move the caller's later reads to the write side.
- **Not the caller's chain of dispatches.** An event the job dispatches starts a chain of its own, so the [depth limit](../events/dispatching.md#the-depth-limit) counts from the job. A chain of `sync` jobs, each queueing the next, has a depth limit of its own ([Connections and drivers](./connections-and-drivers.md#the-sync-driver)).
- **Not the caller's request id.** The lines the job logs carry the job's id.

So a job behaves the same under `sync` as on a worker, apart from when and where it runs. What the `sync` driver does with failures, delays and timeouts is on [Connections and drivers — The `sync` driver](./connections-and-drivers.md#the-sync-driver).

---

## Its reads go to the write side

A job is usually queued because something was written, and a replica may not have caught up with that write yet. So on a connection split into a read side and a write side, every read in an attempt goes to the write side from the attempt's start, before the job has written anything, as if it had already written:

- **A `read` pin still reads a replica,** for a read that tolerates lag: `db().read`, or a repository's `read` view.
- **`sticky: false` on the connection entry turns this off,** with the rest of sticky read-your-writes.
- **A command the job calls in-process** belongs to the job's request, so it reads the same way.

[Read/write splitting — Sticky read-your-writes](../database/read-write-splitting.md#sticky-read-your-writes) has the full routing rules.

---

## What a job carries

A row or an entity the ORM hands out inside a request belongs to that request, and every other request is refused it, a job's attempt included ([Where state lives — Every object belongs to its request](../database/orm/where-state-lives.md#every-object-belongs-to-its-request)). So a job carries ids, and loads what it works on inside `handle()`, in its own request:

```typescript
// Illustrative — inside a handler
await this.queue(RenderInvoicePdfJob, { invoice: invoice });             // refused at the push: an entity in the payload
await this.queue(RenderInvoicePdfJob, { invoiceId: invoice.getId() });   // the job loads the invoice itself
```

A payload holding an object the ORM handed out is refused at the push with `JobPayloadError` (`request-owned`), before the job exists. Loading inside the job is better for another reason too: the job reads the row as it is when the job runs, which may be minutes or days after it was queued. When a job needs values as they were at the moment it was queued, copy them into the payload as plain values ([Queueing — What a payload may hold](./queueing.md#what-a-payload-may-hold)).

The same holds for a singleton: a row a request cached in one is refused in every later request, a job's attempt included. Cache a copy, as [Where state lives](../database/orm/where-state-lives.md) describes.

---

## Work that outlives an attempt

An attempt ends when `handle()` settles, or when the attempt passes its timeout, whichever comes first, and its scope ends with it. Work still running from it after that — a promise `handle()` did not await, a timer it set, or, after a timeout, the job's own code — is refused when it reaches for what the scope held:

| What the work does | Refused with |
|---|---|
| `commit()`, `transactional()`, `discard()`, `afterCommit()` or `clear()` | [`UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror) (`scope-ended`) |
| `queue()` or `dispatch()` | `RequestScopeEndedError`, naming the job or the event |
| A request-scoped facade read | `RequestScopeEndedError` |
| A read of a row or an entity the attempt loaded | [`RequestOwnedObjectError`](../database/errors.md#requestownedobjecterror) (`request-ended`) |

So nothing a job does after its attempt has ended can stand: a timed-out job cannot commit late, or queue work that its retry will queue again.

Nothing on the job's thread can stop code that is running, so a job that passes its timeout keeps running until it finishes, unless it stops itself when `this.context.signal` fires. If its `handle()` throws after that, the failure is logged once on the `Queue` channel and changes nothing, since the attempt has already been decided:

```
A job's code failed after its attempt had already ended.
```

What a worker does about a job whose code outlives its timeout is on [Workers — When a job ignores its signal](./workers.md#when-a-job-ignores-its-signal). The fix is the same in every case: await everything `handle()` starts, and pass `this.context.signal` to whatever can take it. A refusal in work `handle()` did not await reaches none of the job's exception handlers: it is an unhandled rejection, logged by the framework, and a throw from a timer's callback is an uncaught exception, which stops the worker ([Uncaught failures](../system/uncaught-failures.md)).

---

## Commands a job calls

A command called in-process from a job, with `app().callCommand(...)`, belongs to the job's request: it shares the job's objects and reads as the job does. So await it. Its objects belong to the job's request, so a command left running once the attempt has ended can no longer read them.

Work meant to outlive the job is another job: queue it with `this.queue()`, and it runs in a request of its own. [Writing commands — A command called in-process](../console/commands.md#a-command-called-in-process) has the rules for the call itself.

---

## Processes and connection pools

Every process that uses the database opens connection pools of its own: the server, each worker, and each command run.

- **A job a worker runs** uses that worker's pools. Each worker also holds one connection for its lease thread, which keeps the lease on its running job.
- **A `sync` job** runs in the process that queued it, the server or a command, so its queries use that process's pools, beside the request or command that queued it.

How these add up against a database server's connection limit is on [Running in production — Capacity](./production.md#capacity).

---

## Related

- [Facades and helpers — The request scope](../core-concepts/facades-and-helpers.md#the-request-scope) — frames, and what a scope's end means.
- [Where state lives](../database/orm/where-state-lives.md) — request-owned objects, `copyOf()`, and work outside a request.
- [Read/write splitting](../database/read-write-splitting.md) — sticky read-your-writes, and why a job reads the write side.
- [Where deliveries run](../events/where-deliveries-run.md) — the scope an in-process listener runs in, for comparison.
- [Connections and drivers](./connections-and-drivers.md) — what the `sync` driver does beyond the scope it gives a job.
- [Workers](./workers.md) — timeouts, the abort signal, and a worker's logs.
- [Uncaught failures](../system/uncaught-failures.md) — what happens to a failure from work a job did not await, which none of its handlers sees.
