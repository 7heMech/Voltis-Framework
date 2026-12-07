# Passwords

Everything auth does with a password: the link that resets a forgotten one, the link that lets someone set their first, a signed-in user changing theirs, your own code setting or checking one, and what each does to the user's other sessions.

---

## Resetting a forgotten password

A forgotten password takes a request that asks for a link, and one, from the page the link opens, that sets the new password.

```typescript
// modules/Users/Interface/Controllers/PasswordResetController.ts
import { Passwords } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { ForgotPasswordRequest } from '@modules/Users/Interface/Requests/ForgotPasswordRequest';
import { ResetPasswordRequest } from '@modules/Users/Interface/Requests/ResetPasswordRequest';

export class PasswordResetControllerDefinition extends Controller
{
    public async sendLink(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ForgotPasswordRequest);

        await Passwords.sendResetLink(input.email);

        return context.response.noContent();
    }

    public async reset(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ResetPasswordRequest);

        await Passwords.reset({ token: input.token, password: input.password });

        return context.response.noContent();
    }
}

export const PasswordResetController = bindController(PasswordResetControllerDefinition);
```

### Asking for the link

`Passwords.sendResetLink(email)` mails a link to the user with that address, and **answers the same for every address**: one with no account, one sent a link less than `auth.passwords.resendAfter` ago, two minutes by default, and one whose email could not be sent. So the answer never tells anyone whether an address has an account. A send that failed is logged on the `Auth` channel, and the person can ask again.

The link is `auth.pages.resetPassword` on `app.url`, with the token as `?token=`. It works once, for `auth.passwords.linkExpiry`, ten minutes by default, and a new link replaces the one before it.

### Setting the new password

`Passwords.reset({ token, password })` sets the password, and uses the link up. Along the way it:

- **signs the user out everywhere,** by default, since whoever knew the old password may hold a session. `{ invalidateSessions: false }` keeps them;
- **deletes the user's other links,** and cancels a change of email address they had waiting, so a person who has lost control of their account and takes it back is left with nothing someone else asked for;
- **marks a never-verified address verified,** since only that mailbox's owner can open the link, and then always signs the user out everywhere, whatever the option says;
- **does not sign the user in.** The kit's page sends them to the sign-in page.

A token that sets no password throws `InvalidResetLinkException`, answered as a failed check of the `token` field, with one message whatever the reason:

```
This link is no longer valid. Ask for a new one.
```

`PasswordResetRequestedEvent` is dispatched when the link is made, and `PasswordChangedEvent` when the password is set ([Events](./events.md)).

---

## Why a link opens a page with a button

Some email clients and mail scanners open every link in an email, to look for danger, before the person ever sees it. A link that did something when it was opened would be used up by the scanner, or do its work for whoever opened it.

So no auth link does anything when it is opened: it opens a page of your app, and the page posts the token when the person presses its button. The starter kit's pages read the token from the address, take it out of the address so it is not left in the browser's history, and post it from the form's button.

A link's token rides in its address, so a proxy or a load balancer in front of the app may log it. The framework hides it in every address it logs itself, and a token works once, for minutes, so a logged one is of little use. Keep the logs of whatever is in front of your app as private as your own.

A link is also **bound to the address it was sent to,** and stops working when the account's address changes.

---

## First-password links

