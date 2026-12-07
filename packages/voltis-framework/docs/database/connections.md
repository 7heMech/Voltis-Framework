# Connections

"Connection" means four related things between your config file and the server, and this page is the map: a **named entry** in `config/database.ts` becomes one or two **sides** (read/write), each side owns a **pool**, and the pool opens **physical connections** — each of which is a live Postgres **session** with your settings applied. Everything else in the module hangs off this zoom.

```
config entry ('primary')
└─ side (write — plus read, when declared)
   └─ pool (bounded, self-healing)
      └─ physical connections
         └─ one Postgres session each — encoding, application_name,
            search_path, statement_timeout applied at establishment
```

What you hold in code — the thing `db()` returns, `DB.*` delegates to, and DI injects — is the *logical* connection for an entry: the query surface over that entry's sides and pools. You never hold a physical connection; the pool hands one out per query and takes it back in a `finally` — the deliberate exceptions being a transaction's span and a query builder [`stream()`](./query-builder/streaming.md), which keeps its connection from the first pull until the stream is exhausted or closed. See [Pooling](./pooling.md).

---

## The default connection and named connections

`db()`, every `DB.*` verb, and an injected `DatabaseConnection` all mean **the `database.default` entry**. Named entries get the identical surface by name:

```typescript
import { DB, db } from 'voltis/database';

await db().select('select 1');                    // the default entry
await db('analytics').select('select 1');         // the 'analytics' entry
await DB.connection('analytics').insert('…');     // same object as db('analytics')
```

For DI, `DatabaseConnection` injects the default connection; a class that needs named ones injects the manager:

```typescript
// Illustrative — reaching a named connection through DI.
import { DatabaseManager } from 'voltis/database';

export class EventArchiver
{
    public constructor(private readonly databases: DatabaseManager)
    {
    }

    public async archive(day: string): Promise<number>
    {
        return this.databases.connection('analytics').delete(
            'delete from events where day < :day',
            { day }
        );
    }
}
```

Logical connections are **cached by name** — every `db('analytics')` call returns the same instance, so all callers share the entry's pools.

The manager also answers which names are in play: `defaultConnectionName()` returns the name the bare surface resolves to, and throws `DatabaseNotConfiguredError` under `default: null`; `configuredConnectionNames()` returns every name declared under `database.connections`, in config order:

```typescript
import { DB } from 'voltis/database';

DB.current().defaultConnectionName();       // → 'primary'
DB.current().configuredConnectionNames();   // → ['primary', 'analytics']
```

A table declared with the `connection` option belongs to that named entry: the ORM's repositories read and write the table there, and a `commit()` writes its staged objects there, while a table without the option uses the default connection. The query builder does not route by the option — `db('analytics').from(events)` is how a builder addresses a named entry. See [Declaring tables](./schema/declaring-tables.md).

Two errors own the failure modes here:

- **`UnknownConnectionError`** — you named an entry that isn't configured. The message lists the names that are, so a typo reads as a typo.
- **`DatabaseNotConfiguredError`** — the app declared `default: null` and something used the bare default surface (`db()`, `DB.*`, resolving `DatabaseConnection` from the container, `transactional()` with no `connection` option, or the ORM over a table with no `connection` option, since that table lives on the default connection: a repository read or upsert, or a `commit()` that writes what was staged for it — staging it outside a transaction resolves no connection, so the error comes at the commit). Named entries still work under a `null` default — `default: null` says "no *default* database", not "no databases":

```typescript
// Illustrative — with config/database.ts at default: null and a real 'analytics' entry
import { db } from 'voltis/database';

await db('analytics').select('select 1');   // fine
await db().select('select 1');              // throws DatabaseNotConfiguredError
```

---

## Lazy construction — configured is free, used is real

Nothing about a connection exists until something asks for it:

- **At boot**, the config is validated (shape plus a socket-free dry run of target resolution — see [Configuration](./configuration.md#what-gets-validated-at-boot)), but no logical connection is built and no socket is opened. The boot health check's probe connections are its own, opened and closed by the check — see [Monitoring](./monitoring.md).
- **First use of a name** builds its logical connection — pools, router, compilers — still without a socket.
- **The first query on a side** opens that side's first physical connection.

A configured-but-unused entry therefore costs nothing, and a process that never touches the database opens no database sockets — however many entries the config declares.

---

## Session establishment

Every physical connection is established the same way, in the same order:

1. **TLS**, when the target's `ssl` says so — see [TLS](./tls.md).
2. **Authentication** — password auth including SCRAM-SHA-256.
3. **Startup parameters**, sent with the connection itself: `client_encoding=UTF8` and `datestyle=ISO` — both pinned explicitly on every session, never left to a server or locale default (encoding per [Unicode and encoding](./values-and-types.md#unicode-and-encoding); datestyle because the pinned temporal parsers read ISO text forms) — plus `application_name`, and `statement_timeout` when configured.
4. **`search_path`**, when configured — applied immediately after connect as a single `SET`, each schema name escaped, never spliced raw.

If any step fails, the half-established session is **closed and the failure thrown** — the pool never receives a connection that only partly matches your config.

---

## Session settings

Three per-entry settings shape every session an entry opens. On a split entry they are per side — a side override applies to that side's sessions only.

### `applicationName`

What this app shows up as in `pg_stat_activity` and `pg_stat_statements`, so operations can see *who* holds each connection. Resolution: the configured `applicationName`, else your `app.name` from `config/app.ts`, else the framework fallback (`Voltis Application`).

Giving the read and write sides distinct names is a cheap, powerful ops habit — the server then tells you exactly which pool owns any session you are looking at:

```typescript
// Illustrative — config/database.ts fragment
read:  { hosts: ['replica-1.internal'], applicationName: 'shop-api (read)' },
write: { applicationName: 'shop-api (write)' },
```

### `searchPath`

The schemas Postgres looks in, in order, for a table a statement names without a schema, as an array of names: `['public']` in the shipped config, or `['app', 'public']`.

A Postgres database keeps its tables in **schemas**, named groups of tables inside the one database. Every new database has a schema called `public`, and most applications keep every table there. A table's full name includes its schema (`public.users`), so two schemas can each hold a table called `users`. Coming from MySQL, where a schema and a database are the same thing: a Postgres database holds schemas, and the search path does the job of MySQL's `USE`, as a list.

- **Finding a table.** `select * from users` names no schema, so Postgres looks for `users` in the first schema on the list, then the next, and uses the first it finds.
- **Creating a table.** A `create table` that names no schema creates the table in the first schema on the list.
- **A name with no schema behind it is passed over.** When no schema of that name exists, or the connection's role may not use it, Postgres skips the name without an error and goes on to the next one, for both of the above.

`null` sends no search path, so the session keeps the one its role or the server sets. Unless someone has changed it, that is `"$user", public`: `$user` stands for a schema named after the role the connection signs in as, which most databases do not have, so Postgres passes over it and uses `public`. Each name is escaped into the `SET`, so it is matched exactly, capitals included.

A table your app declares can name its schema instead, with the `schema` option of `table()`: every statement the query builder and the repositories write for it then names the schema, whatever the search path says ([Declaring tables](./schema/declaring-tables.md)).

The framework's own install commands, `auth:install-tables`, `mail:install-table`, `queue:install-tables` and `session:install-table`, create their tables in the first schema on the list, since every statement auth, the mail history, the queue and the session run names their tables without a schema and finds them through the same list. A first schema Postgres would pass over is refused with [`SearchPathSchemaMissingError`](./errors.md#searchpathschemamissingerror), rather than the tables going to the next schema on the list, with `$user` passed over as Postgres passes over it.

### `statementTimeoutMs`

A **server-side** limit on how long one statement may run on this entry's sessions, in milliseconds — the guard against runaway queries. When a query exceeds it, the *server* cancels the statement: the query rejects with [`StatementTimeoutError`](./errors.md#statementtimeouterror) (a `QueryExecutionError` subclass carrying SQLSTATE `57014`, "canceling statement due to statement timeout"), and — because cancellation is a query-level event — **the connection survives** and returns to the pool healthy. `null` means no server-side timeout.

This is a different instrument from the pool's `acquireTimeoutMs` (how long a caller waits for a connection) — one bounds waiting for capacity, the other bounds the query itself — and from `streaming.idleTimeoutMs`, which bounds how long a query builder `stream()` may sit between pulls. The three cover different phases: a suspended stream cursor looks *active* to the server, so `statement_timeout` is the only server-side guard that can end one no request will settle, and it only fires on a pull that is actually running. See [Streaming](./query-builder/streaming.md#what-a-stream-holds--read-this-before-you-ship-one).

---

## Redaction — targets never leak credentials

Wherever a connection target appears in an error message or a log line — a refused connection, a lost session, a boot-check failure — it appears in redacted form:

```
postgres://app_user:***@db.internal:5432/app_production
```

The password is never included, whatever the failure. This is a family-wide guarantee, alongside "parameter counts, never parameter values" — see [Errors](./errors.md).

---

## Related

- [Configuration](./configuration.md) — where entries, sides, and session settings are declared, and how targets resolve.
- [Pooling](./pooling.md) — the layer between the logical connection and its sessions: sizing, healing, and the reaper.
- [Read/write splitting](./read-write-splitting.md) — what declaring sides changes, and how queries pick one.
- [Monitoring](./monitoring.md) — the boot health check that probes each configured side, and what it reports.
- [TLS](./tls.md) — encrypting the sessions this page establishes.
- [Declaring tables](./schema/declaring-tables.md) — the `connection` table option, which places a table, its repository and its commits on a named entry, and the `schema` option, which names a table's schema.
- [Mail — The mail history](../mail/mail-history.md) — the install command that creates the mail history's table in the search path's first schema.
