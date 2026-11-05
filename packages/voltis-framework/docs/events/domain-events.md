# Domain events

A domain event records something that happened in the domain, on the aggregate it happened to. It reaches its listeners only through the commit that writes that aggregate, once the commit has stood, so a listener of a domain event never hears of work that did not stand.

The [`DomainEvent` class and what an aggregate does with it](../core-concepts/domain-model.md#domain-events) belong to the domain model. This page covers what happens next.

---

## Recording one

An aggregate records an event as its change raises it, with the protected `addDomainEvent()`, from a factory or a method:

```typescript
// Illustrative — in Order, from The domain model
public static place(customerId: number, lines: readonly OrderLine[]): Order
{
    const order = new Order(Identity.uuid(), customerId, 'placed', [...lines]);

    order.addDomainEvent(new OrderPlaced(order.getId(), customerId));

    return order;
}
```

Nothing is delivered yet, and the domain layer imports nothing to do this: the event waits on the aggregate.

---

## Listening to one

A module listens to its own domain events in its `events()` hook, as it does any event:

```typescript
// Illustrative — in OrdersModule's events() hook
events.listen(OrderPlaced, ReserveStock);
```

Other modules listen to the application event it publishes the domain event as, never to the domain event itself ([Publishing](./publishing.md)).

---

## The release

A commit captures the events of each aggregate it takes when it is planned. Once its writes stand it releases them: each root's events oldest first, and the roots in the order they were staged.

When that happens depends on the shape the commit took ([The unit of work — Transaction shapes](../database/orm/unit-of-work.md#transaction-shapes)):

| The commit | Listeners run | `commit()` has |
|---|---|---|
| One statement, outside any transaction | Once the statement has returned | Not resolved yet: it waits for them |
| Two or more statements, in its own transaction | Once its COMMIT has stood, with the connection back in the pool | Not resolved yet: it waits for them |
| A flush, inside a read-write transaction | After the outermost COMMIT | Already resolved |
| Nothing to write, outside any transaction | At once | Not resolved yet: it waits for them |
| Nothing to write, inside a transaction | After that transaction's COMMIT | Already resolved |

So a listener always runs with the writes it follows already standing: another connection can read them.

```typescript
// Illustrative — inside a handler
await this.transactional(async () =>
{
    this.orders.stage(order);
    await this.commit();                 // the flush: OrderPlaced waits
    // …work that can still fail…
});                                      // the COMMIT: now OrderPlaced reaches its listeners
```

---

## Which aggregates release

A commit releases the events of each aggregate root it takes that it wrote or tracks once applied:

- **A new root** whose INSERT it wrote.
- **A tracked root,** changed or not: staging an unchanged order with a new event writes nothing and still releases it.
- **A root it removed, retired or restored:** the event is delivered, stamped with its id.

These keep their events, for a later commit:

- **A root that was never staged.** Recording an event does not stage the aggregate, so stage it.
- **A new root it wrote nothing for,** such as one staged and then removed before any commit wrote it.

---

## The aggregate's id

A released event carries the id of the aggregate that recorded it, read with `getAggregateId()`:

```typescript
// modules/Orders/Application/Listeners/LogOrderPlaced.ts
import { log } from 'voltis/logging';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class LogOrderPlaced extends Listener
{
    public handle(event: OrderPlaced): void
    {
        log().channel('Orders').info('Order placed', { orderId: event.getAggregateId() });
    }
}
```

The commit stamps the id as it takes the event, so an id the database assigned is there: an event recorded by a new aggregate with a [pending id](../core-concepts/domain-model.md#pending-ids), which could not have known its id when it was recorded, reads it here.

Before its commit releases it, `getAggregateId()` throws [`DomainEventNotReleasedError`](../core-concepts/domain-model.md#domaineventnotreleasederror): in a unit test of the aggregate, on an event pulled with `pullDomainEvents()`, or on one the aggregate still holds.

---

## What withholds a release

A listener hears only of work that stood:

- **A rollback puts the events back.** The rollback of the transaction, of a savepoint around the commit, or of an attempt before a retry takes back what the commit took: the events return to the aggregate, in front of any recorded since, without their stamp, and the next commit that takes the aggregate releases them, once.
- **A commit that fails takes nothing.** The events stay on the aggregate with their write, for the next commit.
- **A commit whose outcome is unknown drops them.** When a COMMIT was sent and its answer lost, or a lone statement's connection was lost or its answer did not match the plan, the writes may stand or may not. Rather than tell a listener of work that may not have happened, or release an event twice when the commit is retried, its events are dropped. A commit that loses its connection says so in a warning that counts them; a lone statement's mismatched answer raises `CommitIntegrityError` instead, and logs no count. When the COMMIT lost is that of a transaction around the commit, what was queued for it never runs, and the warning names the lost COMMIT alone ([The unit of work — Lost connections](../database/orm/unit-of-work.md#lost-connections-and-answers-that-do-not-match)).

So a delivery is at most once. A listener can miss a commit that did stand, if its answer was lost; it never hears of the same event twice from it. An outbox, which would turn this into at-least-once, is *Not yet implemented*.

An object first loaded inside a transaction that rolls back is let go of, with the events it holds. Reading its row again builds a new object, holding none.

---

## What a commit takes

A commit takes the events it captured when it was planned, by identity, from those the aggregate still holds:

- **An event recorded while the commit runs** waits for the next commit that takes the aggregate.
- **An event pulled meanwhile** is not released.
- **`pullDomainEvents()` takes events out of release** at any time: no listener receives one pulled, so use it to read what an aggregate recorded in a test, not to handle events yourself.

---

## What `dispatch()` refuses

A domain event cannot be dispatched by hand, or declared on a commit or a transaction. Each is refused with [`DomainEventDispatchError`](./errors.md#domaineventdispatcherror): an event released any other way would reach its listeners without its id, and before the write it describes stands. Being refused also means `getAggregateId()` never throws inside a listener of a domain event.

---

## When a listener fails

The commit has stood by then, so a failure cannot undo it. A listener's failure is wrapped in [`EventDeliveryFailedError`](./errors.md#eventdeliveryfailederror), naming the listener and the event, stops the rest of that event's listeners, and follows `database.transactions.afterCommitHookFailure`: logged by default, with the commit's other events still delivered ([Events after a commit — When a delivery fails](./events-after-a-commit.md#when-a-delivery-fails)).

---

## What to watch

- **Stage what recorded the event.** An aggregate that records an event and is never staged releases nothing, and no report warns of the event, since an event is not a write.
- **Record a new event object for each fact.** An object is released once. Recorded twice, on one aggregate or two, it is delivered once and the second release fails with [`DomainEventAlreadyReleasedError`](./errors.md#domaineventalreadyreleasederror). Recorded on two aggregates, it also carries the later one's id.
- **`occurredAt` is when it was recorded,** not when it was delivered. A commit can deliver an event well after that, and a rollback can put one back for a later commit.
- **A write staged before a retried transaction** is not staged again by the retry, though its event comes back: see [The unit of work — What to watch](../database/orm/unit-of-work.md#what-to-watch).

---

## Related

- [The domain model](../core-concepts/domain-model.md) — `AggregateRoot`, `DomainEvent`, and what the domain layer never imports.
- [Publishing](./publishing.md) — telling other modules about a domain event.
- [Events after a commit](./events-after-a-commit.md) — the events a commit declares, delivered behind its domain events.
- [The unit of work](../database/orm/unit-of-work.md) — what a commit plans, writes and applies, and its transaction shapes.
- [Where deliveries run](./where-deliveries-run.md) — which frame a release runs in.
- [Errors](./errors.md) — the refusals around a release.
