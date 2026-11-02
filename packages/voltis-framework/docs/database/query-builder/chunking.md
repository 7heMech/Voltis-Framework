# Chunking

`chunk()` walks a large result in batches **without holding anything between them**: every batch is its own statement, keyed by the table's primary key, so a slow consumer — an export, a backfill, a per-row API call — costs one query per batch and never a connection, a cursor, or a transaction held open across its own work. It is the builder's answer to "process every row of this table" when [`stream()`](./streaming.md) — one connection and one server-side cursor held for the whole read — is the wrong trade.

This page also owns the rules every keyset walk follows. `paginate()` walks by the same mechanism and its page links here for them, and a repository query has a `chunk()` of its own that walks by these keyset rules and hands each batch out as the repository hands out its objects — its callback form rejects the promise it returns with a refusal the builder's callback form throws at the call (a size, an option, or one of the [keyset checks](#what-every-keyset-walk-requires)), and what it keeps of each batch is on [ORM — Working at scale](../orm/working-at-scale.md).

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

---

## chunk()

Both forms drive the same walk. The callback form runs a function once per batch; the async-iterable form hands the batches to a `for await` loop.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// The callback form: once per batch; returning false ends the walk after that batch
let processed = 0;

await db().from(users).where(users.plan.eq('free')).chunk(500, async (batch) =>
{
    processed += batch.length;

    return processed < 5_000;
});

// The async-iterable form: one batch per iteration; break ends the walk
for await (const batch of db().from(users).where(users.plan.eq('free')).chunk(500))
{
    const emails = batch.map((user) => user.email);
    // → string[] — at most 500 addresses, in id order

    if (emails.includes('stop@example.com'))
    {
        break;
    }
}
```

| Form | Call | Resolves to |
|---|---|---|
| Callback | `chunk(size, callback, options?)` | `Promise<void>` — settles when the walk ends, or when the callback returns `false` |
| Async iterable | `chunk(size, options?)` | an async generator of batches — `for await` it; `break` ends the walk |

- **`size`** is a positive safe integer — the most rows a batch holds. Anything else is refused at the call: `size takes a positive safe integer — received 0`.
- **The callback** is `(batch) => Promise<boolean \| void> \| boolean \| void`. Returning `false` stops the walk after the current batch; returning nothing, or anything else, continues it. An error thrown inside it ends the walk and rejects the promise — there is nothing to release.
- **`options`** is a `ChunkOptions`: `boundary` ([Boundaries](#boundaries)) and `by` ([Walking a custom key](#walking-a-custom-key)).

A batch is a `readonly` array of rows shaped exactly as `get()` would return them — every column of the single source, or your `select()` list — in ascending key order, never more than `size` long. The last batch may be shorter; an empty batch is never delivered; and the rows carry no hidden key cell, whether or not the key is in your `select()`. On a table declared with the `softDeletes` option, a batch holds live rows only, as every builder read does — the boundary read of [`ChunkBoundary.Fixed`](#boundaries) included — and `withTrashed()` walks the retired rows too ([Soft deletes](./soft-deletes.md)).

The walk is a sequence of plain statements. The first is your query plus `order by <key> asc limit <size>`; every later one adds `<key> > <the last key of the previous batch>` to your `where()`; the walk ends when a batch comes back shorter than `size` (a result whose row count is an exact multiple of `size` costs one final statement that returns nothing). Abridged, for the query above:

```sql
-- the first batch
select … from "users" where "users"."plan" = $1::"plan" order by "users"."id" asc limit $2

