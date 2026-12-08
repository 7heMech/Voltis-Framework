# Database

Voltis ships a first-class database module built around **direct SQL**: named connections defined in `config/database.ts`, a framework-owned connection pool per connection side, query verbs (`select`, `insert`, `update`, …) with named-parameter binding, a tagged-template `sql` surface that turns every interpolation into a bound parameter, a **typed query builder** over declared tables — `db().from(users).where(users.plan.eq('pro')).get()` — an **ORM** of repositories and a unit of work over the same declarations — `await this.posts.findOrFail(id)`, `this.posts.stage(post)`, `await this.commit()` — and **first-class transactions** — ambient, savepoint-aware, with automatic deadlock/serialisation retry. PostgreSQL 18 or later is the supported engine in this release — the driver seam underneath is deliberate, so further dialects widen the `driver` union rather than changing the API.

Three surfaces sit on the same engine:

- **`DB`** — static facade. `DB.select(...)`, `` DB.sql`...` `` from anywhere in your app, no DI wiring required.
- **`db()`** — the function-style twin. `db()` is the default connection; `db('analytics')` a named one. Composes nicely inside expressions.
- **`DatabaseConnection` / `DatabaseManager`** — the engine itself, constructor-injectable when you prefer explicit DI. All three surfaces share the same backing objects, so behaviour is identical.

Every value that reaches the server travels as a **bound parameter** — the verbs bind `:name` placeholders, the tagged template binds interpolations, and dynamic identifiers go through `identifier()` escaping. String-splicing values into SQL never has to happen.

---

## The SQL foundation

This module is the framework's SQL foundation: configuration, connections, pooling, routing, and direct SQL execution. It is a deliberate, permanent layer — the place you reach for hand-written SQL with full control — not a stop-gap. **Transactions, batch statement lists and the typed query builder are built on it and ship today**: `db().transaction(...)` with savepoints, automatic deadlock/serialisation retry and hooks, `db().batch(...)` as the safe replacement for stacked scripts, and `db().from(users)…` for typed reads and writes over declared tables. Direct SQL is never the fallback — the builder compiles to the same `CompiledStatement` the verbs run, and the two mix freely in one codebase. The ORM — table and aggregate repositories, their relations and owned parts, and the unit of work that stages and commits their writes — is built on the same foundation and ships today: every read and write a repository sends is a query builder statement. Migrations are a later phase. The query builder has its own set of pages under [Query builder](./query-builder/index.md), the `table()` declarations it is typed over have theirs under [Schema](./schema/index.md), and the ORM has its own under [ORM](./orm/index.md).

---

## At a glance

