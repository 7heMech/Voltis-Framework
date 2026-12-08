# Setting up authentication

What an app declares for auth to work, whether it keeps the [starter kit](./starter-kit.md) a new app comes with or builds its own pages: a config file, a users table, one call that names them, the middleware groups, and the tables in the database.

---

## The config file

`config/auth.ts` holds auth's settings. Its `pages` block, the addresses of the app's own sign-in pages, is required: without it the app does not boot (`AuthConfigMissingError`). Every other setting has a default, and the shipped file writes each one out. [Configuration](./configuration.md) describes them all.

```typescript
// config/auth.ts
import { Duration } from 'voltis/datetime';
import type { AuthConfigShape } from 'voltis/auth';

import { usersPages } from '@modules/Users/Interface/Routes/users.pages';

export const authConfig: AuthConfigShape = {
    pages: {
        signIn: usersPages.signIn,
        home: usersPages.home,
        verifyEmail: usersPages.verifyEmail,
        resetPassword: usersPages.resetPassword,
        setPassword: usersPages.setPassword,
        magicLink: '/sign-in/link',
    },
    passwords: {
        linkExpiry: Duration.ofMinutes(10),
    },
};
```

---

## The users table

The users table is your app's own: a `table()` declaration in the module that owns your users, with the columns auth needs spread in by `userColumns()`, and any columns of your own beside them.

```typescript
// modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts
import { userColumns } from 'voltis/auth';
import { softDeletes, table, text, timestamps } from 'voltis/database';

export const users = table('users', {
    ...userColumns(),
    firstName: text(),
    lastName: text(),
    ...timestamps(),
    ...softDeletes(),
}, { timestamps: true, softDeletes: true });

declare module 'voltis/auth'
{
    interface AuthTypes
    {
        users: typeof users;
    }
}
```

The `declare module` block is what types every user auth hands back as a row of your table. [The users table](./the-users-table.md) explains each part.

---

## `Auth.configure()`

One module names the users table, and your mail class for each email auth sends, with `Auth.configure()` in its `boot()`:

```typescript
// modules/Users/UsersModule.ts
import { Auth } from 'voltis/auth';
import { Router } from 'voltis/http';
import type { ServiceContainer } from 'voltis/container';
import { Module } from 'voltis/system';

import { ConfirmNewEmailMail } from '@modules/Users/Application/Mail/ConfirmNewEmailMail';
import { EmailChangedNoticeMail } from '@modules/Users/Application/Mail/EmailChangedNoticeMail';
import { ResetPasswordMail } from '@modules/Users/Application/Mail/ResetPasswordMail';
import { SetYourPasswordMail } from '@modules/Users/Application/Mail/SetYourPasswordMail';
import { VerifyEmailMail } from '@modules/Users/Application/Mail/VerifyEmailMail';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';
import { registerUsersRoutes } from '@modules/Users/Interface/Routes/users.routes';

export class UsersModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controllers use the framework's own Auth.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Auth.configure({
            users,
            mail: {
                passwordReset: ResetPasswordMail,
                firstPassword: SetYourPasswordMail,
                emailVerification: VerifyEmailMail,
                emailChangeCode: ConfirmNewEmailMail,
                emailChangeNotice: EmailChangedNoticeMail,
            },
        });

        registerUsersRoutes(await container.resolve(Router));
    }
}
```

- **`users`** is the table declaration. `Auth.configure()` checks it has every column auth needs, of the right type, and throws `AuthUsersTableError` naming the first that is wrong.
- **`mail`** names your class for each email ([Auth mail](./auth-mail.md)). An email you leave out is never sent: a call that would send it throws `AuthMailNotConfiguredError`.
- **`allowImpersonationWhen`**, left out here, is the rule for who may sign in as whom ([Signing in as another user](./signing-in-as-another-user.md)).

It changes nothing in the database, and is called once: a second call throws `AuthAlreadyConfiguredError`. It belongs in a module's `boot()`, since the framework closes it once every module has booted, and a call after that throws `AuthConfiguredTooLateError`.

