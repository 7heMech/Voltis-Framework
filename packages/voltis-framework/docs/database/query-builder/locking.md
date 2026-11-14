# Locking reads

`lockForUpdate()` and its siblings add a row lock to a select — the `for update` / `for no key update` / `for share` / `for key share` clause — so the rows a transaction reads stay put until it settles: read a balance, then debit it, with no other transaction debiting in between. A lock is a fact of the **compiled statement**, not a routing nature: the builder records it, and the connection that would run the statement refuses it outside a transaction, because a lock released at statement end protects nothing. This page covers the strengths, the options, that requirement, what the terminals do under a lock, locks nested inside larger statements, the timeouts that bound a wait, and what cannot lock.

A repository query carries the same methods, with the same options and the same need for a transaction, and hands the locked rows back as the repository hands out its objects — rows from a table repository, roots from an aggregate repository; locking through a repository is on [ORM — Table repositories](../orm/table-repositories.md).

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

---

## The four strengths

Each method returns a new builder with the lock recorded; the strengths are the server's own row-lock modes, spelled as the clause spells them:

| Method | Clause | Conflicts with | Reach for it when |
|---|---|---|---|
| `lockForUpdate()` | `for update` | every row lock — `for update`, `for no key update`, `for share`, `for key share` | you are about to update or delete the rows |
| `lockForNoKeyUpdate()` | `for no key update` | `for update`, `for no key update`, `for share` | you will update non-key columns and rows referencing the key may still be inserted |
| `lockForShare()` | `for share` | `for update`, `for no key update` — other sharers coexist | the rows must not change while you work, and other readers may hold the same share |
| `lockForKeyShare()` | `for key share` | `for update` only | a row's key must survive while a referencing row is written |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    const user = await trx.from(users).where(users.id.eq(42)).lockForUpdate().firstOrFail();
    // → select … from "users" where "users"."id" = $1 limit $2 for update

    await trx.update(users).set({ plan: 'pro' }).where(users.id.eq(user.id)).execute();
    // the row stayed ours between the read and the write
});
```

The exported `LockStrength` union names the strengths in the clause's own words — `'update'`, `'no key update'`, `'share'`, `'key share'` — and it is what a refusal reports: `LockOutsideTransactionError.strength` carries the strength the statement asked for.

A lock is held by the **transaction**, not the statement: a rival's `for update nowait` on the row fails while the transaction is open and succeeds the moment it commits, and taking the same row again inside the same transaction does not wait, because the lock is already that transaction's own.

---

## Options

Every `lockFor*` method takes a `LockOptions` bag:

| Option | Clause | What it does |
|---|---|---|
| `of: [table, …]` | `for update of "users"` | Narrows the lock to the named tables' rows; the joined tables stay free. Every table listed must be one of the query's sources — a table the query never sourced is refused when the statement compiles, as any unresolved reference is ([Reading — Unresolved references](./reading.md#unresolved-references)); a table visible only from an enclosing query (a correlated subquery's outer source) compiles and is refused by the server instead. |
| *(neither wait option)* | `for update` | **Waits** for a held row, bounded by the transaction's `lockTimeoutMs` and `statementTimeoutMs` ([Timeouts](#timeouts)). |
| `noWait: true` | `for update nowait` | Fails **at once** with [`LockNotAvailableError`](../errors.md#locknotavailableerror) when a row is held by another transaction. |
| `skipLocked: true` | `for update skip locked` | Leaves the held rows out and answers with the rest — the queue-worker shape. |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    // Lock the user rows only — the joined team rows are not locked.
    const members = await trx.from(users)
        .innerJoin(teams, users.teamId.eq(teams.id))
        .where(teams.id.eq(7))
        .lockForUpdate({ of: [users] })
        .get();
    // → … inner join "teams" on "users"."team_id" = "teams"."id" where "teams"."id" = $1 for update of "users"

    // Refuse to queue behind another transaction.
    const now = await trx.from(users).where(users.id.eq(42)).lockForUpdate({ noWait: true }).first();

    // Take whatever is free right now.
    const free = await trx.from(users).where(users.plan.eq('free')).lockForShare({ skipLocked: true }).limit(20).get();
});
```

