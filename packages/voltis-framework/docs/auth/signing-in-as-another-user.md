# Signing in as another user

An admin helping a user sometimes needs to see the app as that user sees it. `context.auth.impersonate(user)` lets someone your app allows sign in as another user, for a limited time, and by default only to look. The session stays the admin's own throughout, so whatever goes wrong leaves them in their own account, never in the other user's.

---

## Who may do it

Your app says, with a rule given to `Auth.configure()`:

```typescript
// modules/Users/UsersModule.ts, in boot()
Auth.configure({
    users,
    mail: {
        passwordReset: ResetPasswordMail,
    },
    allowImpersonationWhen: (signedInUser, targetUser) => signedInUser.isAdmin && targetUser.isAdmin === false,
});
```

- **Only `true` allows it.** Anything else refuses, a rule that throws included, which is logged on the `Auth` channel.
- **The rule is asked again on every request** made while it lasts, and at every recheck of an open stream, so taking an admin's rights away ends what they started.
- **With no rule,** `impersonate()` throws `ImpersonationRuleMissingError`: nobody can sign in as anyone.
- The rule may be `async`, to read something of your own.

The example app's rule lets an admin sign in as anyone who is not an admin, reading an `isAdmin` column of its users table.

---

## Starting and stopping

```typescript
// modules/Users/Interface/Controllers/ImpersonationController.ts
import { Auth } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { StartImpersonationRequest } from '@modules/Users/Interface/Requests/StartImpersonationRequest';

export class ImpersonationControllerDefinition extends Controller
{
    public async start(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(StartImpersonationRequest);
        const user = await Auth.findUserOrFail(input.userId);

        await context.auth.impersonate(user, { reason: input.reason });

        return context.response.noContent();
    }

    public async stop(context: Context): Promise<HttpResponse>
    {
        if (context.auth.isImpersonating)
        {
            await context.auth.stopImpersonating();
        }

        return context.response.noContent();
    }
}

export const ImpersonationController = bindController(ImpersonationControllerDefinition);
```

`context.auth.impersonate(user, options)` answers the other user, who is `context.user` from then on. Its options:

| Option | Default | What it does |
|---|---|---|
| `readOnly` | `auth.impersonation.readOnly`, `true` | Whether only requests that change nothing are let through |
| `maxDuration` | `auth.impersonation.maxDuration`, 60 minutes | How long it lasts before it ends by itself |
| `reason` | none | Why, kept with it and on its events and log record |

Starting and stopping each give the session a new id and a new CSRF token, and remove the values your app kept in it, so nothing of one user's carries over to the other.

It is refused, with `ImpersonationRefusedException`, a `403` whose code is `impersonation_refused`, when the rule does not say yes, when the admin is signed in as someone already, and when they name themself. Its `refusal` says which. A user who is gone throws `UserNotFoundError`.

`context.auth.stopImpersonating()` ends it, and throws `NotImpersonatingError` when there is nothing to stop.

---

## While it lasts

| | Is |
|---|---|
| `context.user` | The other user, so the app shows their account |
| `context.auth.impersonator` | The admin, or `null` when nobody is signed in as another user |
| `context.auth.isImpersonating` | `true` |
| `context.auth.impersonationEndsAt` | When it ends by itself, as an `Instant` |
| `context.session.userId` | The admin's id: the session is still theirs |

To show the time left in a banner, send the browser a length of time worked out on the server, such as a number of seconds, rather than `impersonationEndsAt`: a browser whose clock is wrong then still counts down correctly. The example app's banner counts down from `secondsLeft`, reloads the page when it reaches zero, and has a *Stop* button.

Every log record made while it lasts names both people, the other user as `userId` and the admin as `impersonatorId` ([Processors](../logging/processors.md)).

### Read-only mode

In read-only mode, the default, a request that could change something is refused with `ImpersonationReadOnlyException`, a `403` whose code is `impersonation_read_only`. It is judged by the request's method: `GET`, `HEAD` and `OPTIONS` pass, and everything else is refused, **a `POST` that only reads included**, such as a search form or a report built from a posted filter, since the check cannot know what the handler does.

Either of these lets such a request through:

- **Mark the route, or its group, with `AllowWhileImpersonatingMiddleware`.** It does nothing when it runs; the loader looks for it on the matched route.
- **Start it with `readOnly: false`,** for a session that should be able to change things as the user.

The sign-out route and the stop route need the marker, or they too are refused in read-only mode:

```typescript
// modules/Users/Interface/Routes/users.routes.ts
group.post('/action/users/sign-out', SignInController.signOut)
    .middleware(AllowWhileImpersonatingMiddleware)
    .name('users.sign-out');
group.post('/action/admin/impersonation/stop', ImpersonationController.stop)
    .middleware(AllowWhileImpersonatingMiddleware)
    .name('admin.impersonation.stop');
```

An admin-only middleware that reads `context.user` judges the user being acted as, who is not an admin, so the stop route sits outside the admin group, in the web and auth groups ([Protecting routes — An admin-only route](./protecting-routes.md#an-admin-only-route)).

### What is refused, whatever the mode

These are never done while signed in as another user, and throw `ImpersonationActiveException`, a `403` whose code is `impersonating`:

- signing in, with `authenticate()`, `establishSession()` or a magic link;
- changing a password, with `context.auth.changePassword()`;
- changing an email address: asking for a change, confirming it, sending its code again and cancelling it ([Changing an email address](./changing-an-email-address.md)). Reading the change that waits is allowed.

`RefuseWhileImpersonatingMiddleware` refuses a route of your own the same way.

---

## How it ends

It ends when the admin stops it, and by itself:

| `ImpersonationEndReason` | When |
|---|---|
| `Stopped` | `stopImpersonating()` was called |
| `TimeLimit` | `maxDuration` passed |
| `RuleRefused` | The rule no longer answers `true` |
| `UserGone` | The other user was deleted or retired |
| `SessionEnded` | The admin's session ended: they signed out, or were signed out |

The other user changing their password does not end it: the session is the admin's, and the other user's sessions are theirs.

When it has ended by itself, the next request goes on as the admin. One that would change something is refused, with `ImpersonationEndedException`, a `403` whose code is `impersonation_ended`, since its page still showed the other user and it was meant for their account: *You are no longer signed in as another user, so this was not done. Reload the page.*

**Signing out while it lasts signs the admin out** altogether, and leaves the other user's own sessions as they are.

---

## Events

Signing in as another user sets off no `UserSignedInEvent`, since nobody signed in. It has events of its own, `ImpersonationStartedEvent` and `ImpersonationEndedEvent`, each naming both users, and each is logged at info level on the `Auth` channel ([Events](./events.md)).

---

## Related

- [Protecting routes](./protecting-routes.md) — an admin-only route, and the middleware that refuses one while signed in as another user.
- [Setting up](./setting-up.md) — `Auth.configure()`, where the rule is given.
- [Configuration](./configuration.md) — `auth.impersonation` and its settings.
- [Events](./events.md) — `ImpersonationStartedEvent` and `ImpersonationEndedEvent`.
- [Streams and signed-in users](./streams.md) — a stream opened while signed in as another user.
- [Security](./security.md) — what signing in as another user guarantees.
