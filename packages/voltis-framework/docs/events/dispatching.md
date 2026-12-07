# Dispatching

Dispatching an event delivers it to its listeners now: `await dispatch(event)` resolves once every one of them has run.

```typescript
// modules/Orders/Application/Actions/ShipOrder/ShipOrderHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { OrderShippedEvent } from '@modules/Orders/Application/Events/OrderShippedEvent';
import type { ShipOrderAction } from '@modules/Orders/Application/Actions/ShipOrder/ShipOrderAction';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';

export class ShipOrderHandler extends Handler
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: ShipOrderAction): Promise<void>
    {
        const order = await this.orders.findOrFail(action.orderId);

        order.markShipped(action.trackingNumber);
        this.orders.stage(order);
        await this.commit();

        await this.dispatch(new OrderShippedEvent(action.orderId, action.trackingNumber));
    }
}
```

Only an application event can be dispatched. A domain event reaches its listeners through the commit that writes its aggregate, and is refused here ([Domain events](./domain-events.md)). A framework event is dispatched only by the framework module that owns it, and is refused here too ([Framework events](#framework-events)).

---

## The ways to dispatch

| From | Use | Reaches |
|---|---|---|
| `Handler`, `Service`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber`, `Job` | `await this.dispatch(event)` | The bound dispatcher, through a `protected` method of the base |
| Any class the container builds | An injected `EventDispatcher`: `await this.events.dispatch(event)` | The same dispatcher |
| A route closure, or glue code with no constructor | `await Events.dispatch(event)`, or `await events().dispatch(event)` | The same dispatcher |

```typescript
// Illustrative — a class the container builds, injecting the dispatcher
import { EventDispatcher } from 'voltis/events';

export class ReportPublisher
{
    public constructor(private readonly events: EventDispatcher)
    {
    }

    public async publish(reportId: string): Promise<void>
    {
        await this.events.dispatch(new ReportPublishedEvent(reportId));
    }
}
```

```typescript
// Illustrative — in a route closure
import { Events } from 'voltis/events';

router.post('/reports/:id/publish', async (context) =>
{
    await Events.dispatch(new ReportPublishedEvent(context.request.params.id));

    return context.response.noContent();
});
```

`EventDispatcher`, the `Events` facade and the `events()` helper reach one object, built fresh on each boot. On the dispatcher, `dispatch()` and `hasListeners()` are for your code; `openRegistration()`, `connectUnitOfWork()`, `connectQueuedDelivery()`, `connectFrameworkEvents()`, `closeFrameworkEvents()` and `close()` are the boot's and shutdown's own wiring, each refused or final once the boot has used it.

---

## What `await dispatch()` guarantees

- **In-process, apart from queued listeners.** Listeners run in the calling code's request, on its async chain. A [queued listener](./events-and-listeners.md#queued-listeners) is the exception: its turn queues one delivery of the event, which a queue worker runs later, in a request of its own.
- **One at a time.** Each listener is awaited before the next starts, in [the order they registered](./events-and-listeners.md#the-order-listeners-run-in).
- **Done when it resolves.** Every listener has run, and every queued listener's delivery is queued. The same is not true of a promise you leave unawaited: `dispatch()` always returns a promise, so await it.
- **A slow listener holds its caller.** A request waits for its listeners, so work that should not delay a response belongs in a [queued listener](./events-and-listeners.md#queued-listeners).

An event nothing listens to costs its construction and a lookup, and resolves.

---

## When a listener fails

The first listener to fail stops the dispatch, and its error is rethrown as it is. The listeners after it do not run, and what the ones before it did stands.

Because the error arrives unwrapped, the rest of the application treats it as if the calling code had thrown it:

- **In a controller action,** it reaches the exception layers as usual: the controller's handler, then the app-wide mappings, then the framework's default, which answers a `500` for an error with no status of its own ([Exception handling](../core-concepts/exception-handling.md)).
- **In a command,** it reaches the [console's exception chain](../console/exception-handling.md).
- **Inside `transactional()`,** it rolls the transaction back if it propagates out of `work`.

Catch it where a listener's failure should not fail the caller. Failure after a commit is different: see [Events after a commit](./events-after-a-commit.md#when-a-delivery-fails).

---

## Dispatching inside a transaction

`dispatch()` always runs at once, inside a transaction too. Its listeners run before the COMMIT, so:

- **A listener's `commit()` writes into the transaction,** and falls with it.
- **A listener's other work does not fall with it.** A rollback undoes a row; it does not unsend an email.

When a reaction should happen only if the work stands, declare the event on the commit or the transaction instead, or record a domain event:

```typescript
// Illustrative — inside a handler
await this.transactional(async () =>
{
    await this.dispatch(new StockCheckedEvent(orderId));              // now: listeners run inside the transaction

    this.orders.stage(order);
    await this.commit({ events: [new OrderBookedEvent(orderId)] });   // after the COMMIT, and never on a rollback
}, {
    events: [new OrderConfirmedEvent(orderId)],                       // the same, declared on the transaction itself
});
```

[Events after a commit](./events-after-a-commit.md) covers both forms, including a function that reads what the work returned.

---

## `hasListeners()`

Building some events costs something. `hasListeners()` answers cheaply whether an event of a class would reach anything, its ancestors' listeners included, so code can skip building one nothing hears:

```typescript
// Illustrative — in a route closure
if (Events.hasListeners(OrderViewedEvent))
{
    await Events.dispatch(new OrderViewedEvent(await buildViewSummary(orderId)));
}
```

It is on `EventDispatcher` and the `Events` facade. The bases carry only `dispatch()`.

---

## Framework events

The framework dispatches events of its own, such as the session's `SessionUserAttachedEvent` from `voltis/session`, the mail module's `MailSentEvent` and `MailFailedEvent` from `voltis/mail`, and the Auth module's, such as `UserSignedInEvent` and `PasswordChangedEvent`, from `voltis/auth`. Each extends `FrameworkEvent`, exported from `voltis/events`. You listen to one as to any event:

```typescript
// Illustrative — in a module's events() hook; NotifyOfNewDevice is a listener of your own.
events.listen(SessionUserAttachedEvent, NotifyOfNewDevice);
```

What differs:

- **Your code cannot dispatch one.** `dispatch()`, the events declared on a commit or a transaction, and a domain event's release all refuse it with [`FrameworkEventDispatchError`](./errors.md#frameworkeventdispatcherror), and a publication into one fails the boot. A class of your own that extends one is refused the same way. So a listener can rely on what a framework event reports.
- **It is never queued.** A queued listener registered for one fails the boot (`queued-framework-event`). A listener that needs slow work runs in-process and queues a job.
- **A listener that fails is logged, and changes nothing.** A framework event reports work that already stands, so a listener's error is logged on the `Events` channel and is not thrown to the code that caused the event. The listeners registered after the one that failed do not run for that event.

[Framework events](./framework-events.md) lists every one. The session's events, with their fields and when each goes out, are on [Session events](../session/events.md), the mail's on [Mail events](../mail/events.md), and auth's on [Auth events](../auth/events.md).

---

## What `dispatch()` refuses

Each refusal comes before any listener runs:

| Refusal | Fires when |
|---|---|
| [`InvalidEventError`](./errors.md#invalideventerror) | What was passed is not an event |
| [`DomainEventDispatchError`](./errors.md#domaineventdispatcherror) | It is a domain event, which only its commit releases |
| [`FrameworkEventDispatchError`](./errors.md#frameworkeventdispatcherror) | It is a framework event, which only the framework dispatches |
| [`EventDispatcherNotReadyError`](./errors.md#eventdispatchernotreadyerror) | Every module's `events()` hook has not run yet |
| [`EventDispatcherClosedError`](./errors.md#eventdispatcherclosederror) | Shutdown has closed the dispatcher |
| [`RequestScopeEndedError`](../core-concepts/facades-and-helpers.md#the-validity-window--fail-loud-never-leak) | The calling work outlived its request |
| [`EventDispatchDepthExceededError`](./errors.md#eventdispatchdepthexceedederror) | The chain of nested deliveries is already at its limit |

---

## With nothing booted

A base's `dispatch()` needs no wiring: with no application booted, no listener can exist, so it delivers to nobody and checks nothing. A handler's unit test needs no events set-up ([Testing](./testing.md)).

The `Events` facade and the `events()` helper fail loud instead, with `GlobalServiceNotBoundError`, as every facade does before boot.

---

## The depth limit

A listener can dispatch, so events can form a cycle: `OrderUpdatedEvent`'s listener dispatches `StockChangedEvent`, whose listener dispatches `OrderUpdatedEvent`. Every `await` resets the call stack, so a cycle never overflows it. It would hang its request while its memory grows, and with listeners that never wait on anything it would keep the process from serving any other.

So a chain of nested deliveries may go 100 deep, and the delivery past that is refused with `EventDispatchDepthExceededError`, naming the end of the chain so the cycle reads off it:

```
A chain of nested event dispatches passed 100 levels, which is almost always a cycle: events whose listeners dispatch each other. The most recent dispatches, oldest first: StockChangedEvent → OrderUpdatedEvent → StockChangedEvent → OrderUpdatedEvent → StockChangedEvent → OrderUpdatedEvent → StockChangedEvent → OrderUpdatedEvent → StockChangedEvent. Break the cycle, or, for recursion over data that is genuinely this deep, handle the levels in one listener rather than one dispatch per level.
```

- **It is a limit, not cycle detection,** because finite recursion through one event class is legitimate: moving a category can dispatch `CategoryMovedEvent` for each child.
- **It is not a setting.** A chain deeper than this is a design to change.
- **What counts as nesting** is delivery inside a listener: a listener's own `dispatch()`, the releases and declared events of a commit it makes, and a publication.
- **What does not:** separate requests, dispatches made one after another, and an event no listener hears.

---

## Related

- [Events and listeners](./events-and-listeners.md) — what a dispatch delivers to, and in what order.
- [Events after a commit](./events-after-a-commit.md) — announcing something only once its writes stand.
- [Where deliveries run](./where-deliveries-run.md) — the scope a dispatch runs in, and work that outlives its request.
- [Facades and helpers](../core-concepts/facades-and-helpers.md) — the `Events` facade among the framework's global surfaces.
- [Errors](./errors.md) — every refusal, with its message.
- [Framework events](./framework-events.md) — every framework event, in one list.
- [Session events](../session/events.md) — the framework events the session dispatches.
- [Auth events](../auth/events.md) — the framework events the Auth module dispatches.
- [Mail events](../mail/events.md) — the framework events a sent or failed mail dispatches.
