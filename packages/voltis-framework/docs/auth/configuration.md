# Configuration

Auth's settings live in `config/auth.ts`. The `pages` block is required; every other setting has a default, and a new app's file writes each one out, so you can see what you can change. Each is checked as the app boots: a value outside what it can be stops the boot with `AuthConfigInvalidError`, naming the setting and what it must be.

---

## The file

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
        firstPasswordLinkExpiry: Duration.ofHours(24),
        resendAfter: Duration.ofMinutes(2),
        table: 'reset_tokens',
    },
    verification: {
        codeExpiry: Duration.ofMinutes(15),
        maxAttempts: 5,
        resendAfter: Duration.ofMinutes(2),
        table: 'email_verification_codes',
    },
    emailChange: {
        pendingExpiry: Duration.ofDays(2),
    },
    magicLinks: {
        linkExpiry: Duration.ofMinutes(5),
        resendAfter: Duration.ofMinutes(2),
        table: 'magic_login_links',
    },
    impersonation: {
        readOnly: true,
        maxDuration: Duration.ofMinutes(60),
    },
    mail: {
        queued: true,
        connection: null,
        queue: null,
    },
    streams: {
        recheckInterval: Duration.ofSeconds(30),
    },
    prune: {
        queueConnection: null,
    },
};
```

---

## `pages`

The addresses of your app's own auth pages: where the framework sends a browser, and the pages its emails link to. Each is a path inside the app, such as `'/sign-in'`, never a full URL: it starts with exactly one `/`, holds no backslash and no control character, and is at most 2,048 bytes. All six are required.

| Setting | The page |
|---|---|
| `signIn` | The sign-in page. A browser that asks for a page needing a signed-in user is sent here |
| `home` | Where a signed-in user is sent when they open a page for visitors only, such as sign-up |
| `verifyEmail` | Where the user types their code. A browser whose user is not verified is sent here by `RequireVerifiedEmailMiddleware`, and the verification email links to it |
| `resetPassword` | The page a reset link opens |
| `setPassword` | The page a first-password link opens |
| `magicLink` | The page a magic link opens |

They are used only for a request that asks for a page. A script that asks for JSON is never redirected: it gets a `401` or a `403`.

The starter kit reads each one from `usersPages`, the file its page routes and its Vue router read too, so a page's address is written once ([The starter kit — One address for each page](./starter-kit.md#one-address-for-each-page)). That file imports nothing, which is what lets the browser read it while nothing in `config/` ever reaches the browser. The kit has no magic link page, so `magicLink` is written as its own value until the app adds one.

---

## Links and codes

| Setting | Default | What it is |
|---|---|---|
| `passwords.linkExpiry` | 10 minutes | How long a password reset link works |
| `passwords.firstPasswordLinkExpiry` | 24 hours | How long a first-password link works |
| `passwords.resendAfter` | 2 minutes | How soon a user can be sent another reset or first-password link |
| `passwords.table` | `'reset_tokens'` | The table both kinds of link are kept in |
| `verification.codeExpiry` | 15 minutes | How long a verification code works |
| `verification.maxAttempts` | 5 | How many wrong tries a code is given |
| `verification.resendAfter` | 2 minutes | How soon a user can be sent another code, for verifying an address or changing it |
| `verification.table` | `'email_verification_codes'` | The table codes are kept in, waiting changes of address with them |
| `emailChange.pendingExpiry` | 2 days | How long a change of address waits for its code before it is dropped, counted from when its newest code was asked for. It cannot be shorter than `verification.codeExpiry` |
| `magicLinks.linkExpiry` | 5 minutes | How long a magic link works |
| `magicLinks.resendAfter` | 2 minutes | How soon a user can be sent another magic link |
| `magicLinks.table` | `'magic_login_links'` | The table magic links are kept in |

- **A length of time** is a `Duration` of fixed length, above zero, that the database can store: minutes, hours and days, never months or years.
- **`maxAttempts`** is a whole number of at least one.
- **A table's name** is a plain identifier, letters, digits and underscores, not starting with a digit, at most 39 bytes, so the indexes built from it keep whole names. The three names must differ, ignoring letter case.

Each limit is judged by the database's clock, so the clocks of your servers need not agree.

---

## `impersonation`

| Setting | Default | What it is |
|---|---|---|
| `readOnly` | `true` | Whether signing in as another user only lets through requests that change nothing, unless their route allows it |
| `maxDuration` | 60 minutes | How long it lasts before it ends by itself |

A call to `impersonate()` can set either for itself ([Signing in as another user](./signing-in-as-another-user.md)).

---

## `mail`

| Setting | Default | What it is |
|---|---|---|
| `queued` | `true` | `true` sends each auth email through the queue, by a job. `false` sends it inside the request that asked for it |
| `connection` | `null` | The queue connection the job goes on. `null` takes the default of `config/queue.ts` |
| `queue` | `null` | The queue the job goes on. `null` takes the default of `config/queue.ts`. `voltis`, the framework's own queue, is refused |

A connection named here that `config/queue.ts` does not declare stops the boot. In production, send auth mail by a queue worker ([Auth mail — How a mail is sent](./auth-mail.md#how-a-mail-is-sent)).

---

## `streams` and `prune`

| Setting | Default | What it is |
|---|---|---|
| `streams.recheckInterval` | 30 seconds | How often the sessions behind open streams are checked, so a signed-out user's stream on another server is closed. `null` turns the check off, which production warns about. At most a little under 25 days |
| `prune.queueConnection` | `null` | The queue connection the hourly removal of expired links and codes runs on. `null` takes the default one. It runs only on a connection whose driver is `database` |

---

## Environment variables

Auth adds none of its own. It relies on the app's:

- **`APP_URL`,** which every emailed link is built on. It must be the address a browser reaches the app at, and `https` in production.
- **`MAIL_FROM_ADDRESS`,** the sender of every auth email whose class gives no `from()`.
- **`APP_ENV`,** which decides the production warnings, and whether the starter kit's set-up route is registered.

And on `session.userIdType` in `config/session.ts`, which must match the users table's key ([The users table](./the-users-table.md#what-usercolumns-declares)).

Settings of other modules concern auth too: `hashing.normalisePasswords`, which decides how a password is normalised before it is hashed ([Hashing passwords](../hashing/passwords.md)), and `logging.processors.userId`, which puts the signed-in user's id on every log record ([Processors](../logging/processors.md)).

---

## Related

- [Setting up](./setting-up.md) — what else an app declares for auth.
- [Going to production](./going-to-production.md) — the settings to check before launch.
- [Auth mail](./auth-mail.md) — the ways a mail is sent.
- [Streams and signed-in users](./streams.md) — what the recheck does.
- [Configuration](../config/index.md) — how `config/*.ts` files are read.
