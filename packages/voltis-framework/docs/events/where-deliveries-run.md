# Where deliveries run

A delivery runs inside the request or command that caused it, on its async chain. This page covers what that means in the cases where it is not obvious: which scope a listener gets, what an event should carry, work that outlives its request, listeners that commit, and boot and shutdown.

---

## The scope a listener runs in

A listener class is resolved in the request scope of the code the delivery runs in, so it may inject request-scoped services, and shares them with the rest of that scope. Which code that is depends on how the event was delivered:

| The delivery | Runs in |
|---|---|
| `dispatch()` | The frame of the code that dispatched |
| After a commit, outside any transaction | The frame of the code that committed |
| After a transaction's COMMIT | The frame of the code that settles the transaction, which is the code that opened it |
| Outside any request scope | No frame at all |
| To a [queued listener](./events-and-listeners.md#queued-listeners) | A request scope of its own, on a worker or, under the `sync` driver, in the process that dispatched ([Where jobs run](../queue/where-jobs-run.md)) |
| A session event about the request's own session, a [framework event](./dispatching.md#framework-events) | The request's own frame, as the response is finalised: after the session's save has stood, and before the response is sent ([Session events](../session/events.md#when-they-are-dispatched)) |
| An auth event about the request's own session (`UserSignedInEvent`, `UserSignedOutEvent`, and the start and end of signing in as another user), a framework event | As a session event: the request's own frame, as the response is finalised, once the session's save has stood ([Auth events](../auth/events.md)) |
| Any other auth event, a framework event | The frame of the code that made the change, once the change stands, or, inside a transaction, after its COMMIT; `PasswordResetRequestedEvent` for a queued auth mail runs in the queue worker's attempt that sends it ([Auth events](../auth/events.md)) |
| `MailSentEvent` or `MailFailedEvent` for a `send()`, a framework event | The frame of the code that called `send()`, once the mail server has answered or the send has failed, before `send()` resolves or throws ([Mail events](../mail/events.md)) |
| `MailSentEvent` or `MailFailedEvent` for a queued mail | The delivery job's own scope, on the worker that tried to send the mail or, under the `sync` driver, in the process that queued it: the attempt's scope for a sent mail, and the scope of the job's `failed()` hook for a mail that will not be tried again ([Where jobs run](../queue/where-jobs-run.md)) |

Two listeners in one scope share its request-scoped services, and two requests never do, however they interleave. A command called in-process belongs to its caller's request but has a scope of its own, so a listener dispatched from it gets the command's instances, not its caller's.

**A transaction's COMMIT decides.** Work inside a transaction may run in a scope of its own, which can end before the transaction does. Its events wait for the COMMIT and run in the frame that settles it:

- **An in-process command** called inside its caller's transaction: its commit's events are delivered in its caller's frame, after its caller's COMMIT.
- **`container.runInScope()` work** inside a transaction: the same. It is a request of its own, and has ended by then, so a rollback of the transaction keeps what its commit applied to its own objects, though the writes are gone.

**Outside any request scope** — a module's `boot()`, a command declaring `runsInRequestScope = false` — a request-scoped dependency is built afresh each time it is resolved, and a [request-scoped facade](../core-concepts/facades-and-helpers.md#request-scoped-facades) read throws `NoActiveRequestScopeError`. A dispatch itself is fine there.

**A listener of an event about the request's own session runs while the response is finalised,** in the request's frame but after its session has closed, so it reads everything it needs from the event: `context.session` would throw `SessionClosedError` there. Like every framework event's listener, one that throws is logged on the `Events` channel and the response goes out as it would have.

---

## What an event should carry

Ids and plain values. A row or an entity the ORM handed out belongs to the request that loaded it, and is refused anywhere else ([Where state lives](../database/orm/where-state-lives.md)), so an event holding one is refused with [`EventPayloadError`](./errors.md#eventpayloaderror):

```typescript
// Illustrative — inside a handler
await this.dispatch(new OrderBookedEvent(order));            // an entity in the payload: refused
await this.dispatch(new OrderBookedEvent(order.getId()));    // what a listener can always read
```

The check walks the event's own fields, and what they hold — arrays, plain objects, class instances, and the keys, values and members of `Map`s and `Set`s — for anything the ORM handed out: a row, an entity built inside a request, or a document or collection read off one. It refuses before any listener runs: at `dispatch()`, for the events declared on a `commit()` or a `transactional()` call before the commit sends any SQL, and for the domain events an aggregate holds as its commit is planned. An event nothing listens to is not looked at, an entity built outside any request is not the ORM's and passes, and a domain event's publication is built only once its commit has stood, so an application event its `from()` builds is refused then, as a failed delivery. The walk reads no getter, and stops after a fixed number of objects rather than failing a very large event, logging at debug on the `Events` channel that the rest of the event was not checked.

A listener that needs the row reads it from the id, in its own request. When a listener needs a row's values as they were, copy them into the event: `copyOf()` makes a plain copy of a row, and a value or a DTO stands in for an entity, which `copyOf()` refuses. An event a [queued listener](./events-and-listeners.md#queued-listeners) hears goes further: it leaves the process as plain data, so a value object is refused there too, and a value or a DTO stands in for it as plain fields.

---

## After its request has ended

A promise nothing awaited, or a timer set inside a handler, can outlive the request that started it. A delivery that starts once its request is over is refused, whichever way it was on its way:

| What outlived its request | What happens |
|---|---|
| `dispatch()`, or a delivery started by a commit that stood in time | Refused with `RequestScopeEndedError`, naming the event. On the after-commit paths this is a failed delivery, under the failure mode |
| `commit()` still running when its scope ended | Refused with [`UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror) (`scope-ended`), its events and callbacks dropped. A warning counts them, unless it was still waiting for its turn and sent nothing. Writes it sent stand, or stand or fall with the transaction around it |
| A transaction whose COMMIT finds its scope has ended | The COMMIT stands, and the unit of work's hooks queued in it, events included, are dropped with a warning |

The check runs as each event's delivery starts, not between its listeners. A request that ends while one listener runs leaves the next to run, and that listener fails only if it needs something the request held, such as a request-scoped dependency.

The fix is the same in each: await the work before the handler or command returns. [The unit of work — Outside a request, and after one](../database/orm/unit-of-work.md#outside-a-request-and-after-one) has the commit's side of this. Nothing awaits such work, so its refusal reaches no exception handler: the framework logs it as an unhandled rejection, or, thrown straight from a timer's callback, as an uncaught exception, which ends the process ([Uncaught failures](../system/uncaught-failures.md)).

---

## Work a transaction left running

Work a transaction started and did not await may outlive it. Once that transaction has begun to settle, these are refused with [`TransactionSettledError`](../database/errors.md#transactionsettlederror) (`unit-of-work change`), and nothing is delivered:

- **A commit that writes through that transaction's connection,** with whatever it hands on.
- **A commit with nothing to write that would hand on events,** declared on it or held by a staged aggregate, while that transaction is the innermost one the work runs in.
- **Outside any request scope, a commit declaring events,** while that transaction is the innermost.

Let through, those events would be delivered with no transaction to stand or fall with, after a rollback too.

The refusal follows the connection, so a commit that writes through another connection, which that transaction never covered, is not refused, and delivers its events once its own writes stand. Nor is a commit that hands on nothing and writes nothing, since it changes nothing. Await what a transaction's work starts before the work returns.

---

## Transactions on two connections

A transaction belongs to one connection, and code can run inside one on each:

- **A flush's events belong to the transaction on the connection it wrote through,** whichever is innermost. They wait for that COMMIT, and fall with that rollback.
- **Events declared with nothing written name no connection,** so they belong to the innermost transaction, as an `afterCommit()` callback does. That includes the events of a staged aggregate with nothing to write.

So an inner transaction's events are delivered at its COMMIT, with the outer one still open, and the outer one's rollback does not take them back:

```typescript
// Illustrative — inside a handler
await this.transactional(async () =>
{
    await this.transactional(async () =>
    {
        this.archive.stage(archivedOrder);
        await this.commit({ events: [new OrderArchivedEvent(orderId)] });
    }, { connection: 'archive' });
    // archive has committed: OrderArchivedEvent's listeners have run

    this.orders.stage(order);
    await this.commit();
    // if this transaction rolls back, order's events go back on it; the archive's stand
});
```

---

## A listener that commits

A listener may stage and commit work of its own:

- **The connection has gone back to the pool before any after-commit listener runs,** so a listener's commit works on a pool of one, and a slow listener holds no connection.
- **Its commit takes its own shape.** It runs outside the transaction that has settled, alone or in a transaction of its own, and releases its own events. Those deliveries nest, and count towards the [depth limit](./dispatching.md#the-depth-limit).
- **With another transaction still open around it,** as for a listener of an inner connection's COMMIT, its commit flushes into that one when its writes go through that connection, and falls with it.
- **A listener dispatched inside a transaction** runs inside it, so its commit is a flush into that transaction ([Dispatching inside a transaction](./dispatching.md#dispatching-inside-a-transaction)).

---

## At boot

| When | A dispatch |
|---|---|
| A module's `register()` or `events()` hook | Refused with [`EventDispatcherNotReadyError`](./errors.md#eventdispatchernotreadyerror): the listeners are not all known yet |
| A module's `boot()` | Reaches the listeners of every module, outside any request scope |
| Once the server is running | Runs in the request that made it |

---

## At shutdown

Nothing is buffered, so there is nothing to flush: every delivery runs inside the request or command that caused it, which the HTTP drain and the command's own run already wait for.

The dispatcher stays open while code that may still need it runs, through these [shutdown steps](../system/shutdown.md#the-shutdown-sequence):

- **`app.onShutdown(...)` callbacks** may dispatch.
- **Your modules' `shutdown()` hooks** may dispatch.
- **The framework modules' hooks** run in reverse order, so the Database module drains its pools first and the Events module closes the dispatcher after. A listener that needs the database cannot rely on it by then.

Once the dispatcher has closed, every dispatch and delivery is refused with [`EventDispatcherClosedError`](./errors.md#eventdispatcherclosederror). A handler the drain abandoned, still running after shutdown began, meets this if it dispatches late.

---

## Related

- [Dispatching](./dispatching.md) — what a dispatch guarantees, and the depth limit.
- [Events after a commit](./events-after-a-commit.md) — the deliveries a commit hands on.
- [Where state lives](../database/orm/where-state-lives.md) — request-owned objects, in-process commands and `runInScope()`.
- [Facades and helpers — The request scope](../core-concepts/facades-and-helpers.md#the-request-scope) — frames, and what a scope's end means.
- [Graceful shutdown](../system/shutdown.md) — the whole sequence.
- [The unit of work](../database/orm/unit-of-work.md) — a commit's turn, and a transaction's ownership of its work.
- [Where jobs run](../queue/where-jobs-run.md) — the request scope a queued listener's delivery gets, as an attempt at a job does.
- [Session events](../session/events.md) — the framework events dispatched as a response is finalised.
- [Auth events](../auth/events.md) — the Auth module's framework events, and where each is dispatched.
- [Mail events](../mail/events.md) — the framework events a `send()` and a queued mail dispatch.
- [Uncaught failures](../system/uncaught-failures.md) — what the framework does with the refusal of work nothing awaited.
