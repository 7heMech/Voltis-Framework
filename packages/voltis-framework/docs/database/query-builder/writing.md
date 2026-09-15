# Writing

`insert(table)`, `update(table)` and `delete(table)` build one typed write statement over a declared table — `db().insert(users).values({ … })`, `db().update(users).set({ … }).where(…)`, `db().delete(users).where(…)`. Each verb exists on `db()`, on a named connection (`db('analytics')`), on the `DB` facade and on a transaction handle (`trx.insert(users)`), and builds the same statement wherever it is called; given SQL text instead of a table, the same verbs run that text as described on [Running queries — Writes](../running-queries.md#writes). `truncate(table, options)` sits beside them.

A write builder is immutable — every method returns a new builder — and never runs itself. `execute()` runs the statement and resolves to the affected row count; `returning()` switches it into a query over the rows it touched. Upserts (`onConflict…`) and `merge` have their own page: [Upserts and merge](./upserts-and-merge.md).

---

## insert

`values(row | rows)` binds one row or many in one statement. The object is typed by the table's `$insert` shape: a column that is neither nullable, nor defaulted, nor serial is required, every other key is optional. A key may hold a plain value — bound under the column's own cast, exactly as a `where` comparand is — or an expression, such as `now()` or a `sql` fragment typed to the column:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, now } from 'voltis/database';

const created = await db().insert(users).values({ email: 'ada@example.com' }).execute();
// → 1 — insert into "users" ("email") values ($1)

const imported = await db().insert(users).values([
    { email: 'ada@example.com', plan: 'pro' },
    { email: 'grace@example.com', name: 'Grace' },
]).execute();
// → 2 — insert into "users" ("email", "plan", "name") values ($1, $2::"plan", default), ($3, default, $4)

await db().insert(users).values({ email: 'linus@example.com', createdAt: now() }).execute();
// → insert into "users" ("email", "created_at") values ($1, now())
```

How the rows become one statement:

- **The column list is every column any row names, in the order first seen.** A row that omits one of them gets `default` in that position, so the database fills the column itself — the rows above bind `plan` for one and `name` for the other, and each leaves the other's column to its default.
- **Every row goes in one `values()` call.** A second `values()` is refused with `QueryBuildError` — `values() — the insert already has its rows; pass every row in one values() call` — and so is a `columns()` after it, in the same words.
- **`undefined` is never a value.** Omitting a key means "the column's default"; `null` means SQL `NULL`; `undefined` is a bug (a missing variable, a typo'd property) and is refused as the row is bound:

  ```
  The query cannot be built: values() sets 'name' to undefined — undefined is never a value: omit the key to leave the column to its default, or bind null
  ```

- **An insert with nothing to insert is refused.** `values([])` fails with `values() needs at least one row`, and a row naming no column (`values({})`) with `values() needs at least one column — an empty row has nothing to insert`. Running an insert that has neither `values()` nor a `columns(...).from(select)` source is refused at `execute()` and at `returning()` with `an insert needs values(...) or columns(...).from(select) before it can run`; inspecting one (`toSql()`) fails as it compiles, with `an insert needs at least one column`.

### `columns(...).from(select)`

`insert … select`: the listed columns are fixed, and a select supplies the rows. The select must produce **exactly the listed columns, by name and in order** — the server inserts positionally. The types require the select's flat row to carry each listed column by name and type; the call then checks that its output keys are exactly the listed property names, in the listed order:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/ArchivedUsersTable.ts
import { integer, now, table, text, timestamptz } from 'voltis/database';

export const archivedUsers = table('archived_users', {
    id: integer().primaryKey(),
    email: text(),
    archivedAt: timestamptz().default(now()),
});
```

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const archived = await db().insert(archivedUsers)
    .columns(archivedUsers.id, archivedUsers.email)
    .from(db().from(users).select(users.id, users.email).where(users.plan.eq('free')))
    .execute();
