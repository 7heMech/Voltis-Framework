# The starter kit

A new app comes with sign-in already built: a `Users` module with pages for signing up, verifying an email address, signing in and out, resetting a forgotten password, and a profile page that changes the password or the email address, plus the routes and emails behind them. It is your app's own code, written the way Voltis recommends, to keep, change or take apart.

This page describes what the kit holds and how it fits together. [Quick start](./quick-start.md) gets it running.

---

## What it holds

| Where | What |
|---|---|
| `modules/Users/UsersModule.ts` | Calls `Auth.configure()` with the users table and the kit's mail classes, and registers the routes |
| `modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts` | The users table: `userColumns()`, a first and a last name, timestamps and soft deletes |
| `modules/Users/Interface/Routes/users.pages.ts` | `usersPages`, the address of every page, read by the server and the browser alike |
| `modules/Users/Interface/Routes/users.routes.ts` | The routes: the pages, what a page reads under `/data`, and what a page changes under `/action` |
| `modules/Users/Interface/Controllers/` | One controller for each part: signing in, password reset, email verification, changing the address, and the signed-in user |
| `modules/Users/Interface/Requests/` | A request class for each form, with a plain type of what the browser sends beside it |
| `modules/Users/Interface/Resources/` | `UserResource` and the JSON types the pages read |
| `modules/Users/Interface/Commands/InstallUsersCommand.ts` | `users:install`, which creates the tables |
| `modules/Users/Application/Mail/` | A mail class and a mail view for each email |
| `modules/Users/resources/` | The Vue pages, and their routes for the Vue router |
| `shared/resources/client.ts` | The one `VoltisClient` every page calls the server through |
| `shared/resources/auth.ts` | Who is signed in, for every page, and the router's guard |
| `shared/Interface/Routes/csrf.routes.ts` | `GET /data/csrf-token`, where the client gets a CSRF token |

---

## The routes

The routes file is in parts, each naming its middleware, so a route's protection is read where the route is written:

```typescript
// modules/Users/Interface/Routes/users.routes.ts, in its functions
// The pages: outside every group, each answered with the shell.
router.get(usersPages.signIn, AppShellController.show).name('users.pages.sign-in');

// What a page reads: in the web group, or the web and auth groups.
router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.get('/data/users/me', UserController.current).name('users.current');
});

// What a page changes: a POST, so the web group's CSRF check covers it.
router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
{
    group.post('/action/users/password/change', UserController.changePassword).name('users.password.change');
});
```

- **The pages sit outside every group,** so a page opens while the app has no database yet, and the sign-in page can show what is left to set up. A page's protection is on the routes it reads and changes. The Vue router's checks only save a visitor from opening a page that would be refused.
- **`/data` routes answer what a page reads,** and **`/action` routes what it changes,** each a `POST`, signing out included, so no other site's page can sign a visitor out.
- **Signing up and signing in carry `RequireGuestMiddleware`:** a visitor who is already signed in is refused.

| Route | Groups | Action, and the call behind it |
|---|---|---|
| `GET /data/users/me` | web | `UserController.current`: `context.user` |
| `GET /data/users/me/verification-code` | web, auth | `EmailVerification.codeStatus()` |
| `GET /data/users/me/email-change` | web, auth | `context.auth.pendingEmailChange()` |
| `POST /action/users/sign-up` | web | `Auth.createUser()`, `context.auth.establishSession()`, `EmailVerification.send()` |
| `POST /action/users/sign-in` | web | `context.auth.authenticate()` |
| `POST /action/users/sign-out` | web | `context.auth.invalidateSession()` |
| `POST /action/users/password/reset-link` | web | `Passwords.sendResetLink()` |
| `POST /action/users/password/reset` | web | `Passwords.reset()`, for a reset link and a first-password link alike |
| `POST /action/users/email/verification-code` | web, auth | `EmailVerification.send()` |
| `POST /action/users/email/verify` | web, auth | `EmailVerification.verify()` |
| `POST /action/users/email/change` | web, auth | `context.auth.requestEmailChange()` |
| `POST /action/users/email/change/confirm` | web, auth | `context.auth.confirmEmailChange()` |
| `POST /action/users/email/change/resend` | web, auth | `context.auth.resendEmailChangeCode()` |
| `POST /action/users/email/change/cancel` | web, auth | `context.auth.cancelEmailChange()` |
| `POST /action/users/password/change` | web, auth | `context.auth.changePassword()` |

Sign-up goes on when its verification email cannot be sent: the account is made and signed in by then, and the verify page's *Send a new code* button asks for another.

---

## One address for each page

Each page's address is written once, in `usersPages`:

```typescript
// modules/Users/Interface/Routes/users.pages.ts
export const usersPages = {
    signIn: '/sign-in',
    signUp: '/sign-up',
    forgotPassword: '/forgot-password',
    resetPassword: '/reset-password',
    setPassword: '/set-password',
    verifyEmail: '/verify-email',
    profile: '/profile',
    home: '/',
} as const;
```

The server's page routes read it, the Vue router reads it, and `config/auth.ts` reads it for the pages the framework sends a browser to or puts in an email. The file holds plain values and imports nothing, which is what lets the browser's code import it, while nothing in `config/` ever reaches the browser. Change an address here, and every side follows.

---

## The forms

Each form has a request class, which validates what it sends, and a plain type of the same fields beside it, which the page's form is written against. A line under each class checks the two still agree ([Data and forms](../frontend/data-and-forms.md)).

Every form that sets a password asks for it twice, and the request refuses a mismatch before the password reaches the framework:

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
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'passwordConfirmation.required': 'Type your new password again.',
            'passwordConfirmation.equalTo':  'The two passwords do not match.',
        };
    }
}
```

The password rule, twelve characters with a number and a symbol, is the kit's own choice: the framework sets none. The controller hands the framework only the fields it names, so the confirmation goes no further.

---

## The browser side

### One client, for every page

`shared/resources/client.ts` makes the one `VoltisClient` the pages call the server through ([The browser client](../frontend/client.md)):

```typescript
// shared/resources/client.ts
import { VoltisClient } from 'voltis/client';

import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { router } from '@shared/resources/router';

