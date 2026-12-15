# Voltis auth and sessions

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before changing sign-in, the users table or the `Users` module, protecting a route, or keeping anything in the session. A signed-in user lives in the session, so the two areas are one: the session's middleware, the CSRF check and the loader of the user run together on every route that needs them.

## The starter kit's `Users` module

A new app already signs people in. The kit is the app's own code, written the way Voltis recommends, to keep, change or take apart.

| Where | What |
| --- | --- |
| `modules/Users/UsersModule.ts` | `Auth.configure()` with the users table and the kit's mail classes, then the routes |
| `modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts` | The users table: `...userColumns()`, `firstName`, `lastName`, timestamps, soft deletes, and the `declare module 'voltis/auth'` block that types every user |
| `modules/Users/Interface/Routes/users.pages.ts` | `usersPages`, every page's address, read by the server, the Vue router and `config/auth.ts` |
| `modules/Users/Interface/Routes/users.routes.ts` | The pages, what they read under `/data` and what they change under `/action`, each group naming its middleware |
| `modules/Users/Interface/` | A controller for each part, a request class and an input type for each form, `UserResource` |
| `modules/Users/Interface/Commands/InstallUsersCommand.ts` | `bun voltis users:install`: auth's tables, then the kit's own columns |
| `modules/Users/Application/Mail/` | A mail class and a mail view for each email auth sends, each extending its base from `voltis/auth` |
| `shared/SharedModule.ts` | The web, API and auth middleware groups |
| `shared/resources/auth.ts`, `shared/resources/client.ts` | Who is signed in, the Vue router's guard, and the one `VoltisClient` |

Making it the app's own:

- **Search for `TODO (before launch)`.** Each marks something a new app changes before it goes live, such as rewording the kit's pages and emails in the app's own words.
- **A page's address changes in `users.pages.ts` alone.** The server's routes, the Vue router and the links in emails all read it.
- **A column of your own** is declared in `UsersTable.ts` and added by a migration in `database/migrations/`, which `bun voltis db:migrate` runs. `users:install` is the table's starting point, so never add to its SQL. A table that already holds users refuses a `not null` column with no default.
- **`userColumns({ id: 'uuid' })`** gives a `uuid` key, with `session.userIdType` set to `'uuid'` in `config/session.ts` to match.

## Setting up

- **`Auth.configure({ users, mail: { ... } })` is called once,** in the `boot()` of the module that owns the users table: the kit's `UsersModule` already does. A second call throws `AuthAlreadyConfiguredError`, and one after every module has booted throws `AuthConfiguredTooLateError`. An email left out of `mail` is never sent: the call that would send it throws `AuthMailNotConfiguredError`.
- **`config/auth.ts` needs its `pages` block,** or the app does not boot.
- **The tables:** `bun voltis session:install-table`, then `bun voltis users:install`. An app without the kit runs `bun voltis auth:install-tables`, which lists the columns of the app's own still to add.
- **`await Auth.installationStatus()`** says what is missing, with the command for each. Its sentences name tables and commands, so show them outside production only.

## The signed-in user on a request

- **The web group,** declared in `shared/SharedModule.ts`'s `middleware()` hook, runs `SessionMiddleware`, `VerifyCsrfTokenMiddleware` and `LoadAuthenticatedUserMiddleware`, in that order. Every route in it can read `context.user`, which is `null` for a visitor who is not signed in. It refuses nobody.
- **The auth group** holds `RequireAuthenticatedUserMiddleware`. A protected route names both, `[HttpGroup.Web, HttpGroup.Auth]`: a script that is not signed in gets a `401`, and a browser asking for a page is sent to the sign-in page. Without the web group it throws `AuthNotStartedError`.
- **`RequireGuestMiddleware`** keeps a route to visitors who are not signed in, such as sign-up. **`RequireVerifiedEmailMiddleware`**, beside both groups, needs a verified address: a script gets a `403` whose code is `email_unverified`.
- **`context.user`** is a frozen copy of the user's row, without the password hash. **`context.auth.userOrFail()`** returns the same user or answers a `401`, and **`context.auth.id`** is the id or `null`. Outside the web group, `context.user` and `context.auth` throw `AuthNotStartedError`.
- **The server's middleware is the protection.** A Vue route's `meta` (`requiresAuth`, `requiresVerifiedEmail`, `usesAuth`) decides only what the browser shows, so every `/data` and `/action` route a page calls names its own groups.
- **An admin-only route** is a middleware of the app's own that reads a column of the users table, placed after the auth group. Roles and policies are not built yet.

