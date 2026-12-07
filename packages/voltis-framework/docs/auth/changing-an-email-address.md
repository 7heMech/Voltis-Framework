# Changing an email address

A signed-in user changes their own address by asking for the change, with their current password, and typing in a code mailed to the new address. Until then, nothing about the account changes. An admin, or your own code, changes an address in one call instead.

---

## The person's own change

```typescript
// modules/Users/Interface/Controllers/EmailChangeController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { ChangeEmailRequest } from '@modules/Users/Interface/Requests/ChangeEmailRequest';
import { ConfirmEmailChangeRequest } from '@modules/Users/Interface/Requests/ConfirmEmailChangeRequest';
import { PendingEmailChangeResource } from '@modules/Users/Interface/Resources/PendingEmailChangeResource';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

export class EmailChangeControllerDefinition extends Controller
{
    public async request(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ChangeEmailRequest);
        const requested = await context.auth.requestEmailChange({ email: input.email, currentPassword: input.currentPassword });

        return context.response.json({ outcome: requested.outcome });
    }

    public async confirm(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ConfirmEmailChangeRequest);
        const user = await context.auth.confirmEmailChange(input.code);

        return context.response.json(UserResource.make(user));
    }

    public async pending(context: Context): Promise<HttpResponse>
    {
        const pendingChange = await context.auth.pendingEmailChange();

        return context.response.json({ pendingEmailChange: PendingEmailChangeResource.make(pendingChange) });
    }

    public async resend(context: Context): Promise<HttpResponse>
    {
        const resent = await context.auth.resendEmailChangeCode();

        return context.response.json({ outcome: resent.outcome });
    }

    public async cancel(context: Context): Promise<HttpResponse>
    {
        await context.auth.cancelEmailChange();

        return context.response.noContent();
    }
}

export const EmailChangeController = bindController(EmailChangeControllerDefinition);
```

Every route behind these is in the web and auth groups. Each call that changes something is refused while signed in as another user (`ImpersonationActiveException`) and inside a database transaction. `pendingEmailChange()` only reads, so it answers in both, while signed in as another user with that user's waiting change.

### Asking for the change

`context.auth.requestEmailChange({ email, currentPassword })` checks the user's current password, and mails a code to the new address. It answers what it did, as `outcome`, an `EmailChangeRequestOutcome`:

| `outcome` | What happened |
|---|---|
| `EmailChangeRequestOutcome.Requested` | The change waits, and its code is on its way |
| `EmailChangeRequestOutcome.TooSoon` | A code for a change of address went to the user less than `auth.verification.resendAfter` ago, to any address, so none was sent |
| `EmailChangeRequestOutcome.SendFailed` | The email was sent inside the call, and could not be sent. `error` says why, for the log |

It refuses, each answered as a failed check of the field it names:

- **the address the account already has,** a change of letter case alone included: `EmailUnchangedException`, on `email`;
- **a current password that is not the user's:** `IncorrectPasswordException`, on `currentPassword`. An account with no password is refused the same way, so it sets a password first;
- **an address another account has:** `EmailTakenException`, on `email`.

A change that was saved dispatches `EmailChangeRequestedEvent`. It needs your mail classes for both the code and the notice to the old address, in `Auth.configure()`.

### Why the old address stays until the new one is proven

The address in use changes only when the code mailed to the new one is typed in. A person who mistyped their new address is not locked out of their account: the old address still signs them in and still gets their reset links, and the change that waits simply runs out. Someone at a browser left signed in cannot move the account to an address of their own either, since the current password is asked for first.

### The change that waits

Until it is confirmed, the change waits, and the account page reads it with `context.auth.pendingEmailChange()`: `null`, or `{ email, codeAskedForAt, codeState, codeExpiresAt, expiresAt }`. Its code's state is a `PendingEmailChangeCodeState`:

| `codeState` | What the page shows |
|---|---|
| `PendingEmailChangeCodeState.BeingSent` | The code is being sent: say so, and read again in a moment |
| `PendingEmailChangeCodeState.Usable` | The code input |
| `PendingEmailChangeCodeState.NoLongerUsable` | The code expired or its tries are used up: offer a new one |
| `PendingEmailChangeCodeState.SendFailed` | The code could not be sent: say so, and offer to send it again at once |

The change is there as soon as the request answers, before a queue worker has sent its code, which is what `being-sent` is for. The starter kit's profile page reads it again every second, for up to ten seconds, while it is.

