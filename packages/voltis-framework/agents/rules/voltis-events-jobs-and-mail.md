# Voltis events, jobs and mail

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before adding an event, a listener, a job, a scheduled job or an email. Each runs at a moment the framework decides, and each refuses data it cannot carry, so most mistakes here fail the boot or the call.

## Events

| | Domain event | Application event | Framework event |
| --- | --- | --- | --- |
| Is | A fact an aggregate recorded: `OrderPlaced` | What other modules may hear: `OrderPlacedEvent` | What the framework did: `UserCreatedEvent`, `MailSentEvent` |
| Extends | `@shared/Domain/DomainEvent`, in `Domain/Events/` | `@shared/Application/Events/ApplicationEvent`, in `Application/Events/` | Declared by `voltis/auth`, `voltis/session`, `voltis/mail` |
| Reaches listeners | Once the commit that writes its aggregate stands | When dispatched, or once a commit stands | Once the framework's work stands |
| Heard by | Its own module only | Any module | Any module, by a listener that is not queued |

- **An aggregate records a domain event** with `this.addDomainEvent(...)`. The commit that writes the staged aggregate releases it once its writes stand, and a rollback puts it back. An aggregate that is never staged releases nothing.
- **A module publishes a domain event as an application event:** a static `from()` on the application event, and `events.publish(OrderPlaced, OrderPlacedEvent)` in the module's `events()` hook. A module with many publications declares them in one publisher: `Application/Events/OrdersPublisher.ts`, extending `@shared/Application/Events/Publisher`, its static `publish(events)` making the same calls, registered with `events.publish(OrdersPublisher)`.
- **Code announces an application event** with `await this.dispatch(event)`, which runs every listener before it resolves, even inside an open transaction, or with `await this.commit({ events: [event] })`, which delivers it once the commit's writes stand. When a write is involved, use the second. A domain event is never dispatched by hand, and a framework event never by your code.
- **An event carries ids and plain values.** An event with listeners that holds a row or an entity is refused with `EventPayloadError`. A listener that needs the row reads it by the id.

```ts
// modules/Orders/Application/Events/OrderPlacedEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';
import type { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class OrderPlacedEvent extends ApplicationEvent
{
    public constructor(public readonly orderId: string, public readonly customerId: number)
    {
        super();
    }

    public static from(event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent(event.orderId, event.customerId);
    }
}
```

```ts
// modules/Orders/OrdersModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import type { Schedule } from 'voltis/queue';
import { OrderPlacedEvent } from '@modules/Orders/Application/Events/OrderPlacedEvent';
import { PruneAbandonedBasketsJob } from '@modules/Orders/Application/Jobs/PruneAbandonedBasketsJob';
import { SendOrderConfirmation } from '@modules/Orders/Application/Listeners/SendOrderConfirmation';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class OrdersModule extends Module
{
    public static readonly displayName: string = 'OrdersModule';

    public register(_container: ServiceContainer): void
    {
        // The module's bindings, as voltis-app-structure.md shows.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(OrderPlaced, SendOrderConfirmation);   // its own domain event, once the order's commit stands
        events.publish(OrderPlaced, OrderPlacedEvent);       // what other modules hear
    }

    public override schedule(schedule: Schedule): void
    {
        schedule.job(PruneAbandonedBasketsJob).dailyAt('03:00').timezone('Europe/London');
    }
}
```

## Listeners and subscribers

- **A listener** extends `@shared/Application/Listeners/Listener`, lives in `Application/Listeners/`, is named for what it does (`SendOrderConfirmation`), and declares `public async handle(event: OrderPlaced): Promise<void>`. The container builds it for each delivery, with its constructor's dependencies, which the boot checks. A listener that mails injects `MailManager` and calls `await this.mail.to(contact.email).queue(OrderConfirmationMail, { name: contact.name, orderId: event.orderId })`.
- **A subscriber** handles several events with shared dependencies: it extends `@shared/Application/Listeners/Subscriber`, its static `subscribe(events)` calls `events.on(OrderShippedEvent, (emails, event) => emails.sendNotice(event))`, and the module registers it with `events.subscribe(OrderEmails)`.
- **Listeners run in the request that raised the event,** one at a time, each awaited, so a slow listener holds the response. A listener declaring `public static override queued = true` hands each delivery to the queue instead, with a job's statics (`queue`, `connection`, `delay`, `maxAttempts`, `backoff`, `timeout`) and no `failed()` hook. It hears application events only: registered for a domain or a framework event, it fails the boot. A listener of a framework event queues a job for slow work instead.

