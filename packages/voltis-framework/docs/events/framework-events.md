# Framework events

The framework announces what it has done with **framework events**: a session stored for the first time, a user signed in, a mail sent or failed. Your modules listen to them as to any event, and only the framework dispatches them.

This page lists every framework event, with a line on each. The page of the module that dispatches an event has its fields, its timing and its examples in full.

```typescript
// Illustrative — in a module's events() hook; NotifyOfNewDevice and AlertOnFailedMail are listeners of your own.
events.listen(SessionUserAttachedEvent, NotifyOfNewDevice);
events.listen(MailFailedEvent, AlertOnFailedMail);
```

Your own events are not listed here: an application event belongs to the module that defines it, in its `Application/Events/` folder ([Events and listeners](./events-and-listeners.md)).

---

## Every framework event

### Session, from `voltis/session`

| Event | Dispatched when |
|---|---|
| `SessionStartedEvent` | A session is stored for the first time: a visitor's first write to it, or a user attached to a guest's session that was not stored yet |
| `SessionRegeneratedEvent` | A stored session is given a new ID by `session.regenerate()`, so the ID the visitor held before no longer names it |
| `SessionInvalidatedEvent` | A stored session is deleted by `session.invalidate()`, as signing a user out does |
| `SessionUserAttachedEvent` | A user is attached to a session by `session.attachUser()`, as signing in does, and the session's ID is rotated with it |
| `SessionUserDetachedEvent` | A session's user is removed by `session.detachUser()`, keeping the session and its values, and the session's ID is rotated with it |
| `SessionsRevokedEvent` | Sessions are deleted by something other than their own request, such as `SessionManager`, `session.revokeOthers()` or `session:revoke`, and at least one was deleted |

An event about one session is dispatched once the change it reports is stored, and before the response is sent. `SessionsRevokedEvent` is dispatched once the deletion has run, which may be in a command or a job rather than a request. Their fields are on [Session events](../session/events.md).

### Mail, from `voltis/mail`

| Event | Dispatched when |
|---|---|
| `MailSentEvent` | A mailer has taken a mail: a mail server accepted it for at least one recipient, or the `log` mailer wrote it to the log |
| `MailFailedEvent` | A mail was not sent and will not be tried again: a `send()` failed, or a queued mail failed for the last time |

Each is dispatched in the process that sent the mail, which is a queue worker for a queued mail, after its row is written to the mail history when the history is on. Their fields, and why a mail failed, are on [Mail — Events](../mail/events.md).

### Auth, from `voltis/auth`

| Event | Dispatched when |
|---|---|
| `UserCreatedEvent` | `Auth.createUser()` has inserted a user |
| `UserDeletedEvent` | `Auth.deleteUser()` has deleted a user's row, or retired it when the users table has soft deletes and the call asked for no hard delete. It is dispatched after the attempt to revoke the user's sessions, whether or not that succeeded, since the user is gone either way |
| `UserSignedInEvent` | A request's session, once saved, belongs to a user it did not belong to when the request began: a sign-in with `context.auth.authenticate()`, `context.auth.authenticateWithMagicLink()` or `context.auth.establishSession()`, or a user attached through `context.session` itself |
| `UserSignedOutEvent` | A request's session, once saved, no longer belongs to the user it belonged to when the request began: the user signed out, someone else signed in over their session, or the session was ended because its user is gone or their sessions were invalidated |
| `SignInFailedEvent` | A sign-in with an address and a password, or with a magic link, failed, whatever the reason |
| `PasswordResetRequestedEvent` | `Passwords.sendResetLink()` was called with a user's address, and their reset link was made and its email sent |
| `PasswordChangedEvent` | A user's password was changed: by `Passwords.reset()`, by `context.auth.changePassword()` or by `Passwords.set()` |
| `EmailVerifiedEvent` | A user's address was marked verified: by the code they typed in, with `EmailVerification.verify()`, or by a password reset on an account whose address had never been verified |
| `EmailChangeRequestedEvent` | A signed-in user asked to change their email address, with `context.auth.requestEmailChange()`, and the change was saved to wait for the code sent to the new address |
| `EmailChangedEvent` | A user's email address was changed: by the signed-in user, who asked for the change and typed in the code sent to the new address, with `context.auth.confirmEmailChange()`, or by the app's own code, with `Auth.changeEmail()` |
| `ImpersonationStartedEvent` | A user was signed in as another user, with `context.auth.impersonate()`: the impersonator's session, once saved, records who they act as |
| `ImpersonationEndedEvent` | Signing in as another user ended: it was stopped, it reached its time limit, the app's rule no longer allows it, the other user is gone, or the impersonator's session ended |

