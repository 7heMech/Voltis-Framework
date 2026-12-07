# Magic links

A magic link signs a person in without their password: they type their address, a link is mailed to it, and opening the link's page signs them in.

**It is another way to sign in, and nothing more.** It never replaces a password, never verifies an address, and changes nothing about the account. It is sent only to an address that is already verified, since a link to an address nobody proved would sign anyone who typed it in to that account.

---

## Adding it to an app

The starter kit leaves magic links out. An app that wants them names a mail class for them, adds a page, and adds the routes, as the example app does.

**1. A mail class,** named in `Auth.configure()`, extending `MagicLinkMail` ([Auth mail](./auth-mail.md)):

```typescript
// modules/Users/UsersModule.ts, in boot()
Auth.configure({
    users,
    mail: {
        passwordReset: ResetPasswordMail,
        magicLink: SignInLinkMail,
    },
});
```

Until it is named, a call to send one throws `AuthMailNotConfiguredError`.

**2. The page the link opens,** at `auth.pages.magicLink` in `config/auth.ts`, `/sign-in/link` in a new app's file. It asks for the address when it has no token, and shows a single *Sign in* button when it has one, as the example app's `modules/Users/resources/pages/MagicLink.vue` does.

**3. The routes:** one that sends the link, and one the page posts the token to, both in the web group, for visitors who are not signed in:

```typescript
// modules/Users/Interface/Routes/users.routes.ts, in registerActionRoutes()
router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.post('/action/users/sign-in/link', MagicLinkController.sendLink)
        .middleware(RequireGuestMiddleware)
        .name('users.sign-in.send-link');
    group.post('/action/users/sign-in/link/use', MagicLinkController.signIn)
        .middleware(RequireGuestMiddleware)
        .name('users.sign-in.use-link');
});
```

```typescript
// modules/Users/Interface/Controllers/MagicLinkController.ts
import { MagicLinks } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { SendSignInLinkRequest } from '@modules/Users/Interface/Requests/SendSignInLinkRequest';
import { UseSignInLinkRequest } from '@modules/Users/Interface/Requests/UseSignInLinkRequest';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

export class MagicLinkControllerDefinition extends Controller
{
    public async sendLink(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SendSignInLinkRequest);

        await MagicLinks.send(input.email);

        return context.response.noContent();
    }

    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(UseSignInLinkRequest);
        const user = await context.auth.authenticateWithMagicLink(input.token);

        return context.response.json(UserResource.make(user));
    }
}

export const MagicLinkController = bindController(MagicLinkControllerDefinition);
```

---

## Sending a link

`MagicLinks.send(email)` mails a link to the user with that address, and **answers the same for every address**: one with no account, one that is not verified, one sent a link less than `auth.magicLinks.resendAfter` ago, two minutes by default, and one whose email could not be sent. The answer never tells anyone whether an address has an account, or whether it is verified. A send that failed is logged on the `Auth` channel.

The link is `auth.pages.magicLink` on `app.url`, with the token as `?token=`. It works once, for `auth.magicLinks.linkExpiry`, five minutes by default, and a new link replaces the one before it.

---

## Signing in with it

`context.auth.authenticateWithMagicLink(token)` uses the link up and signs its user in, as `authenticate()` does: a new session id and CSRF token, and the user is `context.user` for the rest of the request. `UserSignedInEvent` reports the sign-in with the method `SignInMethod.MagicLink`.

- **A token that signs nobody in** throws `InvalidMagicLinkException`, answered as a failed check of the `token` field, with one message whatever the reason: *This sign-in link is no longer valid. Ask for a new one.* `SignInFailedEvent` carries the reason, and no address.
- **It is refused while someone is signed in as another user,** with `ImpersonationActiveException`, and the link is left unused.
- **It changes nothing else:** no password is set or changed, no other session is signed out, and the address's verified state stays as it was.
- **After signing in, the page goes to the app's home page.** The emailed link cannot carry the page the person first asked for, so there is no `next` to go back to.

---

## When a link stops working

A link works once, until it expires, and only while the account still matches what it was sent for:

- **The account's address changed:** a link is bound to the address it was sent to.
- **A password was set,** by a reset, a change or your own code: every password the framework writes deletes the user's magic links.
- **The user was deleted or retired.**

Why each link opens a page with a button, rather than signing in when it is opened, is on [Passwords — Why a link opens a page with a button](./passwords.md#why-a-link-opens-a-page-with-a-button).

---

## Related

- [Signing in and out](./signing-in-and-out.md) — the password sign-in, and what every sign-in does.
- [Email verification](./email-verification.md) — how an address becomes verified, which a magic link needs.
- [Auth mail](./auth-mail.md) — `MagicLinkMail`, and how the link is sent.
- [Passwords](./passwords.md) — reset links, which work the same way.
- [Configuration](./configuration.md) — `auth.magicLinks` and `auth.pages.magicLink`.
