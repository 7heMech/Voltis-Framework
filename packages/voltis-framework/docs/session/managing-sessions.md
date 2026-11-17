# Managing sessions outside a request

`SessionManager` is the session store as code outside a request reaches it: a job, a command, a listener, an application service, or a controller managing a user's devices. Inject it like any other service:

```typescript
// modules/Account/Application/Services/AccountSecurity.ts
import { Service } from '@shared/Application/Services/Service';
import { SessionManager } from 'voltis/session';

export class AccountSecurity extends Service
{
    public constructor(private readonly sessions: SessionManager)
    {
        super();
    }

    public async signOutEverywhere(userId: number): Promise<number>
    {
        return await this.sessions.revokeAllForUser(userId);
    }
}
```

It works with `session.enabled` off too, on a table that exists.

---

## Its methods

| Method | Answers | What it does |
|---|---|---|
| `listForUser(userId)` | `readonly SessionSummary[]` | A user's sessions that have not expired, the most recently used first |
| `revokeForUser(userId, sessionId)` | `SessionRevocation` | Revokes one session, only when it belongs to `userId` |
| `revoke(sessionId)` | `SessionRevocation` | Revokes one session, whoever it belongs to |
| `revokeAllForUser(userId, { except })` | `number` | Revokes every session of a user, sparing the one `except` names |
| `revokeEverySession()` | `number` | Revokes every session in the store, every user's and every guest's |
| `pruneExpired(shouldStop?)` | `number` | Deletes expired sessions, a chunk at a time |
| `isEnabled` | `boolean` | Whether `session.enabled` is on |

A `SessionSummary` carries a session's `id`, `ipAddress`, `userAgent`, `device`, `createdAt`, `lastActivityAt` and `expiresAt`, and nothing secret: never the ID in its cookie, its hash or its values. Listing a user's devices is shown on [Users and devices](./users-and-devices.md#a-your-devices-page).

A `SessionRevocation` is `{ outcome: 'revoked' }` or `{ outcome: 'not-found' }`. A session is not found when it expired, was revoked already, or, for `revokeForUser()`, belongs to another user.

---

## Revoking

A revocation deletes the session's row at once:

- **It stops working on its next request.** The cookie its browser holds names no session any more, so that request starts as a guest's.
- **A request of that session already running cannot bring it back.** Every write a request makes is fenced on the session it loaded, so its save writes nothing and sends no cookie ([Storage and saving](./storage-and-saving.md#every-write-is-fenced)).

```typescript
// Illustrative — an administrator's action, with an injected SessionManager
await this.sessions.revokeAllForUser(userId);

// "Sign out my other devices", from a controller, sparing the session asking:
await this.sessions.revokeAllForUser(userId, { except: context.session.id });
```

Inside a request, `context.session.revokeOthers()` does the last of these for the session's own user ([User binding](./users-and-devices.md#user-binding)).

Each revocation that deleted at least one session dispatches a `SessionsRevokedEvent` with its scope and count, once its statement has run. One that found none dispatches nothing ([Session events](./events.md#sessionsrevokedevent)).

---

## Ids are checked before any statement

- **A user id that does not fit `session.userIdType`** throws `SessionUserIdError` from every method that takes one: an integer no larger than `Number.MAX_SAFE_INTEGER` for `bigint`, a uuid string for `uuid`.
- **A session id that is not a uuid names no session.** `revoke()` and `revokeForUser()` answer `not-found` and `except` spares nothing, with no statement run. A controller can hand on an id taken from a request as it is.

---

## No write inside a database transaction

Every write here (each revocation and the prune) refuses to run inside a database transaction, on any connection, with a `SessionInTransactionError`. So do `session.revokeOthers()` and the session's lock.

A session write always stands on its own:

- **Inside a transaction on the session's own connection,** the write would roll back with the transaction after its event had already gone out.
- **Inside one on another connection,** it could wait for ever on a session row that transaction holds.

To revoke as part of your own work, revoke once your commit has stood, from `afterCommit()`, which runs its callback after the COMMIT when a transaction surrounds the commit:

```typescript
// Illustrative — ChangePasswordHandler.handle, with injected users and sessions
user.changePassword(passwordHash);

this.users.stage(user);
this.afterCommit(async () =>
{
    await this.sessions.revokeAllForUser(userId);   // signs the user out everywhere once the new password stands
});
await this.commit();
```

Work that runs after a whole `transactional()` goes in its `afterCommit` option instead ([The application layer](../core-concepts/application-layer.md#aftercommit)).

Reading, with `listForUser()`, works anywhere.

---

## Pruning

An expired session never loads, whether or not its row is still there, so pruning only frees space. `pruneExpired()` deletes the sessions past their absolute deadline or unused for longer than `session.idleTimeout`, a chunk at a time, and answers how many it deleted. `shouldStop` is asked between chunks, and what a stopped prune leaves, the next one deletes.

The framework already prunes hourly through the queue, and `bun voltis session:prune` prunes by hand: see [Commands and pruning](./commands-and-pruning.md).

---

## What it cannot do

`SessionManager` cannot change a session's values. A job that wants to leave something for a user's next visit, such as a notice, belongs in a table of your own, read when the user next comes: a write from outside a session's request would merge into a session its browser may be saving at that moment. A notifications module that does this for you is planned, but not available yet (*Coming soon*).

---

## Related

- [Users and devices](./users-and-devices.md) — a "your devices" page built on `listForUser()` and `revokeForUser()`.
- [Session events](./events.md) — `SessionsRevokedEvent`, dispatched by each revocation.
- [Commands and pruning](./commands-and-pruning.md) — `session:revoke` and `session:prune`, the same operations from the command line.
- [Storage and saving](./storage-and-saving.md) — why a revoked session cannot be stored again by a request in flight.
- [The application layer](../core-concepts/application-layer.md) — `afterCommit()` and the other commit methods.
- [Errors](./errors.md) — `SessionInTransactionError`, `SessionUserIdError` and the rest.
