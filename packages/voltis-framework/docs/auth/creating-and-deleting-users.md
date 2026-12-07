# Creating and deleting users

`Auth` makes, finds and removes users, anywhere in your app: a controller, a console command, a queue job. This page covers creating a user, an account made for someone else, deleting a user and everything around it, and the finders.

---

## Creating a user

```typescript
// modules/Users/Interface/Controllers/SignInController.ts, in signUp()
const input = await context.request.validate(SignUpRequest);
const user = await Auth.createUser({
    email: input.email,
    password: input.password,
    firstName: input.firstName,
    lastName: input.lastName,
});
```

`Auth.createUser()` trims the address, hashes the password, inserts the row and answers the user. Alongside auth's fields, it takes the columns of your own that your users table declares, typed from your table: here, `firstName` and `lastName`.

- **The password may be left out,** for an account made for someone else, who sets their own with a first-password link (below).
- **`{ emailVerified: true }`** marks the address verified as the user is made, for an address your app has already proved some other way.
- **It does not sign the user in.** `context.auth.establishSession(user)` does that, as sign-up does ([Signing in and out](./signing-in-and-out.md#signing-in-a-user-your-code-already-holds)).
- **`UserCreatedEvent`** is dispatched once the row stands.

### Pass it the fields of a validated request

**Never spread a request's raw body into `createUser()`.** Auth refuses its own columns, `id`, `passwordHash`, `emailVerifiedAt` and `sessionsInvalidatedStamp`, and any key that is not a column of the table, but a column of your own, such as `isAdmin`, is one it cannot tell from any other. Name each field, from a validated request, which holds only what the request class declares, as above.

### What it refuses

| Thrown | When |
|---|---|
| `EmailTakenException` | The address already belongs to a user, a retired one included. Answered as a failed check of the `email` field |
| `ReservedUserColumnError` | A field auth sets itself was given |
| `UnknownUserColumnError` | A key that is not a column of the users table |
| `InvalidNewUserError` | A value auth cannot use, such as an address that is not one |
| `UserInsertSkippedError` | Something on the users table, such as a trigger, skipped the insert without an error |

Sign-up says when an address is taken, which tells a visitor that the address has an account. [Recipes — Hiding whether an address has an account](./recipes.md#hiding-whether-an-address-has-an-account) shows a sign-up that does not.

### Creating a user with something of your own

`createUser()` joins the one read-write database transaction open on the users table's connection, so a user and a row of your own can be made together, and a rollback leaves neither. `UserCreatedEvent` waits for the transaction's COMMIT, and a rollback drops it.

Signing in is refused inside a transaction, so the session is established after it:

```typescript
// modules/Teams/Interface/Controllers/TeamSignUpController.ts
import { Auth } from 'voltis/auth';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';

import { TeamRepository } from '@modules/Teams/Infrastructure/Persistence/TeamRepository';
import { SignUpWithTeamRequest } from '@modules/Teams/Interface/Requests/SignUpWithTeamRequest';

export class TeamSignUpControllerDefinition extends Controller
{
    public constructor(private readonly teams: TeamRepository)
    {
        super();
    }

    public async signUp(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignUpWithTeamRequest);

        const user = await this.transactional(async () =>
        {
            const newUser = await Auth.createUser({
                email: input.email,
                password: input.password,
                firstName: input.firstName,
                lastName: input.lastName,
            });

            this.teams.stage(this.teams.make({ ownerId: newUser.id, name: input.teamName }));
            await this.commit();

            return newUser;
        });

        await context.auth.establishSession(user);

        return context.response.json({ id: user.id }, HttpStatus.CREATED);
    }
}

export const TeamSignUpController = bindController(TeamSignUpControllerDefinition);
```

Any other transaction refuses the call, with `AuthInTransactionError`: one on another connection, more than one open, a read-only one, or one with a stream open ([Auth and transactions](./auth-and-transactions.md)).

---

## An account made for someone else

An admin, or your own code, can make an account for a person who has not signed up: with no password, and a first-password link mailed to them, as the example app's admin page does:

```typescript
// modules/Users/Interface/Controllers/AdminUsersController.ts
import { Auth, FirstPasswordLinkOutcome, Passwords } from 'voltis/auth';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';

import { CreateUserRequest } from '@modules/Users/Interface/Requests/CreateUserRequest';

export class AdminUsersControllerDefinition extends Controller
{
    public async create(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(CreateUserRequest);
        const user = await Auth.createUser({ email: input.email, firstName: input.firstName, lastName: input.lastName });
        const sent = await Passwords.sendFirstPasswordLink(user.id);

        return context.response.json({
            id: user.id,
            linkSent: sent.outcome === FirstPasswordLinkOutcome.Requested,
        }, HttpStatus.CREATED);
    }
}

export const AdminUsersController = bindController(AdminUsersControllerDefinition);
```

- **Only your own code sends one,** for an account that has no password. No public form can ask for a first-password link.
- **It lasts a day,** `auth.passwords.firstPasswordLinkExpiry`, since the person may not open the email for hours, and it works once.
- **Using it verifies the address,** since only the person who reads that mailbox can open it, and the password they choose is the account's.
- **It ends when a password is set,** since every password the framework writes deletes the user's links, and when the person asks for a reset link meanwhile, which replaces it.

`sendFirstPasswordLink()` answers what it did, as `outcome`: `requested`, `too-soon` when a link went to the user within `auth.passwords.resendAfter`, `already-has-password`, or `send-failed` when the email was sent inside the call and could not be sent, with the `error` that says why. The `error` is for the log, never for a response. [Passwords](./passwords.md#first-password-links) covers the page the link opens.

---

## Deleting a user

```typescript
// Illustrative — in a controller action, a command or a job
const deleted = await Auth.deleteUser(userId);
```

`Auth.deleteUser()` answers whether there was a user to delete. Once the delete stands, the user's open streams are ended, their sessions revoked, and `UserDeletedEvent` dispatched:

- **On a table with soft deletes, the user is retired:** the row is kept with `deletedAt` set, so their address stays taken and nobody can sign up as them. `{ hardDelete: true }` deletes the row whatever the table declares, a retired user's row included ([The users table — Retired users](./the-users-table.md#retired-users)).
- **Their reset links, magic links and verification codes** are deleted with the row.
- **Rows of your own that refer to the user** through a foreign key are yours to remove first: one with no `ON DELETE` action makes the database refuse the delete, and nothing is deleted. Declare the key `ON DELETE CASCADE` or `ON DELETE SET NULL`, or remove or reassign the rows in the same transaction, below.
- **It joins a transaction** the same way `createUser()` does: the one read-write transaction on the users table's connection. The sessions, the streams and the event then wait for its COMMIT.

When the revocation of the sessions fails after the delete stood, the failure is logged on the `Auth` channel, the event still goes out, and then the failure is thrown. A session the revocation missed is signed out at its next request anyway, since it finds no user.

---

## Removing a user from your app

`Auth.deleteUser()` removes what auth holds. Everything else of the user's is your app's, and the framework adds nothing for it: their rows in your tables, files you stored for them, an account with a payment provider. Removing a user well is one action in your users module, and reactions in the others.

**1. One action, in one transaction,** whose handler removes what your users module holds and the user together, so a failure leaves the whole account in place:

```typescript
// modules/Users/Application/Actions/DeleteAccount/DeleteAccountAction.ts
import type { AuthUserId } from 'voltis/auth';

export type DeleteAccountAction = {
    readonly userId: AuthUserId;
};
```

```typescript
// modules/Users/Application/Contracts/UserSettingsRepositoryInterface.ts
import type { AuthUserId } from 'voltis/auth';

export interface UserSettingsRepositoryInterface
{
    deleteAllOf(userId: AuthUserId): Promise<void>;
}
```

```typescript
// modules/Users/Application/Actions/DeleteAccount/DeleteAccountHandler.ts
import { AuthManager } from 'voltis/auth';

import { Handler } from '@shared/Application/Handlers/Handler';
import type { UserSettingsRepositoryInterface } from '@modules/Users/Application/Contracts/UserSettingsRepositoryInterface';
import type { DeleteAccountAction } from './DeleteAccountAction';

export class DeleteAccountHandler extends Handler
{
    public constructor(
        private readonly auth: AuthManager,
        private readonly settings: UserSettingsRepositoryInterface
    )
    {
        super();
    }

    public async handle(action: DeleteAccountAction): Promise<void>
    {
        await this.transactional(async () =>
        {
            await this.settings.deleteAllOf(action.userId);
            await this.auth.deleteUser(action.userId, { hardDelete: true });
        });
    }
}
```

**2. The other modules react to `UserDeletedEvent`,** which is dispatched once the delete stands, in their own `events()` hook. Work that is slow, or reaches another service, such as deleting stored files, is queued as a job from the listener, since a framework event cannot have a queued listener. An auth event's `userId` is a `SessionUserId`, the type the session keeps a user's id as:

```typescript
// modules/Files/Application/Listeners/DeleteFilesOfDeletedUser.ts
import type { UserDeletedEvent } from 'voltis/auth';

import { Listener } from '@shared/Application/Listeners/Listener';
import { DeleteUserFilesJob } from '@modules/Files/Application/Jobs/DeleteUserFilesJob';

export class DeleteFilesOfDeletedUser extends Listener
{
    public async handle(event: UserDeletedEvent): Promise<void>
    {
        await this.queue(DeleteUserFilesJob, { userId: event.userId });
    }
}
```

```typescript
// modules/Files/Application/Jobs/DeleteUserFilesJob.ts
import type { SessionUserId } from 'voltis/session';

import { Job } from '@shared/Application/Jobs/Job';

export class DeleteUserFilesJob extends Job<{ userId: SessionUserId }>
{
    public async handle(): Promise<void>
    {
        // Delete the files stored for this.payload.userId.
    }
}
```

```typescript
// modules/Files/FilesModule.ts
import { UserDeletedEvent } from 'voltis/auth';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import { Module } from 'voltis/system';

import { DeleteFilesOfDeletedUser } from '@modules/Files/Application/Listeners/DeleteFilesOfDeletedUser';

export class FilesModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(UserDeletedEvent, DeleteFilesOfDeletedUser);
    }
}
```

**3. Retire, or delete for good.** Retiring, the default on a table with soft deletes, keeps the row and the address taken, which suits an account closed by its owner or an admin. A request to erase a person's data needs `{ hardDelete: true }`, as above, and your own modules' data removed with it.

---

## Finding users

| Call | Answers |
|---|---|
| `Auth.findUser(id)` | The user, or `null` |
| `Auth.findUserOrFail(id)` | The user, or `UserNotFoundError`, which the default exception handler answers with a `404` |
| `Auth.findUserByEmail(address)` | The user with that address, compared without regard to letter case, or `null` |

- **A retired user is never found.**
- **An id in any spelling finds its user,** such as `'42'` for `42`, while the session, a revocation and the events use the id the table holds. Text that is not an address a user can have finds no user, and runs no query.
- **They read; they never change anything.** Each answers an `AuthUser`, a read-only copy ([The users table — The user auth hands out](./the-users-table.md#the-user-auth-hands-out)). They run anywhere, inside a transaction included, where they read through it.

---

## In application code

A controller or a route closure uses the `Auth` facade. A handler, a listener, a job or a service injects `AuthManager` instead, as the handler above does, so its dependencies are in its constructor and a test can hand it what it needs. The same holds for `Passwords` (`PasswordManager`), `EmailVerification` (`EmailVerifier`) and `MagicLinks` (`MagicLinkManager`).

Each call that writes, `createUser()` and `deleteUser()` among them, is refused from work its request did not await, with `RequestScopeEndedError`, before it reads anything: such work has nobody to answer to, so put it in a job ([Auth and transactions](./auth-and-transactions.md#work-its-request-did-not-await)).

---

## Related

- [The users table](./the-users-table.md) — your table, retired users, and changing a user.
- [Passwords](./passwords.md) — first-password links and setting a password.
- [Auth and transactions](./auth-and-transactions.md) — where each call may run.
- [Events](./events.md) — `UserCreatedEvent` and `UserDeletedEvent`.
- [Application layer](../core-concepts/application-layer.md) — handlers, and the commit methods.
- [Managing sessions](../session/managing-sessions.md) — a user's sessions outside a request.