-- every later batch: the previous batch's last key is the boundary
select … from "users" where "users"."plan" = $1::"plan" and "users"."id" > $2 order by "users"."id" asc limit $3
```

Everything the query carries travels with every batch — its `where()`, its joins, its `with()` members — because each batch is the whole statement. That is why a `with()` member that writes is refused ([below](#the-source-and-its-key)): it would run once per batch, as many times as the data makes batches.

**The keyset checks below run inside the `chunk()` call, in both forms.** The walker is built eagerly, so the callback form throws rather than handing back a rejected promise, and the async-iterable form throws before the first `for await` step. Every refusal a walk raises on this page is a [`QueryBuildError`](../errors.md#querybuilderror) whose message begins `The query cannot be built:`; the text quoted here is what follows. (The one declaration-time refusal mentioned — an encrypted primary key — is `table()`'s `SchemaDefinitionError`.)

---

## What every keyset walk requires

A keyset walk compares every row against the last row it saw — `(key) > (last key)` — so the key must identify each row uniquely, must never be `NULL` (a row comparison against `NULL` is neither true nor false, and the rows it touches vanish silently), and the query must be one such a comparison can narrow. `chunk()` and `paginate()` both walk this way and share these rules; where a rule differs between them, both readings are given. `paginateByOffset()` is the deliberate fallback under a weaker rule — its ordering only needs to be deterministic — and is on the [Pagination](./pagination.md#offset-pagination) page.

### The source and its key

- **`chunk()` needs a declared table as the query's first source, and that table needs a primary key** — it *is* the walk's key. A named query or a values list as the first source is refused: `chunk() needs a declared table as the query's first source — its primary key is the walk's key`; a table declared without a key: `chunk() needs a primary key on 'events' to walk by`. Declaring one is on [Keys and relations — primary keys](../schema/keys-and-relations.md#primary-keys).
- **`paginate()` walks your `orderBy()`**, appending the first source's primary key as the tie-breaker unless the ordering already ends in it. A first source with no primary key — a named query, a values list, a keyless table — contributes no key of its own: its explicit ordering is walked as given (a keyless table's inner-joined tables still append their primary keys as tie-breakers), and it is refused only when there is no ordering at all. Both are on [Pagination — Ordering into a keyset](./pagination.md#ordering-into-a-keyset).
- **A set operation cannot be walked** by either verb: `chunk() applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining`. See [Composing queries — Set operations](./composing-queries.md#set-operations).
- **`distinct` cannot be walked** by either verb — a batch or page is keyed by the source's own rows, which a distinct collapses: `chunk() cannot walk a distinct query — a batch is keyed by the source's own rows, which a distinct collapses`. `paginate()` refuses it too, with the way out named (de-duplicate inside a named query and walk over that); `paginateByOffset()` takes a distinct.
- **`chunk()` owns the ordering, the limit and the offset.** A query bringing any of them is refused: `chunk() owns the query's ordering, limit and offset — remove orderBy() / limit() / offset() from the query`. `paginate()` owns only the limit and the offset — the ordering is yours.
- **`chunk()` refuses a `with` clause that writes.** Every batch sends the whole statement again, so the write would run once per batch: `chunk() runs the query once per batch, so the write in its with clause would run again with every batch — stream() runs it once and hands its rows over in pieces; or run the write on its own first, with execute() or returning(), and chunk a query that only reads; or, for a write in every batch, make it in chunk()'s callback`. [`stream()`](./streaming.md) sends the statement once and reads it through one cursor, so the write runs once however many round trips the rows take; a page from `paginate()` is one statement too — see [Composing queries — Data-modifying CTEs](./composing-queries.md#data-modifying-ctes).

### Every key column never `NULL`

The judgement is made on the **joined** result, not the declaration: a key is never-null when it is a primary key, a column declared without `.nullable()` on a table source no outer join makes nullable, or an expression that promises it — `coalesce()` over a never-null argument, or any of the never-null kinds on [Expressions — Never-null](./expressions.md#never-null). A named query's columns and every other expression are treated as nullable.

- `chunk()` refuses a nullable key by name: `chunk() cannot walk a key that can be NULL — 'name' is nullable; key on not-null columns`. Its keys are columns (the primary key, or `by`), so the answer is a different column, not a wrapper.
- `paginate()` refuses a nullable ordering item: `paginate() needs an ordering that can never be NULL — a keyset comparison against NULL loses rows silently; order by a not-null column of a source no outer join makes nullable, or wrap the expression in coalesce()`. Here `coalesce()` is the answer — `coalesce(users.name, 'anonymous')` is never-null, while `coalesce(users.name, users.email)` is not: a bare column reference promises nothing as an expression, so neither argument settles it.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { coalesce, db } from 'voltis/database';

// Refused before any statement runs — users.name is declared nullable
await db().from(users).orderBy(users.name.asc()).paginate({ size: 50 });

// Walks — the fallback makes the ordering never-null, and users.id is appended as the tie-breaker
await db().from(users).orderBy(coalesce(users.name, 'anonymous').asc()).paginate({ size: 50 });
```

### No encrypted key

Ciphertext has no meaningful order, so nothing can walk it. `chunk()` refuses an encrypted `by` column: over the `journals` table from [Encrypted columns](./encrypted-columns.md#declaring), `by: [journals.entry, journals.id]` is refused with `chunk({ by }) cannot key on the encrypted column 'entry' of 'journals' — ciphertext has no meaningful order, so the walk could neither order nor compare it`. A primary key cannot be encrypted at declaration, and an encrypted column refuses `asc()` / `desc()` before `paginate()` ever sees it — see [Encrypted columns](./encrypted-columns.md).

### Join shapes

A join changes what makes a row unique and what can be `NULL`, so a walk judges every join in source order — under the verb that asked, so the messages read `chunk() cannot walk …` or `paginate() cannot walk …`:

| Join | What the walk does |
|---|---|
| `innerJoin` / `crossJoin` to a declared table | Appends the joined table's primary key to the walk's key, so a base row fanned out by the join is still visited once per joined row. A joined table with no primary key is refused: `chunk() needs a primary key on 'events' to make a joined row unique`. |
| `leftJoin` to a declared table | Makes the joined alias nullable — none of its columns can serve as a key — and must be provably to-one: its condition must pin **every** column of the joined table's primary key, with `eq`, to a column of another source or to a bound value (the belongs-to shape). An `or`, a non-key column or any other comparison pins nothing, and the join is refused: `chunk() cannot walk the left join to 'teams' — its on() condition does not pin every column of 'teams's primary key to a column of another source or a bound value, so the join can fan out and the walk's key would repeat; join on the primary key (a belongs-to join), or walk the base table and load the joined rows per page`. |
| `rightJoin` | Refused: `chunk() cannot walk the right join to 'teams' — it puts NULLs on the base side, whose key the walk compares; write it as a left join from 'teams', or use paginateByOffset()`. |
| `fullJoin` | Refused: `chunk() cannot walk the full join to 'teams' — neither side is preserved, so no key can be NULL-free; use paginateByOffset()`. |
| `innerJoinLateral` / `leftJoinLateral` | Refused: `chunk() cannot walk the lateral join to 'recent' — a lateral subquery can produce several rows for one row of the sources before it, so no key stays unique; move the join into a named query, or walk the base table and load the joined rows per page`. |
| A join to a named query or a values list | Refused: `chunk() cannot walk the join to 'busy' — a named query or values source has no primary key the walk can verify as unique; move the join into a named query ordered by a unique key, or walk the base table and load the joined rows per page`. |

Whenever a join is present, the first source must also be a declared table — for `chunk()` that is already the rule under [The source and its key](#the-source-and-its-key), refused with the message quoted there; `paginate()`, which can otherwise walk a named query or a values list, refuses the joined shape with `paginate() needs a declared table as the query's first source when it joins — its primary key leads the walk's key, and a named query's uniqueness cannot be verified` — and the query must `select()` something — a joined query with nothing selected has the nested row shape and no flat row to walk (`chunk() over a joined query with nothing selected has a nested shape and no row to walk — select the columns it should expose`). Nullability and the nested shape are explained on [Reading — Joins](./reading.md#joins).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// A belongs-to left join walks: teams.id is pinned to users.teamId, so the join cannot fan out
for await (const batch of db().from(users)
    .leftJoin(teams, teams.id.eq(users.teamId))
    .select(users.id, users.email, teams.name.as('team'))
    .chunk(500))
{
    // batch: readonly { id: number; email: string; team: string | null }[]
}

// An inner join walks too — teams.id is appended to the key, so each joined row is visited once
for await (const batch of db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .select(users.id, teams.name.as('team'))
    .chunk(500))
{
    // batch: readonly { id: number; team: string }[]
}
```

### Temporal keys

A `timestamptz`, `timestamp`, `date` or `time` key is walked **exactly**, at the server's own precision: the walk reads the boundary as the server's text (`"created_at"::text`) and binds it back under the column's own type (`$1::timestamptz`), so a boundary never passes through the datetime primitives and their millisecond ceiling. A walk keyed on a microsecond column visits every row once. The precision story is on [Values and types — Temporal precision](../values-and-types.md#temporal-precision-declare-columns-at-precision-3).

`chunk()` keys are always declared columns, so this always holds. `paginate()` orders by expressions, and one it cannot type as temporal — a derived value whose kind the walk cannot know — is refused when the page's cursors are minted, naming the fix: `a temporal keyset ordering value must travel as the server's own text to keep its precision — order by a declared temporal column, or cast the expression to a temporal declaration with cast(), so the walk knows its kind`.

---

## Boundaries

`boundary` decides what the walk does about rows that appear **beyond its cursor** while it runs. The value is a `ChunkBoundary` member; anything else is refused at the call (`boundary takes one of 'open', 'fixed' — received sideways`).

| `ChunkBoundary` | Adds to the walk | Consequence |
|---|---|---|
| `Open` (the default) | nothing beyond `key > last key` | Rows appearing beyond the cursor are picked up as the walk goes. Right for a drain loop; wrong for a consumer that inserts a row for every row it visits — that walk never ends. |
| `Fixed` | `key <= boundary` on every batch, the first included | One extra statement before the first batch reads the largest key the query matches (its own `where()`, `order by <key> desc limit 1`), and every batch is capped at it. The walk terminates unconditionally, however much is inserted meanwhile. A query matching no row costs that one statement and delivers nothing. |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { ChunkBoundary, db } from 'voltis/database';

// The consumer inserts into the very table it walks; an open boundary would chase its own inserts
await db().from(users).where(users.plan.eq('free')).chunk(200, async (batch) =>
{
    await db().insert(users).values(batch.map((user) => ({ email: `archive+${user.email}` }))).execute();
}, { boundary: ChunkBoundary.Fixed });
```

What `Fixed` excludes is everything beyond the boundary. With a key the database fills from a sequence, such as `idPrimaryKey()`, every row inserted during the walk lands there, so the walk covers exactly the rows that existed when it started. Under a custom key a row inserted mid-walk whose key falls **between** the cursor and the boundary is still visited — as it is under `Open`; neither value looks behind the cursor.

---

## Walking a custom key

`by` walks an explicit key tuple instead of the primary key alone — to visit rows in a meaningful order, or to walk an index the table already has.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// Oldest accounts first; the primary key closes the tuple
for await (const batch of db().from(users).chunk(1_000, { by: [users.createdAt, users.id] }))
{
    // ordered by (created_at, id) ascending — the last row's pair is the next batch's boundary
}
```

The rules:

- **The tuple must end in the primary key** — every column of a composite one, in declared order, so a table keyed `primaryKey: ['userId', 'teamId']` takes a `by` ending `…, memberships.userId, memberships.teamId`. The builder cannot verify that any other column is unique, and a non-unique key skips rows silently, so anything shorter is refused: `chunk({ by }) must end in the table's primary key — the builder cannot verify the uniqueness of other columns, and a non-unique key skips rows silently`.
- **Columns of the first source only.** The option is typed to that source's columns, so `by: [teams.id]` on `from(users)` is a type error first; a caller that forces one past the types is refused at the call: `chunk({ by }) takes columns of 'users' — received a column of 'teams'`.
- **A non-empty list.** `by: []` is refused: `by takes a non-empty list of the walked table's columns — received something else`.
- **Every column obeys the shared rules**: never-null and not encrypted — the messages are under [What every keyset walk requires](#what-every-keyset-walk-requires).

Under a tuple the boundary is a row comparison, which the server evaluates lexicographically and an index on the same columns serves:

```sql
select … from "users"
where ("users"."created_at", "users"."id") > ($1::timestamptz, $2)
order by "users"."created_at" asc, "users"."id" asc limit $3
```

Inner-joined tables' primary keys are appended after your tuple, exactly as they are after the primary key.

---

## Guarantees

For every row that exists when the walk starts, still matches the query when its batch runs, and keeps its key throughout, `chunk()` guarantees:

- **It is delivered exactly once, in ascending key order.** The key is unique and never `NULL`, the comparison is strict, and each batch is ordered by the key.
- **Its batch is never empty and never longer than `size`.** Batches arrive in key order; only the last may be shorter.
- **Rows inserted behind the cursor are never visited, and never shift what is still ahead** — a keyset walk compares keys, not positions, so an insert or a delete below the cursor cannot repeat or skip a row the way it would under an offset. Rows inserted ahead of the cursor are picked up under `Open` and excluded beyond the boundary under `Fixed` ([Boundaries](#boundaries)).
- **A row deleted before its batch is simply not there**; a row updated before its batch is read as it is when that batch runs. Each batch is its own statement and, outside a transaction, sees its own snapshot.

Between batches the table is free to move, and one movement is beyond any keyset walk's reach: **a row whose key columns change mid-walk can be skipped or visited again** — moved behind the cursor it is gone, moved ahead of it it comes round again. That is a property of keyset walks in general, not something the framework can detect or prevent. A primary key is rarely rewritten, so the default key is safe in practice; under `by` it can happen whenever those columns are updated by another writer — or by your own callback.

When the walk must see one consistent picture of the table, run it inside a transaction under `IsolationLevel.RepeatableRead`: every batch then reads the transaction's one snapshot, whatever is committed meanwhile.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { IsolationLevel, db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    for await (const batch of trx.from(users).chunk(1_000, { by: [users.createdAt, users.id] }))
    {
        // every batch reads the same snapshot
    }
}, { isolation: IsolationLevel.RepeatableRead });
```

The trade is honest: inside a transaction the batches run on the transaction's own connection, which the transaction holds until it settles — see [Transactions — One connection, serialised statements](../transactions.md#one-connection-serialised-statements) — so the walk gives up the hold-nothing property below for the duration. The snapshot options are on [Transactions — Options](../transactions.md#options).

One thing a walk does not carry is a resume token. The boundary lives in memory for the life of the call, and nothing about it is handed back, so a walk cannot be paused in one process and resumed in another. A walk that must survive its process is a `paginate()` loop that keeps the page's cursor — see [Pagination](./pagination.md#keyset-pagination).

---

## Connection use

**One statement per batch; nothing held between batches.** Outside a transaction, a batch acquires a pooled connection for the statement and returns it before the callback runs or the loop body sees the rows — the pool reports nothing in use while your code works on a batch, however long it takes. The walk itself opens no server-side cursor and no transaction, so an abandoned walk (a `break`, a thrown error, a loop that stops asking for the next batch) leaves nothing of its own to reclaim.

Each batch is routed on its own, when it runs, by the same rules as any read ([Reading — Where a read runs](./reading.md#where-a-read-runs)):

- Inside a `transaction()` callback every batch joins the transaction — `trx.from(users).chunk(...)` and an ambient `db().from(users).chunk(...)` alike.
- A pinned view carries its pin to every batch: `db().write.from(users).chunk(...)` walks on the write side; `db().read.from(...)` keeps the walk on the read side.
- On a connection with a read side, an unpinned walk reads on the read side — and under [sticky read-your-writes](../read-write-splitting.md#sticky-read-your-writes), a batch issued after the callback has written on the same connection goes to the write side, like any read issued after a write.

Each batch is an ordinary statement in every other respect too: it carries the [statement annotations](../monitoring.md#statement-annotations) every builder statement carries, and it is the whole query each time. A walk therefore costs one statement per batch, plus the two additions noted above — the final empty read when the row count is an exact multiple of `size`, and the boundary read under `ChunkBoundary.Fixed`.

What that buys against `stream()` — and what it costs — is set out on [Streaming — Choosing between stream() and chunk()](./streaming.md#choosing-between-stream-and-chunk): a stream holds one connection and one cursor across every pull and reads one snapshot; a chunk walk holds nothing and pays a statement per batch.

---

## Related

- [Streaming](./streaming.md) — `stream()`: one connection and one server-side cursor for the whole read, what a suspended cursor holds, and when to choose it over `chunk()`.
- [Pagination](./pagination.md) — `paginate()` and `paginateByOffset()`: an ordering as a keyset, protected cursors, and the offset fallback for the shapes a keyset cannot walk.
- [Keys and relations — primary keys](../schema/keys-and-relations.md#primary-keys) — the key every walk is built on, and how to declare a composite one.
- [Reading — Joins](./reading.md#joins) — what each join does to nullability and to the row shape the walk must see.
- [Transactions — Options](../transactions.md#options) — `isolation`, `IsolationLevel.RepeatableRead` and the other options a snapshot walk runs under.
- [Values and types — Temporal precision](../values-and-types.md#temporal-precision-declare-columns-at-precision-3) — why a temporal boundary travels as the server's own text, and the millisecond ceiling of the datetime primitives.
- [ORM — Working at scale](../orm/working-at-scale.md) — a repository query's `chunk()`, the same walk over tracked rows, and what each batch leaves tracked.