---

## The middleware groups

Routes reach the signed-in user through the web and auth groups, declared in `shared/SharedModule.ts`:

```typescript
// shared/SharedModule.ts
import { LoadAuthenticatedUserMiddleware, RequireAuthenticatedUserMiddleware } from 'voltis/auth';
import type { ServiceContainer } from 'voltis/container';
import { HttpGroup } from 'voltis/http';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { SessionMiddleware, VerifyCsrfTokenMiddleware } from 'voltis/session';
import { Module } from 'voltis/system';

export class SharedModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind.
    }

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);
        group.add(HttpGroup.Api, []);
        group.add(HttpGroup.Auth, [RequireAuthenticatedUserMiddleware]);
    }
}
```

- **The web group** starts the session, checks a request that would change something came from one of the app's own pages ([CSRF protection](../session/csrf.md)), and loads the signed-in user, so `context.user` can be read on every route in it.
- **The auth group** refuses a visitor who is not signed in. It goes beside the web group, never in its place: a protected route names both, `[HttpGroup.Web, HttpGroup.Auth]` ([Protecting routes](./protecting-routes.md)).

---

## Installing the tables

Auth keeps its users in your users table, and its links and codes in tables of its own. `auth:install-tables` creates them all:

```bash
bun voltis auth:install-tables
```

```
Created: public.users, public.reset_tokens, public.magic_login_links, public.email_verification_codes.
Your users table's declaration also names these columns, which 'public.users' does not have yet: first_name, last_name. They are your app's own columns, and this command creates only the ones auth needs. Add each one with a migration in database/migrations/, which `bun voltis db:migrate` runs, holding a statement such as:
    ALTER TABLE public.users ADD COLUMN first_name <its type>;
Then run this command again: it lists any column that is still missing.
```

- **It creates the users table with auth's columns,** your `timestamps()` and `softDeletes()` columns, and its key, and leaves the columns of your own for a migration to add, as it says ([Migrations](../database/migrations.md)). The starter kit's `users:install` runs this command, then adds the kit's own columns, so a new app needs only that one ([The starter kit](./starter-kit.md#installing-the-kits-tables)).
- **The tables of links and codes** refer to the users table, and a user's rows go with them when the user is deleted for good. Their names are settings ([Configuration](./configuration.md)).
- **`--print` prints the SQL** and runs none of it, for an app that wants to read or apply it itself. It begins with `create extension if not exists citext`, the type the `email` column is.
- **It never changes a table that is there already.** A table of another shape under one of the names fails the command with `AuthTableMismatchError`, and nothing is created. A users table declared in a schema of its own is refused too: create it yourself.
- **Run again,** it says which tables were already installed and which it created.

The session table is the session module's, installed by `bun voltis session:install-table` ([Commands and pruning](../session/commands-and-pruning.md)).

Both commands are the starting point for these tables, and a column you add after them comes from a migration ([Migrations](../database/migrations.md)). Full migrations, planned for after the MVP, are planned to create these tables too, and the commands go then.

---

## Is it set up?

`Auth.installationStatus()` says whether everything signing in needs is in place, for a page that shows a developer what is left to do. The starter kit's sign-in page shows it in development:

```typescript
// modules/Users/Interface/Controllers/SetupController.ts
import { Auth } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

export class SetupControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        const status = await Auth.installationStatus();

        if (status.installed)
        {
            return context.response.json({ installed: true, steps: [] });
        }

        return context.response.json({
            installed: false,
            steps: status.missing.map((entry) => ({ summary: entry.summary, command: entry.command })),
        });
    }
}

export const SetupController = bindController(SetupControllerDefinition);
```

It answers `{ installed: true }`, or `{ installed: false, missing }`. Each entry of `missing` names one thing, as an `AuthInstallationGap`, says it in a sentence, and gives the command that puts it right, or `null` when there is none:

| `gap` | What is missing |
|---|---|
| `AuthInstallationGap.DatabaseNotConfigured` | The app has no default database connection |
| `AuthInstallationGap.DatabaseUnreachable` | The database could not be reached. The reason is in the log |
| `AuthInstallationGap.AuthNotConfigured` | No module called `Auth.configure()` |
| `AuthInstallationGap.SessionsDisabled` | Sessions are turned off, and a signed-in user is kept in one |
| `AuthInstallationGap.SessionsTable` | The session table |
| `AuthInstallationGap.UsersTable` | The users table |
| `AuthInstallationGap.UsersTableColumns` | Columns your users table declares that the table does not have |
| `AuthInstallationGap.TokenTables` | One or more of the tables of links and codes |
| `AuthInstallationGap.MailSender` | A default sender, `MAIL_FROM_ADDRESS`, for an app that sends auth mail |

- **It never throws for a database that is missing or out of reach:** each is an entry. The reason a database could not be reached is logged on the `Auth` channel, as a warning the first time and at debug level while it stays out of reach.
- **A yes is remembered** until the app restarts, so an installed app reads its tables once. A yes read inside a database transaction is not remembered, since a rollback could remove the tables it read. **A no is read again** at every call, so running a command while the app is up turns it into a yes.
- **Its sentences name tables, columns and commands,** which are for the app's developer. Show them outside production only, as the starter kit does: its set-up route is not registered in production.

---

## What the server checks as it starts

As the HTTP server starts, auth checks what it can only check once every route is known. Each of these stops the server, with an error that names what to fix:

- **A route loads the signed-in user, but no module called `Auth.configure()`** (`AuthNotConfiguredError`).
- **A mail class named in `Auth.configure()` cannot be built by the container** (`InvalidMailClassError`): it is not exported from a scanned file, or a dependency of its constructor cannot be resolved.
- **`app.url` is empty, while the app names a mail class.** Every emailed link is built on `app.url`.

And these log a warning on the `Auth` channel:

- No default sender, `MAIL_FROM_ADDRESS`, while the app sends auth mail.
- In production, a reset link or a magic link sent inside the request that asks for it, rather than by a queue worker ([Auth mail](./auth-mail.md#how-a-mail-is-sent)).
- In production, `app.url` that is not `https`, on an app with a route that loads the user.

As the app boots, a queue connection named by `auth.mail.connection` or `auth.prune.queueConnection` that `config/queue.ts` does not declare stops it, and, in production, `auth.streams.recheckInterval` set to `null` logs a warning ([Streams and signed-in users](./streams.md)).

---

## Pruning

Expired links and codes, and changes of email address left unconfirmed, are deleted by an hourly job the framework schedules itself. It runs on the queue connection `auth.prune.queueConnection` names, or the default one, and only when that connection's driver is `database`: a queue worker must be running for it to run.

On an app with no such connection, run `auth:prune` from cron instead:

```bash
bun voltis auth:prune
```

```
There were no expired auth links, codes or unconfirmed changes of address to delete.
```

A link or a code that has expired never works, whether or not it has been pruned.

---

## An app without auth, or without sessions

- **An app that uses no auth** takes `LoadAuthenticatedUserMiddleware` out of its web group, and the auth group's middleware with it. A route that loads the user in an app that never called `Auth.configure()` stops the server as it starts.
- **With sessions turned off,** `session.enabled: false`, nobody can be signed in: `context.user` is always `null`, a sign-in throws the session's own error, and `Auth.installationStatus()` names `AuthInstallationGap.SessionsDisabled`.

---

## Related

- [Quick start](./quick-start.md) — the shortest way from a new app to signed-in users.
- [The starter kit](./starter-kit.md) — the pages, routes and commands a new app already has.
- [The users table](./the-users-table.md) — `userColumns()`, the `declare module` block, and columns of your own.
- [Configuration](./configuration.md) — every setting in `config/auth.ts`.
- [Protecting routes](./protecting-routes.md) — the web and auth groups on a route.
- [Going to production](./going-to-production.md) — the settings and checks for a live app.