// → the number of rows inserted
```

```
insert into "archived_users" ("id", "email") select "users"."id" as "id", "users"."email" as "email" from "users" where "users"."plan" = $1::"plan"
```

Listing the columns in one order and selecting them in another is refused, naming both lists: `columns(...).from(select) inserts positionally, so the select must produce exactly the listed columns in order — listed [id, email], selected [email, id]`. `columns()` with nothing listed is refused (`columns() needs at least one column`), as is a column of another table (`columns() takes columns of 'archived_users' — received a column of 'users'`). An encrypted column can never be filled this way — see [Encrypted columns](#encrypted-columns) below.

`execute()` resolves to the affected row count for every insert; `returning()` reads the inserted rows back instead — see [returning()](#returning). What happens when a row collides with an existing one is the `onConflict` family, on [Upserts and merge — Insert … on conflict](./upserts-and-merge.md#insert--on-conflict).

---

## update

`set(values)` takes an object with any subset of the table's columns — the keys of its `$update` shape, every one optional — each holding a plain value, `null` on a nullable column, or an expression over the target (and over any `from()` source) whose declared type is the column's: an expression that may be `null` lands only on a nullable column.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { coalesce, db, sql } from 'voltis/database';

const upgraded = await db().update(users)
    .set({ plan: 'pro', name: null })
    .where(users.id.eq(42))
    .execute();
// → the number of rows updated — update "users" set "plan" = $1::"plan", "name" = $2 where "users"."id" = $3

await db().update(users)
    .set({ name: coalesce(users.name, users.email) })
    .where(users.id.eq(42))
    .execute();
// → update "users" set "name" = coalesce("users"."name", "users"."email") where "users"."id" = $1

await db().update(users)
    .set({ email: sql<string>`lower(${users.email})` })
    .where(users.id.eq(42))
    .execute();
// → update "users" set "email" = lower("users"."email") where "users"."id" = $1
```

