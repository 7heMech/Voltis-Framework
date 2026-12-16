# Running queries

The query verbs are the module's direct-SQL surface: you write the SQL, Voltis binds the parameters, routes the statement to the right connection side, and hands back honestly-typed results. This is a deliberate, permanent layer — full control over the statement text, with none of the string-splicing risk. When you would rather have the statement typed from a declared table — every column with its operators, every row with its shape, checked before the query runs — reach for the [query builder](./query-builder/index.md) instead; the two compile to the same statement and mix freely.

Every verb takes the statement text and an optional parameters argument. Named parameters (`:name` + an object) are the house style; positional (`$1` + an array) is fully supported. Either way, **values always travel as bound parameters** — they are never spliced into the SQL text.

---

## The three surfaces

The same verbs exist in three places, backed by the same objects:

```typescript
import { DB, db } from 'voltis/database';

// The static facade — reads cleanly anywhere.
const users = await DB.select('select * from users where active = :active', { active: true });

// The function helper — the same call on the default connection,
// or a named one: db('analytics').
const sameUsers = await db().select('select * from users where active = :active', { active: true });
```

```typescript
// Illustrative — constructor injection, when a class prefers explicit DI.
import { DatabaseConnection, type DatabaseRow } from 'voltis/database';

export class UserDirectory
{
    public constructor(private readonly database: DatabaseConnection)
    {
    }

    public async activeUsers(): Promise<readonly DatabaseRow[]>
    {
        return this.database.select('select * from users where active = :active', { active: true });
    }
}
```

