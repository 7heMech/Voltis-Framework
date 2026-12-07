# Protecting routes

A route reaches the signed-in user through the web and auth groups: the web group loads them, and the auth group refuses a visitor who is not signed in. This page covers both, `context.user`, and the middleware for the other cases: a guest-only route, a verified address, and an admin-only route.

---

## The web group and the auth group

```typescript
// modules/Notes/Interface/Routes/notes.routes.ts
import { HttpGroup } from 'voltis/http';
import type { Router } from 'voltis/http';

import { NoteController } from '@modules/Notes/Interface/Controllers/NoteController';

export function registerNotesRoutes(router: Router): void
{
    // Anyone may read the notes list. A signed-in user also sees their own.
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get('/data/notes', NoteController.index).name('notes.index');
    });

    // Only a signed-in user may write one.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post('/action/notes', NoteController.store).name('notes.store');
    });
}
```

- **The web group** starts the session, runs the CSRF check, and then loads the signed-in user, with `LoadAuthenticatedUserMiddleware`. Every route in it can read `context.user`, which is `null` for a visitor who is not signed in. It refuses nobody.
- **The auth group** holds `RequireAuthenticatedUserMiddleware`, which refuses a visitor who is not signed in, and does nothing else.
- **A protected route names both,** `[HttpGroup.Web, HttpGroup.Auth]`. The auth group needs the user the web group loaded: on its own, it throws `AuthNotStartedError`, a `500`, so a route whose group was forgotten fails loudly rather than opening.

