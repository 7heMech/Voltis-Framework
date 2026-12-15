# Events

Something happens in one part of an application, and other parts need to react: an order is placed, so a confirmation goes out and an audit line is written. Events let the code that made it happen say so without knowing who reacts, and let each module wire its own reactions.

A listener runs in-process, inside the request or command that caused the event, one listener at a time, each awaited, unless it is a queued listener, whose delivery goes on the queue for a worker to run. What differs otherwise is *when* a listener runs: now, or once a commit has stood.

---

## At a glance

- **Events are classes,** matched by class reference, never by a string, so a listener's `handle()` is typed by the event it hears. See [Events and listeners](./events-and-listeners.md).
- **Each module wires its own reactions** in its `events()` hook, once, at boot. See [Registering](./registering.md).
- **`await this.dispatch(event)` resolves once every listener has run,** and the first listener to fail stops the dispatch and rethrows. See [Dispatching](./dispatching.md).
- **A subscriber is one class handling several events.** See [Subscribers](./subscribers.md).
- **A domain event reaches its listeners only through the commit that writes its aggregate,** once that commit has stood. See [Domain events](./domain-events.md).
- **Modules react to each other through application events,** and a module publishes a domain event as one. See [Publishing](./publishing.md).
- **`commit({ events })` and `transactional(work, { events })` announce something once its writes stand.** See [Events after a commit](./events-after-a-commit.md).
- **The framework announces what it does with framework events,** such as the session's and the mail's, which any module can listen to and none can dispatch. [Framework events](./framework-events.md) lists every one; see also [Dispatching — Framework events](./dispatching.md#framework-events).

---

## The kinds of event

| | Application event | Domain event | Framework event |
|---|---|---|---|
| **What it says** | Something happened in the application | Something happened in the domain | Something happened in the framework, such as a session stored |
| **Extends** | `@shared/Application/Events/ApplicationEvent` | `@shared/Domain/DomainEvent` | `FrameworkEvent` from `voltis/events` |
| **Lives in** | `Application/Events/` | `Domain/Events/` | The framework: `SessionUserAttachedEvent` comes from `voltis/session` |
| **Named** | With an `Event` suffix: `OrderPlacedEvent` | As a plain past-tense fact: `OrderPlaced` | With an `Event` suffix: `SessionStartedEvent` |
| **Raised by** | The code that made it happen | An aggregate, with `addDomainEvent()` | The framework only: your code can never dispatch one |
| **Reaches listeners** | When dispatched, or once the commit that declares it stands | Only once the commit that writes its aggregate stands | Once the work it reports stands |
| **Heard by** | Any module | Its own module | Any module, by an in-process listener |

The names of the first two never collide, so a module that publishes one as the other needs no import alias. Your application declares the first two; the framework declares the third, and [Dispatching — Framework events](./dispatching.md#framework-events) covers what sets it apart.

---

## How an event reaches its listeners

| You want to | Write | Listeners run |
|---|---|---|
| Announce something now | `await this.dispatch(new OrderShippedEvent(orderId, trackingNumber))` | Before the call resolves, even inside an open transaction |
| Record a fact on an aggregate | `order.addDomainEvent(new OrderPlaced(...))`, from a method or factory of `Order` | Once the commit that writes the order stands |
| Announce something once a commit stands | `await this.commit({ events: [new ReportSentEvent(id)] })` | Once that commit stands: after the outermost COMMIT, inside a transaction |
| Announce something once a transaction stands | `await this.transactional(work, { events: (result) => [...] })` | After its outermost COMMIT |
| Tell other modules about a domain event | `events.publish(OrderPlaced, OrderPlacedEvent)`, in the `events()` hook | With the domain event's own listeners, once its commit stands |

`dispatch()` is the one that runs at once, so reach for it when no write is in play, or when a listener's work should fall with the transaction around it. A rollback takes back everything else here: a listener never hears of work that did not stand.

---

## A quick tour

An order records a fact when it is placed:

```typescript
// modules/Orders/Domain/Events/OrderPlaced.ts
import { DomainEvent } from '@shared/Domain/DomainEvent';

export class OrderPlaced extends DomainEvent
{
    public static override readonly displayName: string = 'OrderPlaced';

    public constructor(
        public readonly orderId: string,
        public readonly customerId: number,
    )
    {
        super();
    }
}
```

[`Order.place()`](../core-concepts/domain-model.md#aggregate-roots) calls `order.addDomainEvent(new OrderPlaced(...))`. Nothing reaches a listener yet: the handler stages the order and commits, and the commit releases the event once its writes stand.

```typescript
// Illustrative — PlaceOrderHandler.handle
const order = Order.place(action.customerId, lines);   // records OrderPlaced

this.orders.stage(order);
await this.commit();                                   // writes the order, then releases OrderPlaced
```

A domain event stays inside its module. What other modules may hear is an application event, which builds itself from the domain event:

```typescript
// modules/Orders/Application/Events/OrderPlacedEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';
import type { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class OrderPlacedEvent extends ApplicationEvent
{
    public constructor(
        public readonly orderId: string,
        public readonly customerId: number,
    )
    {
        super();
    }

    public static from(event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent(event.orderId, event.customerId);
    }
}
```

The Orders module publishes one as the other, in the hook where a module wires its events:

```typescript
// modules/Orders/OrdersModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';

import { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class OrdersModule extends Module
{
    public register(_container: ServiceContainer): void
    {
    }

    public override events(events: EventRegistrar): void
    {
        events.publish(OrderPlaced, OrderPlacedEvent);
    }
}
```

The Loyalty module listens, knowing nothing of orders but that application event, and awards the customer points for the order:

```typescript
// modules/Loyalty/Application/Listeners/AwardLoyaltyPoints.ts
import { Listener } from '@shared/Application/Listeners/Listener';
import type { LoyaltyLedgerInterface } from '@modules/Loyalty/Application/Contracts/LoyaltyLedgerInterface';
import type { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';

export class AwardLoyaltyPoints extends Listener
{
    public constructor(private readonly ledger: LoyaltyLedgerInterface)
    {
        super();
    }

    public async handle(event: OrderPlacedEvent): Promise<void>
    {
        await this.ledger.awardForOrder(event.customerId, event.orderId);
    }
}
```

```typescript
// modules/Loyalty/LoyaltyModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';

import { LoyaltyServiceProvider } from '@modules/Loyalty/Infrastructure/Providers/LoyaltyServiceProvider';
import { AwardLoyaltyPoints } from '@modules/Loyalty/Application/Listeners/AwardLoyaltyPoints';
import { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';

export class LoyaltyModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [LoyaltyServiceProvider]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(OrderPlacedEvent, AwardLoyaltyPoints);
    }
}
```

The listener runs before the handler's `commit()` resolves, with the order's rows already standing. If the transaction around the commit rolls back, the listener never hears of it, and the event goes back on the aggregate for the next commit that writes it.

---

## Where the files live

```tree
modules/Orders/
  OrdersModule.ts                 ← events(): what this module reacts to and publishes
  Domain/
    Events/OrderPlaced.ts         ← domain events the aggregates record
  Application/
    Events/
      OrderPlacedEvent.ts         ← application events: what other modules may hear
      OrdersPublisher.ts          ← a publisher, when the module declares its publications in one class
    Listeners/
      ReserveStock.ts             ← listeners, named for what they do
      OrderAudit.ts               ← subscribers, named for their concern
```

Each class extends the app's shared base, never the framework's directly: `shared/Domain/DomainEvent.ts`, and under `shared/Application/`, `Events/ApplicationEvent.ts`, `Events/Publisher.ts`, `Listeners/Listener.ts` and `Listeners/Subscriber.ts`. Every new app ships them ([Project structure](../getting-started/project-structure.md#the-shared-bases)).

`voltis/events` exports the dispatcher, the facade, the helper, the errors and the types the hooks are written against. The bases come from `voltis/application` and `voltis/domain`.

---

## What it is not

- **Not a queue of its own.** A listener runs in the request that raised the event, so a slow listener holds its response. A listener declaring `queued = true` hands its delivery to the queue instead ([Queued listeners](./events-and-listeners.md#queued-listeners), [Jobs and Queues](../queue/index.md)).
- **Not an outbox.** A delivery to a listener that runs in the request is at most once: a commit whose outcome is unknown drops its events rather than risk delivering them for work that did not stand, and nothing retries such a listener when it fails ([Domain events](./domain-events.md#what-withholds-a-release)). A queued listener's delivery, once queued, is retried while it has attempts left, so it runs at least once and should be safe to run twice ([Failures and retries](../queue/failures-and-retries.md)). A delivery queued behind a COMMIT is pushed once the COMMIT stands, so a process that dies between the two loses it; an outbox for the queue, which would prevent that, is *Not yet implemented*.
- **Not row events.** The ORM raises nothing when a row is inserted or updated: events come from your aggregates and your code. Row events are *Not yet implemented*.

Also *Not yet implemented*: generators for event, listener and subscriber files, an `events:list` command, and `Events.fake()` for an application's tests ([Testing](./testing.md)). There is no `config/events.ts`, since nothing here needs a setting. What the queue that runs queued listeners does not do yet is listed on [Jobs and Queues](../queue/index.md).

---

## Reading order

1. [Events and listeners](./events-and-listeners.md) — defining an application event, listener classes and closures, the order listeners run in, and listening to a base class.
2. [Registering](./registering.md) — the `events()` hook, when it runs, and what the boot checks.
3. [Dispatching](./dispatching.md) — the ways to dispatch, what `await dispatch()` guarantees, failures, refusals and the depth limit.
4. [Subscribers](./subscribers.md) — one class handling several events with shared dependencies.
5. [Domain events](./domain-events.md) — recording one, its release at commit, its aggregate id, and what withholds a release.
6. [Publishing](./publishing.md) — how modules react to each other: `publish()`, `from()`, publishers and the naming rule.
7. [Events after a commit](./events-after-a-commit.md) — `commit({ events })` and `transactional(work, { events })`.
8. [Framework events](./framework-events.md) — every event the framework dispatches, with a line on each.
9. [Where deliveries run](./where-deliveries-run.md) — scopes, delivery frames, payloads, boot and shutdown.
10. [Testing](./testing.md) — what an application's tests can do today.
11. [Errors](./errors.md) — the `EventsError` family, every refusal, and names in production builds.

---

## Related

- [The domain model](../core-concepts/domain-model.md) — aggregates and the `DomainEvent` base.
- [The application layer](../core-concepts/application-layer.md) — the bases that carry `dispatch()` and the commit methods.
- [Modules](../core-concepts/modules.md) — the lifecycle the `events()` hook is part of.
- [The unit of work](../database/orm/unit-of-work.md) — what a commit does, which is when domain events are released.
- [Module structure](../architecture/module-structure.md) — where events and listeners sit in a module's layers.
- [Jobs and Queues](../queue/index.md) — the queue a queued listener's deliveries run on, and its workers.
- [Session events](../session/events.md) — the framework events the session dispatches, and listening to them.
- [Mail — Events](../mail/events.md) — the framework events the Mail module dispatches when a mail is sent or will not be sent.
