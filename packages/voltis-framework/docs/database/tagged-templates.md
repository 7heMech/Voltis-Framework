# Tagged templates

The `sql` tag is the module's flagship query form: SQL that reads like SQL, where **every interpolation becomes a bound parameter by construction**. There is no way to hold it that splices a value into the statement text — the safety is structural, not disciplinary.

```typescript
// Illustrative — assumes a userId and a since date in hand
import { db } from 'voltis/database';

const user = await db().sql`select * from users where id = ${userId}`.first();

const recent = await db().sql`
    select id, email from users
    where created_at > ${since} and active = ${true}
`;
```

The tag returns a **lazy handle** — nothing executes until you consume it — and the handle is composable: interpolate one into another and the compiler splices it inline, renumbering its binds. `DB.sql` is the same tag on the static facade.

---

## What an interpolation becomes

Some kinds of interpolation are recognised structurally; **everything else is a bound value**:

| You interpolate | It becomes |
|---|---|
| Any `DatabaseValue` — string, number, bigint, boolean, `null`, the datetime primitives (`Instant`, `LocalDate`, `LocalDateTime`, `LocalTime`), `Date`, `Uint8Array`, plain object | A bound `$n` parameter. |
| An **array** | **One** bound Postgres array parameter — pair it with `any(...)`, it is never expanded into an IN-list. |
| `identifier('column_name')` | An escaped identifier spliced into the text — never bound, never raw. |
| Another (unconsumed) `sql` handle | Its text spliced inline, its binds renumbered into this statement. |
| A **select builder** — `db().from(users).where(…)` | Its compiled statement spliced inline as a subquery, its binds renumbered into this statement. A lock clause it carries rides the top-level command and is judged where the template executes (see [Locking reads](./query-builder/locking.md)). A select whose `with()` member writes is spliced unchecked: the server runs it only at the top of the statement ([Composing queries — Data-modifying CTEs](./query-builder/composing-queries.md#data-modifying-ctes)). A builder that binds an **encrypted column's** value is refused — the template path never encrypts. A select over a table with the `softDeletes` option carries its soft-delete filter ([Query builder — Soft deletes](./query-builder/soft-deletes.md#raw-sql-and-tagged-templates)). |
| A `table()` or `alias()` reference | The escaped, schema-qualified name — `"users"`, `"app"."users"`, `"users" as "u"` for an alias. The bare name reads every row: no soft-delete filter is added. |
| A column — `users.email` — or any builder expression | Its SQL, qualified by the table's alias: `"users"."email"`; values inside an expression stay bound. |
| A column set — `users.$except(users.settings)` | A comma-separated select list of the remaining columns; a set that holds an encrypted column, or excludes every column, is refused. |
| A named query — `select.as('recent')` — or a `valuesSource(...)` list | A row source: the subquery (or `values` list) with its alias, ready for a `from` or `join`. |
| `undefined` | A loud `SqlCompilationError` — use `null` for SQL `NULL`. |

```typescript
const emails = ['ada@example.com', 'grace@example.com'];
const matched = await db().sql`select * from users where email = any(${emails})`;
// One bind: the whole array travels as a single Postgres array value.
```

Values follow the same domain and type map as the verbs — see [Values and types](./values-and-types.md). The **write builders** (`insert` / `update` / `delete` / `merge` / `truncate`) do not splice: interpolating one is refused as "not a database value" — run a write through its own `execute()`, or name it as a data-modifying CTE with the builder's `with()` ([Composing queries](./query-builder/composing-queries.md#data-modifying-ctes)).

---

## Dynamic identifiers — `identifier(name)`

Column and table names cannot be bound parameters — the server needs them at parse time. Interpolating a plain string would bind it (and produce SQL comparing a column *to a string*), so dynamic identifiers go through `identifier()`. A name the schema already declares needs none of this — interpolate the column reference (`${users.email}`) or the table (`${users}`) and it writes its own escaped identifier; `identifier()` is the escape hatch for a name no declaration carries:

```typescript
// Illustrative — assumes a userInput string from the request
import { db } from 'voltis/database';

const sortColumn = userInput === 'email' ? 'email' : 'created_at';

const sorted = await db().sql`
    select * from users order by ${db().identifier(sortColumn)} desc
`;
// → order by "email" desc — escaped, never bound, never raw
```

`identifier()` escapes through the dialect: each name is double-quoted with embedded quotes doubled, and **dots qualify** — `identifier('billing.invoices')` renders `"billing"."invoices"`. It rejects what no engine can represent: an empty name, a name containing a NUL, or a dotted name with an empty segment (`'users.'`) — each a loud `SqlCompilationError` at compile time.

Even escaped, an identifier changes what the statement *does* — keep the allow-list pattern above rather than passing user input straight through.

---

## The lazy handle

The tag returns a handle — `PendingQuery<Row>`, [nameable in your own signatures](#typing-composition-helpers) — implementing `PromiseLike` over the rows, with a small consumption surface:

```typescript
const pending = db().sql<UserRow>`select * from users where active = ${true}`;

const rows = await pending;              // all rows — readonly UserRow[]
const first = await pending.first();     // first row, or null
```

```typescript
// value() — the single-value read, like scalar():
const total = await db().sql`select count(*)::int from users`.value<number>();

// affected() — the honest count surface, like statement():
const changed = await db().sql`update users set active = ${false} where last_seen_at < ${cutoff}`
    .affected();
// → number when the server reports a count, null when the statement class has none
```

The semantics that make the handle safe to pass around:

- **Lazy.** Creating a handle executes nothing — no pool acquire, no socket, no compile. Execution starts at the first consumption.
- **Single-flight and memoised.** The first consumption executes; every later consumption — `await` it twice, call `first()` after `await` — shares the same memoised outcome. **Rejection included**: a failed write is never silently re-run by a second look at the handle.
- **`value()` throws `EmptyResultError`** over zero rows (and a zero-column row), and [`AmbiguousColumnError`](./errors.md#ambiguouscolumnerror) when the first column's name recurs in the projection — same contract as `scalar()`, [rules and rationale there](./running-queries.md#scalarsql-parameters).
- **Failures are rejections, never sync throws.** Even a compile-time problem (an `undefined` interpolation) surfaces as a rejection at consumption — a thenable must never throw synchronously.
- **The row type parameter is a typed lens**, exactly as on the verbs — it asserts, nothing validates. See [Typing your rows](./values-and-types.md#typing-your-rows).
- **A handle cannot run while the transaction's stream is open.** One cursor at a time per transaction: consuming a handle inside a `transaction()` callback while a `stream()` opened on that transaction is still open throws [`TransactionStreamOpenError`](./errors.md#transactionstreamopenerror) — finish or `close()` the stream first. See [Streaming](./query-builder/streaming.md#streams-inside-a-transaction).
- **A handle written inside a transaction belongs inside it — and BINDS to it.** The session active at creation is captured, so a handle created in a `transaction()` callback — via `trx.sql` or `db().sql` — but consumed after settlement throws [`TransactionSettledError`](./errors.md#transactionsettlederror) rather than silently running outside the transaction it was written in. A handle created outside any transaction joins whatever is ambient when it is consumed. Consume your queries inside the callback; see [Transactions](./transactions.md#ambient-participation--everything-inside-joins).

---

## Inspecting without executing — `toStatement()`

`toStatement()` compiles the handle to its wire form — `{ text, parameters }` — without executing, for logging, debugging, and tests:

```typescript
const pending = db().sql`select * from users where id = ${42}`;

pending.toStatement();
// → { text: "select * from users where id = $1", parameters: [42] }
```

It compiles fresh on every call and does not consume the handle — the query is still lazy, still unexecuted. The builder's counterparts are `toSql()` (the same `{ text, parameters }` form) and `toDebugSql()` (values rendered inline for reading); a handle has `toStatement()` only. See [Inspecting and explaining](./query-builder/debugging.md).

---

## Composition

An unconsumed handle doubles as a fragment: interpolate it into another template and it splices inline, binds renumbered automatically:

```typescript
const activeOnly = db().sql`active = ${true}`;

const users = await db().sql`
    select * from users where ${activeOnly} and created_at > ${since}
`;
// Compiles to one statement: … where active = $1 and created_at > $2
```

This is the building block for conditional SQL — assemble the fragments, interpolate them once:

```typescript
const visibilityFilter = includeDrafts
    ? db().sql`status in ('published', 'draft')`
    : db().sql`status = ${'published'}`;

const posts = await db().sql`select * from posts where ${visibilityFilter} order by created_at desc`;
```

Splicing is by structure, not string concatenation — a fragment's *values* stay bound parameters through every level of nesting. The same fragment interpolated twice contributes its binds twice, and renumbering is handled for you.

---

## Typing composition helpers

Everything the tag hands around is nameable: `PendingQuery<Row>` (the handle), `IdentifierFragment` (what `identifier()` returns), and `SqlInterpolation` (the whole domain a `${…}` accepts) are exported as **types** from `voltis/database` — type-only on purpose, because instances always come from `sql` and `identifier()` themselves:

```typescript
// Illustrative — assumes a since date in hand
import { db } from 'voltis/database';
import type { IdentifierFragment, PendingQuery } from 'voltis/database';

type PostRow = { id: string; title: string };

// An explicit return type on a fragment-building helper — the default
// row lens (`PendingQuery` alone) fits a fragment that is only ever
// spliced, never consumed:
function publishedBefore(cutoff: Date): PendingQuery
{
    return db().sql`published_at < ${cutoff}`;
}

// A parameter carrying a dynamic identifier, a return type naming the
// handle the caller consumes:
function postsOrderedBy(column: IdentifierFragment, cutoff: Date): PendingQuery<PostRow>
{
    return db().sql<PostRow>`
        select id, title from posts
        where ${publishedBefore(cutoff)}
        order by ${column}
    `;
}

const posts = await postsOrderedBy(db().identifier('title'), since);
// → readonly PostRow[]
```

`SqlInterpolation` is the one to reach for when a helper accepts *anything* an interpolation accepts — a value, a fragment, or an identifier — rather than one specific shape.

---

## Routing — tagged SQL is a write

Templates are **never parsed to guess intent**: on a split connection, a tagged statement routes to the **write side** regardless of its text — even with zero interpolations, `` db().sql`select 1` `` is treated as a potential write. This is the deliberate asymmetry with the verbs, whose names declare their nature — and with the query builder, which derives the nature from the statement it compiled (a select is a read, a write or a select whose `with()` carries a write is a write). Three surfaces, three answers: the verbs declare, templates always write, builders derive.

Reading from a replica is a three-character pin:

```typescript
const reportRows = await db().read.sql`select * from daily_totals where day > ${since}`;
```

Because the router treats every tagged statement as a potential write, an unpinned template also **flags sticky read-your-writes** for the request — on a split entry, one `` db().sql`select …` `` moves the request's later plain reads onto the primary. The `read` pin above opts out of both the routing and the flag together.

The side is resolved when the handle first *executes* (consumption time), not when it is created. The full priority order — and the sticky mechanics — live in [Read/write splitting](./read-write-splitting.md#tagged-templates-route-write).

---

## Related

- [Running queries](./running-queries.md) — the verb surface: the same execution path with `:name` / `$n` binding instead of interpolations.
- [Values and types](./values-and-types.md) — what an interpolated value may be, and what the rows come back as.
- [Read/write splitting](./read-write-splitting.md) — why the tag routes write, the `read` pin, and sticky read-your-writes.
- [Transactions](./transactions.md) — templates join a transaction ambiently, and the consume-inside-the-callback rule for lazy handles.
- [Composing queries](./query-builder/composing-queries.md) — splicing a select builder into a template, and the builder's own `with()` for the writes a template cannot splice.
- [Expressions](./query-builder/expressions.md#the-sql-fragment) — the `sql` fragment helper: the composing twin of this tag, for a fragment *inside* a builder.
- [Query builder — Soft deletes](./query-builder/soft-deletes.md#raw-sql-and-tagged-templates) — why a spliced select carries its soft-delete filter and a table reference does not.
- [Errors](./errors.md) — `SqlCompilationError` for bad interpolations and identifiers; `QueryExecutionError` for server failures.