A `jsonb` column takes its rewrite expressions here too — `set({ settings: users.settings.setField('theme', 'dark') })` — described on [JSON columns — Rewrites](./json.md#rewrites). What `set()` refuses, each with `QueryBuildError`:

- An empty object: `set() needs at least one column`.
- The same column assigned twice across `set()` calls, or by `set()` and `increment()`: `the update already sets 'plan'`.
- An aliased expression: `an aliased expression cannot be assigned as a value — as('e') names a selected column; assign the expression itself`.
- A query object as a value: `a query object cannot be assigned as a value — a select builder, a named query, a table reference or a tagged fragment is not a value; assign an expression instead (a scalar subquery through single())` — a select becomes a value with `single()`, as on [Composing queries — Subqueries as values](./composing-queries.md#subqueries-as-values).
- `undefined` for a key — the same refusal as `values()`.

An update compiled with no assignment at all — no `set()`, `increment()` or `decrement()` — is refused when the statement compiles, from `toSql()` as much as from `execute()`: `a set clause needs at least one assignment`.

### `increment(column, amount = 1)` and `decrement(column, amount = 1)`

Shorthand for `set column = column + amount` over a **numeric column of the target**. `decrement()` binds the negated amount. The amount must be finite — `NaN` or `Infinity` is refused with `increment() takes a finite amount — received NaN` — and a column of another table (`increment() takes a column of 'team_seats' — received a column of 'users'`) or a non-numeric column (`increment() takes a numeric column — 'email' is not one`) is refused by name. Pair it with `returning(column)` to read the new value in the same round trip:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/TeamSeatsTable.ts
import { integer, table } from 'voltis/database';

export const teamSeats = table('team_seats', {
    teamId: integer().primaryKey(),
    used: integer().default(0),
    capacity: integer(),
});
```

```typescript
// Illustrative — assumes the teamSeats table above
import { db } from 'voltis/database';

const used = await db().update(teamSeats)
    .increment(teamSeats.used)
    .where(teamSeats.teamId.eq(7))
    .returning(teamSeats.used)
    .value();
// → number — update "team_seats" set "used" = "team_seats"."used" + $1 where "team_seats"."team_id" = $2 returning …

await db().update(teamSeats).decrement(teamSeats.used, 3).where(teamSeats.teamId.eq(7)).execute();
// → … set "used" = "team_seats"."used" + $1 …, binding -3
```

### `from(source)` and `where(condition)`

`from(source)` is the join update — `update … from` — taking any source a select's `from()` accepts: a table, an alias of one, a named query or a values list ([Reading — Sources](./reading.md#sources)). Once a source is added, `set()`, `where()` and `returning()` may reference it. `where()` **conjoins**: each call ANDs its condition onto the ones before, and a condition referencing a table outside the update's scope does not type-check:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const promoted = await db().update(users)
    .from(teams)
    .set({ plan: 'pro' })
    .where(users.teamId.eq(teams.id))
    .where(teams.name.eq('core'))
    .returning(users.id, teams.name.as('teamName'))
    .get();
// → readonly { id: number; teamName: string }[]
```

```
update "users" set "plan" = $1::"plan" from "teams" where "users"."team_id" = "teams"."id" and "teams"."name" = $2 returning "users"."id" as "c0", "teams"."name" as "c1"
```

`execute()` resolves to the number of rows updated. An update with no `where()` is refused at execution unless you opt in — see [The unrestricted-write guard](#the-unrestricted-write-guard).

---

## delete

`delete(table)` takes an AND-chained `where()`, `using(source)` for the join delete — `delete … using` — and `returning()` or `execute()`:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, now } from 'voltis/database';

const removed = await db().delete(users)
    .where(users.plan.eq('free'))
    .where(users.createdAt.lt(now()))
    .execute();
// → the number of rows deleted — delete from "users" where "users"."plan" = $1::"plan" and "users"."created_at" < now()

const orphaned = await db().delete(users)
    .using(teams)
    .where(users.teamId.eq(teams.id))
    .where(teams.name.eq('archived'))
    .returning(users.id)
    .pluck();
// → readonly number[] — delete from "users" using "teams" where … returning "users"."id" as "c0"
```

Once `using()` names a source, `where()` and `returning()` may reference it. The same guard as the update's applies: a delete with no `where()` is refused at execution unless `allowUnrestricted()` says the whole table is meant.

---

## returning()

`returning()` switches a write into a query over the rows it touched. With nothing listed it returns the **target's own columns** — one key per declared column, typed as the table's `$row`, never `*` (whose expansion would drag in a `from` or `using` source). With items listed, it takes what `select()` takes — column references, expressions given a key with `.as()`, a whole table reference or a `$except()` set — resolved by the same rules, one output key each, scoped to the target and any joined source; two items on one key are refused (`the returning list lands two items on the output key 'id' — alias one of them`). The result is a flat row keyed by output key.

| Terminal | Resolves to | Over no rows |
|---|---|---|
| `get()` | `readonly Row[]` | `[]` |
| `first()` | `Row \| null` | `null` |
| `firstOrFail()` | `Row` | throws [`RecordNotFoundError`](../errors.md#recordnotfounderror) |
| `value()` | the one returned column of the first row | throws [`EmptyResultError`](../errors.md#emptyresulterror) |
| `pluck()` | `readonly Value[]` — the one returned column of every row | `[]` |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const created = await db().insert(users).values({ email: 'ada@example.com' }).returning().first();
// → { id: number; email: string; name: string | null; … } | null

const id = await db().insert(users).values({ email: 'grace@example.com' }).returning(users.id).value();
// → number — "insert and get the id"

const upgraded = await db().update(users)
    .set({ plan: 'pro' })
    .where(users.teamId.eq(7))
    .returning(users.id, users.email.as('address'))
    .get();
// → readonly { id: number; address: string }[]

const removedIds = await db().delete(users).where(users.plan.eq('free')).returning(users.id).pluck();
// → readonly number[]
```

- **`value()` and `pluck()` take no argument** — unlike the select's `value(expression)` / `pluck(expression)` — and need exactly one returned column: `returning(users.id).value()`. A returning list of two columns, or the bare `returning()`, does not type-check with either, and a JavaScript caller is refused with `value() and pluck() need exactly one returned column — the statement returns 2`.
- **`first()` is `null` when the write touched nothing**; `firstOrFail()` throws `RecordNotFoundError` instead, carrying the compiled `sql`.
- **A `returning()` query is still a write.** It routes to the write side and flags sticky like `execute()` does, and the [unrestricted-write guard](#the-unrestricted-write-guard) runs before its terminals compile — the write's own guard comes before the read terminal's.
- **`as(name)`** names the write as a data-modifying CTE — `db().delete(users).where(…).returning().as('removed')` — for `with()` to read or write from. It runs the write's execution guard at the call, and such a member stands only inside `with()`; the whole shape is on [Composing queries — Data-modifying CTEs](./composing-queries.md#data-modifying-ctes).

Inspection is the same as on any statement: `toSql()`, `toDebugSql()`, `dump()`, `dumpDebugSql()` and `explain()` exist on a write and on its `returning()` query alike — [Inspecting and explaining — Where inspection lives](./debugging.md#where-inspection-lives).

---

## The unrestricted-write guard

An `update` or `delete` that reaches execution with no `where()` clause and no `allowUnrestricted()` is refused with [`UnrestrictedWriteError`](../errors.md#unrestrictedwriteerror) — before the statement compiles, before any socket is touched:

```
Refusing to update every row of 'users': the statement has no where clause. Add where(...) to target rows, or call allowUnrestricted() to state that touching every row is intended.
```

The error carries `verb` (`"update"` or `"delete"`) and `tableName`. The guard is against **forgetting**, not against intent: a `where` you forgot and a `where` you omitted deliberately look identical in SQL, so the deliberate case is written down at the call site instead:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().update(users).set({ plan: 'free' }).execute();
// → UnrestrictedWriteError — no where, no opt-in

const reset = await db().update(users).set({ plan: 'free' }).allowUnrestricted().execute();
// → every row updated — update "users" set "plan" = $1::"plan"

const emptied = await db().delete(users).allowUnrestricted().execute();
// → every row deleted — delete from "users"
```

What the guard does and does not read:

- **Where it fires:** `execute()`, every `returning()` terminal (`get` / `first` / `firstOrFail` / `value` / `pluck`), `returning().as(name)` — naming the write for a CTE commits it to a statement that will run — and `explain({ analyzeAndWrite: true })`, which performs the write it explains.
- **A constant-true `where` is not a guard.** `where(users.id.isNotNull())` on a primary key is a `where` clause and satisfies the check — the builder does not read the condition's meaning, only its presence.
- **Inspection never trips it.** `toSql()`, `toDebugSql()`, `dump()`, `dumpDebugSql()` and a plain `explain()` all answer for a where-less update or delete, so the statement a mistake would have run can always be read.
- **Only `update` and `delete` carry it.** An insert has no `where`, a `merge` is driven by its `on` condition and its arms, and `truncate` states its intent by name.

---

## Conditional clauses

The update and delete builders carry the same conditional and reuse methods as a select — `when(condition, callback)`, `unless(condition, callback)`, `whenPresent(value, callback)`, `whenAbsent(value, callback)`, `pipe(transform)` and `tap(sideEffect)` — under the same rules: `when()` / `unless()` take a boolean and refuse anything else by name (`when() takes a boolean — received number; …`), `whenPresent()` / `whenAbsent()` test for `null` and `undefined` only, and the callback returns a builder of the same kind. They do not exist on an insert, a merge, a `returning()` query or `truncate`.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, now } from 'voltis/database';

type PlanReset = {
    teamId: number;
    onlyNamed: string | null;
    includeRecent: boolean;
};

async function resetPlans(reset: PlanReset): Promise<number>
{
    return await db().update(users)
        .set({ plan: 'free' })
        .where(users.teamId.eq(reset.teamId))
        .whenPresent(reset.onlyNamed, (query, name) => query.where(users.name.eq(name)))
        .unless(reset.includeRecent, (query) => query.where(users.createdAt.lt(now())))
        .execute();
}

// resetPlans({ teamId: 7, onlyNamed: null, includeRecent: true }) compiles to
// → update "users" set "plan" = $1::"plan" where "users"."team_id" = $2
```

`pipe()` is the reuse primitive — a plain function applied to the builder — and it may change the builder's scope: a `from()` inside an update's transform, or a `using()` inside a delete's, widens what the result may reference. `tap()` hands the builder to a side effect (a `dump()`, a log line) and returns it unchanged. The full rules, and how to type a reusable scope, are on [Composing queries — Conditional clauses](./composing-queries.md#conditional-clauses) and [Reusable scopes](./composing-queries.md#reusable-scopes).

---

## truncate

`truncate(table, options?)` empties a table with `truncate table`. The options name the Postgres keywords — `restartIdentity` adds `restart identity` (the table's sequences start over) and `cascade` adds `cascade` (every table with a foreign key to this one is truncated too):

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import type { TruncateOptions } from 'voltis/database';

await db().truncate(users).execute();
// → truncate table "users"

const options: TruncateOptions = { restartIdentity: true, cascade: true };

await db().truncate(users, options).execute();
// → truncate table "users" restart identity cascade
```

- **`execute()` resolves to `void`, not a count** — the server reports no row count for a truncate.
- **`explain()` is refused** with `QueryBuildError` — a rejected promise, as every `explain()` failure is: `a truncate cannot be explained — Postgres plans no TRUNCATE`. `toSql()`, `toDebugSql()`, `dump()` and `dumpDebugSql()` work as on any statement.
- **There is no `where` and no guard.** The verb states the intent; there is nothing to forget.
- **It is write-natured**, routing and flagging sticky like every write below.

---

## Where a write runs

Every write statement — `insert`, `update`, `delete`, `merge` and `truncate`, their `returning()` forms and their `explain({ analyzeAndWrite: true })` included — is **write-natured**: the nature is derived from the statement the builder built, never guessed from its SQL text, and it settles both where the statement runs and what it flags. The statement runs on the **write side** (on an unsplit connection, the single pool) and, on a connection that declares a read side with `sticky` left on, running it **flags sticky read-your-writes** for the current request or command invocation, so the invocation's later reads on this connection stay on the write side and replication lag cannot hide what was just written; an unsplit connection, a connection configured `sticky: false`, and frameless work — a script with no request scope — flag nothing. The full priority order is on [Read/write splitting — How queries route](../read-write-splitting.md#how-queries-route); sticky itself on [Sticky read-your-writes](../read-write-splitting.md#sticky-read-your-writes).

Inside a transaction the same holds: a write in a `transaction()` callback joins the transaction ambiently at `execute()` (or at a `returning()` terminal) and runs on the transaction's one connection, and `trx.insert(users)` is the explicit spelling of the same thing — see [Transactions — Ambient participation](../transactions.md#ambient-participation--everything-inside-joins). Sticky was already flagged when the transaction began on the write side.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    const created = await trx.insert(users).values({ email: 'ada@example.com' }).returning(users.id).value();
    await db().update(users).set({ plan: 'pro' }).where(users.id.eq(created)).execute();   // joins at execute()
});
```

A write builder is **not** something a tagged template accepts as an interpolation. `db().sql` splices a select builder, an expression, a table reference or a named query inline; a write builder, a `returning()` query or a truncate is refused at the type level, and at runtime — as the template compiles — with `SqlCompilationError`:

```
A template interpolation is an instance of a class, not a database value — a bind takes a primitive, null, a datetime primitive, a Date, bytes, an array of these, or a plain object for a JSON column; an ordering, a builder or another class instance would reach the driver serialised as a JSON document.
```

A write named with `returning().as('name')` is a named query and does splice, but a data-modifying statement stands only in a `with` clause, so inlining it anywhere else is refused as the statement compiles: `the named query 'name' is a data-modifying statement — it stands only in a with clause; declare it with with()`. Run a write through its own `execute()` or `returning()`, or head a statement with it through the builder's `with()` — [Composing queries — Data-modifying CTEs](./composing-queries.md#data-modifying-ctes). What a template does accept is listed on [Tagged templates — What an interpolation becomes](../tagged-templates.md#what-an-interpolation-becomes).

---

## Encrypted columns

A column declared `.encrypted()` takes a **plain value** in `values()` and `set()` — its plaintext — and the builder encrypts it at the execution boundary: the compiled statement carries the plaintext bind (so `toSql()` and `toDebugSql()` show what you wrote), and the token replaces it just before the statement leaves the process. `null` on a nullable encrypted column stays SQL `NULL`. A `returning()` that includes the column decrypts it as the rows are assembled.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/JournalsTable.ts
import { integer, serial, table, text } from 'voltis/database';

export const journals = table('journals', {
    id: serial().primaryKey(),
    userId: integer(),
    entry: text().encrypted(),
});
```

```typescript
// Illustrative — assumes the journals table above
import { db } from 'voltis/database';

const entryId = await db().insert(journals)
    .values({ userId: 1, entry: 'a private note' })
    .returning(journals.id)
    .value();
// → insert into "journals" ("user_id", "entry") values ($1, $2) returning "journals"."id" as "c0" — $2 is bound as a token, never as the text

await db().update(journals).set({ entry: 'rewritten' }).where(journals.id.eq(entryId)).execute();
```

Because the database only ever holds ciphertext, nothing the database computes can land in the column:

- **A source expression into an encrypted column is refused.** `set({ entry: journals.entry })`, or any other expression, does not type-check, and a JavaScript caller is refused at the call with `the encrypted column 'entry' of 'journals' takes a plain value, encrypted before it is bound, or excluded() of the same column — any other expression would store whatever the database computes, in the clear`. The one expression admitted is `excluded()` of the same column inside an upsert arm, where the value is the token the statement itself bound ([Upserts and merge](./upserts-and-merge.md#insert--on-conflict)).
- **`columns(...).from(select)` cannot fill one.** The select's rows are stored as the database computes them, so listing an encrypted column is refused at `from()`: `columns(...).from(select) cannot fill the encrypted column 'entry' — the select's rows are stored as the database computes them, never encrypted; insert the rows with values() instead`.

Everything else — the purpose a token is bound to, what a read may do with the column, rotation, the failures — is on [Encrypted columns](./encrypted-columns.md).

---

## Related

- [Upserts and merge](./upserts-and-merge.md) — `onConflict(...)` arms, `excluded()`, `doUpdateFromExcluded()` and `merge` — the writes this page stops short of.
- [Reading](./reading.md#terminals) — the select terminals `returning()` mirrors, and `value(expression)` / `pluck(expression)` in their argument-taking form.
- [Composing queries](./composing-queries.md#data-modifying-ctes) — `returning().as(name)` as a data-modifying CTE, and the conditional clauses and scopes in full.
- [Transactions](../transactions.md) — ambient participation, the transaction handle's own `insert` / `update` / `delete`, and what a write inside a transaction commits with.
- [Running queries — Writes](../running-queries.md#writes) — the SQL-text overloads of `insert` / `update` / `delete` and the `…Returning` verbs beside the builder.
- [Errors — `UnrestrictedWriteError`](../errors.md#unrestrictedwriteerror) — the reference entry for the guard, with its code and fields.