## Jobs

- **A job** extends `@shared/Application/Jobs/Job<PayloadType>`, lives in `Application/Jobs/` and ends in `Job`. Write it by hand: there is no `create:job` generator yet. Its constructor's and `handle()`'s parameters are injected. Each attempt builds a new instance, so never bind a job class as a singleton or request-scoped, and never read `this.payload` or `this.context` in its constructor.
- **`this.payload`** is plain data: objects, arrays, strings, finite numbers, booleans, `null`, and `Instant`, `LocalDate`, `LocalDateTime` and `LocalTime`. Anything else, a row or an entity included, is refused with `JobPayloadError` when the job is queued. Carry ids, and load the rest in `handle()`.
- **`this.context`** is the attempt's `JobContext`: `jobId` (the same on every attempt), `attempt`, `maxAttempts`, `queuedAt`, and `signal`, which fires when the attempt must stop. Pass the signal to whatever the job awaits.
- **The statics** `queue`, `connection`, `maxAttempts`, `backoff` (`Backoff.fixed()` or `Backoff.exponential()`, from `voltis/job`), `timeout`, `delay` and `onLeaseLost` are defaults a call can override. `runOnce` and `exceptionHandler` belong to the class alone.

```ts
// modules/Orders/Application/Jobs/BookDeliveryJob.ts
import { Duration } from 'voltis/datetime';
import { Backoff } from 'voltis/job';
import { Job } from '@shared/Application/Jobs/Job';
import type { CourierInterface } from '@modules/Orders/Application/Contracts/CourierInterface';

export class BookDeliveryJob extends Job<{ orderId: string }>
{
    public static override readonly maxAttempts: number = 5;
    public static override readonly backoff: Backoff = Backoff.fixed(Duration.ofMinutes(2));

    public constructor(private readonly courier: CourierInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        // jobId is the same on every attempt, so the courier refuses a second booking.
        await this.courier.book(this.payload.orderId, { idempotencyKey: this.context.jobId, signal: this.context.signal });
    }

    // Runs once the job will not be retried. It can run twice, so it is safe to repeat.
    public override async failed(_error: unknown): Promise<void>
    {
        await this.courier.releaseSlot(this.payload.orderId);
    }
}
```

- **Queue it** with `await this.queue(BookDeliveryJob, { orderId: order.getId() })` from any base that runs application work: a handler, service, controller, middleware, command, listener, subscriber or job. A route closure uses `Queue.push(...)`, and a class injecting `QueueManager` names the field `queues`, since `queue` is the bases' method.
- **Delivery is at least once.** A worker can be lost after the work and before it is recorded, and another runs the job again. Check before acting, write with unique keys, and pass `this.context.jobId` to any service that takes an idempotency key. A job that must never start twice declares `runOnce = true`, which means one attempt.
- **A job exists only if every transaction around the call stands.** Inside a transaction it is stored with the COMMIT or waits for it, and a rollback drops it. Queue it after `this.commit()`, or inside `this.transactional()` when the two must stand or fall together.
- **A job class is found again by its file and its name.** Moving or renaming one strands the jobs already waiting, so let the queue drain first. Keep the names of jobs, queued listeners and the events they hear unique across the app.

## Workers and the schedule

- **A new app runs jobs on the `sync` connection** (`QUEUE_CONNECTION=sync`): a job runs inside the call that queues it, with one attempt and no delay. For background work, run `bun voltis queue:install-tables --connection=database` once, set `QUEUE_CONNECTION=database`, and start workers.
- **`bun voltis queue:work`** runs one worker in the foreground (`--queue=documents,default` takes those queues in priority order). **`bun voltis queue:start --workers=3`** runs workers in the background under a supervisor, with `queue:status`, `queue:stop` and `queue:restart`. Under a process manager, run one `queue:work` per unit. A worker keeps the code it booted with, and `bun run dev` starts none, so restart workers after changing a job and after every deploy.
- **A module's `schedule()` hook** declares its timetable: `schedule.job(Job, payload, options)` with one frequency, such as `.dailyAt('07:30')`, `.everyFiveMinutes()` or `.cron('0 */6 * * 1-5')`, and `.timezone(...)` whenever the time of day matters. The hook must not be `async`. One worker queues each run, however many run, and the `sync` connection runs no schedule at all.
- **`voltis` is the framework's own queue.** Never name it on a job, a listener, `defaultQueue` or `--queue`.

