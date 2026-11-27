# Subscribers

A subscriber is one class that handles several events and shares the dependencies its constructor declares. Where a module would otherwise write several listener classes injecting the same services, one subscriber says it in one place.

```typescript
// modules/Accounts/Application/Listeners/AccountEmails.ts
import type { SubscriptionRegistrar } from 'voltis/events';
import { MailManager } from 'voltis/mail';

import { Subscriber } from '@shared/Application/Listeners/Subscriber';
import type { UserContactReadModelInterface } from '@modules/Accounts/Application/Contracts/UserContactReadModelInterface';
import { PasswordChangedEvent } from '@modules/Accounts/Application/Events/PasswordChangedEvent';
import { UserRegisteredEvent } from '@modules/Accounts/Application/Events/UserRegisteredEvent';
import { SecurityNoticeMail } from '@modules/Accounts/Application/Mail/SecurityNoticeMail';
import { WelcomeMail } from '@modules/Accounts/Application/Mail/WelcomeMail';

export class AccountEmails extends Subscriber
{
    public constructor(
        private readonly contacts: UserContactReadModelInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public static subscribe(events: SubscriptionRegistrar<AccountEmails>): void
    {
        events.on(UserRegisteredEvent, (emails, event) => emails.sendWelcome(event));
        events.on(PasswordChangedEvent, (emails, event) => emails.sendSecurityNotice(event));
    }

    public async sendWelcome(event: UserRegisteredEvent): Promise<void>
    {
        const contact = await this.contacts.forUser(event.userId);

        await this.mail.to(contact.email).queue(WelcomeMail, { name: contact.name });
    }

    public async sendSecurityNotice(event: PasswordChangedEvent): Promise<void>
    {
        const contact = await this.contacts.forUser(event.userId);

        await this.mail.to(contact.email).queue(SecurityNoticeMail, { name: contact.name });
    }
}
```

A module registers it in its `events()` hook, in one line:

```typescript
// Illustrative — in a module's events() hook
events.subscribe(AccountEmails);
```

---

## How it works

- **The static `subscribe()` runs once, at boot,** as the module's hook registers the class. It declares each event the subscriber handles, and the handler for it.
- **`events.on()` infers both parameters.** `emails` is the subscriber, and `event` is an instance of the event class, so a renamed method, a wrong event or a wrong parameter type fails to compile. No method name travels as a string.
- **A handler is a plain function,** usually one call on the subscriber. It may be asynchronous, and is awaited before the next listener runs.
- **The container resolves the subscriber for each delivery,** in the [scope the delivery runs in](./where-deliveries-run.md#the-scope-a-listener-runs-in), as it does a listener class, and hands it to the handler. So each delivery meets a new instance, unless your module binds the class otherwise, and its methods see the fields its constructor set.
- **It carries the commit methods and `dispatch()`,** as a listener does.

---

## What it shares with listeners

A subscriber's handlers are ordinary registrations:

- **They take their place in the event's list of listeners** at the point `subscribe()` was called ([The order listeners run in](./events-and-listeners.md#the-order-listeners-run-in)).
- **Its class is checked at boot** as a listener class is: dependencies bound in `register()`, and the class exported ([Registering](./registering.md#what-the-boot-checks)).
- **It can handle a base class,** and hears every event that extends it. Inside its own module it can handle a domain event, whose listeners run once its commit stands.
- **A failure behaves as a listener's does** ([What a listener's failure does](./events-and-listeners.md#what-a-listeners-failure-does)). A failure after a commit names it by its handler: `AccountEmails's handler for UserRegisteredEvent`.

---

## What gets refused

Each refusal is a [`ListenerRegistrationError`](./errors.md#listenerregistrationerror), failing the boot:

| Reason | Fires when |
|---|---|
| `not-a-subscriber` | The class does not extend `Subscriber`, or has no static `subscribe()` |
| `duplicate-subscriber` | The same class is subscribed twice |
| `empty-subscriber` | Its `subscribe()` declared no handler, so the class would never run |

Declaring two handlers for one event inside a subscriber is not refused: both run, in the order they were declared.

---

## A subscriber or listener classes?

| Reach for | When |
|---|---|
| A listener class | One reaction to one event, or reactions with different dependencies. Its name says what it does, and each can be tested and removed alone. |
| A subscriber | Several events handled by one concern with shared dependencies, such as an audit trail or the emails a module sends. It is named for the concern: `AccountEmails`. |
| A closure | A reaction of a line or two, with no dependencies. |

---

## Related

- [Events and listeners](./events-and-listeners.md) — listener classes, and the order everything runs in.
- [Registering](./registering.md) — the hook `subscribe()` is called from, and what the boot checks.
- [Dispatching](./dispatching.md) — what a dispatch guarantees, for a subscriber's handlers as for a listener.
- [Errors](./errors.md#listenerregistrationerror) — every registration refusal, by reason.
- [Sending mail](../mail/sending-mail.md) — queueing the mails a subscriber like this one sends.
