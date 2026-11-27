# Publishing

Publishing is how one module tells others about something its domain recorded. A domain event stays inside its module; `publish()` turns it into an application event, which is what other modules listen to.

```typescript
// Illustrative — in OrdersModule's events() hook
events.publish(OrderPlaced, OrderPlacedEvent);
```

---

## The rule

- **A module's domain events never leave it.** Other modules do not import them or listen to them.
- **A module's application events are its public contract.** Any module may import one and listen to it.

The split keeps a module free to reshape its domain: `OrderPlaced` can change with the aggregate, while `OrderPlacedEvent` is what the rest of the application agreed to depend on.

This is a convention, kept by these docs and by review. Nothing checks it at runtime, and a listener registered for another module's domain event would work. [Module structure](../architecture/module-structure.md#which-layer-may-import-which) has the layers' other import rules.

---

## The naming rule

| Kind | Name | Lives in |
|---|---|---|
| Domain event | A plain past-tense fact: `OrderPlaced` | `Domain/Events/` |
| Application event | The same with an `Event` suffix: `OrderPlacedEvent` | `Application/Events/` |

The two never share a name, so a module file that publishes one as the other needs no import alias.

---

## `publish()` and `from()`

The application event declares how it is built from the domain event, with a static `from()`, beside its own fields:

```typescript
// modules/Orders/Application/Events/OrderPlacedEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';
import type { Instant } from 'voltis/datetime';
import type { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class OrderPlacedEvent extends ApplicationEvent
{
    public constructor(
        public readonly orderId: string,
        public readonly customerId: number,
        public readonly placedAt: Instant,
    )
    {
        super();
    }

    public static from(event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent(event.orderId, event.customerId, event.occurredAt);
    }
}
```

- **The compiler checks the pair.** `events.publish(OrderPlaced, OrderPlacedEvent)` compiles only when the target's `from()` accepts that domain event.
- **The constructor stays plain,** so a test can build the event directly.
- **`from()` can read what the domain event carries,** `getAggregateId()` included, since it runs once the commit has released the event.

### A new event, with its own stamps

A published event is a new event, with an `eventId` of its own and an `occurredAt` that says when it was built, which is when its commit released the domain event. When listeners need the time the thing happened, `from()` copies the domain event's `occurredAt` into a field, as `placedAt` does above.

### When it is delivered

Once the commit releases the domain event, the publication takes its place among the domain event's listeners, in the order they were registered: `from()` builds the application event, which is delivered to its own listeners. All of it happens after the commit has stood, so a rollback publishes nothing.

A failure anywhere in it is an after-commit failure. A failing listener of the published event is named in [`EventDeliveryFailedError`](./errors.md#eventdeliveryfailederror) with the published event's class. A `from()` that throws is named as the publication: `The publication of OrderPlaced as OrderPlacedEvent`.

---

## Publishers

As a module's publications grow, a publisher declares them all in one class, beside the application events it publishes:

```typescript
// modules/Orders/Application/Events/OrdersPublisher.ts
import type { PublicationRegistrar } from 'voltis/events';

import { Publisher } from '@shared/Application/Events/Publisher';
import { OrderCancelledEvent } from '@modules/Orders/Application/Events/OrderCancelledEvent';
import { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';
import { OrderCancelled } from '@modules/Orders/Domain/Events/OrderCancelled';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class OrdersPublisher extends Publisher
{
    public static publish(events: PublicationRegistrar): void
    {
        events.publish(OrderPlaced, OrderPlacedEvent);
        events.publish(OrderCancelled, OrderCancelledEvent);
    }
}
```

```typescript
// Illustrative — in OrdersModule's events() hook
events.publish(OrdersPublisher);
```

"What can other modules listen to?" then has one file for an answer, and the module file stays short.

- **It registers the same publications as the inline form,** with the same typing, so a module can mix them.
- **It is only read, never instantiated:** its static `publish()` runs once at boot. It takes no dependencies, and is not part of the boot's dependency check.
- **It lives in `Application/Events/`,** extends the app's shared `Publisher`, and is named `<Module>Publisher` by convention.

---

## What gets refused

Each refusal is a [`ListenerRegistrationError`](./errors.md#listenerregistrationerror), failing the boot:

| Reason | Fires when |
|---|---|
| `not-a-domain-event` | The source is not a domain event. An application event needs no publishing: listen to it directly |
| `invalid-publication-target` | The target is not an application event class, or has no static `from()` |
| `duplicate-publication` | The same domain event is published as the same application event twice, inline or through a publisher |
| `not-a-publisher` | The one argument is not a class extending `Publisher` with a static `publish()` |
| `duplicate-publisher` | The same publisher is registered twice |
| `empty-publisher` | A publisher's `publish()` declared nothing |

One domain event may be published as several application events.

A `from()` that hands back a domain event is refused only when it runs, as a failed delivery, since the boot cannot see what it returns.

---

## A worked example

The Orders module records and publishes. The Loyalty and Reporting modules react, knowing only the application event:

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

When `PlaceOrderHandler`'s commit stands, this runs:

```
this.commit()             writes the order and its lines
OrderPlaced               released, stamped with the order's id
  ReserveStock            the Orders module's own listener
  OrderPlacedEvent        built by from(), in the order the Orders module registered these
    AwardLoyaltyPoints    the Loyalty module's listener
    UpdateSalesFigures    the Reporting module's listener
commit() resolves
```

The dependency runs one way: Loyalty and Reporting import `OrderPlacedEvent`, and Orders imports neither. A module that needs an answer from another, rather than to announce something, calls that module's application service instead ([Module structure](../architecture/module-structure.md)).

---

## Publishing or dispatching?

| Reach for | When |
|---|---|
| A published domain event | The aggregate's change is the fact, and it should be announced only if the write stands, without the handler having to remember |
| [`commit({ events })`](./events-after-a-commit.md) | The use case has something to announce once its writes stand, which is not a fact about one aggregate: a report sent, an import finished |
| [`dispatch()`](./dispatching.md) | Nothing is being written, or the listeners' work should run now |

---

## Related

- [Domain events](./domain-events.md) — what a commit releases, and when.
- [Events and listeners](./events-and-listeners.md) — the listeners a published event reaches.
- [Registering](./registering.md) — the hook `publish()` is called from.
- [Module structure](../architecture/module-structure.md) — what modules may import of each other.
- [Errors](./errors.md#listenerregistrationerror) — every registration refusal, by reason.