- Configure connections once in `config/database.ts` — connection targets, pooling, TLS, and the boot health check, all validated loudly at boot. See [Configuration](./configuration.md).
- Run direct SQL through the query verbs — `select` / `selectOne` / `scalar` for reads, `insert` / `update` / `delete` (+ their `…Returning` forms) for writes, `statement` for DDL — with named or positional parameters. See [Running queries](./running-queries.md).
- Or write **tagged-template SQL** — `` db().sql`select * from users where id = ${userId}` `` — lazy, composable, and bound-by-construction. See [Tagged templates](./tagged-templates.md).
- Or build the statement in TypeScript with the **typed query builder** — `db().from(users).where(users.plan.eq('pro')).get()` — over `table()` declarations that give every column its operators and every row its type; `toSql()` shows exactly what any builder compiles to. See [Query builder](./query-builder/index.md).
- Declare the tables the builder is typed over once, with **`table()`** — columns, keys, constraints and indexes — in a module's `Infrastructure/Persistence/Schema/` directory, scaffolded by `create:table` and checked against each other by `schema:validate`. See [Schema](./schema/index.md).
- Load, change and save data through **repositories** over those declarations — a table repository hands out the table's rows as tracked objects, an aggregate repository maps them to domain objects and back — and a change you stage is written by the next `commit()`, which writes everything staged: one statement alone, or several inside a transaction. Relations, owned parts and the `softDeletes`, `timestamps` and `versionColumn` table options are part of it, and so are upserts, which write at once rather than at a commit. See [ORM](./orm/index.md).
- Walk a large result without holding it in memory — `stream()` over a server-side cursor for one row at a time, `chunk()` for keyset batches with a fresh query per batch. See [Streaming](./query-builder/streaming.md) and [Chunking](./query-builder/chunking.md).
- Page a feed with **keyset pagination** — `paginate({ size: 20 })` hands back tamper-evident cursors bound to the query's shape — or numbered pages with `paginateByOffset()`. Over HTTP, hand either terminal the request instead — `paginate(context.request)` — and the page comes back validated, linked to its neighbours, and ready for `response.json(page)`. See [Pagination](./query-builder/pagination.md) and [Paginating requests](../pagination/paginating-requests.md).
- Declare a column `.encrypted()` and the builder encrypts on the way in and decrypts on the way out, under a per-column purpose derived from the Encryption module. See [Encrypted columns](./query-builder/encrypted-columns.md).
- Check input against your tables before you write it — `v.string().unique(users.email)` and `v.number().exists(teams.id)` validate a field against a declared column, and an insert that still loses the race to a duplicate fails with `UniqueViolationError`, which your code can turn into the same field error. On a table with the `softDeletes` option, `.unique()` counts retired rows as taken, as the table's unique constraint does, while `.exists()` leaves them out. See [Database rules](../validation/database-rules.md).
- Switch on **statement annotations** (`annotations.enabled`) and every statement the module executes carries a trailing SQL comment — the application, framework version, route, command or job, and request id — so a slow query in the server's own logs traces back to the request that ran it. See [Monitoring](./monitoring.md#statement-annotations).
- Wrap work in a **transaction** — `db().transaction(async (trx) => { … })` — commit on return, rollback on throw, ambient inside the callback, with savepoints, hooks, and automatic deadlock/serialisation retry. See [Transactions](./transactions.md).
- Run a **statement list** — `db().batch([...])` — a stacked script's ergonomics with binding and single-statement protocol enforcement per entry, atomic by default. See [Batch statements](./batch.md).
- Know exactly what comes back: the honest value domain and the pinned Postgres type map (`bigint` columns arrive as strings, on purpose — a declared `bigint().asNumber()` is the guarded decode when a number is what you want). See [Values and types](./values-and-types.md).
- Understand what a connection *is* — named entries, lazy construction, sessions and their settings. See [Connections](./connections.md).
- Split reads onto replicas with `read` / `write` sides, explicit pins, and **sticky read-your-writes** per request. See [Read/write splitting](./read-write-splitting.md).
- The pool is framework-owned: bounded, self-healing at checkout, reaped in the background, drained on shutdown. See [Pooling](./pooling.md).
- Boot health checks (`off` / `warn` / `require`), the serve startup box, and slow-query logging keep the database visible in operation. See [Monitoring](./monitoring.md).
- TLS in libpq's `sslmode` vocabulary, from `require` to `verify-full` and mutual TLS. See [TLS](./tls.md).
- Every error the module defines extends `DatabaseError` — one catch-all handler covers the whole family, and Voltis never adds parameter values to a message or log. Some errors that reach you through the module are not members, among them the errors your own code gives the ORM to throw, such as a `duplicateOf()` translation's, and the language's own `TypeError` when an object the ORM hands out is frozen, sealed or made non-extensible in its own request. See [Errors](./errors.md).

---

## A quick tour

### Run a query

```typescript
import { DB } from 'voltis/database';

const users = await DB.select('select * from users where active = :active', { active: true });
// → readonly DatabaseRow[]

const user = await DB.selectOne('select * from users where id = :id', { id: 42 });
// → the first row, or null
```

Named parameters (`:name` + an object) are the house style; positional (`$1` + an array) is fully supported. Every placeholder becomes a bound parameter on the wire.

### Write, and get the rows back

```typescript
const insertedCount = await DB.insert(
    'insert into users (email) values (:email)',
    { email: 'ada@example.com' }
);
// → 1

const rows = await DB.insertReturning(
    'insert into users (email) values (:email)',
    { email: 'grace@example.com' }
);
// → [{ id: "2", email: "grace@example.com", … }] — `returning *` appended for you
```

### Tagged-template SQL

```typescript
const active = await db().sql`select * from users where active = ${true}`;

const emails = ['ada@example.com', 'grace@example.com'];
const matched = await db().sql`select * from users where email = any(${emails})`;
// The array travels as ONE bound Postgres array parameter.
```

Interpolations are never spliced into the text — each becomes a bound parameter. The returned handle is lazy and composable; see [Tagged templates](./tagged-templates.md).

### Build a typed query

