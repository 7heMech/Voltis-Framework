# Signing in and out

`context.auth.authenticate()` is the sign-in: it checks an address and a password, and puts the user in the visitor's session. From then on, the web group's middleware loads them on every request, and the auth group checks there is someone to load. This page covers signing in, signing out, and what happens to a session when something changes elsewhere.

---

## Signing in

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

    public async signOut(context: Context): Promise<HttpResponse>
    {
        await context.auth.invalidateSession();

        return context.response.noContent();
    }
}

export const SignInController = bindController(SignInControllerDefinition);
```

`authenticate({ email, password })` answers the signed-in user, who is `context.user` for the rest of the request. Along the way it:

- **gives the session a new id and a new CSRF token,** so an id someone knew before the sign-in is worth nothing after it;
- **replaces the password's hash** when it was made with older hashing settings, now that the password is known to be right;
- **starts from an empty session** when another user was signed in on it: that user's session is ended first, and nothing of theirs carries over.

The route goes in the web group, where the CSRF check means only one of your own pages can sign a visitor in, with `RequireGuestMiddleware` beside it, so a visitor who is already signed in is refused ([Protecting routes](./protecting-routes.md#a-route-for-visitors-only)).

A sign-in is refused while someone is signed in as another user (`ImpersonationActiveException`, a `403`), and inside a database transaction ([Auth and transactions](./auth-and-transactions.md)).

---

## When a sign-in fails

A sign-in that fails throws `InvalidCredentialsException`, which the default exception handler answers as a failed check of the `email` field: a `422` for a script, and a redirect back to the form, with the error and the address, for a browser. Its message is always the same:

```
The email address or password is incorrect.
```

An unknown address, a wrong password, an account with no password and a stored hash that cannot be read all answer exactly this, and each runs one password check, so neither the answer nor the time it takes says which part was wrong.

`tryAuthenticate()` is the same sign-in for a caller that does something of its own with the failure: it answers a `Result`, with the `InvalidCredentialsException` as its error, and still throws for every other failure.

```typescript
// modules/Users/Interface/Controllers/QuietSignInController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';

import { SignInRequest } from '@modules/Users/Interface/Requests/SignInRequest';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

export class QuietSignInControllerDefinition extends Controller
{
    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignInRequest);
        const signIn = await context.auth.tryAuthenticate(input);

        if (signIn.ok === false)
        {
            return context.response.json({ signedIn: false }, HttpStatus.UNAUTHORIZED);
        }

        return context.response.json({ signedIn: true, user: UserResource.make(signIn.value) });
    }
}

export const QuietSignInController = bindController(QuietSignInControllerDefinition);
```

Every failed sign-in dispatches `SignInFailedEvent`, which carries the address that was typed, the user's id when the address has an account, and the reason, a `SignInFailureReason`. It is where an app adds a check of its own after repeated failures ([Recipes — Acting on repeated failed sign-ins](./recipes.md#acting-on-repeated-failed-sign-ins)). The record auth logs for a failed sign-in, at debug level, never holds the address: the event does, and a listener that keeps it is responsible for it.

---

## Signing in a user your code already holds

`establishSession(user)` signs in a user your code has just made or checked, such as one who has just signed up:

```typescript
// modules/Users/Interface/Controllers/SignUpController.ts
import { Auth, EmailVerification } from 'voltis/auth';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';

import { SignUpRequest } from '@modules/Users/Interface/Requests/SignUpRequest';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

export class SignUpControllerDefinition extends Controller
{
    public async signUp(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignUpRequest);
        const user = await Auth.createUser({
            email: input.email,
            password: input.password,
            firstName: input.firstName,
            lastName: input.lastName,
        });

        const signedInUser = await context.auth.establishSession(user);

        await EmailVerification.send(signedInUser);

        return context.response.json(UserResource.make(signedInUser), HttpStatus.CREATED);
    }
}