```ts
// modules/Orders/Interface/Routes/orders.routes.ts
import { RequireVerifiedEmailMiddleware } from 'voltis/auth';
import { HttpGroup } from 'voltis/http';
import type { Router } from 'voltis/http';
import { OrderController } from '@modules/Orders/Interface/Controllers/OrderController';

export function registerOrdersRoutes(router: Router): void
{
    // A visitor who is not signed in reaches this one, with a session.
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post('/action/orders/basket/coupon', OrderController.applyCoupon).name('orders.basket.coupon');
    });

    // A signed-in user whose address is verified.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireVerifiedEmailMiddleware] }, (group) =>
    {
        group.post('/action/orders', OrderController.store).name('orders.store');
    });
}
```

## Users, passwords and addresses

- **`context.auth` is the person on this request:** `authenticate({ email, password })`, `establishSession(user)` after a sign-up, `invalidateSession()`, `changePassword({ currentPassword, password })`, and `requestEmailChange()` followed by `confirmEmailChange(code)`.
- **`Auth` is any user, anywhere:** `createUser()`, `deleteUser()`, `findUser()`, `findUserByEmail()` and an admin's `changeEmail()`. Controllers and route closures use the facades `Auth`, `Passwords`, `EmailVerification` and `MagicLinks`. A handler, listener or job injects `AuthManager`, `PasswordManager`, `EmailVerifier` or `MagicLinkManager` instead.
- **Pass `Auth.createUser()` the named fields of a validated request,** never a request's raw body: a column such as `isAdmin` cannot be told apart from any other.
- **Never write `passwordHash`, `email`, `emailVerifiedAt` or `sessionsInvalidatedStamp` yourself.** A password changes through `Passwords.reset()`, `Passwords.set()` or `context.auth.changePassword()`, and an address through the email change calls or `Auth.changeEmail()`. Each signs the user's other sessions out by default, ends their old links and dispatches its event. Change the app's own columns through a `TableRepository` of your own, loaded by `context.auth.userOrFail().id`: changing `context.user` changes nothing.
- **`Passwords.verify(userId, password)`** asks for a user's password again before a sensitive action. Another secret checked like a password is hashed with `Hash.make()` and checked with `Hash.verify()`, from `voltis/hashing`. How long a password must be is the request class's rule: the framework sets none.
- **A call that changes the session is refused inside a database transaction** (`AuthInTransactionError`). `createUser()` and `deleteUser()` join one, so sign the new user in after it commits.
- **Auth's events** (`UserCreatedEvent`, `UserDeletedEvent`, `UserSignedInEvent` and the rest, from `voltis/auth`) are framework events: listen to them, and queue a job from the listener for slow work.

```ts
// modules/Orders/Interface/Controllers/OrderController.ts
import { Controller, bindController } from 'voltis/http';
import type { Context, HttpResponse } from 'voltis/http';
import { v } from 'voltis/validation';
import { PlaceOrderAction } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';
import { PlaceOrderHandler } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler';
import { BasketSession } from '@modules/Orders/Interface/Session/BasketSession';

export class OrderControllerDefinition extends Controller
{
    public constructor(private readonly placeOrder: PlaceOrderHandler)
    {
        super();
    }

    public async applyCoupon(context: Context): Promise<HttpResponse>
    {
        const code = await context.request.body.as('code', v.string().required().max(40));

        context.session.put(BasketSession.coupon, code);

        return context.response.noContent();
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        // The auth group has already refused a visitor, so there is a user here.
        const orderId = await this.placeOrder.handle(new PlaceOrderAction(
            context.auth.userOrFail().id,
            context.session.get(BasketSession.coupon) ?? null,
        ));

        context.session.forget(BasketSession.coupon);

        return context.response.json({ id: orderId });
    }
}

export const OrderController = bindController(OrderControllerDefinition);
```

