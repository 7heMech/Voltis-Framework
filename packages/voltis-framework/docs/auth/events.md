# Auth events

Auth dispatches an event for each thing that happens to a user: created, deleted, signed in or out, a password changed, an address verified or changed, and someone signing in as them. Your app listens to them to react, such as recording an account's activity or tidying up after a user is removed.

They are [framework events](../events/framework-events.md): any module may listen to them, and only the framework dispatches them.

---

## Listening

A module listens in its `events()` hook, as it does to any event:

```typescript
// modules/Activity/ActivityModule.ts
import { PasswordChangedEvent, UserSignedInEvent } from 'voltis/auth';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import { Module } from 'voltis/system';

import { RecordPasswordChange } from '@modules/Activity/Application/Listeners/RecordPasswordChange';
import { RecordSignIn } from '@modules/Activity/Application/Listeners/RecordSignIn';

export class ActivityModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(UserSignedInEvent, RecordSignIn);
        events.listen(PasswordChangedEvent, RecordPasswordChange);
    }
}
```

```typescript
// modules/Activity/Application/Listeners/RecordSignIn.ts
import type { UserSignedInEvent } from 'voltis/auth';
import { log } from 'voltis/logging';

import { Listener } from '@shared/Application/Listeners/Listener';

export class RecordSignIn extends Listener
{
    public async handle(event: UserSignedInEvent): Promise<void>
    {
        log().info('A user signed in.', { userId: event.userId, method: event.method });
    }
}
```

- **A framework event cannot have a queued listener.** A listener that has slow work to do, or reaches another service, queues a job for it with `this.queue()`.
- **A listener that throws is logged,** and changes nothing about what the event reports: the change has already stood.
- **Events carry ids and plain values,** never the user's row. A listener that needs more reads it, through `Auth.findUser()` or a read model of your own.
- **A `sessionId` is the session row's id,** the same as `context.session.id`, never the ID in the visitor's cookie. It is `null` when the session store reported none.

---

## The events

| Event | Its fields | Dispatched |
|---|---|---|
| `UserCreatedEvent` | `userId`, `hasPassword`, `isEmailVerified` | Once the new user's row stands: after the COMMIT, when the call joined a transaction |
| `UserDeletedEvent` | `userId`, `wasRetired` | Once the delete stands, after the user's sessions were signed out, whether or not that succeeded |
| `UserSignedInEvent` | `userId`, `method`, `sessionId` | Once the session's save stands, before the response is sent |
| `UserSignedOutEvent` | `userId`, `sessionId`, `reason` | Once the session's save stands, before the response is sent |
| `SignInFailedEvent` | `emailAddress`, `userId`, `reason` | Inside the sign-in, before the failure is answered |
| `PasswordResetRequestedEvent` | `userId` | Where the reset link is made: in the queue worker that sends it, or in the call |
| `PasswordChangedEvent` | `userId`, `reason`, `endedSessions` | Once the new password stands, after the sessions it ends were signed out |
| `EmailVerifiedEvent` | `userId` | Once the address is verified, only when it was not already |
| `EmailChangeRequestedEvent` | `userId`, `currentEmail`, `requestedEmail` | Once a change of address is saved, waiting for its code |
| `EmailChangedEvent` | `userId`, `previousEmail`, `newEmail`, `reason`, `notifiesPreviousAddress` | Once the new address stands, after the sessions it ends were signed out |
| `ImpersonationStartedEvent` | `impersonatorId`, `userId`, `reason`, `isReadOnly`, `maxDurationMs`, `sessionId` | Once the session's save stands, before the response is sent |
| `ImpersonationEndedEvent` | `impersonatorId`, `userId`, `reason`, `sessionId` | Once the session's save stands, before the response is sent |

The value sets their fields use are exported from `voltis/auth`:

- `UserSignedInEvent.method` is a `SignInMethod`: `password`, `magic-link` or `direct`.
- `UserSignedOutEvent.reason` is a `SignOutReason`, described on [Signing in and out](./signing-in-and-out.md#why-a-session-was-signed-out).
- `SignInFailedEvent.reason` is a `SignInFailureReason`: `unknown-address`, `wrong-password`, `no-password`, `unreadable-hash`, `magic-link-unusable` or `magic-link-unverified-address`.
- `PasswordChangedEvent.reason` is a `PasswordChangeReason`: `reset`, `change` or `set`.
- `EmailChangedEvent.reason` is an `EmailChangeReason`: `confirmed`, for the person's own change, or `set`, for `Auth.changeEmail()`.
- `ImpersonationEndedEvent.reason` is an `ImpersonationEndReason`, described on [Signing in as another user](./signing-in-as-another-user.md#how-it-ends).

---

## Notes on particular events

- **`SignInFailedEvent` holds the address that was typed,** trimmed, or `null` when what was sent is not an address, and for a magic link. Auth's own log record of a failed sign-in never holds the address: a listener that keeps it is responsible for it. It is the place to add a check of your own after repeated failures ([Recipes — Acting on repeated failed sign-ins](./recipes.md#acting-on-repeated-failed-sign-ins)).
- **`UserSignedOutEvent` is dispatched for every sign-out,** the ones a visitor did not ask for included: a session signed out by a password reset elsewhere dispatches its own at its next request. A listener that acts only on a sign-out the visitor made checks `reason`.
- **Signing in as another user dispatches no `UserSignedInEvent`,** and stopping it no `UserSignedOutEvent`: nobody signed in or out. Its own events say who was acting as whom.
- **`PasswordResetRequestedEvent` is never dispatched** for an address with no account, for a request inside the gap between links, or for a first-password link.
- **`UserDeletedEvent` goes out even when signing the user's sessions out failed,** and the failure is thrown after it ([Auth and transactions](./auth-and-transactions.md#when-something-after-a-commit-fails)).

---

## Related

- [Framework events](../events/framework-events.md) — every event the framework dispatches.
- [Events and listeners](../events/events-and-listeners.md) — writing a listener.
- [Signing in and out](./signing-in-and-out.md) — sign-ins, sign-outs and their reasons.
- [Creating and deleting users](./creating-and-deleting-users.md) — reacting to a deleted user, with a queued job.
- [Recipes](./recipes.md) — a check of your own after repeated failed sign-ins.
