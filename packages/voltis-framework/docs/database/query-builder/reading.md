# Reading

`db().from(users)` opens a typed select over a declared table. Every clause you add — a join, a `where()`, an ordering — returns a **new** builder, so a query is a value you can branch and reuse, and nothing touches the database until a terminal runs it. This page is the read side of the builder: where rows come from, the shape they arrive in, joins and what they do to nullability, filtering, grouping, distinct, ordering, limits, the terminals, and where a read actually runs.

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

---

## Sources

`from(source)` takes any row source: a declared table, a second reference to a table under another alias, a named query, or a typed values list. Whatever the source, the rest of the builder reads the same way.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { alias, count, db, integer, text, valuesSource } from 'voltis/database';

// A declared table
const everyone = await db().from(users).get();

// A second reference to the same table under another alias — the self-join primitive
const parents = alias(teams, 'parents');
const withParents = await db().from(teams)
    .leftJoin(parents, parents.id.eq(teams.parentId))
    .select(teams.name, parents.name.as('parentName'))
    .get();

// A named query — a select standing as a row source, its columns typed from its select list
const busy = db().from(users)
    .select(users.teamId, count().as('members'))
    .groupBy(users.teamId)
    .as('busy');
const summaries = await db().from(busy).where(busy.members.gt(5)).get();
// → readonly { teamId: number | null; members: number }[]

// A typed values list — every cell cast under its declared column
const incoming = valuesSource('incoming', { email: text(), seats: integer() }, [
    { email: 'ada@example.com', seats: 3 },
]);
const proposed = await db().from(incoming).get();
// → readonly { email: string; seats: number }[]
```

- `alias(table, name)` is covered on [Declaring tables — Aliases](../schema/declaring-tables.md#aliases); `valuesSource(...)` on [Typed values lists](../schema/declaring-tables.md#typed-values-lists).
- `query.as('name')` is a named query: used on its own it inlines as a subquery, inside `with()` it is a CTE — see [Named queries as sources](./composing-queries.md#named-queries-as-sources).
- `from()` exists on `db()`, on `DB`, on a named connection and on a transaction handle (`trx.from(users)`); the entry points are compared on [Where a query runs](./index.md#where-a-query-runs).

A table declared with the `softDeletes` option is read without its retired rows: the builder adds the filter itself — `"posts"."deleted_at" is null` for the Blog's `posts` table, declared on [Soft deletes — The option](./soft-deletes.md#the-option) — for each such table a statement reads, at every terminal, and `withTrashed()` and `onlyTrashed()` change that for one query. How the filter sits in joins, subqueries and set operations is on [Soft deletes](./soft-deletes.md) too.

---

## What comes back

With nothing selected, the query projects **every declared column of every source** — the builder never emits `select *`, so a column added to the database but not to the declaration never appears. Rows are keyed by the declaration's **property names** (`createdAt`, never `created_at`), and the shape depends on how many sources the query has:

- **One source — a flat row.** `db().from(users).get()` resolves to `readonly typeof users.$row[]`: one key per declared column, each with its declared cell type.
- **A join with nothing selected — a nested row.** One key per source alias, each holding that source's whole row: `{ users: { … }, teams: { … } }`. A source an outer join made nullable is `| null` as a whole (below).
- **Anything selected — a flat row of the output keys.** `select()` replaces the projection and makes the result flat again, whether or not the query has joins.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, now } from 'voltis/database';

const flat = await db().from(users).get();
// → readonly { id: number; email: string; name: string | null; plan: 'free' | 'pro';
//              teamId: number | null; settings: UserSettings | null; createdAt: Instant }[]

const nested = await db().from(users).leftJoin(teams, teams.id.eq(users.teamId)).get();
// → readonly { users: { …the users row… }; teams: { id: number; name: string; parentId: number | null; createdAt: Instant } | null }[]

const picked = await db().from(users)
    .leftJoin(teams, teams.id.eq(users.teamId))
    .select(users.id, users.email.as('address'), teams.name)
    .get();
// → readonly { id: number; address: string; name: string | null }[]

const trimmed = await db().from(users).select(users.$except(users.settings)).get();
// → every column of users except settings

const withTeam = await db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .select(users)
    .addSelect(teams.name.as('teamName'))
    .get();
// → every column of users, plus teamName: string

const stamped = await db().from(users).select(users.id, now()).get();
// → readonly { id: number; now: Instant }[]
```