`noWait` and `skipLocked` are mutually exclusive — the type admits one or the other, and a JavaScript caller passing both is refused at the call:

```
The query cannot be built: noWait and skipLocked cannot combine — Postgres refuses the pair; choose one
```

---

## A lock needs a transaction

A row lock lives exactly as long as the transaction that took it. Outside one, every statement is its own implicit transaction, so the lock would be released at statement end and protect nothing — and the builder refuses to run it that way. The refusal is made by the **executing connection**, at execute time, before any socket is touched:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const locking = db().from(users).where(users.id.eq(42)).lockForUpdate();

locking.toSql();          // fine — inspection never throws for a lock
await locking.get();      // → LockOutsideTransactionError
```

```
A 'for update' row lock on connection 'primary' was requested outside a transaction. A lock outside a transaction is released at statement end and protects nothing — run the query inside transaction(...) or on a transaction handle.
```

[`LockOutsideTransactionError`](../errors.md#lockoutsidetransactionerror) carries `connectionName` and `strength`, and nothing was executed — no statement reached either side of a split connection. The same refusal meets a lock the statement carries anywhere: nested in a CTE or a subquery ([Nested locks](#nested-locks)), or spliced into a tagged template — the template compiles and inspects freely, and is judged where it executes:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const locked = db().from(users).select(users.id).where(users.plan.eq('free')).lockForUpdate();
const handle = db().sql`select * from (${locked}) as locked`;

handle.toStatement();     // fine — the text carries "for update"
await handle;             // → LockOutsideTransactionError, outside a transaction
```

Inside a transaction the lock is ordinary work. A `transaction()` callback claims every statement on its connection ambiently, and `trx.from(users)` is the explicit spelling of the same thing — either way the locking select runs on the **transaction's own connection**, never on a replica:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    const explicit = await trx.from(users).where(users.id.eq(42)).lockForUpdate().get();
    const ambient = await db().from(users).where(users.id.eq(42)).lockForUpdate().get();   // the same connection
});
```

A lock is **not a routing nature**. A locking select stays read-natured; what keeps it off a replica is that it only ever runs inside a transaction, and a transaction claims a connection before the router is consulted. The full priority order is on [Read/write splitting — How queries route](../read-write-splitting.md#how-queries-route).

---

## Terminals under a lock

| Terminal | Under a lock |
|---|---|
| `get()`, `first()`, `firstOrFail()`, `value()`, `pluck()` | The statement runs with its `for …` clause; the rows it returns are locked for the rest of the transaction. |
| `count()` | The lock is kept: the locked select becomes a **counted derived table**, because the server refuses a locking clause beside an aggregate. The rows counted are the rows locked. |
| `exists()` / `notExists()` | The lock is kept inside the `exists (…)` subquery. |
| `count(expression)` | Refused when the statement compiles — the argument form cannot be wrapped ([Reading — Terminals](./reading.md#terminals)). |
| `chunk()`, `paginate()`, `paginateByOffset()` | Each batch or page statement is built from the same select, so every one of them carries the lock and is judged the same way. |
| `explain()` | Executes nothing, so it runs anywhere. `explain({ analyze: true })` executes the locking select and is guarded exactly as `get()` is ([Inspecting and explaining](./debugging.md#explain)). |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    const claimable = trx.from(users).where(users.plan.eq('free')).lockForUpdate({ skipLocked: true });

    const howMany = await claimable.count();
    // → select count(*) as "c0" from (select … from "users" where "users"."plan" = $1::"plan" for update skip locked) as "voltis_count"

    const any = await claimable.exists();
    // → select exists (select … for update skip locked) as "c0"
});
```

Outside a transaction, `count()` and `exists()` are refused like `get()` — the lock is the statement's, whichever terminal runs it.

---

## Nested locks

