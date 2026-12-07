# Configuration

Every session setting lives in `config/session.ts`, which every app ships with each setting written out at its default. Sessions add no environment variable.

```typescript
// config/session.ts
import { Duration } from 'voltis/datetime';
import type { SessionConfigShape } from 'voltis/session';

export const sessionConfig: SessionConfigShape = {
    enabled: true,
    driver: 'database',
    connection: null,
    table: 'sessions',
    userIdType: 'bigint',
    idleTimeout: Duration.ofDays(7),
    absoluteTimeout: Duration.ofDays(30),
    activityRenewalInterval: Duration.ofMinutes(1),
    cookie: {
        name: 'user_session',
        path: '/',
        domain: null,
        secure: 'auto',
        sameSite: 'lax',
        expireOnClose: false,
    },
    lock: {
        lease: Duration.ofSeconds(30),
        wait: Duration.ofSeconds(10),
    },
    input: {
        neverFlashContaining: ['password', 'token'],
        neverFlash: [],
    },
    prune: {
        queueConnection: null,
    },
};
```

Every value is checked at boot, and one outside its domain fails the boot with a `SessionConfigInvalidError` naming the setting. A missing `driver` or `cookie.name`, which means a missing file, fails it with a `SessionConfigMissingError`.

---

## The store

| Setting | Default | What it is |
|---|---|---|
| `enabled` | `true` | Whether routes keep a session. See [Turning sessions off](#turning-sessions-off) |
| `driver` | `'database'` | Where sessions are stored. `'database'` is the only store today |
| `connection` | `null` | The database connection the table is on: a name from `config/database.ts`, or `null` for the default connection |
| `table` | `'sessions'` | The table's name: a plain identifier, short enough that its index names fit Postgres's 63-byte limit |
| `userIdType` | `'bigint'` | The type of the table's `user_id` column: `'bigint'` or `'uuid'`. Fixed once the table is installed ([User ids](./users-and-devices.md#user-ids)) |

---

## Lifetimes

| Setting | Default | What it is |
|---|---|---|
| `idleTimeout` | 7 days | A session unused for this long has expired |
| `absoluteTimeout` | 30 days | A session expires this long after it was created, however much it is used. Attaching a user starts the count again. Written in days, since a month has no fixed length |
| `activityRenewalInterval` | 1 minute | How often a session in use but unchanged has its last activity written ([The activity write](./storage-and-saving.md#the-activity-write)). Must be shorter than `idleTimeout` |

Each is a `Duration` of a fixed length: never months or years, never negative, and the timeouts longer than zero and short enough that the instant a session ends can be stored.

---

## The cookie

| Setting | Default | What it is |
|---|---|---|
| `cookie.name` | `'user_session'` | The cookie's name. Use a `__Host-` name in production ([Security](./security.md#the-cookie)) |
| `cookie.path` | `'/'` | The path the browser sends the cookie for. Must start with `/` |
| `cookie.domain` | `null` | `null` sends the cookie to the host that set it and no other. A domain sends it to that domain's every subdomain |
| `cookie.secure` | `'auto'` | `'auto'` marks the cookie `Secure` in production and on any request that arrived over HTTPS. `true` marks it always, `false` never |
| `cookie.sameSite` | `'lax'` | `'lax'` or `'strict'`. `'none'` is not offered: the CSRF check refuses another site's requests that would change something ([CSRF protection](./csrf.md#a-front-end-on-another-origin)) |
| `cookie.expireOnClose` | `false` | `true` makes the cookie end when the browser closes. `false` keeps it until the session's own deadline |

The cookie is checked against the cookie jar's own rules at boot, so a combination a browser would refuse fails the boot, not the first response:

- a name that is not a valid cookie name;
- a path or domain holding a character a `Set-Cookie` header cannot carry, such as `;` or a line break;
- a `__Host-` or `__Secure-` name that would be sent without `Secure`, such as with `secure: 'auto'` outside production;
- a `__Host-` name with a domain, or a path other than `/`.

**Change `cookie.name` whenever you change `cookie.path` or `cookie.domain`.** A browser keeps the cookie set under the old scope beside the new one until it expires, and a request that sends two cookies of the session's name gets no session ([Security](./security.md#the-cookie)).

---

## The lock

| Setting | Default | What it is |
|---|---|---|
| `lock.lease` | 30 seconds | How long a request holds a session's lock before another may take it. Longer than zero |
| `lock.wait` | 10 seconds | How long a request waits for a lock that is held before it is answered `503`. Zero tries once |

Both arm timers, so neither may be longer than a timer can arm, about 24 days. They apply only to routes with `SessionLockMiddleware` ([Concurrency and the lock](./concurrency-and-the-lock.md)).

---

## Flashed input

| Setting | Default | What it is |
|---|---|---|
| `input.neverFlashContaining` | `['password', 'token']` | `flashInput()` and `withInput()` never keep a field whose name contains one of these. With `password` listed, `Password`, `newPassword` and `password_confirmation` are all left out |
| `input.neverFlash` | `[]` | `flashInput()` and `withInput()` never keep a field whose whole name is one of these. With `pin` listed, `pin` and `PIN` are left out, and `shipping` is kept |

The two lists apply together: a field is left out when either one matches its name, at any depth, and case does not matter in either. Use `neverFlashContaining` for a word that marks a whole family of fields, and `neverFlash` for a name too short or too common to match by what it contains, such as `pin` or `code`, which `shipping` and `postcode` contain. Add what names any other field that must never be written to the session table, such as a card number or a one-time code. Take an entry off to have such fields flashed back to their form. A form's own `_token` field is never flashed, whatever the lists hold ([Flash data and redirects](./flash-data-and-redirects.md#errors-and-input-for-a-form)).

---

## Pruning

| Setting | Default | What it is |
|---|---|---|
| `prune.queueConnection` | `null` | The queue connection the hourly prune runs on: a name from `config/queue.ts`, or `null` for the default one |

The prune is scheduled only on a connection with the `database` driver, where a worker can run it. A name `config/queue.ts` does not declare fails the boot ([Commands and pruning](./commands-and-pruning.md#the-scheduled-prune)).

---

## Turning sessions off

An app with no database, or one that keeps no state between requests, sets `enabled: false`. Then:

- `SessionMiddleware` and `SessionLockMiddleware` pass every request through untouched, so routes in the web group work as before;
- `VerifyCsrfTokenMiddleware` judges only where a request came from, since there is no session to hold a token, and the server does not warn about routes without it ([CSRF protection](./csrf.md#what-else-it-changes));
- everyone is a guest: `context.user` is `null`, and signing in throws the session's own error ([Setting up authentication](../auth/setting-up.md));
- `context.session` throws `SessionNotStartedError` with the reason `sessions-disabled`;
- the prune is not scheduled;
- `SessionManager` and the `session:*` commands still work, on a table that exists.

---

## What the boot checks

Beyond each value's own domain, the boot fails with a `SessionConfigInvalidError` when sessions are on and:

| The problem | Named setting |
|---|---|
| `config/database.ts` names no default connection, and `session.connection` names none | `session.enabled` |
| The connection named is not in `config/database.ts` | `session.connection`, or `database.default` |
| The app has no cookie jar to encrypt the cookie: the HTTP module is not among its framework modules | `session.enabled` |
| Cookie encryption is off | `http.cookies.encrypt` |
| The session cookie's name is listed in `http.cookies.except` | `http.cookies.except` |
| The prune's queue connection is not in `config/queue.ts` | `session.prune.queueConnection` |

The session's table is not checked at boot, since the boot reaches no database: a missing table fails the first request that needs it, with a `SessionTableMissingError` naming the install command.

---

## Related

- [Security](./security.md) — what each cookie attribute and lifetime defends against.
- [Commands and pruning](./commands-and-pruning.md) — installing the table, and the scheduled prune.
- [Errors](./errors.md#sessionconfiginvaliderror) — `SessionConfigInvalidError` and `SessionConfigMissingError`.
- [Cookies](../core-concepts/http/cookies.md) — the cookie jar's encryption settings the boot checks.
- [Deployment](../deployment/config-and-env-in-production.md) — the session settings to review before going live.
