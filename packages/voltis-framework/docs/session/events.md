# Session events

The session announces what happens to it with events your modules can listen to: a session stored for the first time, a user attached, a device signed out. They are **framework events**: dispatched only by the framework, and heard like any other event.

```typescript
// Illustrative — in a module's events() hook
events.listen(SessionUserAttachedEvent, NotifyOfNewDevice);
```

---

## The events

Every event comes from `voltis/session`. Those for one session carry its `sessionId`, the row's id, never the ID in the visitor's cookie.

| Event | Dispatched when | Fields |
|---|---|---|
| `SessionStartedEvent` | A session is stored for the first time: a visitor's first write, or a user attached to a guest's session that was not stored | `sessionId`, `userId` (or `null`), `ipAddress`, `userAgent` |
| `SessionRegeneratedEvent` | A stored session is given a new ID by `regenerate()`. A request that also attached or detached a user reports that change instead | `sessionId`, `userId` (or `null`), `ipAddress`, `userAgent` |
| `SessionInvalidatedEvent` | A stored session is deleted by `invalidate()` | `sessionId`, `userId` (or `null`), `ipAddress`, `userAgent` |
| `SessionUserAttachedEvent` | A user is attached by `attachUser()`, and the ID rotated with it. On a session the attach first stores, it follows that session's `SessionStartedEvent` | `sessionId`, `userId`, `previousUserId` (or `null`), `ipAddress`, `userAgent` |
| `SessionUserDetachedEvent` | A session's user is removed by `detachUser()`, and the ID rotated with it | `sessionId`, `userId`, `ipAddress`, `userAgent` |
| `SessionsRevokedEvent` | Sessions are deleted by something other than their own request, and at least one was | `scope`, `revokedCount` |

`ipAddress` and `userAgent` are the request's, or `null` when it carried none that could be stored ([Devices](./users-and-devices.md#devices)). Both come from the client: treat them as untrusted text.

### `SessionsRevokedEvent`

Dispatched by every revocation that deleted at least one session: `SessionManager`'s, `session.revokeOthers()`, and the `session:revoke` command. One that found nothing to delete dispatches nothing, so `revokedCount` is always at least one. Its `scope` says which sessions the revocation covered:

| `scope.kind` | Covered | Also carries |
|---|---|---|
| `one-session` | The one session named, whoever it belonged to | `sessionId` |
| `user` | A user's sessions | `userId`, and `sparedSessionId`: the session left signed in, or `null` |
| `everyone` | Every session in the store | |

A prune of expired sessions dispatches no event: an expired session was already unusable.

---

## When they are dispatched

- **Once the change is stored.** An event goes out after the write it reports stands, and never for a save that did not: one that was [superseded](./storage-and-saving.md#every-write-is-fenced), failed, or belonged to an aborted request.
- **Before the response is sent,** for the events of a request's own session: they are dispatched as the response is finalised, after the save. Several from one request go out in the order their changes were made.
- **In-process.** Their listeners run in the request, command or job that caused them, one at a time.

---

## Listening

A module listens in its `events()` hook, as to any event:

```typescript
// modules/Account/AccountModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import { SessionUserAttachedEvent } from 'voltis/session';

import { NotifyOfNewDevice } from '@modules/Account/Application/Listeners/NotifyOfNewDevice';

export class AccountModule extends Module
{
    public register(_container: ServiceContainer): void
    {
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(SessionUserAttachedEvent, NotifyOfNewDevice);
    }
}
```

A listener's `handle()` runs before the response is sent, so work that takes time, such as sending an email, is queued. This one emails a user when they are signed in somewhere new, whatever signed them in:

```typescript
// modules/Account/Application/Listeners/NotifyOfNewDevice.ts
import { MailManager } from 'voltis/mail';
import type { SessionUserAttachedEvent } from 'voltis/session';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { UserContactReadModelInterface } from '@modules/Account/Application/Contracts/UserContactReadModelInterface';
import { NewDeviceMail } from '@modules/Account/Application/Mail/NewDeviceMail';

export class NotifyOfNewDevice extends Listener
{
    public constructor(
        private readonly contacts: UserContactReadModelInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public async handle(event: SessionUserAttachedEvent): Promise<void>
    {
        const contact = await this.contacts.forUser(event.userId);

        await this.mail.to(contact.email).queue(NewDeviceMail, {
            userAgent: event.userAgent,
            ipAddress: event.ipAddress,
        });
    }
}
```

The mail's props are plain values copied from the event, never the event itself.

---

## What is different about a framework event

- **Your code cannot dispatch one.** `dispatch()`, the events declared on a commit and the release of a domain event all refuse a framework event with a `FrameworkEventDispatchError`, so a listener can rely on what the event reports.
- **A queued listener cannot listen to one.** A listener declaring `queued = true` registered for a session event fails the boot. Queue a mail or a job from an in-process listener instead, as above.
- **A listener that throws is logged on the `Events` channel, and changes nothing else.** The change the event reports already stands, and the response goes out as it would have. The listeners registered after the one that threw do not run for that event.
- **A listener cannot use the request's session.** The session is closed by the time its events go out, so `context.session` would throw `SessionClosedError`; everything a listener needs is on the event.

[Dispatching — Framework events](../events/dispatching.md#framework-events) covers framework events in general.

---

## Related

- [Events](../events/index.md) — events and listeners in Voltis, and the `events()` hook.
- [Dispatching — Framework events](../events/dispatching.md#framework-events) — what every framework event shares.
- [Framework events](../events/framework-events.md) — every framework event, the session's and the mail's, in one list.
- [Users and devices](./users-and-devices.md) — the methods whose changes these events report.
- [Managing sessions](./managing-sessions.md) — the revocations behind `SessionsRevokedEvent`.
- [Queueing](../queue/queueing.md) — queueing a job from a listener.
- [Mail — Queueing mail](../mail/queueing-mail.md) — queueing a mail from a listener, as the example does.
