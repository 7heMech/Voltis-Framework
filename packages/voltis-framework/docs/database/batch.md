# Batch statements

`batch()` runs a **list of single statements**, in order — a stacked SQL script's ergonomics with none of its risk. Every entry carries its own bound parameters and executes as one statement through the extended protocol, exactly like the standalone verbs: binding everywhere, server-enforced one-statement-per-call, no raw text. Most reasons to reach for `unsafeRaw` disappear here.

```typescript
// Illustrative — assumes a payload and an otherPayload in hand
import { db } from 'voltis/database';

const results = await db().batch([
    ['create table if not exists import_staging (id int primary key, payload jsonb not null)'],
    ['truncate import_staging'],
    ['insert into import_staging (id, payload) values (:id, :payload)', { id: 1, payload }],
    ['insert into import_staging (id, payload) values ($1, $2)', [2, otherPayload]],
    ['select count(*) as staged from import_staging'],
]);
```

Each entry is a tuple: the SQL text, and optionally its parameters — named (`:name` + object) or positional (`$1` + array), per entry, exactly as [the verbs take them](./running-queries.md#parameters). `DB.batch(...)` is the static spelling, and named connections work as everywhere: `db('analytics').batch(...)`.

The whole list **compiles before any socket is touched** — a `:name` with no matching key, or any other compile error, fails the batch before a single statement runs.

---

## Results — one entry per statement, in order

`batch()` returns a `BatchStatementResult` per statement: the rows it produced and its affected count, with the verbs' honesty contract intact — `null` means this statement class reports no count at all (`create table`, …); `0` is a genuine "zero rows affected" answer.

```typescript
// Continuing the quick start above:
results[0].affectedCount;    // null — DDL reports no count
results[2].affectedCount;    // 1
results[4].rows[0].staged;   // '2' — a batch can end with a read
```

Because rows come back per statement, a batch can end with a `returning` insert or a plain read and hand its data straight to the caller — no follow-up query.

---

## Atomic by default

With no options, the list is **one transaction**: all-or-nothing, on one connection, `COMMIT` after the last statement, `ROLLBACK` on the first failure with nothing applied. The failing statement surfaces as its own typed error — a constraint violation is a [`QueryExecutionError`](./errors.md#queryexecutionerror) whose statement text says where the list stopped.

An atomic batch is a real transaction, so the full [transaction option set](./transactions.md#options) applies:

```typescript
// Illustrative — assumes a sku in hand
import { IsolationLevel, db } from 'voltis/database';

await db().batch([
    ['update stock set quantity = quantity - :n where sku = :sku', { n: 3, sku }],
    ['insert into stock_movements (sku, delta) values (:sku, :n)', { sku, n: -3 }],
], { isolation: IsolationLevel.Serializable, retries: 3 });
```

One property worth noticing: **`retries` is always safe on a batch.** A retried transaction callback re-runs your code, which is only safe once side effects live in `afterCommit` hooks — but a batch is pure statements, with no callback to re-run. Arming `retries` on a batch has no caveat at all.

---

## Inside a transaction — composition

A batch keeps its all-or-nothing promise wherever it runs:

- **`db().batch(...)` inside an active transaction** composes as a **savepoint scope** — its failure rolls back exactly the batch, and the outer transaction carries on healthy. This is the same composition rule as a [nested `transaction()`](./transactions.md#savepoints--partial-failure-without-losing-the-transaction), and like every scope it runs [one at a time](./transactions.md#one-scope-at-a-time): batches under `Promise.all` inside one transaction are refused.
- **`trx.batch(statements)`** on the transaction handle is the explicit spelling: a savepoint-scoped statement list, with **no options parameter by design** — a savepoint scope cannot retry or change the transaction's modes, so what cannot be honoured cannot be asked for.

```typescript
import { db } from 'voltis/database';

await db().transaction(async (trx) => {
    await trx.insert('insert into audits (note) values (:note)', { note: 'import start' });

    await trx.batch([
        ['delete from import_staging where imported = true'],
        ['update import_staging set attempts = attempts + 1'],
    ]);
});
```

---

## `atomic: false` — the non-transactional list

Some statements refuse to run inside a transaction block — `create index concurrently`, `vacuum` — and some scripts need a session more than they need atomicity. `atomic: false` runs the list sequentially on **one held connection** with no transaction around it:

```typescript
import { db } from 'voltis/database';

await db().batch([
    ['create index concurrently idx_orders_created on orders (created_at)'],
], { atomic: false });
```

The contract, stated plainly:

- **One connection for the whole list** — which is what lets a temp-table script work: `create temp table`, the inserts into it, and the reads from it all share the session. The state does not outlive the batch: a non-atomic batch marks its session dirty, and the pool's [release hygiene](./pooling.md#session-hygiene-at-release) wipes temp tables, session `SET`s and their kin before the connection serves anyone else (`pool.resetSessionOnRelease`, default `"auto"`).
- **The first failure stops the list, and everything before it is already applied** — that is what non-atomic means. The thrown error's own statement text identifies where the list stopped; nothing after it ran.
- **Transaction options cannot combine with it.** `atomic: false` beside `isolation`, `retries`, or any other transaction option throws [`TransactionOptionsInvalidError`](./errors.md#transactionoptionsinvaliderror) naming the option — without a transaction there is no span for it to apply to.
- **Inside an active transaction, `atomic: false` has no meaning of its own** — the statements join the transaction like every ambient statement, and atomicity is the transaction's.
- The honest counterpart: `create index concurrently` in an **atomic** batch fails with the server's own `25001` — the framework never sniffs your SQL to stop you; the server's answer is the truthful one.

---

## Routing, and the edges

- A batch is **write-natured**: it routes to the write side, and sticky read-your-writes is flagged once for the request — exactly like the write verbs. On a pinned view the pin applies with one asymmetry: `db().write.batch(...)` runs as any write, but a **read-pinned atomic batch requires `readOnly: true`** — the default batch IS a transaction, and a write-mode transaction pinned to the read side is refused loudly (the working spellings are `db().read.batch(statements, { readOnly: true })`, or `{ atomic: false }`, which is non-transactional and routes to the read side normally). Inside an active transaction the call composes as a savepoint scope and the pin question never arises.
- **An empty list returns `[]` without touching a socket** — but its options are still validated first, and inside an ambient transaction the usability guard still runs: option validity is data-independent, so `atomic: false` beside a transaction option, or an invalid option value, refuses on an empty list exactly as it would on a full one — and `batch([])` joining an aborted or settled transaction throws the typed error rather than resolving in silence. An atomic `batch([])` joining a transaction also runs a full batch's savepoint-scope check: from outside an open savepoint scope it is refused with [`SavepointScopeConflictError`](./errors.md#savepointscopeconflicterror), as a full batch is ([one scope at a time](./transactions.md#one-scope-at-a-time)). Beside the unit of work's flush, which a full batch would wait for, an empty one returns `[]` at once. Generated statement lists are legitimately empty sometimes; an empty script is a no-op, not an error.
- A slow statement inside a batch logs through the ordinary [slow-query warning](./monitoring.md#slow-query-logging) — batch statements are bound, so their text is safe to log.

---

## Choosing the tool

| You have… | Reach for |
|---|---|
| Statements around **your own code** — reads feeding decisions, conditional writes | [`transaction()`](./transactions.md) |
| A **fixed list of statements**, no logic between them | `batch()` — atomic by default |
| **Typed writes** over declared tables — many rows in one `insert`, an upsert, a `merge` from a values list | The [query builder](./query-builder/writing.md): `insert(users).values(rows)`, [`onConflict` and `merge`](./query-builder/upserts-and-merge.md) — one statement, every value bound |
| **Rows or entities your code loaded and changed** — edits, new rows, removals | A repository's staging verbs and `commit()` — [The unit of work](./orm/unit-of-work.md) |
| A **large read** to walk without holding it in memory | [`chunk()`](./query-builder/chunking.md) for keyset batches, [`stream()`](./query-builder/streaming.md) for a server-side cursor |
| Statements Postgres **refuses inside a transaction** (`create index concurrently`, `vacuum`) | `batch(..., { atomic: false })` |
| **Opaque multi-statement text** you did not write — a vendor script, a dump restore | [`unsafeRaw()`](./running-queries.md#the-last-resort--unsaferawsql) — the last resort |

---

## Related

- [Transactions](./transactions.md) — the machinery an atomic batch runs on: options, savepoint composition, retry, and the settlement guarantees.
- [Running queries](./running-queries.md) — the single-statement verbs, the parameter rules every batch entry follows, and the `unsafeRaw` last resort.
- [Errors](./errors.md) — `QueryExecutionError` for a failing statement, `TransactionOptionsInvalidError` for option misuse, and the redaction guarantees.
- [Read/write splitting](./read-write-splitting.md) — where a write-natured batch routes, and what sticky means for the rest of the request.
- [Pooling](./pooling.md) — the held-connection story behind both batch modes.
- [Query builder](./query-builder/index.md) — the typed alternative for writes you build rather than script, and for reads too large for one result.
- [The unit of work](./orm/unit-of-work.md) — staging and `commit()`, for rows and entities your code loaded and changed rather than statements it lists.