## Mail

- **A mail class** extends `@shared/Application/Mail/MailMessage<Props>`, lives in `Application/Mail/` so handlers, listeners and jobs can send it, ends in `Mail`, and declares `subject()` with `html()`, `text()` or both. Its data is `this.props`, which its constructor cannot read yet.
- **`html()` returns a mail view,** `Application/Mail/Views/<Name>MailView.ts`, extending `MailView<Props>` from `voltis/mail`, whose `render()` returns an `` html`…` `` template from `voltis/view`. **`text()` returns a `` text`…` `` template** from `voltis/mail`: nothing derives it from the HTML. Every link in a mail is a full URL, built with the class's `route()` or `url()`.
- **Send by naming the class, never with `new`:** `await this.mail.to(address).send(Class, props)` on an injected `MailManager`, or `Mail.to(address).send(Class, props)` in a route closure or controller. `queue()` takes the same arguments and has a worker send the mail, so the request never waits for the mail server: use it for most mail. A queued mail travels as its class and its props, so the props are plain data, and it gets one attempt unless the class or the call asks for more.
- **A `send()` inside a database transaction is refused** with `MailInTransactionError`. Use `queue()` there, which stands or falls with the transaction, or send from `transactional()`'s `afterCommit` option.
- **A new app's mailer is `log`** (`MAIL_MAILER=log`): it writes each mail, links included, to the app's log, and sends nothing. Where mail must go out, set `MAIL_MAILER=smtp`, the `MAIL_` settings and `MAIL_FROM_ADDRESS`.

```ts
// modules/Orders/Application/Mail/OrderConfirmationMail.ts
import { text } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';
import { OrderConfirmationMailView } from '@modules/Orders/Application/Mail/Views/OrderConfirmationMailView';

type OrderConfirmationMailProps = {
    readonly name: string;
    readonly orderId: string;
};

export class OrderConfirmationMail extends MailMessage<OrderConfirmationMailProps>
{
    public override subject(): string
    {
        return `Your order ${ this.props.orderId } is confirmed`;
    }

    public override html(): OrderConfirmationMailView
    {
        return new OrderConfirmationMailView({ name: this.props.name, orderUrl: this.orderUrl });
    }

    public override text(): string
    {
        return text`
            Thank you, ${ this.props.name }. Your order is confirmed:
            ${ this.orderUrl }
        `;
    }

    private get orderUrl(): string
    {
        return this.route('orders.show', { id: this.props.orderId });
    }
}
```

## Mistakes to avoid

- Another module listening to a domain event: publish it as an application event, and let that module listen to that.
- A row, an entity, a value object or a `Date` in an event a queued listener hears, in a job's payload, or in a queued mail's props.
- `await this.dispatch(...)` straight after a write that may still roll back, where `commit({ events })` would wait for it to stand.
- A job, or a `failed()` hook, that does harm when it runs twice.
- A `send()` inside `transactional()`, or a mail class built with `new`.
- A job class written only to send an email: `queue()` on the mail already runs it as a job.
- A scheduled job left on the `sync` connection, which never runs it.

## Read next

- `../../docs/events/index.md`: the kinds of event, how each reaches its listeners, and publishing.
- `../../docs/queue/jobs.md`: a job's payload, context and statics.
- `../../docs/queue/queueing.md`: options, what a payload may hold, and transactions.
- `../../docs/queue/failures-and-retries.md`: retries, `failed()`, `runOnce` and lost workers.
- `../../docs/queue/scheduling.md`: frequencies, time zones and missed runs.
- `../../docs/mail/mail-classes.md`: a mail's props, bodies, sender and links.
- `../../docs/mail/mail-and-transactions.md`: every place a mail can be sent from.