An injected `DatabaseConnection` is the default connection; inject `DatabaseManager` when a class needs named ones. All three surfaces share one backing instance per connection, so behaviour is identical — see [Facades & helpers](../core-concepts/facades-and-helpers.md#when-to-use-one) for the general guidance on choosing.

---

## Reads

Read verbs route to the read side when the connection declares one, and to the single pool otherwise. See [Read/write splitting](./read-write-splitting.md).

### `select(sql, parameters?)`

Rows back, always an array:

```typescript
const rows = await DB.select('select id, email from users where created_at > :since', { since });
// → readonly DatabaseRow[] — [] when nothing matches
```

### `selectOne(sql, parameters?)`

The first row, or `null` — never a throw:

```typescript
const user = await DB.selectOne('select * from users where id = :id', { id: 42 });

if (user === null)
{
    // No such user — a legitimate outcome, typed as such.
}
```

### `scalar(sql, parameters?)`

The first column of the first row — for counts, existence checks, single settings:

```typescript
const total = await DB.scalar<number>('select count(*)::int from users');
// → 12
```

`scalar()` **throws `EmptyResultError`** when the query produces no rows (and equally over a row with no columns) — a single value was promised, and none exists. A read that may legitimately match nothing belongs on `selectOne()`. A genuine SQL `NULL` in the cell is a value, not an absence: it comes back as `null` without throwing. The builder's twins are [`value(expression)`](./query-builder/reading.md#terminals) — the same one-value contract, the same `EmptyResultError` — and `firstOrFail()`, which throws `RecordNotFoundError` when no row matches.

"First column" means the statement's **own projection order**, read from the server's column metadata — so a projection whose names are integer-like (`select "2024", "2023" from totals`) still yields the `"2024"` cell, even though JavaScript object keys enumerate those ascending. And the promise is enforced: when the first column's **name recurs** in the projection (`select a.id, b.id …`), `scalar()` throws [`AmbiguousColumnError`](./errors.md#ambiguouscolumnerror) rather than answer with the wrong cell — duplicate names collapse to one key per row object (the last occurrence wins), so the first column's value is unrecoverable by the time the driver has built the row. Alias distinctly instead: `select a.id as author_id, b.id as book_id`.

Row reads (`select()`, `selectOne()`) deliberately carry no such guard — `select a.*, b.*` is everyday join SQL, harmless when you read distinct keys. There the collapse is simply an edge to know: one `id` key per row, the last occurrence — alias distinctly whenever the difference matters.

The `::int` cast above matters: `count(*)` is a Postgres `int8`, which arrives as a **string** by design. See [Values and types](./values-and-types.md#the-postgres-type-map).

---

## Writes

Write verbs route to the write side — always.

> **These verbs also take a declared table.** `insert` / `update` / `delete` are overloaded: given SQL text they run it and return a count, as below; given a `table()` declaration they return the typed query builder instead — `db().insert(users).values({ … })` ([Writing](./query-builder/writing.md)), with `onConflict` and `merge` on [Upserts and merge](./query-builder/upserts-and-merge.md). `db().from(...)` ([Reading](./query-builder/reading.md)), `db().with(...)` ([Composing queries](./query-builder/composing-queries.md)), `db().merge(...)` and `db().truncate(...)` are builder-only entry points beside them, and the same seven exist on `DB`, on a named connection and on a transaction handle (`trx.from(users)`). Both forms compile to the same statement and route identically. One asymmetry to know: the SQL-text verbs run exactly what you wrote, while a builder `update` or `delete` with no `where` is refused with `UnrestrictedWriteError` unless you call `allowUnrestricted()` — see [Writing](./query-builder/writing.md#the-unrestricted-write-guard).

### `insert(sql, parameters?)` / `update(sql, parameters?)` / `delete(sql, parameters?)`

Each returns the server-reported affected row count:

```typescript
const created = await DB.insert('insert into users (email) values (:email)', { email });
// → 1

const renamed = await DB.update('update users set name = :name where id = :id', { name, id });
// → however many rows matched

const removed = await DB.delete('delete from invitations where expires_at < now()');
// → 0 is a genuine "nothing to delete"
```

A genuine `INSERT` / `UPDATE` / `DELETE` always carries a server count. If you run a statement class that reports no count through these verbs, they return `0` to keep their numeric contract — `statement()` below is the surface that distinguishes "zero rows" from "no count reported".

### `insertReturning(sql, parameters?)` / `updateReturning(sql, parameters?)` / `deleteReturning(sql, parameters?)`

Rows back from a write — Postgres's `RETURNING` made first-class:

```typescript
const [created] = await DB.insertReturning(
    'insert into users (email) values (:email)',
    { email: 'ada@example.com' }
);
// → { id: "1", email: "ada@example.com", … } — `returning *` appended for you

const archived = await DB.deleteReturning('delete from drafts where stale = true returning id');
// → your own clause is respected: only `id` comes back
```

The append rule, exactly: `returning *` is appended on a fresh line (so a trailing `--` comment can never swallow it), after stripping **one** trailing semicolon — but only when **both** halves hold: the statement has **no top-level** `returning` clause of its own, **and** its top-level command is not `select`, `values` or `table`, the commands that return rows by their nature and cannot carry the clause. `insert`, `update`, `delete` and `merge` are the commands that carry it; any other command gains the clause too, so a statement that cannot carry it fails loud at the server rather than handing an unread write back as zero rows. A `returning` you write yourself — any case — is respected; write `returning id, email` to narrow the columns. The check is a real lexical scan, not a substring match: it tracks parenthesis depth (the word `returning` inside a string literal, a comment, or a quoted identifier never counts) and resolves the top-level command through any leading `with …` chain — a CTE (**common table expression**), Postgres's syntax for naming a subquery and reading from it in the same statement. That makes **both** data-modifying-CTE idioms first-class:

```typescript
// The CTE body's returning sits below the top level, so the outer
// INSERT still gains its own `returning *` — the inserted rows come back:
const moved = await DB.insertReturning(
    'with moved as (delete from old_rows where stale returning *) insert into archive select * from moved'
);

// The read-back idiom: the top-level command is a SELECT, which cannot
// carry returning — the statement runs exactly as written and the
// select hands the CTE's rows back:
const created = await DB.insertReturning(
    'with ins as (insert into users (email) values (:email) returning id) select * from ins',
    { email: 'ada@example.com' }
);
```

Why these exist as separate verbs: a `RETURNING` statement is a **write** that produces rows. Run it through `select()` on a split connection and it would route to a read replica — the `…Returning` verbs keep it correctly write-routed. The `…Returning` verbs behave identically: none checks that the statement's command matches its name, so pick the one that reads best at the call site.

### A hand-written `MERGE`

A `MERGE` you write as SQL text runs through the same verbs:

- **No rows back:** run it through `statement()`, which routes to the write side and returns `number | null` (below).
- **Rows back:** run it through a `…Returning` verb. `merge` is a command that carries `RETURNING`, so the verb appends `returning *` when your statement has no top-level `returning` of its own, and keeps one you wrote, such as `returning merge_action(), id`.

```typescript
import { DB } from 'voltis/database';

const changed = await DB.updateReturning(
    `merge into stock using incoming on stock.sku = incoming.sku
     when matched then update set quantity = incoming.quantity
     when not matched then insert (sku, quantity) values (incoming.sku, incoming.quantity)
     returning merge_action() as action, stock.sku`
);
// → rows with `action` ('INSERT' or 'UPDATE') and `sku`
```

The [query builder's `merge()`](./query-builder/upserts-and-merge.md) is the better tool whenever the target is a declared table: its arms are typed against the table's columns, `mergeAction()` is typed `'INSERT' | 'UPDATE' | 'DELETE'` in the returned row, the source binds every value, and no SQL text is written by hand. Voltis requires PostgreSQL 18 or later, so `MERGE`, its `RETURNING` clause, `WHEN NOT MATCHED BY SOURCE` and `merge_action()` are all available without a version check.

---

## Parameters

### Named parameters — the house style

`:name` placeholders bind from an object:

```typescript
await DB.select(
    'select * from orders where tenant_id = :tenantId and status = :status',
    { tenantId: 7, status: 'open' }
);
```

The rules, all enforced at compile time (before anything reaches the server), each failing with `SqlCompilationError`:

- **A repeated `:name` binds once.** `where tenant_id = :tenantId and parent_tenant = :tenantId` compiles to one `$1` used twice — the value travels a single time.
- **Every placeholder must have a key.** An unmatched `:name` fails, listing the keys you *did* provide — key names only, never values.
- **Every key must have a placeholder.** An unused key fails too: a silently-ignored parameter is almost always a typo'd placeholder.
- **`undefined` is not a value.** Use `null` for SQL `NULL`; an `undefined` named value fails loudly. See [Values and types](./values-and-types.md#the-value-domain).
- **A string must be storable as written.** A string holding a lone surrogate — half of a UTF-16 pair, with no UTF-8 form — or a NUL character, which PostgreSQL stores in no text, fails naming the parameter, alone, inside an array or inside a JSON document. See [Values and types — Unicode and encoding](./values-and-types.md#unicode-and-encoding).

### Positional parameters

`$1`-style placeholders bind from an array, and the statement text passes through verbatim:

```typescript
await DB.select('select * from orders where tenant_id = $1 and status = $2', [7, 'open']);
```

An `undefined` element — including the hole in `[1, , 3]` — fails loudly, naming the position, and so does a string holding a lone surrogate or a NUL.

### One mode per statement

The parameters argument's shape picks the mode: an array is positional, an object is named. A statement that mixes `$n` placeholders with named mode fails with `SqlCompilationError` — pass an array to bind positionally, or use only `:name` placeholders with an object. With no parameters argument at all, the text passes through verbatim and binds nothing (a literal `:name` in such a statement is left alone).

### What counts as a `:name` placeholder

The compiler runs a real SQL scan, not a regex over raw text. A `:name` is only a placeholder in live SQL — never inside:

- string literals (`'…'`, including `E'…'` escapes and `$$dollar-quoted$$` strings),
- `--` line comments and `/* … */` block comments (nested included),
- double-quoted identifiers.

`::` is always the cast operator — `:status::text` reads as the `:status` parameter cast to `text`, and a cast never creates a phantom parameter. A placeholder name starts with an ASCII letter or underscore, followed by letters, digits, and underscores.

**One documented edge:** Postgres's array-slice syntax collides with the placeholder grammar — in `arr[1:n]`, the `:n` reads as a named parameter. Write the slice spaced (`arr[1 : n]`), or use positional mode for that statement.

**No `?` placeholders — deliberate.** `?` is a real Postgres operator (jsonb key-existence, among others), so rewriting `?` to `$n` is inherently ambiguous. Voltis never rewrites it: use `:name` or `$n`.

---

## Everything else — `statement(sql, parameters?)`

DDL, maintenance, and any statement that isn't a read or a counted write:

```typescript
await DB.statement('create index concurrently idx_orders_status on orders (status)');
// → null — this statement class reports no count

await DB.statement('update orders set status = :to where status = :from', { to: 'open', from: 'new' });
// → the count, when the server reports one; 0 is a genuine zero
```

`statement()` returns `number | null` and keeps the distinction honest: `number` means the server reported an affected count (`0` is a genuine zero), `null` means this statement class reports no count at all. Absence never encodes meaning — `0` and "not reported" are different answers.

---

## Statement lists — `batch(statements, options?)`

A stacked script's ergonomics without its risk: `batch()` takes a **list of single statements** — each with its own bound parameters — and runs them in order, each through the extended protocol. Atomic by default (the list is one transaction), with per-statement results back:

```typescript
await db().batch([
    ['create table if not exists import_staging (id int primary key, payload jsonb not null)'],
    ['truncate import_staging'],
    ['insert into import_staging (id, payload) values (:id, :payload)', { id: 1, payload }],
]);
```

The full contract — the options, `atomic: false` for statements Postgres refuses inside a transaction, composition with transactions, and the result shape — lives on [Batch statements](./batch.md).

---

## The last resort — `unsafeRaw(sql)`

Executes text **verbatim**, with **no parameter binding**, multi-statement scripts allowed:

```typescript
// A multi-statement script you RECEIVED rather than wrote — a vendor
// extension's setup file, a dump-style restore — run as-is, in one
// round trip:
await DB.unsafeRaw(await Bun.file('./database/vendor/pg_partman_setup.sql').text());

// A PL/pgSQL anonymous block: DO takes no bind parameters by design,
// so raw text is the only way to run one. (Postgres has no
// `create role if not exists` — this guard is the classic idiom.)
await DB.unsafeRaw(`
    do $$
    begin
        if not exists (select from pg_roles where rolname = 'reporting') then
            create role reporting;
        end if;
    end
    $$;
`);
```

Note what both examples have in common: **nothing is interpolated into the text**. The file's contents and the `DO` block are complete, static scripts — the moment a runtime value needs to travel into the SQL, this is the wrong tool and a bound statement (a verb, a template, a [`batch()`](./batch.md) entry) is the right one.

The name is the warning: anything interpolated into this string is your injection surface. **A statement list you control belongs on [`batch()`](./batch.md)** — binding and single-statement enforcement for every entry, atomicity on top. What genuinely needs `unsafeRaw` is text that cannot *be* a statement list: an opaque vendor-supplied SQL script, a dump-style restore blob — multi-statement text you receive rather than write. It returns `void`: no rows, no count. It routes to the write side, and a pinned view's pin still applies.

It is also the **only surface that accepts multi-statement text**. Every other verb — the `sql` tag and every batch entry included — runs the extended query protocol, pinned per statement (zero-parameter statements included), so stacked `a; b` text through them fails loud with [`QueryExecutionError`](./errors.md#queryexecutionerror): the server refuses multiple commands in a prepared statement and executes **neither**. A trailing semicolon is fine — only genuine stacking is refused. That containment is deliberate defence in depth: even a hand-built string that should have used binds cannot smuggle a second statement through the single-statement verbs. One logging consequence of the same property: a slow `unsafeRaw` reports its duration with the statement text [withheld from the log](./monitoring.md#slow-query-logging) — the text is the one place this path can carry live values.

---

## Other connections

Every verb so far ran on the default connection. Named connections get the identical surface:

```typescript
const events = await db('analytics').select('select * from events where day = :day', { day });
```

Connections are constructed lazily and cached by name; naming one that isn't configured throws `UnknownConnectionError` listing the names that are. See [Connections](./connections.md) for the full story — including using named entries under a `default: null` config.

---

## Related

- [Tagged templates](./tagged-templates.md) — the `sql` tag: the same execution path with interpolation-based binding and a lazy, composable handle.
- [Query builder](./query-builder/index.md) — the typed alternative: statements built over `table()` declarations, compiled to the same `CompiledStatement` these verbs run.
- [Upserts and merge](./query-builder/upserts-and-merge.md) — the builder's `merge()`, with typed arms and `mergeAction()`, in place of a hand-written `MERGE`.
- [Values and types](./values-and-types.md) — what the bound values may be, and exactly what each Postgres type arrives back as.
- [Read/write splitting](./read-write-splitting.md) — how the verbs' read/write nature becomes a routing decision, and how to pin it.
- [Connections](./connections.md) — named connections, lazy construction, and what a connection actually is.
- [Errors](./errors.md#query-time-errors) — `QueryExecutionError`, `EmptyResultError`, `SqlCompilationError`, and the redaction guarantees.
