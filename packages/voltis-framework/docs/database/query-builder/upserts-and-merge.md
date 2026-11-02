# Upserts and merge

Two statements reconcile incoming rows with the rows a table already holds. `insert(...).onConflict(...)` is the **upsert** — Postgres's `insert … on conflict`, which resolves every proposed row to exactly one outcome, inserted or updated or skipped, even under concurrent writers. `merge(target).using(source, on)` is the **set reconciliation** — a join between a source and the target, then one arm per row that updates, inserts, deletes or does nothing, with `mergeAction()` reporting which. This page covers both, and ends with why the builder never spells an upsert as a `merge`.

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table). Both statements are writes: they compile to a `CompiledStatement` like every other verb, route to the write side and flag sticky read-your-writes — see [Writing — Where a write runs](./writing.md#where-a-write-runs).

---

## Insert … on conflict

An insert carries **at most one** `on conflict` clause, added after its rows. The entry points that open it:

| Entry point | Emits | What follows |
|---|---|---|
| `onConflict(...columns)` | `on conflict ("email")` — one or more of the target's own columns; the server infers the arbiter: the unique index over exactly those columns | an arm: `doNothing()`, `doUpdate({ set, where? })` or `doUpdateFromExcluded(...columns?)` |
| `onConflictOnConstraint(name)` | `on conflict on constraint "users_email_key"` — for a constraint the columns alone cannot name | the same arms |
| `onConflictDoNothing()` | `on conflict do nothing` — no target: a conflict with **any** unique or exclusion constraint skips the row | the insert itself, ready for `returning()` or `execute()` |

`onConflict()` takes the target's own columns — a column of another table is refused at the call, exactly as `columns()` refuses it ([Writing — insert](./writing.md#insert)) — and never an encrypted one: randomised ciphertext never collides on a unique index, so the arm would never fire ([Encrypted columns — Anything that compares rows](./encrypted-columns.md#anything-that-compares-rows--querybuilderror)). An identity key is a legitimate target: the arm names the column and sets nothing, so the rule that no write may set a generated column does not reach it. A `do update` arm always has a target, because the server requires one; the bare form exists for `do nothing` alone. A target the server can infer no arbiter for — no unique index over exactly those columns, no constraint of that name — is the server's error, surfacing as [`QueryExecutionError`](../errors.md#queryexecutionerror).

### `doNothing()` and `onConflictDoNothing()`

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// Skip the row when the email is taken — the conflict named
await db().insert(users)
    .values({ email: 'ada@example.com', plan: 'pro' })
    .onConflict(users.email)
    .doNothing()
    .execute();
// → insert into "users" ("email", "plan") values ($1, $2::"plan") on conflict ("email") do nothing

// Skip the row on any conflict — no target named
const created = await db().insert(users)
    .values({ email: 'ada@example.com' })
    .onConflictDoNothing()
    .returning(users.id)
    .first();
// → { id: number } | null — null when the row was skipped
```

- **`execute()` resolves to the number of rows inserted or updated** — a skipped row is not counted.
- **`returning()` hands back only the rows the statement inserted or updated.** A skipped row returns nothing: `first()` is `null`, `get()` is empty. The terminals are the [returning() rules](./writing.md#returning).

### `doUpdate({ set, where })`

The `do update` arm rewrites the conflicting row. `set` is the update shape — plain values, `null`, expressions over the target — plus `excluded(column)`: the row that was **proposed** for insertion, which is how an incoming value reaches the existing row. The optional `where` decides, per conflicting row, whether the update happens at all; it may reference the target's columns and `excluded()`. A generated column has no key in `set`, and one that arrives anyway is refused at the call: `doUpdate({ set }) cannot set 'id' of 'users' — the database generates its value; omit the key and read it back with returning()` ([Generated and identity columns](../schema/generated-and-identity-columns.md#what-a-write-may-not-do)).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, excluded } from 'voltis/database';

// Take the incoming name and plan — but never downgrade an existing pro account
await db().insert(users)
    .values({ email: 'ada@example.com', name: 'Ada', plan: 'pro' })
    .onConflict(users.email)
    .doUpdate({
        set: { name: excluded(users.name), plan: excluded(users.plan) },
        where: users.plan.eq('free'),
    })
    .execute();
```

```
insert into "users" ("email", "name", "plan") values ($1, $2, $3::"plan")
on conflict ("email") do update set "name" = excluded."name", "plan" = excluded."plan"
where "users"."plan" = $4::"plan"
```

- **A `where` that does not hold leaves the row as it is** — neither counted nor returned. `excluded()` is a comparand too: `where: users.createdAt.lt(excluded(users.createdAt))`, with `createdAt` among the supplied values, updates only when the proposal is newer.
- **`excluded()` of an encrypted column compares nothing.** Over the `journals` table from [Encrypted columns](./encrypted-columns.md#declaring), `where: excluded(journals.entry).ne('…')` is refused at the call — `excluded() of the encrypted column 'entry' cannot be compared by value — …` — because the token is random per write, so the test could only bind the plaintext comparand in the clear and answer wrongly; `isNull()` / `isNotNull()` on it remain ([Encrypted columns](./encrypted-columns.md#in-a-query--querybuilderror)).
- **`excluded(column)` is typed by the column it names**, so it lands only on a column of that type. It is meaningful only inside a `do update` arm — its `set` or its `where`. Anywhere else, a select's `where()` or a merge arm included, it is refused when the statement compiles: `excluded() is only meaningful inside an on conflict … do update arm`.
- **`set` follows the update rules** — at least one column, `undefined` never a value, an expression that may be null only on a nullable column — as on [Writing — update](./writing.md#update).
- **An encrypted column accepts a plain value or `excluded()` of the same column, nothing else** (strictly, of any column sealed under the same purpose — in practice the column itself) — the token the statement bound is copied, and no plaintext of the arm's own is written. See [Encrypted columns — What you can do](./encrypted-columns.md#what-you-can-do).

### `doUpdateFromExcluded(...columns?)`

The one-line upsert: `set column = excluded.column` for the listed columns — or, with nothing listed, for **every column the insert supplies** except the conflict columns and the primary key.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// Every supplied column except the conflict column: name and plan
await db().insert(users)
    .values({ email: 'ada@example.com', name: 'Ada', plan: 'pro' })
    .onConflict(users.email)
    .doUpdateFromExcluded()
    .execute();
// → … on conflict ("email") do update set "name" = excluded."name", "plan" = excluded."plan"

// Only the listed column — it must be one the insert supplies
await db().insert(users)
    .values({ email: 'ada@example.com', name: 'Ada', plan: 'pro' })
    .onConflict(users.email)
    .doUpdateFromExcluded(users.name)
    .execute();
// → … on conflict ("email") do update set "name" = excluded."name"
```

The column domain is the insert's **own** column list, and that is the whole design:

- **`excluded.<column>` for a column the insert leaves out holds that column's default**, not a proposed value. Copying every declared column would reset `settings`, `teamId` and `createdAt` on every conflict of an insert that supplied only `email`, `name` and `plan` — so the arm copies only what the insert supplies, and a listed column the insert does not supply is refused.
- **The conflict columns and the primary key are never copied** in the no-argument form: the proposed row's key would move the existing row's. Under `onConflictOnConstraint(name)` the builder cannot know which columns the constraint covers, so only the primary key is left out and a supplied conflict column is copied too — list the columns when that matters.
- **A generated column is never copied.** The insert's own column list cannot hold one — `values()` and `columns()` refuse it — and one named in the argument list is refused at the call, the types refusing it first.
- **The rows come first.** The arm reads the insert's column list, so `values()` or `columns(...).from(select)` must precede `onConflict()`; a `columns(...).from(select)` insert supplies the listed columns.
- **A multi-row insert supplies the union of its rows' columns**, and a row that omits one of them proposes that column's `default` — so the no-argument form copies that default onto the existing row when *that* row conflicts. Supply every column in every row, or list the columns.

The rows can come from a select — the listed columns are what the arm reads:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, text, valuesSource } from 'voltis/database';

const incoming = valuesSource('incoming', { email: text(), name: text() }, [
    { email: 'ada@example.com', name: 'Ada' },
]);

await db().insert(users)
    .columns(users.email, users.name)
    .from(db().from(incoming).select(incoming.email, incoming.name))
    .onConflict(users.email)
    .doUpdateFromExcluded()
    .execute();
```

```
insert into "users" ("email", "name")
select "incoming"."email" as "email", "incoming"."name" as "name" from (values ($1::text, $2::text)) as "incoming"("email", "name")
on conflict ("email") do update set "name" = excluded."name"
```

Every check runs at the call, as a `QueryBuildError` whose message is `The query cannot be built:` followed by the problem:

| Refused | Message |
|---|---|
| The arm before `values()` / `columns(...).from()` | `doUpdateFromExcluded() reads the insert's own column list — call values() or columns(...).from() first` |
| A listed column the insert does not supply | `doUpdateFromExcluded() cannot copy 'name' — the insert does not supply it, so excluded.name would carry the column's default rather than a proposed value; add it to the insert, or set it with doUpdate({ set })` |
| A listed time the table's `timestamps` option stamps, which the insert does not supply | `doUpdateFromExcluded() cannot copy 'createdAt' — the table's timestamps option stamps it, and the insert does not list it, so excluded.created_at would carry the insert's own stamp or the column's default rather than a proposed value; leave it to the stamps, or set it with doUpdate({ set })` |
| Nothing left to copy — every supplied column is a conflict column or in the primary key | `doUpdateFromExcluded() finds no column to update — every column the insert supplies is a conflict column or the primary key; list the columns explicitly` |
| A column of another table | `doUpdateFromExcluded() takes columns of 'users' — received a column of 'teams'` |
| A generated column — the types refuse it first | `doUpdateFromExcluded() cannot set 'id' of 'users' — the database generates its value; omit the key and read it back with returning()` |
| `onConflict()` with no column | `onConflict() needs at least one column — use onConflictDoNothing() for the bare form` |
| `onConflictOnConstraint('')`, or a name containing NUL | `onConflictOnConstraint() needs a non-empty constraint name without NUL characters` |
| A second on-conflict clause on one insert | `an insert takes one on conflict clause` |
| `excluded(x)` where `x` is an expression that is not a column, such as `coalesce(…)` or a `sql` fragment — a JavaScript caller; the types refuse it first | `excluded() takes a column reference` |

### Timestamps and versions in an upsert

On a table with the `timestamps` or `versionColumn` option — the `posts` table on [Writing — Timestamps and versions](./writing.md#timestamps-and-versions) — an upsert's rows are stamped as any insert's, and its `doUpdate()` or `doUpdateFromExcluded()` arm stamps the update time and moves the version on, after the assignments it was given:

```typescript
// Illustrative — assumes the posts table on Writing — Timestamps and versions
import { db } from 'voltis/database';

await db().insert(posts)
    .values({ authorId: 7, title: 'Hello', slug: 'hello', body: 'First post' })
    .onConflict(posts.slug)
    .doUpdateFromExcluded(posts.title)
    .execute();
// → insert into "posts" ("author_id", "title", "slug", "body", "created_at", "updated_at") values ($1, $2, $3, $4, $5, $6)
//   on conflict ("slug") do update set "title" = excluded."title", "updated_at" = $7, "version" = "posts"."version" + $8
```

- **`doUpdateFromExcluded()` copies what the insert wrote**, never the creation time the framework stamped on the proposed row, so a conflict keeps the stored row's `createdAt`. Listing a stamped time the insert does not supply is refused at the call, as in the table above.
- **An arm that sets the update time or the version itself** keeps that value, and nothing is added for it.
- **An insert from a select** stamps its update arm and leaves its rows to the columns' defaults.
- **`withoutTimestamps()`** on the insert stamps nothing, in the rows or the arm, and **`withoutVersioning()`** leaves the arm's version as it is — an insert's rows take the version column's default, or the value a row sets, either way. Either may be called before `onConflict()` or after its arm.

### Returning from an upsert

`returning()` sits after the arm and reads like any write's: the rows the statement inserted **or updated** come back, so a `do update` arm answers "insert, or give me the existing row" in one round trip. Listing the conflict column itself — `doUpdateFromExcluded(users.email)` — sets it to the value it already holds, which is enough for the existing row to count as updated and be returned.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// Insert, or fetch the id of the row that already holds this email — one statement either way
const id = await db().insert(users)
    .values({ email: 'ada@example.com' })
    .onConflict(users.email)
    .doUpdateFromExcluded(users.email)
    .returning(users.id)
    .value();
// → number

// Several rows in one statement — each proposed row resolves on its own
const settled = await db().insert(users)
    .values([{ email: 'ada@example.com', name: 'Ada' }, { email: 'grace@example.com', name: 'Grace' }])
    .onConflict(users.email)
    .doUpdateFromExcluded()
    .returning(users.id, users.email)
    .get();
// → readonly { id: number; email: string }[] — one row per proposal, inserted or updated
```

```
insert into "users" ("email", "name") values ($1, $2), ($3, $4)
on conflict ("email") do update set "name" = excluded."name"
returning "users"."id" as "c0", "users"."email" as "c1"
```

The rows and the arm are one statement, so their parameters count together against the 65,535 one statement can bind, and a statement past that is refused as it compiles ([Writing — insert](./writing.md#insert)).

Under a `do nothing` arm the skipped row is absent from the result: `first()` is `null`, `get()` omits it, and `value()` over a skipped single row throws [`EmptyResultError`](../errors.md#emptyresulterror), exactly as a select's `value()` does over no rows.

---

## merge

`merge(target).using(source, on)` compiles to `merge into … using … on …`. The target is a declared table or an alias of one; the source is any row source — a table, an alias, a named query or a typed values list ([Declaring tables — Typed values lists](../schema/declaring-tables.md#typed-values-lists)); `on` is the join condition and may reference both. A table declared with the `softDeletes` option is refused as the source unless the merge says `withTrashed()`; a named query over it, filtered by its own builder, merges its live rows ([Soft deletes](./soft-deletes.md)). `using()` is the only step between `merge()` and the arms, because a merge needs its source and its join before any arm makes sense — and nothing runs until a terminal. The entry points are `db().merge(users)`, `DB.merge(users)`, a named connection, a transaction handle (`trx.merge(users)`), and `db().with(...).merge(users)` for a merge headed by CTEs ([Composing queries — Data-modifying CTEs](./composing-queries.md#data-modifying-ctes)).

### The arms

| Arm | Holds for | Admits |
|---|---|---|
| `whenMatched(condition?)` | a source row that joined a target row | `thenUpdate(values)`, `thenDelete()`, `thenDoNothing()` |
| `whenNotMatched(condition?)` | a source row that joined no target row | `thenInsert(values)`, `thenDoNothing()` |
| `whenNotMatchedBySource(condition?)` | a target row that no source row joined | `thenUpdate(values)`, `thenDelete()`, `thenDoNothing()` |

A full synchronisation is one arm of each — the target ends up holding exactly the source:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, mergeAction, text, valuesSource } from 'voltis/database';

const incoming = valuesSource('incoming', { email: text(), name: text(), plan: planType }, [
    { email: 'ada@example.com', name: 'Ada', plan: 'pro' },
    { email: 'grace@example.com', name: 'Grace', plan: 'free' },
]);

const outcomes = await db().merge(users)
    .using(incoming, users.email.eq(incoming.email))
    .whenMatched().thenUpdate({ name: incoming.name, plan: incoming.plan })
    .whenNotMatched().thenInsert({ email: incoming.email, name: incoming.name, plan: incoming.plan })
    .whenNotMatchedBySource().thenDelete()
    .returning(users.email, mergeAction())
    .get();
// → readonly { email: string; mergeAction: 'INSERT' | 'UPDATE' | 'DELETE' }[]
```

```
merge into "users" using (values ($1::text, $2::text, $3::"plan"), ($4::text, $5::text, $6::"plan")) as "incoming"("email", "name", "plan")
on "users"."email" = "incoming"."email"
when matched then update set "name" = "incoming"."name", "plan" = "incoming"."plan"
when not matched then insert ("email", "name", "plan") values ("incoming"."email", "incoming"."name", "incoming"."plan")
when not matched by source then delete
returning "users"."email" as "c0", merge_action() as "c1"
```

Every cell of a typed values list is a bound parameter, so a long list counts against the 65,535 one statement can bind, together with the arms' values; a merge past that is refused as it compiles ([Writing — insert](./writing.md#insert)).

The rules of the arms:

- **Arms are repeatable and emitted in the order you add them.** For each candidate row the server sets the match once, then takes the **first** arm whose match and condition hold, and no other — so a conditional arm goes before the unconditional one for the same match, and `thenDoNothing()` keeps rows away from the arms after it. The reverse order is not merely pointless: an arm placed after an unconditional arm of the same match is refused by the server as `unreachable WHEN clause specified after unconditional WHEN clause` (SQLSTATE `42601`, a [`QueryExecutionError`](../errors.md#queryexecutionerror)).
- **A condition narrows an arm** and may reference the target and the source: `whenMatched(users.plan.eq('free')).thenUpdate({ plan: incoming.plan })` emits `when matched and "users"."plan" = $7::"plan" then update set "plan" = "incoming"."plan"` after the `incoming` source above, whose cells take the first six binds.
- **`thenUpdate(values)`** takes the update shape (`$update`): plain values, `null`, and expressions over the target **and** the source. **`thenInsert(values)`** takes the insert shape (`$insert`): plain values and expressions over the source — there is no target row yet — and on a target whose `$insert` has no required key, `thenInsert({})` is `insert default values`. Both follow the write-value rules: `undefined` is never a value, an expression that may be null lands only on a nullable column ([Writing](./writing.md#insert)), and a generated column has no key in either shape — one that arrives anyway is refused naming the arm's call, `thenInsert() cannot set 'id' of 'users' — the database generates its value; omit the key and read it back with returning()`.
- **Each arm offers only its legal actions** — `thenInsert()` exists on `whenNotMatched()` alone, `thenUpdate()` and `thenDelete()` on the other two — so an illegal action is a type error before it is anything else. A JavaScript caller that reaches past the types is refused at the call: `thenInsert() is not an action of a 'when matched' arm`.
- **The join must produce at most one candidate row per target row.** When a target row joins more than one source row, the server uses one candidate and fails the next attempt to modify the same row — a repeated update or delete as a cardinality violation, a repeated insert as a uniqueness violation — so the source's join keys must be unique.
- **A merge with no arm is refused.** At `execute()`, a `returning()` terminal, `returning().as()` or `explain({ analyzeAndWrite: true })`: `a merge needs at least one when arm before it can run`. Inspecting one — `toSql()`, `toDebugSql()`, `dump()`, a plain `explain()` — fails when the statement compiles: `a merge needs at least one when arm`.

Not every merge inserts. A table as the source and a single arm is the natural way to act on the rows a join leaves out:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

// Detach every user whose team row is gone
const detached = await db().merge(users)
    .using(teams, users.teamId.eq(teams.id))
    .whenNotMatchedBySource().thenUpdate({ teamId: null })
    .execute();
// → number — the rows updated
```

```
merge into "users" using "teams" on "users"."team_id" = "teams"."id" when not matched by source then update set "team_id" = $1
```

### `returning()` and `mergeAction()`

`returning()` with nothing listed hands back the target's whole row; listed items may reference the target and the source, and it is the one `returning()` that admits `mergeAction()`. The terminals are the shared [returning() rules](./writing.md#returning) — `get()`, `first()`, `firstOrFail()`, `value()`, `pluck()`, and `.as(name)` to name the merge as a data-modifying CTE. `execute()` resolves to the affected row count.

`mergeAction()` compiles to `merge_action()`: which arm ran for the row, typed `'INSERT' | 'UPDATE' | 'DELETE'` and never null, under the key `mergeAction` unless renamed:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables, and the incoming source above
import { db, mergeAction } from 'voltis/database';

const actions = await db().merge(users)
    .using(incoming, users.email.eq(incoming.email))
    .whenMatched().thenUpdate({ name: incoming.name })
    .whenNotMatched().thenInsert({ email: incoming.email, name: incoming.name })
    .returning(users.id, mergeAction().as('action'))
    .get();
// → readonly { id: number; action: 'INSERT' | 'UPDATE' | 'DELETE' }[]
```

It has meaning nowhere else. In a select list, or in an insert's `returning()`, it is refused when the statement compiles: `mergeAction() is only meaningful in a merge's returning()`.

### Encrypted target columns

An encrypted target column takes **plain values only**, in `thenUpdate()` and `thenInsert()` alike — the plaintext is encrypted at the execution boundary as in any write. There is no expression form here: `excluded()` has no meaning in a merge (it is refused when the statement compiles), a source column or any other expression would store what the database computed, in the clear, so the column refuses it at the call, and a values list cannot declare an encrypted column. See [Encrypted columns](./encrypted-columns.md#what-you-can-do).

### Timestamps and versions in a merge

On a table with the `timestamps` or `versionColumn` option ([Writing — Timestamps and versions](./writing.md#timestamps-and-versions)), a merge's update arms stamp the update time and move the version on, and its insert arms stamp both times; delete and do-nothing arms are left as they are. An arm that sets one of those columns itself keeps its value, and `withoutTimestamps()` / `withoutVersioning()`, anywhere in the chain after `using()`, turn either off for the whole merge. A merge from a `drafts` table into that page's `posts`:

```typescript
// Illustrative — assumes the posts table on Writing — Timestamps and versions, and a drafts table
import { db } from 'voltis/database';

await db().merge(posts)
    .using(drafts, posts.id.eq(drafts.id))
    .whenMatched().thenUpdate({ title: drafts.title })
    .whenNotMatched().thenInsert({ authorId: 7, slug: drafts.slug, title: drafts.title, body: drafts.body })
    .execute();
// → merge into "posts" using "drafts" on "posts"."id" = "drafts"."id"
//   when matched then update set "title" = "drafts"."title", "updated_at" = $1, "version" = "posts"."version" + $2
//   when not matched then insert ("author_id", "slug", "title", "body", "created_at", "updated_at") values ($3, "drafts"."slug", "drafts"."title", "drafts"."body", $4, $5)
```

The `7` is bound as `$3`; the other inserted columns are read from `drafts`.

---

## Why an upsert is on conflict

Upsert and merge overlap on paper — a `merge` with a `whenMatched().thenUpdate()` and a `whenNotMatched().thenInsert()` arm reads like an upsert — but they do not behave the same under concurrency, and the builder keeps them apart on purpose.

- **`insert … on conflict do update` guarantees an atomic insert-or-update outcome per row**, even under high concurrency: provided there is no independent error, the row is inserted or the existing row is updated — a proposal that finds its key taken, by a transaction that committed a moment earlier included, takes the arm. That guarantee is what the word *upsert* means, and it is Postgres's own.
- **`merge` carries no such guarantee.** It is a join and then arms: the join finds no row for `ada@example.com`, another session inserts that row and commits, and the `whenNotMatched()` arm's insert then raises a unique violation — a [`UniqueViolationError`](../errors.md#uniqueviolationerror), SQLSTATE `23505`, naming the constraint in `constraintName`. The [automatic retry](../transactions.md#automatic-retry) of `transaction()` does not cover it, since that retries deadlocks and serialisation failures only; a merge that must tolerate concurrent inserts of its keys needs its writers serialised by the caller. This is Postgres's behaviour, not a builder limitation.

So `merge` never backs an upsert in the builder: `insert(...).onConflict(...)` is that statement, and `merge` is for what `on conflict` cannot express — a source-driven reconciliation with a delete arm, a `whenNotMatchedBySource()` arm, conditions per arm, and `mergeAction()` telling you what happened to each row.

| Reach for | When |
|---|---|
| `insert(...).onConflict(...)` | a row must end up present with these values, and concurrent writers may propose the same key — a registration, a counter, a cache entry |
| `merge(...).using(...)` | a source set is reconciled into the target as a whole — rows updated, inserted **and** deleted — with the source's keys unique and the run serialised against other writers of the same rows |

---

## Related

- [Writing](./writing.md#insert) — `values()` and `columns(...).from(select)`, the rows an `on conflict` arm reads; `returning()` and where a write runs.
- [Writing — Timestamps and versions](./writing.md#timestamps-and-versions) — what the `timestamps` and `versionColumn` options add to every builder write, and the calls that change it.
- [Declaring tables — Typed values lists](../schema/declaring-tables.md#typed-values-lists) — `valuesSource()`, the natural input to a merge, and every check it runs at declaration.
- [Composing queries — Data-modifying CTEs](./composing-queries.md#data-modifying-ctes) — `returning().as(name)` on an upsert or a merge, and `with(...).merge(target)`.
- [Transactions](../transactions.md#automatic-retry) — what `retries` covers, and the transaction handle's `trx.merge(users)`.
- [Errors — `QueryBuildError`](../errors.md#querybuilderror) — the class behind every refusal on this page.
- [Errors — `UniqueViolationError`](../errors.md#uniqueviolationerror) — what a merge's insert raises when it loses the race, and turning a duplicate into a field error.
- [Constraints and indexes](../schema/constraints-and-indexes.md) — declaring the unique constraints and indexes `onConflict()` and `onConflictOnConstraint()` target.
- [Generated and identity columns](../schema/generated-and-identity-columns.md#what-a-write-may-not-do) — the columns no arm may set, and the identity key `onConflict()` may still name.
- [Soft deletes](./soft-deletes.md) — an upsert on a table with the `softDeletes` option, whose conflict arm reaches a retired row, and the merge source refused without `withTrashed()`.
- [ORM — Upserts](../orm/upserts.md) — `firstOrCreate()` and `updateOrCreate()` on a table repository, which write at once and hand back the repository's row.
- [Running queries — A hand-written `MERGE`](../running-queries.md#a-hand-written-merge) — SQL text through the raw verbs, for a MERGE written by hand beside the builder's.