A lock does not have to sit at the top level. A locking select used as a `with()` member, as a named query in `from()` or a join, inside `exists()` / `notExists()`, or as the `single()` subquery an `in()` reads, writes its `for …` clause into the enclosing statement, and the enclosing statement is what **declares** the lock: it needs a transaction, and the server really holds the lock for that transaction.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, exists } from 'voltis/database';

await db().transaction(async (trx) =>
{
    // A CTE member — the lock is the whole statement's.
    const locked = trx.from(users).select(users.id).where(users.plan.eq('free')).lockForUpdate().as('locked');
    const ids = await trx.with(locked).from(locked).get();
    // → with "locked" as (select "users"."id" as "id" from "users" where … for update) select "locked"."id" as "c0" from "locked"

    // A subquery in a where clause — the same.
    const lockedIds = trx.from(users).select(users.id).where(users.teamId.eq(7)).lockForShare().single();
    const named = await trx.from(users).where(users.id.in(lockedIds)).get();

    // Inside exists() — the same.
    const staffed = await trx.from(teams).where(exists(trx.from(users).where(users.teamId.eq(teams.id)).lockForKeyShare())).get();
});
```

The one exception is a lock nested inside a **write**. An `update`, `delete`, `insert` or `merge` is a single statement whose own span covers the lock, so the lock is **not lifted** onto the compiled statement and the write runs like any other write — outside a transaction included. This is the queue-claim shape: a locking select with `skipLocked` picks the rows, and the update that consumes them is the same statement. A small table of its own:

```typescript
// modules/Tasks/Infrastructure/Persistence/Schema/TasksTable.ts
import { idPrimaryKey, now, table, text, timestamptz } from 'voltis/database';

export const tasks = table('tasks', {
    id: idPrimaryKey(),
    status: text().oneOf(['queued', 'running', 'done']),
    payload: text(),
    createdAt: timestamptz().default(now()),
});
```

```typescript
// Illustrative — assumes the tasks table above
import { db } from 'voltis/database';

const nextBatch = db().from(tasks)
    .select(tasks.id)
    .where(tasks.status.eq('queued'))
    .orderBy(tasks.createdAt.asc())
    .limit(10)
    .lockForUpdate({ skipLocked: true });

const claimed = await db().update(tasks)
    .set({ status: 'running' })
    .where(tasks.id.in(nextBatch.single()))
    .returning(tasks.id, tasks.payload)
    .get();
// → update "tasks" set "status" = $1 where "tasks"."id" in (select "tasks"."id" as "id" from "tasks" where "tasks"."status" = $2 order by "tasks"."created_at" asc limit $3 for update skip locked) returning …
```

Two workers running this concurrently claim disjoint batches: each `skip locked` steps around the rows the other's update is holding. No `transaction()` is needed for the claim itself — the update is write-natured, routes to the write side, and flags sticky like any write ([Writing — Where a write runs](./writing.md#where-a-write-runs)); wrap it in one only when the claim and later work must settle together. A `with()` member that is itself a write is a different case — that makes the whole statement write-natured ([Composing queries — Data-modifying CTEs](./composing-queries.md#data-modifying-ctes)).

---

## Timeouts

A lock that waits is bounded by the transaction's timeout options, and the server's answer differs by which one fires ([Transactions — Options](../transactions.md#options)):

| Option | What expires | Error |
|---|---|---|
| `lockTimeoutMs` | The wait for the lock itself (`lock_timeout`, transaction-scoped) | [`LockNotAvailableError`](../errors.md#locknotavailableerror) — the same error a `noWait` lock raises at once |
| `statementTimeoutMs` | The whole statement, wait included (`statement_timeout`, transaction-scoped) | [`StatementTimeoutError`](../errors.md#statementtimeouterror) — the server cancelled the statement |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { LockNotAvailableError, StatementTimeoutError, db } from 'voltis/database';

try
{
    await db().transaction(async (trx) =>
    {
        const user = await trx.from(users).where(users.id.eq(42)).lockForUpdate().firstOrFail();
        // … work under the lock
    }, { lockTimeoutMs: 2_000, statementTimeoutMs: 10_000 });
}
catch (failure)
{
    if (failure instanceof LockNotAvailableError)
    {
        // another transaction held the row for longer than lockTimeoutMs
    }
    else if (failure instanceof StatementTimeoutError)
    {
        // the statement ran past statementTimeoutMs — the wait counts
    }
    else
    {
        throw failure;
    }
}
```