`UserCreatedEvent` and `UserDeletedEvent` are dispatched once the write stands: after the COMMIT, when the call was made inside a database transaction, and never when that transaction rolls back. The two session events are dispatched once the session's save stands, before the response is sent, and carry the id of the session's row, never the ID in the visitor's cookie. `SignInFailedEvent` is dispatched inside the sign-in, before the failure is answered. For a sign-in with a password it carries the address that was tried, which is personal data the framework itself never logs: a listener that records it is responsible for it. A failed magic link carries no address.

`PasswordResetRequestedEvent` is dispatched where the link is made: by the queue worker that sends the email when auth mail is queued, and inside the call otherwise. It is never dispatched for an address with no account. `PasswordChangedEvent` is dispatched once the new password stands, after the attempt to revoke the sessions the change ends, and says how it was changed: `reset`, `change` or `set`. `EmailVerifiedEvent` is dispatched only when the user's row changed, so never for an address that was already verified. None of the three carries a password, a token, a code or an address.

`EmailChangedEvent` is dispatched once the new address stands, after the attempt to revoke the sessions the change ends. It carries the user's id, the address the account had before the change, the one the change gave it, how it was changed (`confirmed` or `set`), and `notifiesPreviousAddress`, which says whether a notice of the change goes to the address the account had. It is `true` when the old address had been verified, unless `Auth.changeEmail()` was called with `notifyPreviousAddress: false`, so a listener that tells the user of a change itself can skip one an admin made quietly. The notice is sent after the event, so `true` does not mean it arrived. `EmailChangeRequestedEvent` is dispatched by `context.auth.requestEmailChange()` once the change is saved and its code's email handed on, whether or not that email could then be sent, and carries the user's id, the address the account has and the one asked for. A request answered `too-soon` dispatches nothing, and so do a new code sent for a waiting change and a cancelled change.

`UserSignedOutEvent` carries the user's id, the id of the session's row, and `reason`, a `SignOutReason` from `voltis/auth`: `signed-out` (the request called `context.auth.invalidateSession()`), `replaced-by-sign-in` (another user signed in on the session), `session-out-of-date` (the user was signed out everywhere, by a change of password or of address, after the session was made), `user-gone` (the user was deleted or retired) or `direct` (the app took the user off the session through `context.session` itself). The first two are sign-outs the visitor asked for in that request. `session-out-of-date` and `user-gone` are reported at the next request of a session the visitor last used before the change that ended it, so a listener that should act only on a sign-out the visitor made, such as one that records it, checks `reason`.

`ImpersonationStartedEvent` and `ImpersonationEndedEvent` are dispatched once the session's save stands, before the response is sent. Each carries the id of the impersonator and of the user they act as, and the id of the session's row. The first also carries the reason given to `impersonate()`, whether it is read-only and how long it may last, and the second why it ended: `stopped`, `time-limit`, `rule-refused`, `user-gone` or `session-ended`. The session stays the impersonator's own throughout, so neither `UserSignedInEvent` nor `UserSignedOutEvent` is dispatched when one starts or stops. One that ends because the impersonator signed out is reported beside that sign-out.

---

Every field of each, and the advice on listening to them, is on [Auth events](../auth/events.md).

## What every framework event has in common

- **Only the framework dispatches one.** `dispatch()`, the events declared on a commit or a transaction, and a domain event's release all refuse it with [`FrameworkEventDispatchError`](./errors.md#frameworkeventdispatcherror), and so does a class of your own that extends one. A publication into one fails the boot. So a listener can rely on what the event reports.
- **It reports work that already stands,** so a listener that fails is logged on the `Events` channel and changes nothing: it is not thrown to the code that caused the event. The listeners registered after the one that failed do not run for that event.
- **It is never queued.** A queued listener registered for one fails the boot. A listener with slow work runs in-process and queues a job.
- **Its listeners are awaited,** so a slow listener holds up the code that caused the event, such as a `send()`.

[Dispatching — Framework events](./dispatching.md#framework-events) covers these rules in full.

---

## Related

- [Dispatching — Framework events](./dispatching.md#framework-events) — what differs about a framework event, and the refusals.
- [Registering](./registering.md) — the `events()` hook a listener is registered in.
- [Session events](../session/events.md) — the session's events, with their fields and when each goes out.
- [Mail — Events](../mail/events.md) — `MailSentEvent` and `MailFailedEvent`, with their fields and why a mail failed.
- [Events errors](./errors.md#frameworkeventdispatcherror) — `FrameworkEventDispatchError`, for code that tries to dispatch one.
