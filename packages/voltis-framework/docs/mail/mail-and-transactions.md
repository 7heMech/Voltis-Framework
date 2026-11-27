# Mail and transactions

A `send()` inside a database transaction is refused, since a mail that has been sent cannot be taken back, and it would tell its reader about work the transaction may yet roll back. `queue()` is the call to use there: a queued mail exists only if the transaction stands, so a rollback takes it back with the rest.

```typescript
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
import { MailManager } from 'voltis/mail';
import { Handler } from '@shared/Application/Handlers/Handler';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderConfirmationMail } from '@modules/Orders/Application/Mail/OrderConfirmationMail';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { PlaceOrderAction } from './PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    public constructor(
        private readonly orders: OrderRepositoryInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        return await this.transactional(async () =>
        {
            const order = Order.place(action.customerId, action.lines);

            this.orders.stage(order);
            await this.commit();

            // Stored with the transaction's COMMIT, or not at all.
            await this.mail.to(action.customerEmail).queue(OrderConfirmationMail, { orderId: order.getId() });

            return order.getId();
        });
    }
}
```

A `send()` in the same place would throw [`MailInTransactionError`](./errors.md) before any of the mail was built.

---

## Every case

| The call | Where it is made | What happens | What to do |
|---|---|---|---|
| `send()` | With no transaction open around it | Sent now. It resolves with the mail server's answer, and throws when the mail is not sent | Nothing |
| `send()` | Inside a transaction: in `transactional()`, in `db().transaction()`, in a transaction nested in one, or in a listener a `dispatch()` made inside one reaches | Refused, with `MailInTransactionError` | Use `queue()`, or send from `transactional()`'s `afterCommit` option |
| `send()` | While a `beginTransaction()` handle is open anywhere in the request | Refused, with `MailInTransactionError` | Send after the handle's commit, or from the handle's `afterCommit()` hook |
| `send()` | From work a transaction started and did not await, after that transaction has ended | Refused, with `MailInTransactionError` | Await the work inside its transaction, and send once the transaction has committed |
| `send()` | In a callback that runs after a commit ([below](#sending-after-the-commit)) | Sent, unless another transaction is still open around the callback, on another connection, which may yet roll back | Nothing, or move the send out of that other transaction |
| `queue()` | With no transaction open around it | Stored now, on a `database` queue connection. Sent now on `sync`, and a failure throws | Nothing |
| `queue()` | Inside a transaction it can join: the only one open around the call, on the database connection the queue stores its jobs on, read-write, with no stream open | Stored by a statement of that transaction, so it stands with the COMMIT, and a rollback removes it | Nothing |
| `queue()` | Inside any other transaction | Held until the transaction's COMMIT, then queued. A rollback drops it | Nothing |
| `queue()` | On a `sync` queue connection, inside a transaction | Sent at the COMMIT. A failure is reported, but not thrown, since the code that opened the transaction has moved on | Watch [`MailFailedEvent`](./events.md) or the history for it |
| `queue()` | While a `beginTransaction()` handle is open anywhere in the request, or from work a settled transaction left running | Refused by the queue, with [`QueuePushInManualTransactionError`](../queue/errors.md#queuepushinmanualtransactionerror) or [`TransactionSettledError`](../database/errors.md#transactionsettlederror) | Settle the handle first, or await the work inside its transaction |
| `preview()` | Inside a transaction too | Builds the mail and sends nothing, so nothing could need taking back | Nothing |

The rules that hold across the table:

- **A refused mail leaves no event and no history row.** A `send()` and a mail class are refused before the mail is built, so the mail class is not constructed and none of its methods runs. An inline mail is built when it is queued, so the queue's refusals of it come after that.
- **No event is dispatched and no history row is written inside a transaction that is still open.** A `send()` there is refused, and a queued mail is sent by a job that runs in a clean context of its own.
- **A handle opened outside any request scope cannot be seen,** since handles are tracked per request, so a `send()` beside one there is not refused.

How the queue decides where a queued job goes is the queue's own rule, which a queued mail follows as any job does: [Queueing — Queueing inside a transaction](../queue/queueing.md#queueing-inside-a-transaction) owns it.

---

## Sending after the commit

A mail that must go now, not through a worker, is sent once the transaction has committed, from one of these places.

**`transactional()`'s `afterCommit` option** runs once, after the outermost COMMIT, with what `work` returned. It is the place for the code that owns the transaction:

```typescript
// Illustrative — PlaceOrderHandler.handle, sending once the order's transaction commits
return await this.transactional(async () =>
{
    const order = Order.place(action.customerId, action.lines);

    this.orders.stage(order);
    await this.commit();

    return order.getId();
}, {
    afterCommit: async (orderId) =>
    {
        await this.mail.to(action.customerEmail).send(OrderConfirmationMail, { orderId: orderId });
    },
});
```

**A base's `afterCommit()` after a plain `commit()`,** outside any transaction, runs the callback once that commit's writes stand:

```typescript
// Illustrative — inside a handler, with no transaction open
this.orders.stage(order);
this.afterCommit(async () =>
{
    await this.mail.to(action.customerEmail).send(OrderConfirmationMail, { orderId: order.getId() });
});
await this.commit();
```

**A listener a commit delivers,** for an event declared on `commit({ events })` or `transactional(work, { events })`, or a domain event a commit releases. It runs once the writes stand, so a listener that sends mail sends it then ([Events after a commit](../events/events-after-a-commit.md)).

The traps to know:

- **A base's `afterCommit()` queued inside `transactional()` waits for a `commit()` inside it.** If no `commit()` inside takes it, it is dropped at the transaction's COMMIT, with a warning on the `Database` channel, and the mail is never sent. That is why the refusal names `transactional()`'s `afterCommit` option: it belongs to the transaction itself ([The application layer — `afterCommit()`](../core-concepts/application-layer.md#aftercommit)).
- **A failure after the commit is logged, not thrown,** by default. An after-commit callback that throws follows the `afterCommitHookFailure` setting, `'log'` by default ([Transactions — Hooks](../database/transactions.md#hooks--aftercommit-and-afterrollback)), so a `send()` that fails there does not reach the code that committed. The mail is still reported as failed: by [`MailFailedEvent`](./events.md), in [the mail history](./mail-history.md) and in the log. A mail that must arrive is better queued inside the transaction, with retries, where a failure is tried again.

---

## A `beginTransaction()` handle

A handle opened with `beginTransaction()` is not ambient: nothing can tell whether the code calling `send()` belongs to it. So while one is open anywhere in the request, `send()` is refused, and so is `queue()`, by the queue. Send from the handle's own hook, which runs after its COMMIT:

```typescript
// Illustrative — with a handle of your own
const trx = await db().beginTransaction();

await trx.insert('insert into orders (id) values (:id)', { id: orderId });
trx.afterCommit(async () =>
{
    await Mail.to(customerEmail).send(OrderConfirmationMail, { orderId: orderId });
});
await trx.commit();
```

After the handle's commit or rollback, a send in the same request goes out as usual.

---

## Work a transaction left running

Work that a transaction started and did not await may still be running after the transaction has committed or rolled back. A `send()` from it is refused, since the work belonged to a transaction whose outcome it cannot know, and a `queue()` is refused by the queue with [`TransactionSettledError`](../database/errors.md#transactionsettlederror). Await everything a transaction's work starts before the work returns ([Transactions](../database/transactions.md)).

---

## `queue()` on the `sync` connection

On a `sync` queue connection, which a fresh app uses, `queue()` sends the mail in the same process. Inside a transaction it waits for the COMMIT and sends then, so a rollback means the mail is never sent. A failure at that point has no caller to throw to: the transaction has already committed. It is reported once, by the delivery job's exception chain, and as a failed mail, by `MailFailedEvent` and the history, and goes no further ([Connections and drivers — The `sync` driver](../queue/connections-and-drivers.md#the-sync-driver)).

---

## `preview()`

`preview()` builds the mail as `send()` would and sends nothing, so it is allowed inside a transaction ([Previewing mail](./previewing-mail.md)).

---

## What the refusal says

`MailInTransactionError` names the mail, and its `placement` field holds what the database reported about the transactions around the call. Its message says what to do for that case:

Inside a transaction:

```
The mail 'OrderConfirmationMail' cannot be sent with send() here: a database transaction is open around the call (the database reports 'after-commit'), and a mail that has been sent cannot be taken back if the transaction rolls back. Use queue(), which sends the mail only if the transaction commits, or send it from transactional()'s afterCommit option.
```

Beside a `beginTransaction()` handle:

```
The mail 'OrderConfirmationMail' cannot be sent with send() here: a beginTransaction() handle is open in this request, and a mail that has been sent cannot be taken back if that transaction rolls back. Send it after the handle's commit, or from the handle's afterCommit().
```

From work a settled transaction left running:

```
The mail 'OrderConfirmationMail' cannot be sent with send() here: this code was started inside a transaction that has since ended, and was left running. Await the work inside its transaction, and send the mail once that transaction has committed.
```

An inline mail is named `An inline mail` in place of `The mail '…'`. The refusal leaves the transaction as it was: it can still commit, and a send after it goes out.

---

## What to watch

- **Inside a transaction, queue mail.** It stands or falls with the transaction, and a failure is retried when the mail asks for retries.
- **A send after a commit fails quietly to its caller,** by default: watch the event, the history or the log.
- **A base's `afterCommit()` inside `transactional()` needs a `commit()` inside to carry it.** Use the `afterCommit` option for work that belongs to the whole transaction.

---

## Related

- [Sending mail](./sending-mail.md) — `send()` and where mail can be sent from.
- [Queueing mail](./queueing-mail.md) — what changes when a mail is queued, and its retries.
- [Queueing — Queueing inside a transaction](../queue/queueing.md#queueing-inside-a-transaction) — where a queued job goes inside a transaction, which a queued mail follows.
- [The application layer — `transactional()`](../core-concepts/application-layer.md#transactional) — the transaction, its `afterCommit` option and the commits inside it.
- [Transactions — Hooks](../database/transactions.md#hooks--aftercommit-and-afterrollback) — when an after-commit hook runs, and what its failure does.
- [Events after a commit](../events/events-after-a-commit.md) — the listeners a commit delivers, from which a mail can be sent.
- [Errors](./errors.md) — `MailInTransactionError` beside the module's other errors.