- **`context.auth.resendEmailChangeCode()`** sends a new code to the same address. It answers `requested`, `too-soon`, `send-failed`, or `nothing-pending` when no change waits, and throws `EmailTakenException` when another account took the address meanwhile.
- **`context.auth.cancelEmailChange()`** drops the change, and does nothing when none waits.

Neither asks for the password again. It was checked when the change was asked for, and a new code goes only to the address chosen then, so a person at a browser left signed in can neither do harm nor point the change at an address of their own.

### Confirming it

`context.auth.confirmEmailChange(code)` makes the change, and answers the user as they now are, who is `context.user` from here on. Along the way:

- **the new address is verified,** since its code proved it;
- **the user's other sessions are signed out,** unless `{ invalidateOtherSessions: false }` is given, and this session goes on, with a new id;
- **the user's links and codes are deleted,** and a link sent to the old address no longer works;
- **the old address is told,** when it had been verified, with a notice naming the new address and the time of the change.

A code that does not pass throws `InvalidVerificationCodeException`, as on [Email verification](./email-verification.md#emailverificationverifyuser-code), and an address another account took meanwhile throws `EmailTakenException`, with nothing changed. The request holds its session's lock while it changes the address, as a password change does, so a long wait for it is answered with a `503`.

What follows a change that stands happens in order: the other sessions are signed out, `EmailChangedEvent` is dispatched, and the notice is handed over. A revocation that fails is logged, the event and the notice still go, and the request then fails, though the change stands.

---

## How long a change waits, and the gap

- **A change waits for `auth.emailChange.pendingExpiry`,** two days by default, counted from when its newest code was asked for, and is then dropped. Every read applies the limit, and the hourly prune removes it from the table. It cannot be set shorter than a code's life.
- **One code email of a kind per account per `auth.verification.resendAfter`.** A code whose tries were used up, and a change that was cancelled, both still hold the next code back for that long, so nothing can make the app send codes without end. A person who corrects a mistyped address waits out the gap.
- **A send that failed holds nothing back,** since nothing was sent.

### What cancels a waiting change

- a password reset, so a person who has lost control of their account and takes it back is left with no change someone else asked for;
- your own code setting the user's password, with `Passwords.set()`;
- an admin changing the user's address;
- the user asking for a change to another address, which replaces it.

---

## An admin's change

`Auth.changeEmail(userId, address, options)` changes a user's address at once, with no code and no password, for an admin page or a console command:

```typescript
// modules/Users/Interface/Controllers/AdminUsersController.ts, in replaceEmail()
const input = await context.request.validate(ReplaceEmailRequest);
const user = await Auth.changeEmail(input.userId, input.email, {
    emailVerified: input.emailVerified,
    invalidateSessions: input.invalidateSessions,
    notifyPreviousAddress: input.notifyPreviousAddress,
});
```

| Option | Default | What it does |
|---|---|---|
| `emailVerified` | `false` | Whether the new address counts as verified. Leave it `false` unless your app proved the address some other way |
| `invalidateSessions` | `true` | Whether the user is signed out everywhere |
| `notifyPreviousAddress` | `true` | Whether the old address, when it had been verified, is told |

The defaults are the safe choice: the new address unverified, and the user signed out. It answers the user as they now are, and cancels a change the user had waiting. It throws `UserNotFoundError`, `EmailUnchangedException`, `EmailTakenException`, or `UnusableEmailAddressError` for text that is not an address, and is refused inside a database transaction. It needs the notice's mail class unless `notifyPreviousAddress` is `false`.

`EmailChangedEvent` reports both kinds of change, with `reason` `confirmed` or `set`.

---

## Change the address through these calls

An app that writes the `email` column itself must clear `emailVerifiedAt` with it, or the account keeps a verified mark for an address nobody proved, and a magic link would sign in to it. Changing the address through these calls does that, ends the old address's links, and tells the old address.

---

## Related

- [Email verification](./email-verification.md) — the code, which works the same way.
- [Auth mail](./auth-mail.md) — `EmailChangeCodeMail` and `EmailChangeNoticeMail`.
- [The starter kit](./starter-kit.md) — the profile page that asks for, confirms and cancels a change.
- [Events](./events.md) — `EmailChangeRequestedEvent` and `EmailChangedEvent`.
- [Configuration](./configuration.md) — `auth.emailChange.pendingExpiry` and `auth.verification`.
