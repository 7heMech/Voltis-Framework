# Events and listeners

An event is a small class saying that something happened. A listener is application code that reacts to it. This page covers the application event, which is the kind code announces directly; [Domain events](./domain-events.md) covers the kind an aggregate records.

---

## Defining an event

An application event extends the app's shared base, lives in the module's `Application/Events/`, and is named with an `Event` suffix:

```typescript
// modules/Orders/Application/Events/OrderShippedEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';

export class OrderShippedEvent extends ApplicationEvent
{
    public constructor(
        public readonly orderId: number,
        public readonly trackingNumber: string
    )
    {
        super();
    }
}
```

Every event carries these, stamped as it is created:

- **`eventId`** — a unique UUIDv7 string.
- **`occurredAt`** — an [`Instant`](../datetime/type-model.md), read from the framework clock, so `Clock.freeze()` fixes it in a test. It is when the event was created, which is when the thing happened: not when it was dispatched, nor when a listener ran.

### What belongs in an event

Plain values: ids, strings, numbers, datetime primitives and value objects. Every listener receives the same object, so treat it as read-only. An event a [queued listener](#queued-listeners) hears travels as plain data, so it holds no value object either, and of the datetime primitives only `Instant`, `LocalDateTime`, `LocalDate` and `LocalTime` travel: a `ZonedDateTime` or a `Duration` is refused like any other class instance ([Queueing](../queue/queueing.md) has the full rules).

Keep rows and entities out of an event. A row or an entity belongs to the request that loaded it, and an event can outlive that request's use of it, so an event with listeners that holds one is refused with [`EventPayloadError`](./errors.md#eventpayloaderror): [Where deliveries run](./where-deliveries-run.md#what-an-event-should-carry) has the details. A listener that needs the row reads it from the id the event carries.

---

## Listener classes

A listener extends the app's shared `Listener`, lives in the module's `Application/Listeners/`, is named for what it does, and declares `handle()`, typed to the event it hears:

```typescript
// modules/Orders/Application/Listeners/SendShippingNotice.ts
import { MailManager } from 'voltis/mail';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { CustomerContactReadModelInterface } from '@modules/Orders/Application/Contracts/CustomerContactReadModelInterface';
import type { OrderShippedEvent } from '@modules/Orders/Application/Events/OrderShippedEvent';
import { ShippingNoticeMail } from '@modules/Orders/Application/Mail/ShippingNoticeMail';

export class SendShippingNotice extends Listener
{
    public constructor(
        private readonly contacts: CustomerContactReadModelInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public async handle(event: OrderShippedEvent): Promise<void>
    {
        const contact = await this.contacts.forOrder(event.orderId);

        await this.mail.to(contact.email).queue(ShippingNoticeMail, {
            name: contact.name,
            trackingNumber: event.trackingNumber,
        });
    }
}
```

The event carries the order's id, so the listener reads the address it needs from it, and queues the mail rather than sending it there: a queued mail goes only if the transaction around the dispatch stands, and a `send()` inside a transaction is refused ([Mail and transactions](../mail/mail-and-transactions.md)).

- **`handle()` may be synchronous or asynchronous.** A promise it returns is awaited before the next listener runs.
- **The container resolves the class for each delivery,** with its constructor's dependencies, so a listener is transient unless your module binds it otherwise. It may inject anything the container can resolve, a request-scoped service included ([Where deliveries run](./where-deliveries-run.md#the-scope-a-listener-runs-in)).
- **Its dependencies are checked at boot.** One the container cannot resolve fails the boot, naming the listener ([Registering](./registering.md#what-the-boot-checks)).
- **Its file must export it,** as `export class`, so a production build can register it.
- **It carries the commit methods and `dispatch()`,** as every base that runs application work does, as `protected` members. A listener can stage and commit work of its own, and dispatch further events. See [The application layer — The commit methods](../core-concepts/application-layer.md#the-commit-methods).

---

## Queued listeners

A listener class declaring `queued = true` runs on the queue instead of inside the dispatch. Its turn in the order queues one delivery of the event, and a queue worker resolves the listener and calls `handle()` later, in a request scope of its own. It is registered with `listen()` as any listener is:

```typescript
// modules/Orders/Application/Listeners/AskForReview.ts
import { Duration } from 'voltis/datetime';
import { MailManager } from 'voltis/mail';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { CustomerContactReadModelInterface } from '@modules/Orders/Application/Contracts/CustomerContactReadModelInterface';
import type { OrderDeliveredEvent } from '@modules/Orders/Application/Events/OrderDeliveredEvent';
import { ReviewRequestMail } from '@modules/Orders/Application/Mail/ReviewRequestMail';

export class AskForReview extends Listener
{
    public static override queued = true;
    public static override delay = Duration.ofDays(3);

    public constructor(
        private readonly contacts: CustomerContactReadModelInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public async handle(event: OrderDeliveredEvent): Promise<void>
    {
        const contact = await this.contacts.forOrder(event.orderId);

        await this.mail.to(contact.email).send(ReviewRequestMail, { name: contact.name });
    }
}
```

The listener is itself queued, so it sends the mail with `send()`, from the worker that runs the delivery, and no second job is needed. The delivery is retried as the listener's options say, so a worker lost after the mail server took the mail sends it again. Queueing the mail from a listener that is not queued keeps it to one attempt instead ([Queueing mail](../mail/queueing-mail.md)).

- **Its statics set the delivery's options,** over `config/queue.ts`, as a job's do: `queue`, `connection`, `delay`, `maxAttempts`, `timeout` and `backoff`. They are checked at boot, with the class itself, so a class a worker could not find again or an option outside its domain fails the boot ([`unqueueable-listener`](./errors.md#listenerregistrationerror)).
- **A delivery stands or falls with the transactions around the dispatch,** as a queued job does: inside a transaction it goes in with the transaction or waits for its COMMIT, so a rollback drops it ([Queueing](../queue/queueing.md)).
- **On a sync connection** the delivery runs in the same process, in a scope of its own: before the dispatch moves on, or, inside a transaction, at its COMMIT. So a mistake shows in development. On a worker, too, each delivery runs in a request scope of its own, as an attempt at a job does ([Where jobs run](../queue/where-jobs-run.md)).
- **The event travels as [plain data](../utilities/plain-data-codec.md).** Its fields are encoded as a job's payload is, so an event holding a class instance, such as a value object, a `ZonedDateTime`, a `Duration`, a `Map` or a `Set`, is refused with `JobPayloadError` before any of its listeners runs, naming the field. On the worker the event is rebuilt from its class without its constructor running: its methods and getters work, and a `#private` field is not there.
- **Its class and the event's are found again by name in development.** A worker loads both from a key stored with the delivery, and in development finds a class by its name, so a queued listener, or an event one hears, whose class name another class under `modules/` or `shared/` also has is refused: the listener when the app boots, the event at the dispatch, before any listener runs. A production build finds each class by identity and accepts them. Keep these class names unique across modules ([Jobs](../queue/jobs.md)).
- **Only application events are queued.** A queued listener registered for a domain event fails the boot (`queued-domain-event`), and a domain event reaching one through a base class is refused with [`QueuedDomainEventError`](./errors.md#queueddomaineventerror). A queued listener registered for a [framework event](./dispatching.md#framework-events), such as one of the session's, fails the boot too (`queued-framework-event`); one a framework event reaches through a base class is left out of that event's delivery, which is logged once per event class. Publish the domain event as an application event, and queue on that. A queued listener registered for a [framework event](./dispatching.md#framework-events) fails the boot too (`queued-framework-event`), and a framework event that would reach one through a base class is not delivered to it, which is logged once.
- **A failed delivery is retried** while it has attempts left, and then lands with the queue's failed jobs. On a sync connection it has one attempt: its failure is rethrown to the dispatch, as a listener's is, or, when it ran at a COMMIT, reported. A queued listener has no `failed()` hook, and no `exceptionHandler` of its own, so the mappings on `bootstrap/JobKernel.ts` are the first to decide a failed delivery ([Failures and retries](../queue/failures-and-retries.md)).
- **A delivery shows in the queue's commands as a job does,** named by the listener's module and class (`Orders:AskForReview`), in the queue's tables, `queue:stats`, `queue:failed` and `queue:retry` ([Inspecting the queue](../queue/inspecting-the-queue.md)).

---

## Closures

A listener can be a closure, for a reaction too small to deserve a class:

```typescript
// Illustrative — in a module's events() hook
events.listen(OrderShippedEvent, async (event) =>
{
    log().channel('Orders').info('Order shipped', { orderId: event.orderId });
});
```

`event` is typed from the event class. A closure takes no dependencies, since nothing resolves it, and the boot has nothing to check for it. In a failure's message it is named by where it was registered: `The closure modules/Orders/OrdersModule.ts registered (registration 2)`.

---

## `listen()`

`listen()` takes one listener or an array of them, and a closure may sit beside a class:

```typescript
// Illustrative — in a module's events() hook
events.listen(OrderShippedEvent, SendShippingNotice);
events.listen(OrderDeliveredEvent, [AskForReview, UpdateSalesFigures]);
events.listen(OrderDeliveredEvent, async (event) =>
{
    await metrics.count('orders.delivered');
});
```

- The same listener class may hear several events, but registering it twice for one event is refused (`duplicate-listener`).
- Closures are never duplicates: two closures are two listeners.
- An empty array is refused (`no-listeners`).
- A plain class that does not extend `Listener`, and a class extending it with no `handle()`, are refused (`not-a-listener`) rather than failing at the first dispatch.

Each refusal fails the boot. [Errors](./errors.md#listenerregistrationerror) lists them all.

---

## The order listeners run in

An event reaches these, one at a time, each awaited before the next starts:

- **First, what was registered for the event's own class,**
- **then what was registered for each class it extends,** nearest first, up to the root.

Within one class, registrations run in the order they were made: the order of the calls inside a module's hook, and across modules, the order the modules' hooks ran in. That is the order of their file paths, compared character code by character code, so it is the same in development and in a production build, and every `modules/` module comes before `shared/SharedModule.ts`.

Listener classes, closures, subscriber handlers and publications all take their place in one list, in the order they were registered.

Prefer listeners that do not depend on each other's order. When one must follow another, register them together in one array, which says so where a reader will see it.

---

## Listening to a base class

Listening to a class hears every event that extends it. Give related events an abstract base of your own:

```typescript
// modules/Orders/Application/Events/OrderEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';

export abstract class OrderEvent extends ApplicationEvent
{
    public abstract readonly orderId: number;
}
```

```typescript
// modules/Orders/Application/Events/OrderShippedEvent.ts
import { OrderEvent } from '@modules/Orders/Application/Events/OrderEvent';

export class OrderShippedEvent extends OrderEvent
{
    public constructor(
        public readonly orderId: number,
        public readonly trackingNumber: string
    )
    {
        super();
    }
}
```

```typescript
// Illustrative — in a module's events() hook
events.listen(OrderEvent, RecordOrderHistory);           // hears every OrderEvent
events.listen(OrderShippedEvent, SendShippingNotice);     // runs first: the event's own class comes first
```

The same walk reaches the shared `ApplicationEvent`, so a listener registered for it hears every application event of the app.

---

## What the compiler checks

`listen()` ties a listener to its event:

```typescript
// Illustrative — in a module's events() hook
events.listen(OrderPlacedEvent, (event) => event.orderId);   // event is an OrderPlacedEvent
events.listen(OrderPlacedEvent, SendShippingNotice);         // does not compile: its handle() takes an OrderShippedEvent
```

A `handle()` that takes a base of the event compiles, as it should: it accepts everything the event is.

**One caveat.** TypeScript compares classes by shape, so two events with identical fields are interchangeable to the compiler, though never at runtime, where an event reaches only the listeners of its own class and its ancestors. A listener registered for the wrong one of two such events compiles, and is simply never called with the event you meant. Events with fields of their own avoid it.

---

## What a listener's failure does

It depends on how the event was delivered:

- **Dispatched with `dispatch()`:** the failure stops the listeners after it, and is rethrown as it is to the code that dispatched ([Dispatching](./dispatching.md#when-a-listener-fails)).
- **A queued listener:** a delivery that cannot be queued fails like a listener in its place; once queued, a delivery that fails is the queue's to retry, and the dispatch knows nothing of it.
- **Delivered after a commit:** the commit has stood, so the failure cannot undo it. The listeners after it for that event do not run, and the failure follows `database.transactions.afterCommitHookFailure` ([Events after a commit](./events-after-a-commit.md#when-a-delivery-fails)).

---

## Related

- [Registering](./registering.md) — where `listen()` is called, and what the boot checks.
- [Dispatching](./dispatching.md) — the ways to deliver an event to these listeners.
- [Subscribers](./subscribers.md) — one class handling several events, when listeners would share dependencies.
- [Domain events](./domain-events.md) — listening to what an aggregate records.
- [Where deliveries run](./where-deliveries-run.md) — the scope a listener runs in, and what an event should carry.
- [Service container](../core-concepts/service-container.md) — how a listener's dependencies are resolved.
- [Where jobs run](../queue/where-jobs-run.md) — the request scope a queued listener's delivery runs in on a worker.
- [Failures and retries](../queue/failures-and-retries.md) — the exception chain a failed delivery goes through, and its retries.
- [Inspecting the queue](../queue/inspecting-the-queue.md) — how a delivery shows in the queue's tables and commands.
- [Sending mail](../mail/sending-mail.md) — sending or queueing a mail from a listener, as the examples here do.
