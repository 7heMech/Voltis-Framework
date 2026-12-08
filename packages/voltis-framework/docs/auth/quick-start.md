# Authentication quick start

A new Voltis app can already sign people in. Its `Users` module, the [starter kit](./starter-kit.md), has the pages and the routes for signing up, verifying an email address, signing in and out, resetting a forgotten password, and changing a password or an email address. This page gets it running, then protects a page of your own.

It assumes an app made and started as the [general quick start](../getting-started/quick-start.md) shows.

---

## Give it a database

Users and their sessions are kept in Postgres. Point the app at a database in `.env`, with `DB_URL`, or with `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME` and `DB_PASSWORD`:

```bash
DB_HOST=localhost
DB_PORT=5432
DB_DATABASE=my_app
DB_USERNAME=my_app
DB_PASSWORD=a-password-of-your-own
```

Until the tables exist, the sign-in page lists what is left to set up, in development, with the command for each step. Open `/sign-in` on the address `bun run dev` printed to see it.

---

## Install the tables

The session table first:

```bash
bun voltis session:install-table
```

```
Created the session table 'public.sessions'.
```

Then the users table and the tables auth keeps its links and codes in. `users:install` is the starter kit's own command: it creates auth's tables, then adds the columns the kit adds to the users table, a first and a last name:

```bash
bun voltis users:install
```

```
Auth's tables are in place: the users table, and the tables for its links and codes.
This app's own user columns are in place: first_name, last_name.
Sign-in is set up.
```

Both commands can be run again: a table that is already there is left as it is. They are the starting point: a column you add to the users table later, and your own tables, come from migrations, which `bun voltis db:migrate` runs after them ([Migrations](../database/migrations.md)).

---

## Make an account

Open `/sign-up`, and fill in the form. The account is made, you are signed in, and the app sends a code to verify your email address.

A new app sends no email: its mailer is `log`, which writes each email to the log instead. The code is in the record the `Mail` channel writes, in the terminal running `bun run dev` and in `storage/logs/app.log`. Type it in on the verify page, and your address is verified.

Sign out from the profile page, and sign back in at `/sign-in`. A forgotten password works the same way: `/forgot-password` asks for the address, and the reset link is in the log.

---

## Protect a page of your own

A page of your own needs a route that only answers a signed-in user, and a Vue route that sends a visitor who is not signed in to the sign-in page.

**1. A route for its data,** in the web group, which loads the signed-in user, and the auth group, which refuses a visitor who is not signed in:

```typescript
// modules/Users/Interface/Routes/greeting.routes.ts
import { HttpGroup } from 'voltis/http';
import type { Router } from 'voltis/http';

export function registerGreetingRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get('/data/users/me/greeting', (context) =>
        {
            const user = context.auth.userOrFail();

            return context.response.json({ greeting: `Hello, ${ user.firstName }.` });
        }).name('users.greeting');
    });
}
```

Call `registerGreetingRoutes(router)` from `UsersModule`'s `boot()`, beside `registerUsersRoutes(router)`. A script that calls the route without signing in gets a `401`.

**2. The page:**

```vue
<!-- modules/Users/resources/pages/Greeting.vue -->
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { client } from '@shared/resources/client';

const greeting = ref<string | null>(null);

onMounted(async () =>
{
    const { data } = await client.get<{ greeting: string }>('/data/users/me/greeting');

    greeting.value = data.greeting;
});
</script>

<template>
    <main class="page">
        <h1>Greeting</h1>
        <p v-if="greeting">{{ greeting }}</p>
    </main>
</template>
```

**3. Its route for the Vue router,** added to `usersRoutes` in `modules/Users/resources/routes.ts`, with `requiresAuth` in its `meta`:

```typescript
// modules/Users/resources/routes.ts, in usersRoutes
{
    path: '/greeting',
    name: 'users.greeting',
    component: () => import('@modules/Users/resources/pages/Greeting.vue'),
    meta: { title: 'Greeting', requiresAuth: true },
},
```

**4. Its address, answered with the shell,** in `registerPageRoutes()` in `users.routes.ts`, as every page of the module is:

```typescript
// modules/Users/Interface/Routes/users.routes.ts, in registerPageRoutes()
router.get('/greeting', AppShellController.show).name('users.pages.greeting');
```

Open `/greeting` signed out, and the browser goes to the sign-in page, then back to `/greeting` once you have signed in. `requiresAuth` only decides what the browser shows: what protects the data is the auth group on the server's route ([Protecting routes](./protecting-routes.md)).

---

## Next

- [Protecting routes](./protecting-routes.md) — the web and auth groups, `context.user`, and what a visitor who is not signed in gets.
- [The starter kit](./starter-kit.md) — every page and route the kit holds, and how to make it your own.
- [Setting up](./setting-up.md) — what `Auth.configure()` and `config/auth.ts` declare.
- [Email verification](./email-verification.md) — asking for a verified address where it matters.
- [Going to production](./going-to-production.md) — what to set before real people sign in.

---

## Related

- [Authentication](./index.md) — what the module gives an app, and the reading order.
- [Quick start](../getting-started/quick-start.md) — making and running a new app.
- [Auth mail](./auth-mail.md) — the emails the kit sends, and sending real ones.
- [Not here yet](./not-here-yet.md) — what a reader may expect that is not built yet.
