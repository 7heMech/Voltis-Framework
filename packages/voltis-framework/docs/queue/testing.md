# Testing

Most of what a job does tests with nothing booted, provided the job is thin: its logic lives in a service or a handler, which a unit test builds over in-memory contracts. A fake queue that records what is queued without running it, `Queue.fake()`, is *Not yet implemented*, so asserting that code queued a job needs a booted app for now.

---

## Keep a job thin

A job class carries the payload in and hands it to the code that does the work. Put that work in an application service or a handler, where it is tested like any other:

```typescript
// modules/Orders/Application/Jobs/BookOrderDeliveryJob.ts
import { Job } from '@shared/Application/Jobs/Job';
import { OrderDeliveries } from '@modules/Orders/Application/Services/OrderDeliveries';

export class BookOrderDeliveryJob extends Job<{ orderId: string }>
{
    public async handle(deliveries: OrderDeliveries): Promise<void>
    {
        await deliveries.book(this.payload.orderId, this.context.signal);
    }
}
```

```typescript
// modules/Orders/Application/Services/OrderDeliveries.ts
import { Service } from '@shared/Application/Services/Service';
import type { CourierInterface } from '@modules/Orders/Application/Contracts/CourierInterface';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';

export class OrderDeliveries extends Service
{
    public constructor(
        private readonly orders: OrderRepositoryInterface,
        private readonly courier: CourierInterface
    )
    {
        super();
    }

    public async book(orderId: string, signal: AbortSignal): Promise<void>
    {
        const order = await this.orders.findOrFail(orderId);

        await this.courier.bookDelivery(order.getId(), signal);
    }
}
```

The job now holds nothing worth a test of its own, and the service holds everything that is.

---

## The logic, with nothing booted

The service unit-tests over [an in-memory repository](../core-concepts/application-layer.md#testing-a-handler) and a fake courier:

```typescript
// Illustrative — a unit test of the service, with an Order built by its domain factory
const order = Order.place(7, lines);
const courier = new FakeCourier();

await new OrderDeliveries(new InMemoryOrderRepository([order]), courier).book(order.getId(), new AbortController().signal);

expect(courier.bookings).toEqual([{ orderId: order.getId() }]);
```

The bases need no wiring in such a test:

- **`this.queue()` queues nothing,** and checks nothing, since with no application booted no queue exists. A handler or a service that queues a job unit-tests with no queue set-up, and what it queued is out of the test's sight.
- **The commit methods and `dispatch()`** behave as they do in any unit test of a handler ([The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler)).

The `Queue` facade and the `queue()` helper are different: with nothing booted they throw `GlobalServiceNotBoundError`, so code that uses them needs a booted app ([Queueing — With nothing booted](./queueing.md#with-nothing-booted)).

---

## A job class on its own

A job class does not test well on its own. The framework sets `this.payload` and `this.context` when it runs an attempt, after building the instance, so a test that builds the class with `new` has neither, and its `handle()` has no data to read. Test the logic where it lives, as above, and the job itself through a booted app, as below.

---

## The whole flow, through a booted app

With the app's queue connection on `sync`, as a new app's is, a queued job runs inside the call that queued it, in a request scope of its own. So a test can boot the app, queue the job, and assert on what it did once the call resolves:

```typescript
// Illustrative — a test that boots the app, with its queue connection on sync
const application = createApplication(appRoot);

await application.boot();
await Queue.push(BookOrderDeliveryJob, { orderId: 'order-1' });

const courier = await application.container.resolve<FakeCourier>('CourierInterface');

expect(courier.bookings).toHaveLength(1);

await application.shutdown();
```

- **Boot through `createApplication()`,** from the app's `bootstrap/App.ts`, so the mappings in `bootstrap/JobKernel.ts` decide the job's failures as they do in production. An `Application` built without its kernels has none of them, and the framework's default decides alone.
- **The seam is the contract the job injects.** Jobs are resolved from the container, so bind a fake for the contract, as a singleton, where the app registers its bindings, and read what the job did from it.
- **One attempt, and the outcome comes back to the call.** A job that fails rejects `Queue.push()` with its own error, after its `failed()` hook has run, and a retry counts as a failure, since a `sync` job has one attempt. A job one of its exception handlers drops resolves the call. [Connections and drivers](./connections-and-drivers.md#the-sync-driver) has the `sync` driver's rules, among them that a job with a `delay` runs at once, with a warning, so a test never waits for one.
- **The job class must live in the app's `modules/` or `shared/`.** A job class declared inside the test file is refused at the push with `InvalidJobClassError` (`unscanned`), since no worker could find it again ([Jobs — Where a job class must be](./jobs.md#where-a-job-class-must-be)).
- **Queued inside a transaction, the job runs at its COMMIT,** and not at all when it rolls back, so assert once the transaction has settled.

The payload is checked and carried as it is on a worker, so a payload a job cannot carry fails the test too, with `JobPayloadError`, as it would in production.

---

## A queued listener

A [queued listener](../events/events-and-listeners.md#queued-listeners) tests in the same ways:

- **Its class, on its own,** like any listener: build it with fakes and call `handle()` with an event built by hand ([Events — Testing](../events/testing.md)). A listener's `handle()` takes the event as its argument, so unlike a job it needs nothing set by the framework.
- **Its delivery, through a booted app.** On a `sync` connection the delivery runs before the dispatch moves on, in a request scope of its own, so `await Events.dispatch(event)` resolves once the queued listener has run, and its failure comes back to the dispatch.

The event goes through the payload rules on the way, field by field, so an event holding a value object, a `Map` or a `Set` is refused at the dispatch, in the test as in production.

---

## Asserting that a job was queued

Asserting that code queued a job, with which payload and options, without running it, needs `Queue.fake()`, which is *Not yet implemented*. Until it exists:

- **Assert on what the job did,** through a booted app under `sync`, as above.
- **Keep the code that queues thin,** so the decision whether to queue rests on values its unit test can check, and the queueing itself is a single `this.queue()` call.

---

## Related

- [Testing your app](../testing/index.md) — what an app can test today, and the testing tools planned for after the MVP.
- [Jobs](./jobs.md) — the job class, its payload and its context.
- [Connections and drivers](./connections-and-drivers.md) — the `sync` driver a booted test runs jobs through.
- [Where jobs run](./where-jobs-run.md) — the request scope a job runs in, under `sync` as on a worker.
- [The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler) — the in-memory repository, in full.
- [Events — Testing](../events/testing.md) — testing listeners and the code that dispatches events.
- [Application boot](../system/application-boot.md) — what `boot()` does.
- [Mail — Testing](../mail/testing.md) — checking a mail a job or a handler queues.
