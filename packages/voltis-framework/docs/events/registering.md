# Registering

Each module wires its own reactions to events in its `events()` hook. There is no event map in `config/`, and no global listener list: the module that reacts says so, beside its other wiring.

```typescript
// modules/Accounts/AccountsModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';

import { PasswordChangedEvent } from '@modules/Accounts/Application/Events/PasswordChangedEvent';
import { UserRegisteredEvent } from '@modules/Accounts/Application/Events/UserRegisteredEvent';
import { AccountAuditTrail } from '@modules/Accounts/Application/Listeners/AccountAuditTrail';
import { CreateDefaultTeam } from '@modules/Accounts/Application/Listeners/CreateDefaultTeam';
import { SendSecurityNotice } from '@modules/Accounts/Application/Listeners/SendSecurityNotice';
import { SendWelcomeEmail } from '@modules/Accounts/Application/Listeners/SendWelcomeEmail';

export class AccountsModule extends Module
{
    public register(_container: ServiceContainer): void
    {
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(PasswordChangedEvent, SendSecurityNotice);
        events.listen(UserRegisteredEvent, [SendWelcomeEmail, CreateDefaultTeam]);
        events.subscribe(AccountAuditTrail);
    }
}
```

The hook is optional. A module with nothing to wire leaves it out.

---

## What `EventRegistrar` offers

| Call | What it registers |
|---|---|
| `events.listen(EventClass, listener)` | One listener class or closure, or an array of them, for `EventClass` ([Events and listeners](./events-and-listeners.md#listen)) |
| `events.subscribe(SubscriberClass)` | A subscriber, whose static `subscribe()` declares each event it handles ([Subscribers](./subscribers.md)) |
| `events.publish(DomainEventClass, ApplicationEventClass)` | One publication: a domain event, published as an application event ([Publishing](./publishing.md)) |
| `events.publish(PublisherClass)` | A publisher, whose static `publish()` declares every publication of the module ([Publishing](./publishing.md#publishers)) |

---

## When the hook runs

`events()` runs once, while the application boots, on every module, `SharedModule` included:

- **After every module's `register()`,** its service providers' included.
- **Before the dependency graph is validated,** which is how a listener's dependencies come to be checked.
- **Before any module's `boot()`,** so an event dispatched from `boot()` reaches the listeners of every module.

Modules run it in the order of their file paths, as they do `register()` and `boot()`. The whole sequence is on [Modules — Module Lifecycle Order](../core-concepts/modules.md#module-lifecycle-order).

---

## The hook is synchronous

Registration closes as soon as every module's hook has returned. Anything registered after an `await` would arrive too late, so a hook that returns a promise fails the boot (`async-events-hook`) rather than silently losing what it meant to register. The hook has no container either: it declares what reacts to what, and needs nothing resolved to do so.

---

## The listeners are fixed once it closes

Once every hook has returned, the registrations are final for the life of the application. There is no `listen()` to call at runtime, on the dispatcher, the facade or anywhere else, and a registrar kept past its hook and called later is refused with [`ListenerRegistryClosedError`](./errors.md#listenerregistryclosederror).

That is what makes the wiring safe under concurrent requests: no request can add a listener another request would then hear, and the listeners of a class can be worked out once and kept.

An event dispatched before registration closes, from a `register()` hook say, is refused with [`EventDispatcherNotReadyError`](./errors.md#eventdispatchernotreadyerror), since it would reach only some of its listeners.

---

## What the boot checks

A wiring mistake fails the boot, before the server accepts a request, rather than failing at the first dispatch.

**Each registration, as it is made.** A class that is not what its position claims is refused with [`ListenerRegistrationError`](./errors.md#listenerregistrationerror), naming the module and the reason: a plain class passed as a listener, a publication whose target has no `from()`, a subscriber that subscribes to nothing, and so on. A [queued listener](./events-and-listeners.md#queued-listeners) is checked by the queue too: its class must be one a worker can find again, and its queue options must be in their domains.

**A framework event can be listened to, and nothing else.** A [framework event](./dispatching.md#framework-events), such as one of the session's, is refused as a publication's target (`invalid-publication-target`), so no commit can release into one, and a queued listener registered for one fails the boot (`queued-framework-event`). An in-process listener hears it like any event.

**Each listener and subscriber class, below it.** The container resolves these classes at runtime, though no binding names them, so the boot's [dependency graph validation](../core-concepts/service-container.md#boot-time-dependency-graph-validation) walks them as it walks a class binding:

- **A dependency the container cannot resolve fails the boot,** naming the class and the parameter.
- **Bind a listener's dependencies in `register()`.** The check runs before any `boot()` hook, so a contract bound in `boot()` comes too late, and fails the boot with the same error. A module's service provider binds its contracts in its own `register()`, which runs within the module's:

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
          // In time: the provider binds LoyaltyLedgerInterface here, and the graph is checked after.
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

- **The class must be placeable.** One its file does not export, or one outside the classes scanned from `modules/` and `shared/`, fails the boot with `UnplaceableRootClassError`, since a production build could not register it ([Production builds — The export contract](../deployment/production-builds.md#the-export-contract)).

A closure has nothing to check, and a publisher is only read, never resolved, so neither is walked.

---

## What to watch

- **The parameter shadows the helper.** Inside `events(events)`, `events` is the registrar. The `events()` helper from `voltis/events` is for code outside the hook, and a hook has no reason to call it.
- **Register where the reaction lives.** A module listens to another module's application event in its own hook, importing the event. The module that raises an event does not register its reactions for it.
- **A domain event from another module is not to be listened to,** though nothing stops the import: see [Publishing](./publishing.md#the-rule).

---

## Related

- [Events and listeners](./events-and-listeners.md) — listener classes, closures and `listen()`.
- [Subscribers](./subscribers.md) and [Publishing](./publishing.md) — the other registrations.
- [Modules](../core-concepts/modules.md) — the hook among the module's others, and the lifecycle order.
- [Service container](../core-concepts/service-container.md#boot-time-dependency-graph-validation) — what graph validation refuses, and its messages.
- [Errors](./errors.md) — every refusal at boot, by reason.
