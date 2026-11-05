# Errors

Every error the Events module throws extends **`EventsError`**, a module-level base that extends `Error` directly: each is a mechanism failure — a registration it refused, a dispatch it refused, a listener that failed after its commit had stood — rather than a business rule. Every class has a stable `code`, a `displayName`, and takes an optional `{ cause }`.

Messages name classes and modules, never an event's values. The one exception is `EventDeliveryFailedError`, which carries the message of the listener's own failure, since a log line is often all there is to go on.

`EventsError` is the base to name in an exception-handler mapping, `{ exceptions: [EventsError], handler }`, and what such a mapping sees is what is thrown inside a request or a command: the refusals of a dispatch, mostly. It does not see a failed delivery after a commit. `EventDeliveryFailedError` and `DomainEventAlreadyReleasedError` are caught where after-commit hooks run, and logged or, under `"throw"`, carried as the `cause` of `AfterCommitHookError`, a `DatabaseError`: map that, or watch the log, to hear of them. Refusals at boot fail the boot, before any request exists.

---

## Refused while wiring

A registration refused in an `events()` hook fails the boot, before the server accepts a request. The two after it fire wherever they are called from, which a registrar kept past its hook or a second call to a framework seam can make a request.

### `ListenerRegistrationError`

| | |
|---|---|
| `code` | `"events-listener-registration"` |
| Fields | `reason: ListenerRegistrationReason`, `moduleLabel: string` — the module's file |
| Fires when | A module's `events()` hook makes a registration the event system refuses |

```
modules/Accounts/AccountsModule.ts made an event registration the event system refuses: listen() was given no listeners for UserRegisteredEvent.
```

| `reason` | Fires when |
|---|---|
| `not-an-event` | The class to listen to or publish does not extend an event base |
| `not-a-listener` | A listener that is neither a class extending `Listener` with a `handle()` method nor a closure: a plain class, most often |
| `no-listeners` | `listen()` was given an empty array |
| `duplicate-listener` | The same listener class is registered twice for one event class |
| `not-a-subscriber` | A class that does not extend `Subscriber`, or has no static `subscribe()` |
| `duplicate-subscriber` | The same subscriber class is subscribed twice |
| `empty-subscriber` | A subscriber's `subscribe()` declared no handler |
| `not-a-publisher` | A class that does not extend `Publisher`, or has no static `publish()` |
| `duplicate-publisher` | The same publisher class is registered twice |
| `empty-publisher` | A publisher's `publish()` declared nothing |
| `not-a-domain-event` | A publication whose source is not a domain event |
| `invalid-publication-target` | A publication whose target is not an application event class, or has no static `from()` |
| `duplicate-publication` | The same domain event is published as the same application event twice, inline or through a publisher |
| `async-events-hook` | An `events()` hook returned a promise. Registration closes once every hook has returned, so anything registered after its first `await` would be refused |
| `no-event-dispatcher` | A registration in a kernel assembled without the Events module, where nothing would deliver an event. An application booted the usual way always has it |

**Resolution:** fix the registration the message names.

### `ListenerRegistryClosedError`

| | |
|---|---|
| `code` | `"events-listener-registry-closed"` |
| Fields | `moduleLabel: string` |
| Fires when | A registrar kept past its module's `events()` hook is called after registration closed |

```
modules/Accounts/AccountsModule.ts registered a listener after the registration window closed. Listeners are registered only inside a module's events() hook, which runs once while the application boots; a registrar kept and called later is refused, so the listeners every request sees never change while the application runs.
```

**Resolution:** register in the hook itself. A decision that depends on a setting can be made there, since the configuration is loaded by then.

### `EventDispatcherWiringError`

| | |
|---|---|
| `code` | `"events-dispatcher-wiring"` |
| Fields | `reason: EventDispatcherWiringReason` |
| Fires when | One of the dispatcher's framework seams is called a second time: `openRegistration()` (`registration-already-opened`), or `connectUnitOfWork()` (`unit-of-work-already-connected`) |

```
The event dispatcher's registration window was opened twice. The application's kernel opens it once per boot, to run every module's events() hook; listeners are registered there and nowhere else.
```

```
The event dispatcher was connected to the unit of work twice. The Database module connects it once per boot, and that connection is the only path that releases domain events.
```

**Resolution:** these seams are the framework's own. Application code calls neither.

### Boot failures from the container

