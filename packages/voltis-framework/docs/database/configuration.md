# Configuration

The Database module reads one file — **`config/database.ts`** — exporting the connection map: which databases the app talks to, how each is reached, how its pools are tuned, and how the boot health check behaves. The underlying `DB_*` environment variables are declared in `env.schema.ts`, so every value is typed and validated before the config file is even evaluated.

Configuration is validated **loudly at boot**: a missing file fails with `DatabaseConfigMissingError`, a structurally wrong one with `DatabaseConfigInvalidError` naming the offending key — never later as an opaque failure at first query time. Whether the database is *reachable* is a separate, configurable concern (`bootCheck`); shape is code and always loud.

---

## The config file

A fresh `create-voltis` app ships this `config/database.ts` — the annotated form below is the file itself:

```typescript
// config/database.ts
import { env } from 'voltis/config';
import { DatabaseSsl } from 'voltis/database';
import type { DatabaseConfigShape } from 'voltis/database';

export const databaseConfig: DatabaseConfigShape = {
    /**
     * The connection used by db() / DB when no name is given.
     * Set to null to declare "this app uses no database" — boot then shows
     * "Database  not configured" and any db() use throws
     * DatabaseNotConfiguredError.
     */
    default: 'primary',

    /**
     * Boot-time liveness check against every configured connection.
     *   'off'     — no check
     *   'warn'    — check, report in the boot output, continue on failure   (default)
     *   'require' — check, fail the boot on failure (recommended in production)
     */
    bootCheck: 'warn',
    bootCheckTimeoutMs: 3_000,

    /**
     * Shutdown drain: how long in-flight queries get to finish before
     * their connections are force-closed — ONE shared window, all pools
     * draining concurrently. Clamped at shutdown to the budget remaining
     * of app.shutdown.timeoutMs; setting it at or above that ceiling
     * fails the boot.
     */
    shutdownDrainGraceMs: 5_000,

    /**
     * Slow-statement observability on the Database channel. Queries over
     * slowQueryMs warn with the statement text and parameter COUNT (values
     * are never logged, and a slow unsafeRaw withholds its text entirely);
     * transactions over slowTransactionMs warn with the span, statement
     * count and retry count — never any statement text. null → that
     * signal off.
     */
    logging: {
        slowQueryMs: null,              // e.g. 500
        slowTransactionMs: null,        // e.g. 2_000
    },

    /**
     * Transaction defaults behind db().transaction(...) — every per-call
     * option overrides its setting here.
     */
    transactions: {
        // Automatic re-runs on deadlock / serialisation failure, outermost
        // transactions only. Enable once side effects live in afterCommit
        // hooks — that is what makes re-running safe.
        defaultRetries: 0,              // e.g. 3

        // The server terminates a session idle inside a transaction this
        // long (the pool heals from it) — the deep safety net for leaked
        // beginTransaction() handles. It never reclaims an abandoned
        // stream() — a suspended cursor looks active to the server, not
        // idle; streaming.idleTimeoutMs is that net. null → off.
        idleInTransactionTimeoutMs: null,   // e.g. 60_000

        // 'log' — a failing afterCommit hook is logged at error level and
        // the remaining hooks still run (the commit already stood). The
        // hooks include a commit's domain event releases and the events
        // declared on a commit or a transaction.
        // 'throw' — stop at the first failure, surface AfterCommitHookError.
        afterCommitHookFailure: 'log',
    },

    /**
     * Statement annotations — a sqlcommenter-style trailing comment on
     * every statement (route or command, request id), so pg_stat_activity
     * and the server log trace a query to its origin.
     */
    annotations: {
        enabled: false,                 // e.g. true
    },

    /**
     * Streaming — the idle watchdog for stream() consumers. A stream holds
     * its connection between pulls; when this window passes with no pull,
     * the cursor is closed, the connection released, and the next pull
     * rejects with StreamIdleTimeoutError. An abandoned stream looks active
     * to the server — idle-session timeouts never reclaim it — so this
     * window is the safeguard. null → off: cutting off a slow consumer is
     * an operator's decision. stream({ idleTimeoutMs }) overrides per call.
     */
    streaming: {
        idleTimeoutMs: null,            // e.g. 30_000
    },

    /**
     * The unit of work — what repositories load and stage, and commit()
     * writes. When an HTTP request, console command or job completes, it
     * warns about staged writes that were never committed and afterCommit()
     * callbacks no commit took and, outside production, about tracked
     * objects that changed but were never staged.
     */
    orm: {
        // Warn when one request or command tracks more objects than this —
        // counted per request scope, not process-wide, production included.
        // chunk() and clear() keep long loops lean. null → off.
        trackedObjectWarningThreshold: 10_000,

        // Also run the changed-but-never-staged check in production. It
        // compares every tracked object when a request ends, so turn it on
        // to hunt a suspected forgotten stage(), then off again.
        warnUnstagedChangesInProduction: false,
    },

    connections: {
        primary: {
            driver: 'postgres',

            // Either a single URL (cloud-style; wins over the discrete
            // fields below when set) …
            url: env<string | null>('DB_URL', null),

            // … or discrete fields (dev-style).
            host: env<string>('DB_HOST', 'localhost'),
            port: env<number>('DB_PORT', 5432),
            database: env<string>('DB_DATABASE', 'voltis_dev'),
            username: env<string>('DB_USERNAME', 'voltis'),
            password: env<string | null>('DB_PASSWORD', null),

            /**
             * TLS — wired from the DB_SSL_* env vars. Unset vars say
             * NOTHING (a DB_URL's ?sslmode, if any, then decides),
             * DB_SSL_MODE=disable is the explicit plaintext choice,
             * and any combination that would otherwise silently do
             * nothing fails the boot loudly. A hand-written block works
             * here too, in libpq sslmode vocabulary:
             *   { mode: 'require' }                — encrypt, no cert verification
             *   { mode: 'verify-ca',   ca: ... }   — verify the server cert against a CA
             *   { mode: 'verify-full', ca: ... }   — verify the cert AND the hostname
             * Certificate material is an explicit path or inline PEM — never sniffed:
             *   ca: { path: '/etc/ssl/rds-ca.pem' }   or   ca: { pem: '-----BEGIN CERTIFICATE-----…' }
             * Client certificates (mutual TLS): cert: {...} and key: {...} in the same two forms.
             */
            ssl: DatabaseSsl.fromEnv(),

            /**
             * Pool tuning for this connection. Unit convention: operation
             * TIMEOUTS are milliseconds (…Ms); connection AGES are seconds
             * (…Seconds). A read/write split below gives each side its own
             * pool of the same shape, overridable inside read/write.
             */
            pool: {
                min: 0,                            // connections kept open when idle
                max: 10,                           // hard ceiling for this pool (per side)
                acquireTimeoutMs: 10_000,          // waiting callers fail loud after this
                idleTimeoutSeconds: 60,            // idle beyond this → retired (respects min)
                maxLifetimeSeconds: 1_800,         // retired at the next safe boundary after 30 min
                validatePingAfterIdleSeconds: 60,  // ping-on-acquire when idle longer than this
                resetSessionOnRelease: 'auto',     // wipe dirtied session state (temp tables, session SETs) at release
            },

            /**
             * Optional read/write split. Each side inherits every base field
             * and may override any of them (including pool). Omit both for a
             * single pool. hosts: several read replicas — one is picked at
             * random per new physical connection.
             */
            // read: { hosts: ['replica-1.internal', 'replica-2.internal'] },
            // write: { host: 'primary.internal' },

            /**
             * Sticky read-your-writes: once an HTTP request (or console
             * command invocation) performs a write on this connection, its
             * later read-routed queries stay on the write side — replication
             * lag cannot lose your own writes. A job's attempt reads from the
             * write side from its start. Ambient via the request scope; a
             * no-op without an active frame or without a read side.
             */
            sticky: true,

            /**
             * Postgres session settings — applied to every physical
             * connection this entry opens.
             *   applicationName     what this app shows up as in pg_stat_activity
             *                       and pg_stat_statements, so ops can see WHO
             *                       holds each connection. null → app.name.
             *   searchPath          Postgres schema resolution order (PATH, but
             *                       for schemas): where a table named without a
             *                       schema is looked for, the first schema first.
             *                       The framework's install commands create their
             *                       tables in the first. null → the server's default.
             *   statementTimeoutMs  server-side limit on how long one statement
             *                       may run on this connection's sessions.
             */
            applicationName: null,
            searchPath: ['public'],              // e.g. ['app', 'public']
            statementTimeoutMs: null,            // null → no server-side statement timeout
        },

        // Additional named connections as needed. A custom prefix gives
        // each one its own TLS variable family — declare the prefixed
        // vars in env.schema.ts, mirroring the DB_SSL_* entries:
        // analytics: { driver: 'postgres', ssl: DatabaseSsl.fromEnv('ANALYTICS_DB_SSL'), ... },
    },
};
```