```typescript
// Illustrative — assumes a `users` table declared with `table()`; see Schema → Declaring tables.
const pros = await db().from(users)
    .where(users.plan.eq('pro'))
    .orderBy(users.createdAt.desc())
    .limit(20)
    .get();
// → readonly rows typed from the declaration — every column, every operator, checked before the query runs

const page = await db().from(users).orderBy(users.createdAt.desc()).paginate({ size: 20 });
// → { items, hasNext, hasPrevious, nextCursor, previousCursor }

for await (const user of db().from(users).stream())
{
    // one row at a time over a server-side cursor
}
```

The builder compiles to the same `CompiledStatement` the verbs run, so the two mix freely; `toSql()` shows the statement any builder would send. See [Query builder](./query-builder/index.md).

### All-or-nothing

```typescript
const orderId = await db().transaction(async (trx) => {
    const [order] = await trx.insertReturning<{ id: number }>(
        'insert into orders (customer_id) values (:customerId)',
        { customerId }
    );

    await trx.insert('insert into order_events (order_id) values (:id)', { id: order.id });

    return order.id;   // returning commits; a throw rolls everything back
});
```

Code called inside the callback joins the transaction automatically, with no handle threading: `db()`, `DB.*` and builder calls on the transaction's connection run in it, and so do a repository's reads and a table repository's upserts on that connection. A repository's staged writes reach the transaction only through a `commit()` made inside it, which writes the work staged for that connection into a read-write transaction; a commit whose writes belong to another connection is refused before any SQL with [`CommitSpansConnectionsError`](./errors.md#commitspansconnectionserror), and one with writes inside a read-only transaction (`readOnly: true`) with [`CommitInReadOnlyTransactionError`](./errors.md#commitinreadonlytransactionerror). See [Transactions](./transactions.md) for savepoints, hooks, and automatic retry, [The unit of work](./orm/unit-of-work.md) for commits inside a transaction, and [Batch statements](./batch.md) for the fixed-list flavour.

### Load, change, commit

```typescript
// Illustrative — a controller action over the Blog module's PostRepository, from the ORM pages
const post = await this.posts.findOrFail(id);   // tracked: one object per row in the request

post.title = input.title;
this.posts.stage(post);                         // no SQL yet
await this.commit();                            // an UPDATE of what changed, with the update time and the version
```

Every read and write the ORM sends is a query builder statement, so the commit's UPDATE is routed, logged and reported like any other. See [ORM](./orm/index.md) for the two tiers, and [The unit of work](./orm/unit-of-work.md) for what a commit plans and sends.

### Reach a named connection

```typescript
// Illustrative — assumes a day in hand
import { db } from 'voltis/database';

const events = await db('analytics').select('select * from events where day = :day', { day });
```

Connections are constructed lazily — a configured-but-unused connection costs nothing, not even a socket.

### Split reads from writes

```typescript
// Illustrative — with read and write sides declared in config/database.ts, and values in hand
import { db } from 'voltis/database';

// Verbs then route themselves:
await db().select('select * from reports');            // → a read replica
await db().insert('insert into audits …', values);     // → the primary

// …and within the same request, reads after a write stay on the
// primary (sticky read-your-writes), so you always see your own write.
```

### Watch the pools

```typescript
const stats = DB.stats();
// → { write: { size, idle, inUse, checkingOut, creating, waiting, acquiredTotal, createdTotal, evictedTotal }, read: … | null }
```

---

## Three surfaces, one mental model

| Where it lives | When to reach for it |
|---|---|
| `DB.*` (static facade) | The default. Reads cleanly inside controllers, handlers, jobs, anywhere. |
| `db()` / `db('name')` (function helper) | Same objects as `DB.connection(...)`. Composes nicely inside expressions. |
| `DatabaseConnection` / `DatabaseManager` (DI-injected) | When a class wants `private readonly database: DatabaseConnection` in its constructor for explicit wiring — `DatabaseConnection` is the default connection; inject `DatabaseManager` to reach named ones. |

All three resolve to the same singletons at runtime. Mixing them in one codebase is fine — pick whichever reads best at each call site. See [Facades & helpers](../core-concepts/facades-and-helpers.md#when-to-use-one) for the general guidance.

---

## Architecture in one paragraph

At boot, `DatabaseFrameworkModule` requires the `database.*` config keys (a missing `config/database.ts` fails the boot loudly), structurally validates every connection entry — including a socket-free dry run of target resolution, so a malformed URL fails at boot rather than at the first query — and the optional `orm` block, constructs the `DatabaseManager` without opening any sockets, binds the `DB` facade and `db()` helper, publishes the ORM's unit-of-work engine on a slot of its own for repositories and the commit methods to reach (it is never registered on the container, so there is no unit-of-work class to inject), registers the manager and the default `DatabaseConnection` on the container, and then runs the boot health check per `database.bootCheck` (`"warn"` reports and continues; `"require"` aborts the boot while a connection is unreachable; `"off"` skips the sockets entirely; a server below the PostgreSQL 18 floor is reported as `unsupported` and aborts the boot under `"warn"` and `"require"` alike). At runtime, every query routes to a connection side (an active ambient transaction > explicit pin > the statement's nature — declared by a verb, derived from the compiled statement for a builder > sticky read-your-writes > read), acquires a pooled physical connection — healing dead or expired ones at the checkout boundary — compiles `:name` placeholders, template interpolations or a builder's statement tree to `$n` binds, encrypts any bind headed for an encrypted column, appends the statement annotation when `annotations.enabled` is on, executes, releases in a `finally`, and reports slow queries to the `Database` log channel with statement text and parameter *count*, never values. Inside a request scope, each request gets its own unit of work on first use: a repository's reads are tracked in it, staging records what to write, and a `commit()` plans the staged writes in memory before sending them as builder statements down the same path; when a scope that completed ends, the unit of work warns on the `Database` channel of what it left unwritten — staged writes and after-commit callbacks no commit took, and, outside production unless a setting asks for it there too, objects changed but never staged. A keyset page mints its cursors after the page statement ran, protected under the Encryption module's `database.pagination-cursor` purpose. On shutdown, every instantiated pool is drained gracefully — idle connections close immediately, in-flight work gets a grace window — and the serve narrative reports the drain on its own line.

---

## Module documentation

- [Configuration](./configuration.md) — `config/database.ts` annotated, the `DB_*` env vars, required keys, `default: null`, URL vs discrete fields, the `orm` settings, and everything validated at boot.
- [Running queries](./running-queries.md) — the query verbs, named and positional parameters, count semantics, `…Returning`, `statement()`, batch statement lists, and the `unsafeRaw` last resort.
- [Schema](./schema/index.md) — `table()` declarations: column types, keys and relations, constraints and indexes, generated and identity columns, where the declaration files live, and `schema:validate` — its own set of pages with their own index.
- [Migrations](./migrations.md) — the basic support the MVP ships, until full migrations land after it: plain PostgreSQL files in `database/migrations/` that `db:migrate` runs once on each database and records, and deploying a release with them.
- [Query builder](./query-builder/index.md) — typed statements over the Schema section's `table()` declarations: reading, composing, writing, upserts and merge, locking, streaming, chunking, pagination, the soft-delete read filter, encrypted columns, and inspecting what a builder compiles to — its own set of pages with their own index.
- [ORM](./orm/index.md) — table repositories and aggregate repositories over the same declarations, relations and owned parts, the unit of work with its staging and `commit()`, the `softDeletes`, `timestamps` and `versionColumn` table options, upserts, working at scale, and where state lives — its own set of pages with their own index.
- [Transactions](./transactions.md) — the callback API, ambient participation, options up to serialisable, savepoints, hooks, automatic class-40 retry, and the manual escape hatch with its leak net.
- [Batch statements](./batch.md) — a list of bound single statements, atomic by default, `atomic: false` for the statements Postgres refuses inside a transaction, and per-statement results.
- [Tagged templates](./tagged-templates.md) — the `sql` tag: interpolation binding, arrays, `identifier()`, the lazy single-flight handle, and composition.
- [Values and types](./values-and-types.md) — the value domain, the pinned Postgres type map, and typing your rows honestly.
- [Connections](./connections.md) — named entries, lazy construction, sessions and session settings, and the errors of reaching for the wrong one.
- [Read/write splitting](./read-write-splitting.md) — declaring sides, replica fan-out, routing priority, pins, and sticky read-your-writes.
- [Pooling](./pooling.md) — the pool model, tuning settings, the acquire flow, the reaper, `stats()`, and the shutdown drain.
- [Monitoring](./monitoring.md) — the boot health check, the serve startup box, the production plaintext warning, slow-query and slow-transaction logging, and the transaction and unit-of-work signals.
- [TLS](./tls.md) — `ssl` modes from `require` to `verify-full`, certificate material, and mutual TLS.
- [Errors](./errors.md) — the `DatabaseError` family, the unit-of-work and repository errors among them, codes, literal messages, and the redaction guarantees.
