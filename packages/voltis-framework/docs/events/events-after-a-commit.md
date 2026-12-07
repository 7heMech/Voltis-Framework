# Events after a commit

Some things should be announced only if the work behind them stands: a report was sent, an import finished, an order shipped. `commit()` and `transactional()` take the events to deliver once their writes stand, so a rollback drops them with the work and a listener never hears of what did not happen.

```typescript
// Illustrative — inside a handler
this.reports.stage(report);
await this.commit({ events: () => [new ReportSentEvent(report.getId())] });
```

They carry application events. A domain event needs no declaring: the commit that writes its aggregate [releases it](./domain-events.md), and declaring one is refused.

---

## `commit({ events })`

`commit()` takes an array, or a function returning one:

```typescript
// Illustrative — inside a handler
await this.commit({ events: [new ImportFinishedEvent(importId)] });

await this.commit({ events: () => [new InvoiceIssuedEvent(invoice.getId())] });
```

**An array** is checked when `commit()` is called, and copied as the commit is planned:

- A domain event or a non-event in it is refused before any SQL, with [`DomainEventDispatchError`](./errors.md#domaineventdispatcherror) or [`InvalidEventError`](./errors.md#invalideventerror). Nothing is written, and the staged writes wait for the next commit.
- A change the caller makes to the array afterwards changes nothing.

**A function** is called once, when the commit's writes stand, in the committing code's frame:

- **An id the database assigned is readable,** which is what it is for: `invoice.getId()` above would throw before the INSERT.
- **Inside a transaction it is called at the flush,** so it runs before the COMMIT, and its events wait for the COMMIT. A later rollback drops them.
- **A commit that fails, or whose own outcome is unknown, never calls it.** Inside a transaction it has already been called at the flush, and a lost COMMIT of that transaction drops its events all the same.
- **What it returns is checked as each event is delivered,** since it cannot be checked before the writes. Its failure, or a domain event in its list, is a failed delivery at that position: the commit has stood, so neither can fail it. See [When a delivery fails](#when-a-delivery-fails).

When the events are delivered follows the commit's shape, as a domain event's release does:

| The commit | Its declared events run | `commit()` has |
|---|---|---|
| Outside any transaction, with or without writes | Once its writes stand | Not resolved yet: it waits for them |
| A flush, or nothing to write, inside a transaction | After the outermost COMMIT | Already resolved |

---

## `transactional(work, { events })`

`transactional()` takes the events to deliver after its outermost COMMIT. A function receives what `work` returned:

```typescript
// Illustrative — inside a handler
const order = await this.transactional(async () =>
{
    const placed = Order.place(action.customerId, lines);

    this.orders.stage(placed);
    await this.commit();

    return placed;
}, {
    events: (placedOrder) => [new OrderBookedEvent(placedOrder.getId())],
});
```

- **An array is refused before the transaction opens** if it holds a domain event or a non-event.
- **A function is called when `work` returns,** inside the transaction. What it returns is checked then, so a refusal rolls the transaction back; and so does a function that throws, which, for a serialisation failure or a deadlock, retries like any failure of the work.
- **A nested call's events** join the outermost COMMIT, and go with the nested call's savepoint if it rolls back.
- **A retried call** calls its function again for each attempt that returns, and delivers only what the attempt that committed declared.

---

## The order after a commit

A commit's hooks run one at a time, each awaited, in a fixed order:

1. The callbacks queued with `afterCommit()`.
2. The domain events of the aggregates it wrote, in the order they were staged, each aggregate's oldest first.
3. The events declared on the `commit()` call.

Inside a transaction, each commit's hooks join its COMMIT's queue in that order, and a `transactional()` call's own follow what its work queued: first its `afterCommit` option, then its `events`.

---

## What a rollback does

- **A rollback drops the events declared inside the work it undoes:** the transaction's rollback, or a savepoint scope's. Declared before the rollback, inside the scope, is what counts, and the COMMIT delivers the rest.
- **A retried attempt starts clean.** Its rollback drops what it declared, and the next attempt declares its own.
- **A commit whose outcome is unknown** — its own COMMIT sent and the answer lost, or a lone statement lost or answering other than the plan expected — drops its declared events, and never calls a declared function. A lost connection's warning counts those in an array; a mismatched answer raises `CommitIntegrityError`, with no count.
- **A transaction whose COMMIT is sent and lost** runs nothing queued for it, the events declared inside it included ([The unit of work — Lost connections](../database/orm/unit-of-work.md#lost-connections-and-answers-that-do-not-match)).

---

## When a delivery fails

The writes have stood by then, so nothing can undo them. A listener's failure is wrapped in [`EventDeliveryFailedError`](./errors.md#eventdeliveryfailederror), naming the listener, the event and the cause, and the rest of that event's listeners do not run. What happens next is the `afterCommitHookFailure` setting, in `database.transactions`:

| Mode | What happens |
|---|---|
| `"log"`, the default | The failure is logged at error level on the `Database` channel, the later hooks still run, and the call resolves |
| `"throw"` | The later hooks do not run, and the call rejects with [`AfterCommitHookError`](../database/errors.md#aftercommithookerror), whose `cause` is the delivery failure and whose `hookPosition` counts the hooks in the order above. The writes still stand |

A commit outside any transaction follows the setting. Inside a transaction a delivery follows that transaction's mode, its per-call `afterCommitHookFailure` option included ([Transactions — Hooks](../database/transactions.md#hooks--aftercommit-and-afterrollback)).

Under `"log"`, a failure reads like this, with the delivery failure in the record's `error` field:

```
An afterCommit hook (position 1) on 'primary' failed — the commit stood; remaining hooks continue (afterCommitHookFailure: "log").
```

```
AwardLoyaltyPoints failed handling OrderPlacedEvent after its commit had stood: Error: The loyalty ledger could not be reached.
```

A failure after a COMMIT never runs the transaction again, whatever the listener threw. A listener that fails with a serialisation failure or a lost connection of its own is a failed delivery, not a failed transaction.

---

## Outside any request scope

A commit outside any request scope — in a module's `boot()`, or a command declaring `runsInRequestScope = false` — writes nothing, since nothing can be staged there. It still hands on the events declared on it, which go where the transaction around the call says:

- **Inside a transaction,** they wait for its COMMIT, as those of a commit with nothing to write do inside a request, and a rollback drops them.
- **Outside any transaction,** there is nothing to wait for, and they are dispatched at once: every event is checked before any is delivered, so a list holding a domain event or a non-event delivers none, and a listener's failure is rethrown as it is, as `dispatch()` rethrows it.

With nothing booted at all, in a handler's unit test, `commit()` does nothing: a declared function is not even called ([Testing](./testing.md)).

---

## Which to reach for

| You want | Use |
|---|---|
| Listeners to run once the writes stand | `commit({ events })` or `transactional(work, { events })` |
| Listeners to run now, whatever happens next | [`dispatch()`](./dispatching.md) |
| A fact about an aggregate, announced whichever code writes it | A [domain event](./domain-events.md), recorded on the aggregate |
| One piece of work once the writes stand, with no one else to tell | An [`afterCommit()` callback](../database/orm/unit-of-work.md#after-commit-callbacks), or `transactional()`'s `afterCommit` option |

`DB.transaction()` has no `events` option: the unit of work hands events on, and this is the layer beneath it, which knows nothing of them. Its `afterCommit()` hook runs after the COMMIT, and may dispatch ([Transactions — Hooks](../database/transactions.md#hooks--aftercommit-and-afterrollback)). A `commit({ events })` made inside one waits for its COMMIT all the same.

---

## What to watch

- **A declared function does not wait for the COMMIT.** Inside a transaction it runs at the flush, so it must not assume the transaction has stood. Its events do wait.
- **Declared events do not make a commit write anything.** `commit({ events })` with nothing staged delivers them all the same, once there is nothing left to wait for.
- **Work a transaction left running is refused most ways of declaring events** once that transaction has begun to settle ([Where deliveries run](./where-deliveries-run.md#work-a-transaction-left-running)).

---

## Related

- [The unit of work](../database/orm/unit-of-work.md) — a commit's shapes, callbacks and failures.
- [The application layer](../core-concepts/application-layer.md#transactional) — `transactional()` and its options.
- [Domain events](./domain-events.md) — what a commit releases ahead of what it declares.
- [Dispatching](./dispatching.md) — delivering an event now.
- [Transactions — Hooks](../database/transactions.md#hooks--aftercommit-and-afterrollback) — the failure policy these deliveries follow.
- [Where deliveries run](./where-deliveries-run.md) — which frame a delivery runs in, and what happens when its request has ended.