Every key group above has an owning page for the behaviour behind it:

| Key(s) | Owned by |
|---|---|
| `default`, `connections.*` names, `applicationName` / `searchPath` / `statementTimeoutMs` | [Connections](./connections.md) |
| `bootCheck`, `bootCheckTimeoutMs`, `logging.slowQueryMs`, `logging.slowTransactionMs` | [Monitoring](./monitoring.md) |
| `annotations.enabled` | [Monitoring — statement annotations](./monitoring.md#statement-annotations) |
| `transactions.defaultRetries` / `idleInTransactionTimeoutMs` / `afterCommitHookFailure` | [Transactions](./transactions.md) — `defaultRetries` also governs the transaction a multi-statement `commit()` runs in, and `afterCommitHookFailure` the unit of work's after-commit callbacks, `transactional()`'s `afterCommit` option ([The unit of work](./orm/unit-of-work.md)), and the delivery of events after a commit ([Events after a commit](../events/events-after-a-commit.md)) |
| `streaming.idleTimeoutMs` | [Streaming](./query-builder/streaming.md) |
| `orm.trackedObjectWarningThreshold` | [Working at scale](./orm/working-at-scale.md); the warning itself on [Monitoring — unit-of-work signals](./monitoring.md#unit-of-work-signals) |
| `orm.warnUnstagedChangesInProduction` | [The unit of work](./orm/unit-of-work.md), which owns the request-end report; its lines on [Monitoring — unit-of-work signals](./monitoring.md#unit-of-work-signals) |
| `shutdownDrainGraceMs` | [Pooling — the shutdown drain](./pooling.md#the-shutdown-drain) |
| `pool.resetSessionOnRelease` | [Pooling — session hygiene at release](./pooling.md#session-hygiene-at-release) |
| `pool` and its settings | [Pooling](./pooling.md) |
| `read` / `write` sides, `read.hosts`, `sticky` | [Read/write splitting](./read-write-splitting.md) |
| `ssl` | [TLS](./tls.md) |

The `orm` block is optional as a whole and key by key ([boot validation](#what-gets-validated-at-boot) lists each default), and its type is `DatabaseOrmConfig`, exported from `voltis/database` beside `DatabaseConfigShape` and the other blocks' types.

The `driver` key is `'postgres'` — the supported driver in this release; the union widens as further dialects land, which is why the key exists at all. The server it connects to must be **PostgreSQL 18 or later**: the boot health check reports an older server as `unsupported` and aborts the boot under `'warn'` and `'require'` alike — see [Monitoring](./monitoring.md#the-boot-health-check).

---

## Environment variables

A fresh app declares these in `env.schema.ts` — all optional, because the config file's dev defaults cover a local Postgres on their own:

```typescript
// Illustrative — the database entries of env.schema.ts
DB_URL:           { type: 'string', optional: true },
DB_HOST:          { type: 'string', optional: true },
DB_PORT:          { type: 'number', optional: true },
DB_DATABASE:      { type: 'string', optional: true },
DB_USERNAME:      { type: 'string', optional: true },
DB_PASSWORD:      { type: 'string', optional: true },
DB_SSL_MODE: {
    type: 'enum',
    values: ['disable', 'require', 'verify-ca', 'verify-full'] as const,
    optional: true,
},
DB_SSL_CA:        { type: 'string', optional: true, allowEmpty: false },
DB_SSL_CA_PATH:   { type: 'string', optional: true, allowEmpty: false },
DB_SSL_CERT:      { type: 'string', optional: true, allowEmpty: false },
DB_SSL_CERT_PATH: { type: 'string', optional: true, allowEmpty: false },
DB_SSL_KEY:       { type: 'string', optional: true, allowEmpty: false },
DB_SSL_KEY_PATH:  { type: 'string', optional: true, allowEmpty: false },
```

| Variable | Read by the shipped config as | Purpose |
|---|---|---|
| `DB_URL` | `url` (default `null`) | Cloud-style single connection URL. **Wins over the discrete fields when set** — see below. |
| `DB_HOST` | `host` (default `localhost`) | Hostname, or a unix-socket directory path. |
| `DB_PORT` | `port` (default `5432`) | Server port. |
| `DB_DATABASE` | `database` (default `voltis_dev`) | Database name. |
| `DB_USERNAME` | `username` (default `voltis`) | Role to authenticate as. |
| `DB_PASSWORD` | `password` (default `null`) | `null` means "no password" — trust and socket setups. |
| `DB_SSL_MODE` | `ssl.mode` via `DatabaseSsl.fromEnv()` | TLS mode — `disable`, `require`, `verify-ca` or `verify-full`; enum-checked by the schema, so a typo fails env validation. Unset (with no material) leaves the `ssl` key **absent** — a `DB_URL`'s `?sslmode`, if any, then decides; `disable` → `ssl: false`, the explicit plaintext statement. |
| `DB_SSL_CA` / `DB_SSL_CA_PATH` | `ssl.ca` as `{ pem }` / `{ path }` | The CA for the verifying modes — inline PEM or a file path, one form only. |
| `DB_SSL_CERT` / `DB_SSL_CERT_PATH`, `DB_SSL_KEY` / `DB_SSL_KEY_PATH` | `ssl.cert` / `ssl.key` in the same two forms | Client certificate and key for mutual TLS — the pair travels together. |

> **A `DB_SSL_*` combination that would silently do nothing fails the boot.** The shipped config's whole TLS wiring is one line — `ssl: DatabaseSsl.fromEnv()`, a framework helper importable from `voltis/database` and valid only inside config files. It refuses the two states the config tree cannot express, throwing `DatabaseEnvInvalidError` naming the offending variables: certificate material set while `DB_SSL_MODE` is unset or `disable` (the material would be ignored), and both the inline-PEM and `*_PATH` form of one material set (never guessed between). On top of that, the schema rejects an explicitly empty material value (`allowEmpty: false`) and an out-of-vocabulary mode, and [boot validation](#what-gets-validated-at-boot) enforces the structural rules — material shape, `cert` + `key` as a pair. A TLS value you set either takes effect or the boot tells you why not — and a value you did **not** set stays unsaid: an entirely unset family leaves the `ssl` key absent, so it can never outrank a `DB_URL`'s `?sslmode` the way an explicit `disable` deliberately does.
>
> The decision rule: **TLS from the conventional `DB_SSL_*` vars → the helper; TLS from anywhere else → write the block by hand.** Both are first-class — the helper just produces a value for the same `ssl` field, and the boot validator treats the two identically. Additional named connections get their own variable family via a prefix — `ssl: DatabaseSsl.fromEnv('ANALYTICS_DB_SSL')` reads `ANALYTICS_DB_SSL_MODE`, `ANALYTICS_DB_SSL_CA`, and so on. Declare the prefixed variables in `env.schema.ts` (mirroring the `DB_SSL_*` entries) — `env()` only sees declared variables, so an undeclared family reads as entirely unset. A prefix that cannot name environment variables (lowercase, empty, illegal characters) fails the boot at the call site. See [TLS](./tls.md) for what each mode verifies and the full certificate-material forms.

---

## The required keys

Three keys must be present, and boot fails with `DatabaseConfigMissingError` naming the first one missing:

1. `database.default`
2. `database.connections`
3. `database.bootCheck`

A missing `config/database.ts` therefore fails on `database.default` — the error message points at the template file to copy. This is the framework-wide contract: **every `config/*.ts` file is part of the app contract, and a missing required file fails the boot loudly, never silently defaults.**

Note that `bootCheck` has **no framework default** — it is a required key, so every app states its boot-check policy explicitly. The template ships `'warn'` as its choice; that is the file's default, not a code fallback.

---

## Declaring "no database"

An app with no database says so explicitly — absence never encodes meaning:

```typescript
// config/database.ts — the explicit no-database state
import type { DatabaseConfigShape } from 'voltis/database';

export const databaseConfig: DatabaseConfigShape = {
    default: null,
    bootCheck: 'off',
    connections: {},
};
```

With `default: null`:

- Boot succeeds, and the serve startup box shows `Database  not configured`.
- Any use of `db()`, `DB.*`, an injected `DatabaseConnection`, a repository read or upsert over a table with no `connection` option, a `commit()` that writes what was staged for such a table, or `transactional()` with no `connection` option throws `DatabaseNotConfiguredError` — at the point of use, not at boot. Staging an object for such a table outside a transaction resolves no connection, so the error comes at the `commit()`, not the `stage()` — except through an aggregate repository with parts, whose first use checks that its parts' tables share the root's connection, which resolves the default, so its first `stage()` throws.
- Named entries may still exist under a `null` default: `db('analytics')` works while the bare `db()` throws. See [Connections](./connections.md).

---

## Connection targets — URL or discrete fields

Each connection (or side) is targeted one of two ways:

- **A single `url`** — cloud-provider style, `postgres://user:pass@host:5432/db`. The scheme must be `postgres:` or `postgresql:`; username, password, and database name may be percent-encoded (cloud passwords rely on it). `sslmode` is the **only** supported query parameter — any other query parameter fails the boot loudly rather than being silently dropped.
- **Discrete fields** — `host` / `port` / `database` / `username` / `password`. `host` accepts a hostname, an IP address, or a unix-socket directory path (e.g. `/var/run/postgresql`).

When both are set **at the entry level**, **`url` wins whole**: every identity field — host, port, database, username, password — comes from the URL, and the discrete fields are ignored entirely. There is no per-field mixing, so a stale dev default can never bleed into a cloud URL setup. `url: null` (the natural result of `env('DB_URL', null)`) reads as unset and falls through to the discrete fields — which is exactly why entry-level mixing is legal: it is the shipped dev/prod switch, both sources describing the *same* target.

A **side-declared** identity field has no such dual role — a side exists only to differ — so an identity override (`host`, `port`, `database`, `username`, `password`, or `read.hosts`) declared on a `read` / `write` side whose merged view still resolves from a url is **rejected at boot** rather than silently discarded. Clear the url for that side (`read: { url: null, ... }`) to make its discrete overrides count. See [Read/write splitting](./read-write-splitting.md#per-side-credentials-and-tls).

The session settings — `applicationName`, `searchPath`, `statementTimeoutMs` — are **not** identity fields and always come from the config, URL or not. An explicit `ssl` block likewise wins over a URL's `sslmode` parameter. See [Connections](./connections.md) for how a target becomes a live session, and [TLS](./tls.md) for the `ssl` precedence rules.

---

## What gets validated at boot

`DatabaseFrameworkModule.register()` runs these checks in order; the first failure aborts the boot:

1. **Required keys present** — `database.default`, `database.connections`, `database.bootCheck`, each missing one throwing `DatabaseConfigMissingError(key)`.
2. **`database.default` is honest** — `null`, or a non-empty string naming a configured entry. Naming an unknown entry fails, with the configured names listed in the error.
3. **`database.bootCheck` is a legal mode** (`"off"` | `"warn"` | `"require"`), and `bootCheckTimeoutMs` / `logging.slowQueryMs` / `logging.slowTransactionMs`, when set to a number, are positive integers (the two logging thresholds also accept `null` — that signal off). `shutdownDrainGraceMs`, when set, is a non-negative integer (`0` = force-close immediately at shutdown) — and the module's `boot()` hook additionally rejects an explicit value at or above `app.shutdown.timeoutMs`, a grace the shutdown ceiling could never honour. Writing out the framework default (`5_000`) is exempt from that rejection — the shipped config files state every default for readability, and a value you did not choose never fails the boot; the drain-time clamp owns that combination.
4. **The `transactions` settings are in their honest domains** — `defaultRetries`, when set, a non-negative integer (`0` = retry off); `idleInTransactionTimeoutMs`, when set, a positive integer at most `2_147_483_647` (the engine's timeout settings are 32-bit) or `null` (off — a config `0` would be a second spelling of `null`, so only the per-call transaction option carries Postgres's `0` = "disabled" meaning); `afterCommitHookFailure`, when set, `"log"` or `"throw"`.
5. **The observability and behaviour blocks are legal where present** — each of `annotations`, `streaming` and `orm` is optional as a whole, and optional within itself, so a config file that omits one gets the block's stated defaults rather than a failure. Present, each is a plain object: `annotations.enabled` a boolean (omitted ≡ `false`); `streaming.idleTimeoutMs` a positive integer at most `2_147_483_647` — the window is a JavaScript timer, and a larger delay fires immediately — or `null` (omitted ≡ `null`, the watchdog off); `orm.trackedObjectWarningThreshold` a positive safe integer or `null` (omitted ≡ `10_000`; a config `0` would be a second spelling of `null`, so it is refused); `orm.warnUnstagedChangesInProduction` a boolean (omitted ≡ `false`).
6. **Every connection entry is structurally sound** — `driver` is exactly `'postgres'`; `sticky`, when set, is a boolean; a declared `read` / `write` side is a non-empty object (an empty side declares nothing); `read.hosts`, when set, is a non-empty list of non-empty strings and does not combine with a read-side `host` or with a `url` anywhere on the **merged** read side — a base-level `url` counts, since it would win target resolution and leave the replicas never contacted (clear it for reads with `read: { url: null, hosts: [...] }`); the same rule guards every **side-declared identity field** (`host` / `port` / `database` / `username` / `password`) on either side — an override a winning url would silently discard fails loud under its own key path instead; every `ssl` block (entry-level and per side) has a legal `mode`, certificate material shaped as exactly one of `{ path }` or `{ pem }` (non-empty), and a client certificate paired with its key — `cert` and `key` both set, or neither.
7. **The merged pool settings are validated per side, post-merge** — so a side override cannot smuggle in a value the entry-level check never saw. The `pool` block itself — entry-level and per side — must be a plain object (a `null`, number, or array block fails on the block's own key path); `min` and the idle/ping ages must be non-negative integers; `max`, `acquireTimeoutMs`, and `maxLifetimeSeconds` positive integers; `min` may not exceed `max`; `resetSessionOnRelease` must be `"auto"`, `"always"` or `"off"` (the `SessionResetMode` union exported from `voltis/database`). The offending key is reported on its resolved path, e.g. `database.connections.primary.pool (read side).max`.
8. **A socket-free dry run of target resolution, per configured side.** The driver resolves each side's target as a pure computation — no socket — so a malformed URL, an out-of-range port, a bad `statementTimeoutMs`, an unusable `searchPath` entry, or a NUL character in the `database` / `username` / `applicationName` (the values that land verbatim in Postgres's NUL-terminated startup packet, where an embedded NUL would inject startup parameters) fails the boot with a `ConnectionFailedError` naming the connection and the problem, rather than surfacing at the first physical connection.

The shape checks throw `DatabaseConfigInvalidError` with the offending `configKeyPath`; the target dry run surfaces a `ConnectionFailedError` naming the connection entry and side plus the problem in Voltis's own description (`the connection URL is malformed`, and so on), never echoing the URL or password itself. Reachability is deliberately **not** checked here — that is the boot health check's job, and its strictness is your `bootCheck` policy. See [Monitoring](./monitoring.md).

---

## A complete `.env` example

```bash
# Database — the config file's dev defaults cover a local Postgres
# with no env vars at all. Production typically sets DB_URL …
DB_URL=postgres://app_user:s3cret@db.internal:5432/app_production

# … or the discrete fields:
#DB_HOST=db.internal
#DB_PORT=5432
#DB_DATABASE=app_production
#DB_USERNAME=app_user
#DB_PASSWORD=s3cret

# TLS for the verifying modes — read by DatabaseSsl.fromEnv() in the
# shipped config; a combination that would silently do nothing fails the boot:
#DB_SSL_MODE=verify-full
#DB_SSL_CA_PATH=/etc/ssl/rds-ca.pem
```

For the production posture — TLS verification, `bootCheck: 'require'`, secret handling, `pagination.cursor` in `config/pagination.ts` (the default `'encrypted'` protects cursors under the app's `APP_KEY`, so rotating the key without listing the previous one invalidates every cursor in flight) and `streaming.idleTimeoutMs` (off by default; the only net for a stream no request will settle) — see [Config in production](../deployment/config-and-env-in-production.md) and [TLS](./tls.md).

---

## Related

- [Connections](./connections.md) — what a configured entry becomes at runtime: lazy construction, sessions, and session settings.
- [Read/write splitting](./read-write-splitting.md) — the `read` / `write` sides, replica hosts, and sticky read-your-writes.
- [Pooling](./pooling.md) — what each pool setting does, and how per-side overrides layer over the entry and the defaults.
- [TLS](./tls.md) — the `ssl` modes, certificate material, and URL `sslmode` precedence.
- [Transactions](./transactions.md) — what the `transactions` settings govern: the retry default, the idle-in-transaction deep net, and the hook-failure policy.
- [Query builder](./query-builder/index.md) — the pages behind `streaming.idleTimeoutMs` (what a stream holds) and behind `pagination.cursor` from `config/pagination.ts` (how a cursor is protected).
- [Monitoring](./monitoring.md) — the `bootCheck` modes in operation, slow-query and slow-transaction logging, and the transaction signals.
- [Errors](./errors.md) — `DatabaseConfigMissingError`, `DatabaseConfigInvalidError`, and the rest of the family.
- [The unit of work](./orm/unit-of-work.md) — what the `orm` settings watch: the request-end report, and the tracked objects the threshold counts.
