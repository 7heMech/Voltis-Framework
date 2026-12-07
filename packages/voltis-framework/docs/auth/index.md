# Authentication

The Auth module signs people in to your app. Your users live in your own users table, a signed-in user is kept in the visitor's session, and the module gives you everything around that: sign-up and sign-in, password reset, email verification by a typed code, magic links, changing an email address, signing in as another user, and the emails each of these sends.

```typescript
// modules/Users/Interface/Controllers/SignInController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { SignInRequest } from '@modules/Users/Interface/Requests/SignInRequest';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

export class SignInControllerDefinition extends Controller
{
    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignInRequest);
        const user = await context.auth.authenticate(input);

        return context.response.json(UserResource.make(user));
    }
}

export const SignInController = bindController(SignInControllerDefinition);
```

A new app already holds a working set of sign-in pages, the [starter kit](./starter-kit.md). The [quick start](./quick-start.md) takes you from a fresh app to signed-in users.

---

## At a glance

| You want to | Write |
|---|---|
| Sign a visitor in | `await context.auth.authenticate({ email, password })` |
| Sign them out | `await context.auth.invalidateSession()` |
| Read who is signed in | `context.user`, which is `null` for a visitor who is not signed in |
| Need someone signed in, in a controller | `context.auth.userOrFail()`, which answers a guest with a `401` |
| Need someone signed in, on a route | put the route in `[HttpGroup.Web, HttpGroup.Auth]` |
| Create a user | `await Auth.createUser({ email, password, firstName })` |
| Send a password reset link | `await Passwords.sendResetLink(email)` |
| Set the new password from the link | `await Passwords.reset({ token, password })` |
| Let a signed-in user change their password | `await context.auth.changePassword({ currentPassword, password })` |
| Send a code that verifies the user's address | `await EmailVerification.send(context.auth.userOrFail())` |
| Check the code they type in | `await EmailVerification.verify(context.auth.userOrFail(), code)` |
| Send a magic sign-in link | `await MagicLinks.send(email)` |
| Change the signed-in user's email address | `await context.auth.requestEmailChange({ email, currentPassword })`, then `confirmEmailChange(code)` |
| Sign in as another user, to help them | `await context.auth.impersonate(user)` |
| Delete a user | `await Auth.deleteUser(userId)` |
| Hear that someone signed in | listen to `UserSignedInEvent` |
| Ask whether sign-in is set up | `await Auth.installationStatus()` |

Every name above comes from `voltis/auth`, apart from `context`, `Context` and `HttpGroup`, which come from `voltis/http`.

---

## `context.auth` and `Auth`

These are kept apart on every page of this section:

- **`context.auth` is the person signed in on this request,** and it is what changes that: signing in and out, changing my password, changing my email address. `context.user` is the same person, read-only.
- **`Auth` is any user, anywhere:** creating one, deleting one, finding one by id or by address. A console command or a queue job has no request, so it has no `context.auth`, and uses `Auth`.

`Passwords`, `EmailVerification` and `MagicLinks` are facades like `Auth`, each over a service you can inject: `PasswordManager`, `EmailVerifier` and `MagicLinkManager`, with `AuthManager` behind `Auth`. A controller or a route closure uses the facades; a handler, a listener or a job injects the service ([Creating and deleting users — In application code](./creating-and-deleting-users.md#in-application-code)).

---

## What it guarantees

- **No secret is written where it could be read later.** A password, a password hash, a link's token and a link itself never reach a log record, an error's message, an event, a queue row or a session ([Security](./security.md)).
- **A failed sign-in says nothing about which part failed,** and takes the same time whichever it was ([Signing in and out](./signing-in-and-out.md#when-a-sign-in-fails)).
- **The session gets a new id and a new CSRF token** every time the signed-in user changes ([Signing in and out](./signing-in-and-out.md)).
- **A password reset or change signs the user out of their other sessions,** unless your code asks otherwise ([Passwords](./passwords.md)).
- **A link works once, does nothing when it is opened, and stops working when the account's address changes** ([Passwords](./passwords.md#why-a-link-opens-a-page-with-a-button)).
- **A request for a reset link or a magic link gets the same answer for every address,** so it never tells anyone which addresses have accounts ([Recipes — Hiding whether an address has an account](./recipes.md#hiding-whether-an-address-has-an-account)).
- **An email address is verified by a code its own signed-in user types in** ([Email verification](./email-verification.md)).
- **Signing in as another user is refused unless your app's rule says yes,** and only reads by default ([Signing in as another user](./signing-in-as-another-user.md)).
- **Nothing a shared cache could store leaks one visitor's page to another:** every response of a route that loads the user is private ([Protecting routes](./protecting-routes.md)).

---

## What is not here yet

Rate limiting is the main thing: nothing limits how often someone can try to sign in or ask for a link, so a public app puts a robot check on those forms ([Recipes — A robot check on the public forms](./recipes.md#a-robot-check-on-the-public-forms)). API tokens, policies, two-factor sign-in and the rest of what is planned are on [Not here yet](./not-here-yet.md).

---

## Reading order

1. [Quick start](./quick-start.md) — from a new app to signed-in users.
2. [Setting up](./setting-up.md) — the configuration, `Auth.configure()` and the tables.
3. [The starter kit](./starter-kit.md) — the sign-in pages a new app already has.
4. [Protecting routes](./protecting-routes.md) — the web and auth groups, and `context.user`.
5. [The users table](./the-users-table.md) — your table, and the columns auth needs.
6. [Signing in and out](./signing-in-and-out.md)
7. [Creating and deleting users](./creating-and-deleting-users.md)
8. [Passwords](./passwords.md) — reset links, first-password links, changing a password.
9. [Magic links](./magic-links.md)
10. [Email verification](./email-verification.md)
11. [Changing an email address](./changing-an-email-address.md)
12. [Auth mail](./auth-mail.md) — your own classes for the emails auth sends.
13. [Signing in as another user](./signing-in-as-another-user.md)
14. [Streams and signed-in users](./streams.md)
15. [Auth and transactions](./auth-and-transactions.md)
16. [Events](./events.md)
17. [Configuration](./configuration.md)
18. [Errors](./errors.md)
19. [Security](./security.md)
20. [Going to production](./going-to-production.md)
21. [Recipes](./recipes.md)
22. [Server-rendered sign-in pages](./server-rendered-pages.md)
23. [Testing](./testing.md)
24. [Not here yet](./not-here-yet.md)