```
Database row lock not available (SQLSTATE 55P03): could not obtain lock on row in relation "users" — statement: select … for update — parameters: 1 (values withheld by Voltis). Another transaction holds the row: wait for it (drop noWait or raise lock_timeout), take unlocked rows instead (skipLocked), or give up.
```

The server's own primary message is embedded verbatim and differs by cause — the block above is the `noWait` form; an expired `lockTimeoutMs` carries the server's lock-timeout text instead, under the same class. Both errors are query failures: the connection survives and the next statement runs on it. Inside the transaction the failure aborts the transaction like any other error — the callback's rejection rolls it back, and the error propagates. Neither is retried by `retries`, which re-runs only the class-40 failures — a genuine deadlock between two locking transactions arrives as [`DeadlockDetectedError`](../errors.md#deadlockdetectederror), and that one `retries` does re-run ([Transactions — Automatic retry](../transactions.md#automatic-retry)). A `0` for either option keeps its Postgres meaning — that timeout disabled for the transaction. While a locking select waits, its backend is visible in `pg_stat_activity` with `wait_event_type = 'Lock'`.

---

## What cannot lock

- **A locking select cannot `stream()`.** A stream holds its cursor open for as long as the consumer iterates, so the lock would be held with it — and the statement is refused outside a transaction anyway. The refusal is a `QueryBuildError` thrown by the `stream()` call itself, before any pull, and it covers a lock nested in a CTE or a subquery as well as the select's own. Read the rows with `get()` inside the transaction ([Streaming](./streaming.md#stream)):

  ```
  The query cannot be built: a locking select cannot be streamed — the lock would be held for as long as the consumer iterates, and a locking statement is refused outside a transaction anyway; read the rows with get() inside the transaction
  ```

- **A read-only transaction cannot lock.** Inside `transaction(…, { readOnly: true })` the **server** refuses a locking select as it refuses a write — a `QueryExecutionError` carrying SQLSTATE `25006` — because a row lock is a write to the server ([Transactions — Read-only transactions](../transactions.md#read-only-transactions-and-the-read-side)).
- **A set operation cannot lock.** `lockFor*` is a select's clause; on `a.union(b)` and the other compounds it is refused at the call — lock a side before combining ([Composing queries — Set operations](./composing-queries.md#set-operations)).
- **A raw `for update` is never sniffed.** Only a lock the builder declared is carried on the compiled statement. A `for update` written into SQL text — `db().select('select … for update')`, a tagged template's own text — runs exactly as written and gets no transaction check: outside a transaction the server releases it at statement end, and nothing protects the rows.

---

## Related

- [Reading](./reading.md#terminals) — the terminals a lock rides on, and where an unlocked read runs.
- [Streaming](./streaming.md) — why a stream cannot carry a lock, and what a stream holds instead.
- [Transactions](../transactions.md#options) — the callback, the handle, `lockTimeoutMs` / `statementTimeoutMs`, read-only mode and automatic retry.
- [Errors — `LockOutsideTransactionError`](../errors.md#lockoutsidetransactionerror) — the refusal outside a transaction, with its fields and resolution.
- [Errors — `LockNotAvailableError`](../errors.md#locknotavailableerror) — what `noWait` and an expired `lock_timeout` raise, and the choices its message names.
- [Read/write splitting — How queries route](../read-write-splitting.md#how-queries-route) — why a locking select is not a nature, and the rule that keeps it off a replica.
- [ORM — Table repositories](../orm/table-repositories.md#row-locks) — the same locks on a repository query, run inside a transaction such as the one `this.transactional()` opens.
- [ORM — Optimistic locking](../orm/optimistic-locking.md) — a version checked at the commit, the alternative to holding a row lock across a request's work.