An account made for someone else has no password, and `Passwords.sendFirstPasswordLink(userId)` mails its owner a link to set one ([Creating and deleting users — An account made for someone else](./creating-and-deleting-users.md#an-account-made-for-someone-else)). The link opens `auth.pages.setPassword`, and the page posts to the same route a reset link's does: `Passwords.reset()` takes both.

It lasts a day, `auth.passwords.firstPasswordLinkExpiry`, and using it verifies the address.

---

## Changing a password

A signed-in user changes their own password with `context.auth.changePassword()`, which checks their current password first:

```typescript
// modules/Users/Interface/Requests/ChangePasswordRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class ChangePasswordRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            currentPassword:      v.string().required(),
            password:             v.password().required().min(12).numbers().symbols(),
            passwordConfirmation: v.string().required().equalTo(v.ref('password')),
            signOutOtherDevices:  v.boolean().optional(),
        });
    }
}
```

```typescript
// modules/Users/Interface/Controllers/PasswordController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { ChangePasswordRequest } from '@modules/Users/Interface/Requests/ChangePasswordRequest';

export class PasswordControllerDefinition extends Controller
{
    public async change(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ChangePasswordRequest);

        await context.auth.changePassword(
            { currentPassword: input.currentPassword, password: input.password },
            { invalidateOtherSessions: input.signOutOtherDevices === true }
        );

        return context.response.noContent();
    }
}

export const PasswordController = bindController(PasswordControllerDefinition);
```

```vue
<!-- modules/Users/resources/components/ChangePasswordForm.vue -->
<script setup lang="ts">
import { ref } from 'vue';
import { client } from '@shared/resources/client';

const currentPassword = ref('');
const password = ref('');
const passwordConfirmation = ref('');
const signOutOtherDevices = ref(true);

async function changePassword(): Promise<void>
{
    await client.post('/action/users/password/change', {
        currentPassword: currentPassword.value,
        password: password.value,
        passwordConfirmation: passwordConfirmation.value,
        signOutOtherDevices: signOutOtherDevices.value,
    });
}
</script>

<template>
    <form @submit.prevent="changePassword">
        <input v-model="currentPassword" type="password" autocomplete="current-password" />
        <input v-model="password" type="password" autocomplete="new-password" />
        <input v-model="passwordConfirmation" type="password" autocomplete="new-password" />
        <label><input v-model="signOutOtherDevices" type="checkbox" /> Sign out of my other devices</label>
        <button type="submit">Change my password</button>
    </form>
</template>
```

- **This session stays signed in,** with a new id. **The user's other sessions are signed out,** unless `{ invalidateOtherSessions: false }` is given, as the checkbox above decides. The default signs them out, since a password is most often changed because someone else might know it.
- **A wrong current password** throws `IncorrectPasswordException`, answered as a failed check of the `currentPassword` field: *The current password is incorrect.*
- **It is refused** to a visitor who is not signed in (a `401`), while signed in as another user, and inside a database transaction.
- **Other requests of the same session,** sent while the change runs, wait for it: the request holds the session's lock from before the password is written until the session is saved. A request that waits longer than `session.lock.wait` is answered with a `503`. The session is never ended by them, though one may be answered as a visitor who is not signed in while the change completes.

The kit's profile page has this form without the checkbox, and signs the other sessions out.

---

## Setting or checking a password from your own code

- **`Passwords.set(userId, password)`** sets a user's password with no link and no check of the old one, for an admin page or a console command. It signs the user out everywhere by default, `{ invalidateSessions: false }` to keep their sessions, and cancels a change of address they had waiting. A user who does not exist throws `UserNotFoundError`.
- **`Passwords.verify(userId, password)`** answers whether `password` is the user's. It runs one hash verification whether or not the user exists and has a password, so the time it takes says nothing about either. Use it to ask for the password again before a sensitive action.

```typescript
// modules/Billing/Interface/Controllers/CloseAccountController.ts
import { Passwords } from 'voltis/auth';
import { Context, Controller, ForbiddenException, HttpResponse, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

export class CloseAccountControllerDefinition extends Controller
{
    public async confirm(context: Context): Promise<HttpResponse>
    {
        const password = await context.request.body.as('password', v.string().required());

        if (await Passwords.verify(context.auth.userOrFail().id, password) === false)
        {
            throw new ForbiddenException('The password is incorrect.');
        }

        return context.response.noContent();
    }
}

export const CloseAccountController = bindController(CloseAccountControllerDefinition);
```

---

## What every password write does

Each way a password is set, a reset, a first-password link, a change and `Passwords.set()`:

- **deletes the user's reset links and magic links,** so a link sent before the change cannot be used after it;
- **replaces the user's sessions-invalidated stamp** when it signs the other sessions out, in the same statement as the password, which signs them out in every server process ([The users table — The sessions-invalidated stamp](./the-users-table.md#the-sessions-invalidated-stamp));
- **dispatches `PasswordChangedEvent`,** whose `reason` is `reset`, `change` or `set`.

A password that is not well-formed text, or is empty, throws `UnusablePasswordError`: validate it in a request class first.

---

## How a password is kept

A password keeps every character typed, spaces at either end included: the `TrimStrings` input transform a new app runs never trims a field whose name contains `password` ([Input transforms](../core-concepts/http/input-transforms.md)). It is normalised to Unicode NFKC, so the same password typed on two keyboards that spell a character differently is the same password, and then hashed with the app's pepper. `Hash.make()` and `Hash.verify()` do both, as [Hashing passwords](../hashing/passwords.md) explains, with what to do for hashes brought in from a system that did not normalise.

The password rule, how long and what it must hold, is your request class's choice: the framework sets none. The starter kit asks for twelve characters with a number and a symbol.

---

## Related

- [Creating and deleting users](./creating-and-deleting-users.md) — an account made for someone else, and its first-password link.
- [Signing in and out](./signing-in-and-out.md) — what a sign-out does, and why a session was signed out.
- [Auth mail](./auth-mail.md) — the reset and first-password emails.
- [Magic links](./magic-links.md) — signing in without a password.
- [Hashing passwords](../hashing/passwords.md) — the hash, the pepper and normalisation.
- [Configuration](./configuration.md) — `auth.passwords` and its settings.