export const client = new VoltisClient({
    csrfTokenPath: '/data/csrf-token',
    timeoutMs: 30_000,
    onUnauthenticated: async function (): Promise<void>
    {
        client.forgetCsrfToken();
        auth.forgetUser();
        await router.push({ path: usersPages.signIn, query: { next: router.currentRoute.value.fullPath } });
    },
    onEmailUnverified: async function (): Promise<void>
    {
        await router.push({ path: usersPages.verifyEmail, query: { next: router.currentRoute.value.fullPath } });
    },
});
```

- **`csrfTokenPath`:** the pages open with no CSRF token, so before the first request that needs one, the client asks `/data/csrf-token` for it ([CSRF protection](../session/csrf.md)).
- **`onUnauthenticated`** runs on a `401`, most often because the session ended while the page was open: the page goes to the sign-in page, with the page the person was on as `next`. The token belonged to the session that ended, so it is forgotten too.
- **`onEmailUnverified`** runs on a `403` whose code is `email_unverified`: the route needs a verified address, and the page goes to the verify page.
- **`timeoutMs`:** a call waits thirty seconds for the server, then fails with `RequestTimedOutError`.

The kit's own file also leaves a page that is already where it is being sent alone.

### Who is signed in, and the router's guard

`shared/resources/auth.ts` holds who is signed in, read from `GET /data/users/me` once as the app starts and kept up to date by the pages that sign in and out. It also gives the router a guard, which reads each page's route `meta` before the page opens:

| `meta` field | What it does |
|---|---|
| `requiresAuth: true` | A visitor who is not signed in is sent to the sign-in page |
| `requiresVerifiedEmail: true` | A signed-in user whose address is not verified is sent to the verify page, and a visitor to the sign-in page |
| `usesAuth: true` | The page is part of signing in and works for a visitor. `App.vue` shows the set-up steps or an outage notice in its place when it cannot work |

```typescript
// modules/Users/resources/routes.ts, in usersRoutes
{
    path: usersPages.profile,
    name: 'users.profile',
    component: () => import('@modules/Users/resources/pages/Profile.vue'),
    meta: { title: 'Your profile', requiresAuth: true },
},
```

**A `meta` field decides only what the browser shows.** What protects the app is the middleware on the server's routes: a page marked `requiresAuth` reads its data from routes in the auth group, and a route left unmarked is still refused by the server. [Pages and routing](../frontend/pages-and-routing.md) teaches route `meta` as a pattern of its own.

The page asked for travels as `next`, and the sign-in page goes there once the person has signed in. `pathFromNext()` holds `next` to the rule the server holds it to: a path that starts with exactly one `/`, with no backslash and no control character, at most 2,048 bytes long. Anything else sends the person to `usersPages.home`, since anyone can write a `next` into an address.

### When the server cannot say who is signed in

When `/data/users/me` cannot be read, because the server is down, too slow or failing, a page whose route has a sign-in field shows *This page can't load right now*, with a *Try again* button, in its place. It does not send the person to sign in: they may well be signed in, and an outage is not the moment to say otherwise.

### The banners

- **An address that is not verified:** a signed-in user whose address is not verified sees *Your email address isn't verified*, with a link to the verify page, on every page but that one ([Email verification](./email-verification.md)).
- **An error no code caught:** a mistake in a page's code, or a promise nothing waited for, is logged, and a banner asks the person to reload the page. To send these errors to an error-monitoring service as well, do it in `record()` in `shared/resources/UncaughtErrors.ts`.
- **A page whose code a new deploy removed** is loaded afresh from the server, at most once in ten seconds, so the person lands where they were going ([Production builds](../deployment/production-builds.md)).

### The code input

`shared/resources/components/CodeInput.vue` is the input for an eight-character code: two groups of four boxes, upper-cased as typed, with pasting filling every box. The verify page and the profile page's change of address both use it.

---

## The set-up guide

Until sign-in is set up, the pages with a sign-in field show the steps that are left, with the command for each, read from `GET /data/users/setup`, which answers [`Auth.installationStatus()`](./setting-up.md#is-it-set-up). It exists in development only: its route is not registered in production, and a production build holds none of the guide, so nothing of it reaches a visitor. Once sign-in is set up its code is no longer needed, and the starter marks each piece `TODO (before launch)` to delete. Its own file, `modules/Users/resources/pages/AuthSetupGuide.vue`, lists every piece.

---

## Installing the kit's tables

`users:install` is the kit's command for the database. It runs `auth:install-tables`, then adds the kit's own columns to the users table:

```bash
bun voltis users:install
```

```
Auth's tables are in place: the users table, and the tables for its links and codes.
This app's own user columns are in place: first_name, last_name.
Sign-in is set up.
```

It can run again: a table or a column that is already there is left as it is. When it is done, it lists anything `Auth.installationStatus()` still reports, such as the session table.

**Adding a column of your own** means declaring it in `UsersTable.ts` and adding it with a migration in `database/migrations/`, which `bun voltis db:migrate` runs ([Migrations](../database/migrations.md)). `users:install` is the table's starting point, so `OWN_COLUMNS_SQL` stays as the kit wrote it. A table that already holds users refuses a `not null` column with no default, since their rows would have nothing in it: give the column a default, or let it be `null` ([The users table](./the-users-table.md#adding-a-column-of-your-own)).

---

## The emails

Each email auth sends is a class of the kit's, in `modules/Users/Application/Mail/`, with a mail view for its HTML body and a `text()` body beside it:

| Class | Its base, from `voltis/auth` | Sent when |
|---|---|---|
| `ResetPasswordMail` | `PasswordResetMail` | Someone asks for a password reset link |
| `SetYourPasswordMail` | `FirstPasswordMail` | Your code makes an account for someone, with no password |
| `VerifyEmailMail` | `EmailVerificationMail` | A user asks for a code to verify their address |
| `ConfirmNewEmailMail` | `EmailChangeCodeMail` | A user asks to change their address: the code goes to the new one |
| `EmailChangedNoticeMail` | `EmailChangeNoticeMail` | The address has changed: the notice goes to the old one |

[Auth mail](./auth-mail.md) describes the bases and how each email is sent.

---

## Making it your own

The kit's pages and emails are worded for any app. Before you launch, reword them in your app's own words, and give the emails your app's look.

Every place a new app needs something from you before it goes live is marked `TODO (before launch)`: search the app for it. The app's `README.md` lists each one, and the [production checklist](../deployment/config-and-env-in-production.md) says why.

A page you would rather render on the server can replace the kit's Vue page: [Server-rendered sign-in pages](./server-rendered-pages.md) shows sign-in, sign-up and a password reset as views.

---

## What the example app adds

The example app, `apps/example-app/`, is built on the same kit and shows more:

- **Magic links:** a page that sends one, and the page its link opens ([Magic links](./magic-links.md)).
- **An admin page:** the users, making an account with a first-password link, and replacing a user's address, behind a middleware of the app's own that reads an `isAdmin` column ([Protecting routes](./protecting-routes.md#an-admin-only-route)).
- **Signing in as another user,** with a banner that counts down the time left and stops it ([Signing in as another user](./signing-in-as-another-user.md)).
- **A page that needs a verified address,** and an event stream of the user's own ([Streams and signed-in users](./streams.md)).

---

## Related

- [Quick start](./quick-start.md) — the kit running, and a page of your own protected.
- [Setting up](./setting-up.md) — what the kit declares, and how an app without it does the same.
- [Protecting routes](./protecting-routes.md) — the groups the kit's routes name.
- [Pages and routing](../frontend/pages-and-routing.md) — route `meta`, and the guard that reads it.
- [Building with Vue](../frontend/building-with-vue.md) — the way the kit's pages are written, as Voltis recommends.
- [Auth mail](./auth-mail.md) — the kit's emails, and their bases.
