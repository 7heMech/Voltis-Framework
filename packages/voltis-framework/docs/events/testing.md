# Testing

Most code around events tests with nothing booted, since the parts are plain classes. A fake dispatcher that records what is dispatched and released, `Events.fake()`, is *Not yet implemented*, so asserting that a handler announced something needs a booted app for now.

---

## What an aggregate recorded

`pullDomainEvents()` hands back what an aggregate recorded, oldest first, so a test of the domain needs nothing else:

```typescript
// modules/Orders/tests/Order.test.ts
import { expect, test } from 'bun:test';

import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';

test('placing an order records OrderPlaced', () => {
    const order = Order.place(7, [OrderLine.create(Sku.create('MUG-RED'), 2, Money.create(850))]);

    const [placed] = order.pullDomainEvents();

    expect(placed).toBeInstanceOf(OrderPlaced);
    expect((placed as OrderPlaced).customerId).toBe(7);
});
```

- **Pulling takes the events,** so a second call returns an empty array, and a pulled event is out of release.
- **`getAggregateId()` throws here,** since no commit released the event. Assert the fields the event carries, which is one reason to carry the id in a field when the aggregate has it from the start.
- **`occurredAt` reads the system clock** with nothing booted, and `Clock.freeze()` fixes it. Writing it with `toIso()` needs a precision: [The domain model](../core-concepts/domain-model.md#domain-events) has the detail.

---

## A handler, with nothing booted

A handler's `dispatch()` and `commit()` need no wiring, so a handler unit-tests over [an in-memory repository](../core-concepts/application-layer.md#testing-a-handler):

- **`this.dispatch(event)` delivers to nobody,** and checks nothing, since with no application booted no listener can exist.
- **`this.commit()` does nothing,** and `this.commit({ events })` too: a declared function is not even called.

What such a test asserts is what the handler staged, and what the aggregates it staged recorded:

```typescript
// Illustrative — in a handler's unit test
const orders = new InMemoryOrderRepository();

await new PlaceOrderHandler(orders).handle(new PlaceOrderAction(7, lines));

expect(orders.staged[0]!.pullDomainEvents()).toHaveLength(1);
```

A handler's `dispatch()` is out of a unit test's sight. When that announcement matters, assert it through a booted app.

---

## A listener

A listener is a class with a constructor and a `handle()` method. Build it with fakes and call it:

```typescript
// modules/Loyalty/tests/AwardLoyaltyPoints.test.ts
import { expect, test } from 'bun:test';

import { AwardLoyaltyPoints } from '@modules/Loyalty/Application/Listeners/AwardLoyaltyPoints';
import { InMemoryLoyaltyLedger } from '@modules/Loyalty/Infrastructure/Persistence/InMemoryLoyaltyLedger';
import { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';

test('a placed order earns its customer loyalty points', async () => {
    const ledger = new InMemoryLoyaltyLedger();

    await new AwardLoyaltyPoints(ledger).handle(new OrderPlacedEvent('order-1', 7));

    expect(ledger.awards).toEqual([{ customerId: 7, orderId: 'order-1' }]);
});
```

An application event is built with its plain constructor, which is why `from()` stays beside it rather than replacing it. `from()` itself is a plain static method: call it with a domain event built by hand, as long as it reads no `getAggregateId()`.

A listener of a domain event that reads `getAggregateId()` cannot be tested this way, since only a commit stamps an event. Test it through a booted app, or give it the id from a field of the event.

A listener of a [framework event](./dispatching.md#framework-events), such as one of the session's, is tested the same way: build the event with its constructor, which a test may call though application code can never dispatch it ([Sessions — Testing](../session/testing.md#a-listener-of-a-session-event)).

---

## The whole flow, through a booted app

Which listeners are wired, the order they run in and what a commit releases are the framework's own behaviour, joined up by your modules' hooks. To assert them, boot the app and drive it, then assert on what the listeners did: a row, a singleton's state, a call your bound fake recorded.

```typescript
// Illustrative — a test that boots the app, with InMemoryLoyaltyLedger bound as a singleton
const application = createApplication(appRoot);

await application.boot();
await Events.dispatch(new OrderPlacedEvent('order-1', 7));

const ledger = await application.container.resolve<InMemoryLoyaltyLedger>('LoyaltyLedgerInterface');

expect(ledger.awards).toHaveLength(1);

await application.shutdown();
```

Boot through `createApplication()`, from the app's `bootstrap/App.ts`, so the app runs with its own kernels, as it does in production ([Testing your app](../testing/index.md)). Listeners cannot be added after boot, so the seam is a contract your listener injects: bind a fake for it, as a singleton, in `register()`.

A listener that sends mail injects `MailManager`, which has no fake yet: [Mail — Testing](../mail/testing.md) has what can be checked today.

---

## Related

- [Testing your app](../testing/index.md) — what an app can test today, and the testing tools planned for after the MVP.
- [The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler) — the in-memory repository, in full.
- [The domain model](../core-concepts/domain-model.md) — what an aggregate records, and writing an event's time in a test.
- [Clock and testing](../datetime/clock-and-testing.md) — freezing the time an event is stamped with.
- [Events and listeners](./events-and-listeners.md) — what a listener is.
- [Application boot](../system/application-boot.md) — what `boot()` does.
- [Mail — Testing](../mail/testing.md) — checking the mail a listener sends.