## The session

- **`context.session`** works on every route `SessionMiddleware` runs on: in a new app, the web group. A job, a command or a listener has none, and lists or revokes a user's sessions through an injected `SessionManager`.
- **Every value goes through a typed key,** from a schema a module declares with `SessionSchema.define()`, in its `Interface/Session/` folder, or in `shared/Interface/Session/` when several modules read it. Give each schema a namespace of its own.
- **`put()`, `get()`, `has()`, `forget()` and `pull()`** read and write. `get()` returns a frozen value or `undefined`. A value is plain data: a row, an entity, a `Date` or a class instance is refused with `SessionValueError`, so store an id.
- **Flash data lasts one more request:** `context.session.flash(key, value)`, or `context.redirect.with(key, value).route(name)`, and `withErrors()` and `withInput()` for a form sent back. Flashed input leaves out passwords, tokens and files by default.
- **The session closes as the response is finalised.** Read what a streamed response needs before returning it.
- **Expired sessions are pruned hourly** by the framework on a `database` queue connection with a worker. On `sync`, run `bun voltis session:prune` from cron.

```ts
// modules/Orders/Interface/Session/BasketSession.ts
import { SessionSchema } from 'voltis/session';

export const BasketSession = SessionSchema.define('basket', {
    coupon: SessionSchema.value<string>(),
});
```

## CSRF

- **`VerifyCsrfTokenMiddleware`,** in the web group, checks every `POST`, `PUT`, `PATCH` and `DELETE`: it refuses a request from another site, by `Sec-Fetch-Site` or `Origin` against `app.url`, then one without the session's token, sent in the `X-CSRF-Token` header or a form's `_token` field.
- **`voltis/client` sends the token itself.** A server-rendered form writes it with `this.csrfInputField()`.
- **Never change anything on a `GET`:** a `GET` is never checked.
- **A route another program calls,** such as a webhook, goes outside the web group, in the API group: it has no session and no token to send.
- **`app.url` must be the address the browser uses,** or every post from the app's own pages is refused as coming from another site.

## Not built yet

`../../docs/auth/not-here-yet.md` lists each, with what to do today: rate limiting and locking an account (put a robot check on the public forms), API tokens, roles and policies, two-factor sign-in and passkeys, signing in with another provider's account, "remember me", a front end on another origin, and test helpers that sign a user in. Tell the user so rather than building a substitute without asking.

## Mistakes to avoid

- A route that reads `context.user` outside the web group, or a protected route that names `HttpGroup.Auth` without `HttpGroup.Web`.
- A page protected only by its Vue route's `meta`, with its `/data` and `/action` routes left open.
- A users table column written by hand where an `Auth` or `Passwords` call exists, or a request's raw body spread into `Auth.createUser()`.
- `context.auth.establishSession()` or `changePassword()` inside `transactional()`.
- A session read or written by a string key, or a row or an entity stored in it.
- A `GET` route that changes data, or a webhook in the web group.

## Read next

- `../../docs/auth/starter-kit.md`: the kit's routes, pages, emails and guard.
- `../../docs/auth/protecting-routes.md`: the groups, `context.user` and the other middleware.
- `../../docs/auth/the-users-table.md`: `userColumns()`, your own columns, and changing a user.
- `../../docs/auth/passwords.md`: reset links, changing and checking a password.
- `../../docs/session/schemas.md`: typed keys, stored names and changing a value's shape.
- `../../docs/session/csrf.md`: what the check does, and finding why a request was refused.