The starter kit declares the web and auth groups in `shared/SharedModule.ts` ([Setting up — The middleware groups](./setting-up.md#the-middleware-groups)).

---

## Reading the signed-in user

```typescript
// modules/Notes/Interface/Controllers/NoteController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

export class NoteControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        const user = context.user;

        return context.response.json({ signedInAs: user === null ? null : user.email });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const user = context.auth.userOrFail();

        return context.response.json({ authorId: user.id });
    }
}

export const NoteController = bindController(NoteControllerDefinition);
```

| | What it is |
|---|---|
| `context.user` | The signed-in user, or `null` for a visitor who is not signed in |
| `context.auth.userOrFail()` | The same user, or a `401` for a visitor who is not signed in |
| `context.auth.id` | The user's id, or `null` |
| `context.auth.isAuthenticated` | Whether the session has a signed-in user of its own: `true` while that user is signed in as another user too |
| `context.hasAuth()` | Whether `context.auth` can be read here: `true` on a route in the web group. It reads nothing |

`context.user` is a read-only copy of the user's row in your users table, without the password hash or the sessions-invalidated stamp. Changing it changes nothing: to change the user, load them through your own repository by `context.user.id` ([The users table](./the-users-table.md#the-user-auth-hands-out)).

On a route outside the web group, `context.auth` and `context.user` throw `AuthNotStartedError`, since nothing loaded the user there.

---

## What a visitor who is not signed in gets

The auth group answers by what asked:

- **A script,** such as a page's `voltis/client` call, gets a `401` whose code is `unauthorised`. It is never redirected. The starter kit's client sends the page to the sign-in page when it sees one ([The starter kit](./starter-kit.md#one-client-for-every-page)).
- **A browser asking for a page** is sent to `auth.pages.signIn` with a `303`. For a `GET`, the page it asked for goes with it as `next`, so the app can send the visitor back once they have signed in ([Signing in and out — Back to the page asked for](./signing-in-and-out.md#back-to-the-page-asked-for)).

The starter kit's pages are Vue pages, whose routes sit outside every group, so in the kit the browser's own guard does the redirecting, and the server answers the page's data routes with a `401`.

---

## A route for visitors only

`RequireGuestMiddleware` keeps a route to visitors who are not signed in, such as signing up or signing in:

```typescript
// modules/Users/Interface/Routes/users.routes.ts, in registerActionRoutes()
group.post('/action/users/sign-in', SignInController.signIn)
    .middleware(RequireGuestMiddleware)
    .name('users.sign-in');
```

A signed-in script gets a `403` whose code is `already_authenticated`, and a signed-in browser is sent to `auth.pages.home`. Someone signed in as another user counts as signed in.

---

## A route that needs a verified email address

`RequireVerifiedEmailMiddleware` keeps a route to signed-in users whose address is verified. A signed-in script whose address is not gets a `403` whose code is `email_unverified`, and a browser is sent to `auth.pages.verifyEmail`. A visitor who is not signed in is answered as the auth group answers one.

```typescript
// modules/Billing/Interface/Routes/billing.routes.ts
import { RequireVerifiedEmailMiddleware } from 'voltis/auth';
import { HttpGroup } from 'voltis/http';
import type { Router } from 'voltis/http';

import { BillingController } from '@modules/Billing/Interface/Controllers/BillingController';

export function registerBillingRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireVerifiedEmailMiddleware] }, (group) =>
    {
        group.post('/action/billing/subscribe', BillingController.subscribe).name('billing.subscribe');
    });
}
```

Whether an app asks for a verified address straight after sign-up, or only where it matters, is its own choice, and each way is on [Email verification — When to ask for a verified address](./email-verification.md#when-to-ask-for-a-verified-address).

---

## While signed in as another user

`RefuseWhileImpersonatingMiddleware` refuses a route while someone is signed in as another user, with a `403` whose code is `impersonating`. `AllowWhileImpersonatingMiddleware` does the opposite in read-only mode, letting a route that changes something through. Both are on [Signing in as another user](./signing-in-as-another-user.md#read-only-mode).

---

## An admin-only route

> **Coming soon:** roles, policies and guards, the framework's own way to say what a signed-in user may do. Until they are here, a middleware of your app's own, as below, is the recommended way to keep a route to admins ([Not here yet](./not-here-yet.md#roles-policies-and-guards)).

An admin-only route is a middleware of your app's own that reads a column of your users table, as the example app's does:

```typescript
// modules/Users/Interface/Middleware/RequireAdminMiddleware.ts
import { ForbiddenException, Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class RequireAdminMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (context.auth.userOrFail().isAdmin === false)
        {
            throw new ForbiddenException('Only an admin can do this.');
        }

        return next();
    }
}
```

It goes beside the auth group, which refuses a visitor who is not signed in: `[HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware]`. It reads `context.user`, the user the request acts as, so an admin who is signed in as another user is judged as that user while it lasts.

What the framework gives an admin page to work with: creating and deleting users ([Creating and deleting users](./creating-and-deleting-users.md)), sending a first-password link, setting a password ([Passwords](./passwords.md)), changing a user's address ([Changing an email address](./changing-an-email-address.md#an-admins-change)), signing in as a user ([Signing in as another user](./signing-in-as-another-user.md)), and listing and revoking a user's sessions ([Managing sessions](../session/managing-sessions.md)).

---

## Middleware of your own for a whole group

The starter kit's groups hold the framework's middleware only. To run a middleware of your own on every route of a group, write it as a class of your app's, and add it to the group in `shared/SharedModule.ts`'s `middleware()` hook, after the framework's:

```typescript
// shared/SharedModule.ts, in middleware()
group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware, RecordLastSeenMiddleware]);
```

A middleware placed after `LoadAuthenticatedUserMiddleware` can read `context.user`.

---

## Vue pages

A Vue page's route says what the page needs in its `meta`: `requiresAuth`, `requiresVerifiedEmail` or `usesAuth`, which the starter kit's guard reads before the page opens ([The starter kit — Who is signed in, and the router's guard](./starter-kit.md#who-is-signed-in-and-the-routers-guard)). A `meta` field decides only what the browser shows: what protects the data is the middleware on the server's routes, and a route left unmarked is still refused by the server.

---

## A route a script calls

A route that another program calls, with no session, belongs outside the web group, in the API group or a group of its own: it has no session, no CSRF check, and no signed-in user. Signing such a caller in with a token is [not here yet](./not-here-yet.md).

---

## A public page on a site with signed-in users

Every response of a route in the web group is private to caches, since the signed-in user is loaded there, so no shared cache such as a CDN stores it. A page you want a CDN to store goes outside the web group, the same for every visitor, and its script asks a web-group route for who is signed in. [Recipes — A public page cached at a CDN](./recipes.md#a-public-page-cached-at-a-cdn) shows it.

---

## Related

- [Setting up](./setting-up.md) — where the groups are declared.
- [Signing in and out](./signing-in-and-out.md) — what puts a user in the session.
- [Email verification](./email-verification.md) — the ways to ask for a verified address.
- [Signing in as another user](./signing-in-as-another-user.md) — what is refused while it lasts.
- [Middleware groups](../core-concepts/middleware-groups.md) — how groups work in general.
- [CSRF protection](../session/csrf.md) — the check the web group runs on every request that can change something.
- [Pages and routing](../frontend/pages-and-routing.md) — a Vue page's route and its `meta`.