A listener or subscriber class whose dependencies cannot be resolved fails the boot with the container's own graph errors, naming the class and the parameter. One it cannot place at all fails with `UnplaceableRootClassError`, which has a `reason` of `not-found` or `not-exported`:

```
'SendWelcomeEmail' is resolved by the container at runtime, as an event listener or subscriber is, so the boot checks its dependencies, but its file does not export it, so a production build would not register it. Declare it as `export class SendWelcomeEmail` in a file under modules/ or shared/.
```

See [Service container — Boot-time validation](../core-concepts/service-container.md#boot-time-dependency-graph-validation).

---

## Refused at a dispatch

Each comes before any listener runs.

### `InvalidEventError`

| | |
|---|---|
| `code` | `"events-invalid-event"` |
| Fields | `receivedKind: string` — what was passed, by kind and never by value |
| Fires when | Something that is not an event is dispatched, or declared on a commit or a transaction |

```
Only an event can be dispatched, and this was a string. An event is an instance of a class extending the app's shared ApplicationEvent base.
```

**Resolution:** pass an instance of an event class.

### `DomainEventDispatchError`

| | |
|---|---|
| `code` | `"events-domain-event-dispatch"` |
| Fields | `eventName: string` |
| Fires when | A domain event is dispatched by hand, or declared on a commit or a transaction |

```
OrderPlaced is a domain event, so it cannot be dispatched by hand. Record it on its aggregate with addDomainEvent(): the commit that writes the aggregate releases it once the write stands. To tell other modules about it, publish it as an application event from the module's events() hook.
```

**Resolution:** record it on its aggregate ([Domain events](./domain-events.md)), or [publish it](./publishing.md).

### `EventDispatcherNotReadyError`

| | |
|---|---|
| `code` | `"events-dispatcher-not-ready"` |
| Fields | `eventName: string` |
| Fires when | An event is dispatched before every module's `events()` hook has run |

```
UserRegisteredEvent was dispatched before every module's events() hook had run, so its listeners are not all registered yet. Events can be dispatched from a module's boot() onwards.
```

**Resolution:** dispatch from `boot()` or later.

### `EventDispatcherClosedError`

| | |
|---|---|
| `code` | `"events-dispatcher-closed"` |
| Fields | `eventName: string` |
| Fires when | An event is dispatched or delivered after the Events module's shutdown hook has closed the dispatcher |

```
UserRegisteredEvent was dispatched after the application shut its event dispatcher down. Shutdown callbacks and modules' shutdown() hooks run before the dispatcher closes, and may dispatch; work that outlives them may not.
```

**Resolution:** await the work that dispatches before shutdown reaches it ([Where deliveries run](./where-deliveries-run.md#at-shutdown)).

### `EventDispatchDepthExceededError`

| | |
|---|---|
| `code` | `"events-dispatch-depth-exceeded"` |
| Fields | `maximumDepth: number`, `recentEventNames: readonly string[]` — the end of the chain, oldest first |
| Fires when | A delivery would pass the deepest a chain of nested deliveries may go |

```
A chain of nested event dispatches passed 100 levels, which is almost always a cycle: events whose listeners dispatch each other. The most recent dispatches, oldest first: PingEvent → PongEvent → PingEvent → PongEvent → PingEvent → PongEvent → PingEvent → PongEvent → PingEvent. Break the cycle, or, for recursion over data that is genuinely this deep, handle the levels in one listener rather than one dispatch per level.
```

**Resolution:** see [The depth limit](./dispatching.md#the-depth-limit).

### `RequestScopeEndedError`

From the Container module, on a dispatch or delivery from work that outlived its request. See [Where deliveries run](./where-deliveries-run.md#after-its-request-has-ended).

---

## After a commit

These surface once a commit has stood, so the write is not in question.

### `EventDeliveryFailedError`

| | |
|---|---|
| `code` | `"events-delivery-failed"` |
| Fields | `eventName: string`, `listenerDescription: string` — its class, or where a closure was registered. `cause` holds the listener's own error |
| Fires when | A listener fails during an after-commit delivery: a released domain event, or an event declared on a commit or a transaction. An event dispatched with `dispatch()` is never wrapped |

```
SendOrderConfirmation failed handling OrderPlacedEvent after its commit had stood: Error: The mail server refused the message.
```

A thrown value that is not an `Error` is described by its type, never its value: `a thrown string, not an Error`.

| The listener was | `listenerDescription` |
|---|---|
| A listener class | `SendOrderConfirmation` |
| A closure | `The closure modules/Orders/OrdersModule.ts registered (registration 2)` |
| A subscriber's handler | `AccountNotifications's handler for UserRegisteredEvent` |
| A publication, whose `from()` threw | `The publication of OrderPlaced as OrderPlacedEvent` |

It follows the `afterCommitHookFailure` setting: logged by default, or riding `cause` on `AfterCommitHookError` under `"throw"` ([Events after a commit](./events-after-a-commit.md#when-a-delivery-fails)).

**Resolution:** the listener's failure is in the message. Fix it; nothing retries the delivery.

### `DomainEventAlreadyReleasedError`

| | |
|---|---|
| `code` | `"events-domain-event-already-released"` |
| Fields | `eventName: string` |
| Fires when | A domain event object is released a second time: one recorded twice, or on two aggregates |

```
This OrderPlaced has already been released by a commit; a domain event's listeners run once, for the commit that wrote its aggregate.
```

It surfaces as a failed delivery, under the same setting. **Resolution:** record a new event object for each fact.

---

## Errors other modules own

| Error | Where it is documented |
|---|---|
| `DomainEventNotReleasedError` | [The domain model](../core-concepts/domain-model.md#domaineventnotreleasederror) — `getAggregateId()` before a release |
| `AfterCommitHookError` | [Database errors](../database/errors.md#aftercommithookerror) — a failed hook under `"throw"` |
| `TransactionSettledError` | [Database errors](../database/errors.md#transactionsettlederror) — handing on events from work a settled transaction left running |
| `UnitOfWorkUnavailableError` | [Database errors](../database/errors.md#unitofworkunavailableerror) — a commit or `transactional()` outliving its request |
| `RequestOwnedObjectError` | [Database errors](../database/errors.md#requestownedobjecterror) — reading a request's object from another's frame |
| `UnplaceableRootClassError` | [Service container](../core-concepts/service-container.md#boot-time-dependency-graph-validation) — a listener or subscriber class the boot cannot place |
| `GlobalServiceNotBoundError` | [Facades and helpers](../core-concepts/facades-and-helpers.md) — the `Events` facade or `events()` helper before boot |

---

## Names in production builds

A minifier renames classes, so the framework never reads a class's name from `.name` alone for these messages. How each name is found:

- **At a dispatch or delivery,** from the class metadata the container scanned, so a listener or an event in `modules/` or `shared/` is named as you wrote it, minified or not.
- **Where no metadata applies,** from a `displayName` the class declares, and otherwise its runtime name, which a minifier may have shortened. That is the path for a registration refused at boot, and for `DomainEventNotReleasedError`.

So declare a `displayName` on an event or listener whose name you want to read in those messages:

```typescript
// modules/Orders/Application/Events/OrderPlacedEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';

export class OrderPlacedEvent extends ApplicationEvent
{
    public static override readonly displayName: string = 'OrderPlacedEvent';

    public constructor(
        public readonly orderId: string,
        public readonly customerId: number,
    )
    {
        super();
    }
}
```

A closure has no name to lose: it is named by its module's file and the position of its registration. [Production builds](../deployment/production-builds.md) has the wider rules.

---

## Codes

| `code` | Class |
|---|---|
| `events-listener-registration` | `ListenerRegistrationError` |
| `events-listener-registry-closed` | `ListenerRegistryClosedError` |
| `events-dispatcher-wiring` | `EventDispatcherWiringError` |
| `events-invalid-event` | `InvalidEventError` |
| `events-domain-event-dispatch` | `DomainEventDispatchError` |
| `events-dispatcher-not-ready` | `EventDispatcherNotReadyError` |
| `events-dispatcher-closed` | `EventDispatcherClosedError` |
| `events-dispatch-depth-exceeded` | `EventDispatchDepthExceededError` |
| `events-delivery-failed` | `EventDeliveryFailedError` |
| `events-domain-event-already-released` | `DomainEventAlreadyReleasedError` |

---

## Related

- [Dispatching](./dispatching.md) — what a dispatch refuses, and the depth limit.
- [Registering](./registering.md) — what the boot checks.
- [Events after a commit](./events-after-a-commit.md) — the failure policy after a commit.
- [Exception handling](../core-concepts/exception-handling.md) — mapping an error family to a handler.
- [Result usage](../utilities/result.md) — why these extend `Error` rather than a business exception.
- [Production builds](../deployment/production-builds.md) — minification, and what it does to names.