export const SignUpController = bindController(SignUpControllerDefinition);
```

It reads the user again first, and throws `UserNotFoundError` for one who is gone. It checks no password, so it is only for a user your code has a reason to sign in. A visitor's session keeps its values, such as a basket, when it signs them in. It is refused inside a database transaction, so a user created with something of your app's own in one transaction is signed in after it ([Creating and deleting users](./creating-and-deleting-users.md#creating-a-user-with-something-of-your-own)).

---

## Signing out

`context.auth.invalidateSession()` signs the visitor out. The session's values are removed at once, `context.user` is `null` for the rest of the request, and the session's row is deleted as the response is sent, whatever another request of the same session did meanwhile.

- **Sign-out is a `POST`,** in the web group, so no other site's page can sign a visitor out.
- **Called while signed in as another user,** it signs the person behind it out altogether.
- **In the browser,** the page calls `client.forgetCsrfToken()` after signing out, since the token belonged to the session that ended ([The browser client](../frontend/client.md)).

To sign a user out of their other devices, change their password with `{ invalidateOtherSessions: true }`, the default ([Passwords — Changing a password](./passwords.md#changing-a-password)), or revoke their sessions with `SessionManager` ([Managing sessions](../session/managing-sessions.md)).

---

## Back to the page asked for

A browser sent to the sign-in page by the auth group carries the page it asked for as `next`: `/sign-in?next=/account/billing`. `context.auth.intendedPath(fallback)` reads it back, from the request's `next` query parameter, else from a `next` field of its body, and answers it only when it is a path inside the app. Anything else answers `fallback`:

```typescript
// modules/Users/Interface/Controllers/FormSignInController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { SignInRequest } from '@modules/Users/Interface/Requests/SignInRequest';

export class FormSignInControllerDefinition extends Controller
{
    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignInRequest);

        await context.auth.authenticate(input);

        return context.redirect.to(await context.auth.intendedPath('/'));
    }
}

export const FormSignInController = bindController(FormSignInControllerDefinition);
```

A path inside the app starts with exactly one `/`, holds no backslash and no control character, and is at most 2,048 bytes. `next` is never a full URL, and nothing is built from the request's `Host` header, so a link that sets `next` cannot send anyone to another site. A server-rendered sign-in form carries it in a hidden field ([Server-rendered sign-in pages](./server-rendered-pages.md)). The starter kit's Vue pages hold it to the same rule in the browser ([The starter kit](./starter-kit.md#who-is-signed-in-and-the-routers-guard)).

---

## Why a session was signed out

Every sign-out dispatches `UserSignedOutEvent`, whose `reason`, a `SignOutReason`, says why:

| `reason` | Why the session was signed out |
|---|---|
| `SignOutReason.SignedOut` | The visitor signed out, with `context.auth.invalidateSession()` |
| `SignOutReason.ReplacedBySignIn` | Another user signed in on the same session |
| `SignOutReason.SessionOutOfDate` | The user's password was reset or changed, or their address changed, elsewhere, which signed their other sessions out ([The users table — The sessions-invalidated stamp](./the-users-table.md#the-sessions-invalidated-stamp)) |
| `SignOutReason.UserGone` | The user was deleted or retired |
| `SignOutReason.Direct` | Your code took the user off the session itself, through `context.session` |

A sign-out, and a sign-in over the session, happen in the request that asked for them. A session made out of date, or one whose user is gone, was last used before the change that ended it, so it is ended at its next request: that request finds the session is no longer good, answers as a visitor who is not signed in, and dispatches the event then. So a password reset dispatches nothing for the user's other sessions at the time, and each sends its own event when it next makes a request.

A listener that should act only on a sign-out the visitor made, such as one that records it in an activity log, checks `reason`. `context.auth.signOutReason`, and `context.auth.signInMethod` for a sign-in, say the same on the request that did it.

---

## `context.user` and `context.session.userId`

`context.session.userId` is the id of the user the session belongs to, which the session module keeps. `context.user` is the user the request acts as, loaded from your users table. They name the same person, apart from one case: while someone is signed in as another user, the session is still the impersonator's, so `context.session.userId` is the impersonator's id, while `context.user` is the other user ([Signing in as another user](./signing-in-as-another-user.md)).

Code that needs the user reads `context.user`.

---

## Related

- [Protecting routes](./protecting-routes.md) — where the signed-in user is loaded, and required.
- [Passwords](./passwords.md) — resetting, changing and checking a password.
- [Magic links](./magic-links.md) — signing in without a password.
- [Events](./events.md) — `UserSignedInEvent`, `UserSignedOutEvent` and `SignInFailedEvent`.
- [Security](./security.md) — what a sign-in guarantees, and the risks an app takes on.
- [Users and devices](../session/users-and-devices.md) — the session's own view of its user.