`select(...items)` **narrows**: it replaces the projection with exactly the items listed. `addSelect(...items)` **extends** whatever is already selected; with nothing selected yet it behaves as `select()`. Either accepts:

| Item | Lands under |
|---|---|
| A column reference — `users.email` | its property name: `email` |
| An aliased expression — `users.email.as('address')`, `count().as('members')` | the alias |
| A helper function used bare — `count()`, `sum(...)`, `rowNumber()`, `now()` | its own name: `count`, `sum`, `rowNumber`, `now` |
| A table reference — `users` | one key per column, expanded in place |
| A column set — `users.$except(users.settings)` | one key per remaining column |

A derived expression — a comparison, arithmetic, `coalesce(...)`, `cast(...)`, a subquery — carries no key of its own and needs `.as('key')`; the call does not type-check without one, and a JavaScript caller is refused with `QueryBuildError`:

```
The query cannot be built: a select() item needs an output key — give the expression an alias with .as(name); columns and free functions carry their own
```

Two items landing on one output key are refused when the query is built — `select(users.id, teams.id)` and `select(users, teams)` both fail to type-check, and at runtime the same call throws `QueryBuildError`:

```
The query cannot be built: the select list lands two items on the output key 'id' — alias one of them
```

An explicit projection with no items (`select()` with nothing listed, or a column set that excludes every column) is refused when the statement compiles — `a select needs at least one item`. The output keys themselves are covered on [Expressions — Output keys](./expressions.md#output-keys); the rule that matters here is that `__proto__` is never a key: `.as('__proto__')` is refused as the query is built (`an output alias cannot be '__proto__' — assigned on a row object it sets the prototype, not a property`), and a **source alias** named `__proto__` — a table name or `alias()`, a named query's `.as()`, a values list's alias or one of its columns — is refused at the call the same way (`a table alias cannot be '__proto__' — as a row key it would set the prototype, not a property`; a `table()` or column property named so is a `SchemaDefinitionError` at declaration). The row assembler keeps a backstop for any path that reaches it regardless. Name sources and keys as ordinary identifiers and none of these refusals is ever seen.

---

## Joins

Every join method takes the source to join and, as its **second argument**, the join condition — a boolean expression over the sources in scope. The condition is not a separate chained call; it travels with the join call itself.

| Method | Emits | Nullability it introduces |
|---|---|---|
| `innerJoin(source, condition)` | `inner join … on …` | none — the joined source is always present |
| `leftJoin(source, condition)` | `left join … on …` | the **joined** source becomes nullable |
| `rightJoin(source, condition)` | `right join … on …` | every source **before it** becomes nullable |
| `fullJoin(source, condition)` | `full join … on …` | **every** source becomes nullable |
| `crossJoin(source)` | `cross join …` | none — no condition |
| `innerJoinLateral(source, condition?)` | `inner join lateral … on …` | none |
| `leftJoinLateral(source, condition?)` | `left join lateral … on …` | the joined source becomes nullable |

The lateral forms join a named query that references the sources before it — the correlated-subquery-as-source shape. Their condition is optional; without one the join is `on true`, because the named query already correlates in its own `where()`. The idiom in use is on [Subqueries as values](./composing-queries.md#subqueries-as-values).

Nullability lands in two different places depending on the shape:

- **Nested rows** — a nullable source is `| null` as a whole, never cell by cell. The rule the assembler applies per row: a source the join made nullable whose key cells — its primary key, or every column when it declares none — are all `NULL` becomes `null`. So `row.teams` is either the whole teams row or `null`.
- **Flat rows after `select()`** — a column of a nullable source widens to `| null`; an aliased expression that references a nullable source widens too, unless the expression is one of the never-null kinds ([Expressions — Never-null](./expressions.md#never-null)).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { alias, db } from 'voltis/database';

const rows = await db().from(users)
    .leftJoin(teams, teams.id.eq(users.teamId))
    .get();

for (const row of rows)
{
    row.users.email;     // string — the base of a left join is always present
    row.teams?.name;     // the joined branch is null when the user has no team
}

// Once selected, the nullability lands on the column instead
const flat = await db().from(users)
    .leftJoin(teams, teams.id.eq(users.teamId))
    .select(users.email, teams.name.as('teamName'))
    .get();
// → readonly { email: string; teamName: string | null }[]

// A self-join through an alias — each side qualified by its own alias
const parents = alias(teams, 'parents');
const tree = await db().from(teams)
    .leftJoin(parents, parents.id.eq(teams.parentId))
    .select(teams.name, parents.name.as('parentName'))
    .get();
// → readonly { name: string; parentName: string | null }[]

// A lateral join: the named query reads the source before it
const latestMember = db().from(users)
    .select(users.email)
    .where(users.teamId.eq(teams.id))
    .orderBy(users.createdAt.desc())
    .limit(1)
    .as('latestMember');
const teamsWithLatest = await db().from(teams)
    .leftJoinLateral(latestMember)
    .select(teams.name, latestMember.email.as('latestEmail'))
    .get();
// → readonly { name: string; latestEmail: string | null }[]
```

A named query and a values list join exactly like a table — the same methods, the same condition argument. A join brings its source into scope for every later clause: after `innerJoin(teams, …)`, `where(teams.name.eq('core'))` resolves. The condition is required on the non-lateral forms by their signatures; a JavaScript caller that omits it is refused when the statement compiles (`a left join needs an on condition`, naming the join kind).

---

## Filtering

`where(condition)` **conjoins**: every call narrows the query further, and several calls flatten into one `and` list. Combining with `or`, negating, or grouping conditions is done on the expression side — `or(...)`, `and(...)`, `not(...)`, `anyOf(...)`, `allOf(...)`, `noneOf(...)` — and every value in a condition travels as a bound parameter.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, or } from 'voltis/database';

const matches = await db().from(users)
    .where(users.plan.eq('pro'))
    .where(users.teamId.in([1, 2, 3]))
    .where(or(users.name.isNull(), users.name.ne('')))
    .get();
// → where "users"."plan" = $1::"plan" and "users"."team_id" = any($2) and ("users"."name" is null or "users"."name" <> $3)
```

Every column carries the null tests `isNull` / `isNotNull`; every column but an encrypted one also carries the equality operators `eq` / `ne`, `in` / `notIn` (a list binds as one array parameter; a single-column subquery is accepted in place of the list) and the null-safe pair `isDistinctFrom` / `isNotDistinctFrom` — an encrypted column refuses comparison by value, see [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why). A `null` handed to `eq()` or friends is refused rather than silently matching nothing — `isNull()` and the null-safe pair are the spellings that mean it. The full surface — every family's own operators, the combinators, casts and the `sql` fragment — is on [Expressions](./expressions.md#the-operators-every-column-has) and [Operators by family](./operators.md).

Clauses applied only under a condition — `when()`, `unless()`, `whenPresent()`, `whenAbsent()` — and reusable scopes through `pipe()` are on [Composing queries](./composing-queries.md#conditional-clauses).

---

## Grouping

`groupBy(...expressions)` accumulates across calls; `having(condition)` conjoins like `where()`. The aggregate helpers — `count()`, `sum()`, `avg()`, `min()`, `max()` and the rest — are ordinary select items, landing under their own name unless aliased.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, db } from 'voltis/database';

const perPlan = await db().from(users)
    .select(users.plan, count())
    .groupBy(users.plan)
    .having(count().gt(1))
    .orderBy(users.plan.asc())
    .get();
// → readonly { plan: 'free' | 'pro'; count: number }[]
```

Every aggregate, what each decodes to, `filter()` / `distinct()` and the window functions are on [Aggregates and window functions](./aggregates-and-windows.md#aggregates). An encrypted column cannot be grouped — the refusal and the reason are on [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## Distinct

`distinct()` de-duplicates the whole projection. `distinctOn(...expressions)` emits `distinct on (…)` — one row per distinct value of the listed expressions — and needs at least one expression (`distinctOn() needs at least one expression`, refused at the call).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const plansInUse = await db().from(users).select(users.plan).distinct().get();
// → readonly { plan: 'free' | 'pro' }[]

// The newest member of every team: distinct on the team, ordered by the team first
const newestPerTeam = await db().from(users)
    .distinctOn(users.teamId)
    .orderBy(users.teamId.asc(), users.createdAt.desc())
    .get();
```

**`distinctOn` must lead the ordering.** When the query carries an ordering, it must begin with every distinct-on expression — in any order among themselves — before anything else, because that is what decides which row of each group survives. The check runs **when the statement compiles** (at any terminal, or at `toSql()` and the other inspection methods), not at the `distinctOn()` call, so the refusal arrives before the server would answer with its own `42P10`:

```typescript
// Illustrative — builds without complaint; refused at get() or toSql()
const misordered = db().from(users)
    .distinctOn(users.teamId)
    .orderBy(users.createdAt.desc());
```

```
The query cannot be built: distinctOn() needs the ordering to begin with the same expressions — order by the distinct-on columns first, then anything else
```

An ordering shorter than the distinct-on list is refused with the same lead and a different tail — `every distinct-on column must lead the order by`. A query with no ordering at all compiles; the server then picks each group's row unpredictably, which is rarely what a `distinct on` was written for.

Neither form accepts an encrypted column — see [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why). Keyset pagination and chunking refuse a distinct query outright; offset pagination allows it — see [Pagination](./pagination.md#keyset-pagination).

---

## Ordering

Any expression becomes an order item through `asc()` or `desc()`; an order item takes `nullsFirst()` or `nullsLast()` for an explicit null placement. `orderBy(...orders)` **appends** to the ordering; `reorder(...orders)` **replaces** it.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const ordered = db().from(users)
    .orderBy(users.plan.asc(), users.name.asc().nullsLast())
    .orderBy(users.id.asc());
// → order by "users"."plan" asc, "users"."name" asc nulls last, "users"."id" asc

const replaced = ordered.reorder(users.createdAt.desc());
// → order by "users"."created_at" desc — the earlier items are gone

const newest = await db().from(users).latest().limit(10).get();
// → order by "users"."created_at" desc

const earliest = await db().from(users).oldest(users.id).first();
// → order by "users"."id" asc

const sample = await db().from(users).inRandomOrder().limit(5).get();
// → order by random() asc
```

- `latest(column?)` orders newest first and `oldest(column?)` oldest first. With no column given, both order by the **first source's** property named `createdAt` — the table `from()` opened — and refuse when it declares none, naming the verb:

  ```
  The query cannot be built: latest() needs a column — the first source declares no createdAt property to infer one from
  ```

- `inRandomOrder()` orders by `random()`.
- `orderBy()` and `reorder()` take ordering expressions only — a bare column or a value in that position does not type-check, and a JavaScript caller is refused at the call naming what arrived: `orderBy() takes ordering expressions — received the column 'users.id' with no direction; call .asc() or .desc() on it`.
- `latest()`, `oldest()` and `inRandomOrder()` each **replace** the ordering, as `reorder()` does — call them first when a further tie-breaker should follow.
- An ordering by a derived expression emits the expression itself (`order by coalesce(…) asc`), never an output alias, so a computed sort needs no `.as()`.
- An encrypted column cannot be ordered — ciphertext sorts nothing — see [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why). On a compound of set operations, ordering, `limit` and `offset` are the only clauses that apply, and the ordering names the left side's columns — see [Set operations](./composing-queries.md#set-operations).

The ordering expressions themselves — direction, null placement, what an order item is — are on [Expressions — Ordering expressions](./expressions.md#ordering-expressions). What an ordering must look like for a keyset walk (`paginate()` / `chunk()`) is on [Chunking — What every keyset walk requires](./chunking.md#what-every-keyset-walk-requires).

---

## Limits

`limit(count)` and `offset(count)` take a **non-negative safe integer** — `limit(0)` is legal and asks for no rows. Anything else (a negative number, a fraction, `NaN`, `Infinity`, a value past the safe-integer ceiling) is refused at the call with `QueryBuildError`, naming the option and echoing the value:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const pageTwo = await db().from(users).orderBy(users.id.asc()).limit(20).offset(20).get();
// → … order by "users"."id" asc limit $1 offset $2  — with 20 and 20 bound
```

```
The query cannot be built: limit takes a non-negative safe integer — received -1
```

Both values are bound parameters, never written into the text. For pages, prefer the paginators over hand-rolled limit / offset arithmetic — see [Pagination](./pagination.md#offset-pagination).

---

## Terminals

A builder never runs itself — it is not thenable — and every terminal below runs the query it was called on. `Row` is the shape from [What comes back](#what-comes-back).

| Terminal | Resolves to | Over no rows |
|---|---|---|
| `get()` | `readonly Row[]` | `[]` |
| `first()` | `Row \| null` — adds `limit 1` | `null` |
| `firstOrFail()` | `Row` — adds `limit 1` | throws [`RecordNotFoundError`](../errors.md#recordnotfounderror) |
| `value(expression)` | the expression's value type — projects only that expression, adds `limit 1` | throws [`EmptyResultError`](../errors.md#emptyresulterror) |
| `pluck(expression)` | `readonly Value[]` — one value per row, in the query's order | `[]` |
| `count(expression?)` | `number` | `0` |
| `exists()` / `notExists()` | `boolean` | `false` / `true` |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const pros = db().from(users).where(users.plan.eq('pro'));
const one = db().from(users).where(users.id.eq(42));

const rows = await pros.get();                     // → readonly Row[]
const user = await one.first();                    // → Row | null
const must = await one.firstOrFail();              // → Row, or RecordNotFoundError
const email = await one.value(users.email);        // → string
const name = await one.value(users.name);          // → string | null — a NULL cell is a value, not an absence
const emails = await pros.pluck(users.email);      // → readonly string[]
const total = await pros.count();                  // → number
const named = await db().from(users).count(users.name);   // → number — rows whose name is not NULL
const anyPro = await pros.exists();                // → boolean
const noFree = await db().from(users).where(users.plan.eq('free')).notExists();   // → boolean
```

- **`first()` types absence as `null`**; **`firstOrFail()`** throws `RecordNotFoundError` — a mechanism error carrying the compiled `sql`, which the framework's default exception handler answers with a generic `404 Not Found` at the HTTP boundary, never echoing the statement. A read that may legitimately match nothing belongs on `first()`.
- **`value(expression)`** takes the expression as its argument (there is no `select(x).value()`), derives from `limit 1` exactly as `first()` does, and returns the one cell under the expression's declared decode. Zero rows is `EmptyResultError`; a SQL `NULL` is a value and comes back as `null`. It is the builder's twin of the raw `scalar()`.
- **`pluck(expression)`** takes the expression the same way and returns one value per row.
- **`count(expression?)`** emits `select count(*)` over the query — inline when the count is a plain filter over the sources (the projection, ordering and windows are dropped), and as a `count(*)` over the whole query as a derived table when `distinct`, grouping, `having`, `limit` / `offset`, a lock or a set operation change what one row is. `count(expression)` counts the rows where the expression is not `NULL`, and is accepted only where the inline form applies; on a query that must be wrapped it is refused when the statement compiles: `count(expression) needs a query without distinct, grouping, having, limits, locks or set operations — those are counted as a whole with count()`. The result is decoded to `number` under the safe-integer guard — a count past the ceiling fails loud with [`UnrepresentableNumericValueError`](../errors.md#unrepresentablenumericvalueerror) rather than rounding. The `count()` helper, for a count inside a select list, is contrasted on [Aggregates and window functions](./aggregates-and-windows.md#terminal-count-and-expression-count).
- **`exists()` / `notExists()`** compile to `select exists (…)` and its negation, and read the boolean. There is no `doesntExist()`.

The remaining terminals have their own pages: `stream(options?)` on [Streaming](./streaming.md#stream); `chunk(size, …)` on [Chunking](./chunking.md#chunk); `paginate()` and `paginateByOffset()` — their options forms on [Pagination](./pagination.md#keyset-pagination), their request forms on [Paginating requests](../../pagination/paginating-requests.md); `explain(options?)`, `toSql()`, `toDebugSql()`, `dump()` and `dumpDebugSql()` on [Inspecting and explaining](./debugging.md#tosql). A locking select keeps its lock through `count()` and `exists()` — see [Locking reads — Terminals under a lock](./locking.md#terminals-under-a-lock).

---

## Unresolved references

A clause may name a column whose table the query has no source for. The builder accepts it — that is what lets a subquery reference its outer query's columns and be resolved there ([Subqueries as values](./composing-queries.md#subqueries-as-values)) — and records the reference as unresolved. The consequence lands on the **terminal**, at compile time: while any reference is unresolved, `get()`, `first()`, `count()`, `stream()` and every other executing terminal of the select builder cannot be called, and TypeScript reports the error at the terminal rather than at the clause that introduced the reference. Joining the table, or using the query inside one that provides the alias, resolves it and the terminals return.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const unresolved = db().from(users).where(teams.name.eq('core'));   // teams is not a source here — accepted

// unresolved.get();   ← does not type-check: no terminal is callable while `teams` is unresolved

const resolved = await db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .where(teams.name.eq('core'))
    .get();
```

The inspection methods — and `explain()`, which lives on the shared statement base — are not guarded by the types, so `unresolved.toSql()` (or `unresolved.explain()`) compiles as TypeScript and is refused when the statement compiles — the same refusal a JavaScript caller meets at the terminal — with `QueryBuildError` listing what is in scope:

```
The query cannot be built: the query references 'teams', but no source in scope is called that — in scope: 'users'
```

The same check covers a lock's `of: [table]` naming a table the query never joined.

---

## Where a read runs

A select is **read-natured**: on a connection with a read side declared, it routes to the read side, and on an unsplit connection it runs on the single pool. The routing rules that override that default, in the order they apply, are on [Read/write splitting — How queries route](../read-write-splitting.md#how-queries-route); the ones a read meets in practice:

- **An active transaction claims it.** Inside a `transaction()` callback the terminal joins the transaction ambiently, exactly like the raw verbs; `trx.from(users)` is the explicit spelling of the same thing — see [Transactions — Ambient participation](../transactions.md#ambient-participation--everything-inside-joins).
- **A pin wins.** `db().write.from(users)` runs the read on the write side; `db().read.from(users)` keeps it on the read side even when sticky would move it. The pinned views carry the full builder surface — see [Pinned views](../read-write-splitting.md#pinned-views--read-and-write).
- **Sticky read-your-writes.** Within the same request or command invocation, a read issued after a write-natured operation on this connection goes to the write side, so replication lag cannot hide the invocation's own writes; `db().read` is the deliberate opt-out. Frameless work — a script with no request scope — flags nothing. See [Sticky read-your-writes](../read-write-splitting.md#sticky-read-your-writes).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const fromReadSide = await db().from(users).get();           // the read side, when one is declared
const fromWriteSide = await db().write.from(users).get();    // pinned to the write side
const tolerant = await db().read.from(users).get();          // pinned to the read side — opts out of sticky

await db().transaction(async (trx) =>
{
    const explicit = await trx.from(users).get();             // the transaction's own connection
    const ambient = await db().from(users).get();             // the same — joins at the terminal
});
```

The nature is derived from the statement the builder built, never guessed from its SQL text; two shapes are worth knowing — one changes it, and one that looks as if it should does not:

- **A select whose `with()` carries a data-modifying query is write-natured** — the insert, update or delete inside the CTE runs wherever the select runs, so the whole statement goes to the write side and flags sticky like any write. See [Data-modifying CTEs](./composing-queries.md#data-modifying-ctes).
- **A lock is not a nature.** `lockForUpdate()` and its siblings leave the select read-natured; the compiled statement records the lock, the executing connection refuses it outside a transaction, and inside one the select runs on the transaction's connection — never on a replica. See [Locking reads](./locking.md#a-lock-needs-a-transaction).

Outside a transaction, a stream resolves its side and acquires its connection at the **first pull**, not at `stream()` — a write issued in between moves it to the write side under sticky; inside a transaction the stream belongs to that transaction from the `stream()` call. See [Streaming](./streaming.md#nothing-happens-until-the-first-pull).

---

## Related

- [Expressions](./expressions.md) — the operators every column carries, null semantics, combinators, output keys and the never-null rule that shapes what `select()` returns.
- [Composing queries](./composing-queries.md) — conditional clauses, reusable scopes, subqueries and lateral joins in use, named queries, set operations and CTEs.
- [Locking reads](./locking.md) — `lockForUpdate()` and its siblings: the transaction requirement and what `count()` / `exists()` do under a lock.
- [Pagination](./pagination.md) — `paginate()` and `paginateByOffset()`: how an ordering becomes a keyset, and protected cursors.
- [Streaming](./streaming.md) — `stream()`: what a server-side cursor holds, and when to reach for `chunk()` instead.
- [Read/write splitting — How queries route](../read-write-splitting.md#how-queries-route) — the full priority order behind *Where a read runs*.
- [Soft deletes](./soft-deletes.md) — the filter every read of a table with the `softDeletes` option carries, and `withTrashed()` / `onlyTrashed()`.
