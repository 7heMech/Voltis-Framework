# Composing queries

A query is a value. Every clause method returns a new builder over a new statement, so a query can be assembled in pieces: a filter applied only when a parameter is present, a scope written once and reused, a select standing inside another as a value or a row source, two selects combined into one result, a chain of named queries heading the statement that reads or writes them. Whatever the shape, the result compiles to **one** statement, every value still travels as a bound parameter, and the row type follows the composition.

This page is about how queries compose. The clauses, sources and terminals of a single select live on [Reading](./reading.md); the write verbs that a data-modifying CTE wraps live on [Writing](./writing.md).

---

## Conditional clauses

`when(condition, callback)` applies the callback when `condition` is `true` and returns the builder unchanged otherwise; `unless(condition, callback)` is its mirror, applying the callback when the condition is `false`. `whenPresent(value, callback)` runs the callback when `value` is neither `null` nor `undefined`, handing it the **narrowed** value as a second argument; `whenAbsent(value, callback)` runs it when the value *is* `null` or `undefined`:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import type { InferRow } from 'voltis/database';

type UserSearch = {
    teamId: number | null;
    includeFree: boolean;
};

async function searchUsers(search: UserSearch): Promise<readonly InferRow<typeof users>[]>
{
    return await db().from(users)
        .whenPresent(search.teamId, (query, teamId) => query.where(users.teamId.eq(teamId)))
        .unless(search.includeFree, (query) => query.where(users.plan.eq('pro')))
        .orderBy(users.createdAt.desc())
        .get();
}

// searchUsers({ teamId: 7, includeFree: false }) compiles to
// → … from "users" where "users"."team_id" = $1 and "users"."plan" = $2::"plan" order by "users"."created_at" desc
```

The rules that keep these honest:

- **`when()` and `unless()` take a boolean, never a truthy value.** Reading `when(0, …)` as "skip" and `when('', …)` as "skip" would silently drop filters, so a non-boolean is refused with `QueryBuildError` naming the verb:

  ```
  The query cannot be built: when() takes a boolean — received number; test a value's presence with whenPresent() / whenAbsent()
  ```

- **`whenPresent()` and `whenAbsent()` test presence, not truthiness.** `0`, `''` and `false` are present; only `null` and `undefined` are absent. This is the shape of an optional parameter: the callback receives the value with `null` and `undefined` already excluded from its type.
- **The callback keeps the query's shape.** It receives the builder and must return one of the same state — filters, ordering and limits are the natural content. A `select()` or a join changes the row type and belongs outside the conditional, or inside `pipe()` below, which may change the shape.

The same methods exist on the update and delete builders — see [Writing — Conditional clauses](./writing.md#conditional-clauses).

---

## Reusable scopes

There are no scope classes and no `clone()`: a scope is a plain function over a builder, and `pipe(transform)` applies it — `pipe` hands the builder to the function and returns whatever the function returns, so a scope may add a filter, an ordering, a join or a `select()`. Type the parameter as `SelectQueryBuilder<State>` over a generic `State extends QueryState` and the scope applies to any select that sources the tables it references:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import type { QueryState, SelectQueryBuilder } from 'voltis/database';

const onlyPro = <State extends QueryState>(query: SelectQueryBuilder<State>) =>
    query.where(users.plan.eq('pro'));

const newestFirst = <State extends QueryState>(query: SelectQueryBuilder<State>) =>
    query.orderBy(users.createdAt.desc());

const pros = await db().from(users).pipe(onlyPro).pipe(newestFirst).limit(10).get();
```

A scope carries its references with it. Piping `onlyPro` into a query over `teams` leaves `users` unresolved, and the terminal refuses to run the query — at the type level, and for a JavaScript caller when the statement compiles — exactly as any other reference to a table the query never sourced ([Reading — Unresolved references](./reading.md#unresolved-references)).

`tap(sideEffect)` is the observation twin: it calls the function with the builder and returns the **same** builder, unchanged, so an inspection sits inside a chain without breaking it:

```typescript
// Illustrative — continues the block above
const seen: string[] = [];

const rows = await db().from(users)
    .pipe(onlyPro)
    .tap((query) =>
    {
        seen.push(query.toSql().text);
    })
    .get();
```

Because every clause returns a new builder, a half-built query is safe to keep and branch from — `const base = db().from(users).where(…)` can feed several terminals, each running its own statement.

---

## Subqueries as values

A select with **exactly one selected column** becomes a value with `single()`: a value-typed subquery that stands as a scalar select item, as the operand of a comparison, or as the list of an `in()` / `notIn()`. The helpers `exists(subquery)` and `notExists(subquery)` take any select — the select list is irrelevant to an existence test — and produce a never-null boolean expression for `where()`:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, db, exists, notExists } from 'voltis/database';

// A single-column select as the list of an in():
const proTeamIds = db().from(users).select(users.teamId).where(users.plan.eq('pro')).single();
const teamsWithPros = await db().from(teams).where(teams.id.in(proTeamIds)).get();
// → … where "teams"."id" in (select "users"."team_id" as "teamId" from "users" where "users"."plan" = $1::"plan")

// A correlated scalar subquery as a select item:
const memberCount = db().from(users).select(count()).where(users.teamId.eq(teams.id)).single();
const sizes = await db().from(teams).select(teams.name, memberCount.as('members')).get();
// → readonly { name: string; members: number }[]

// exists() / notExists() take any select:
const staffed = await db().from(teams).where(exists(db().from(users).where(users.teamId.eq(teams.id)))).get();
const empty = await db().from(teams).where(notExists(db().from(users).where(users.teamId.eq(teams.id)))).get();
```

`single()` is refused by the types on a query whose row has more or fewer than one column, and again at the call for a JavaScript caller:

```
The query cannot be built: single() needs exactly one selected column — the query selects 2
```

A single-column query whose one column is encrypted is refused wherever ciphertext is — a comparison, an `in()` list — and cannot itself be compared or ordered (`single().eq(…)` and `single().asc()` are refused exactly as the column's own members are), because its rows are tokens no plaintext would ever match; see [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why). The helpers `exists()` / `notExists()` are distinct from the terminals of the same name: `db().from(users).exists()` **runs** a query and answers a boolean ([Reading — Terminals](./reading.md#terminals)); `exists(subquery)` is an expression inside a larger query.

### Correlation

A subquery may reference the columns of the query it sits in — `memberCount` above compares `users.teamId` to `teams.id`, a table it never sources. That reference stays **free** until an enclosing query provides `teams`, which is what makes correlation work with no API of its own: the outer query's sources resolve the inner query's references. The corollary is that a correlated subquery cannot run on its own — its terminals are refused at the type level, and a JavaScript caller is stopped when the statement compiles, naming the alias no source provides.

### Lateral joins

A named query (next section) joined with `innerJoinLateral(source, on?)` or `leftJoinLateral(source, on?)` may reference the sources joined before it — the per-row subquery shape. With no condition the join is emitted as `on true`; a left lateral join makes the joined columns nullable, as a left join does:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const newest = db().from(users)
    .select(users.email, users.createdAt)
    .where(users.teamId.eq(teams.id))
    .orderBy(users.createdAt.desc())
    .limit(1)
    .as('newest');

const latestSignups = await db().from(teams)
    .leftJoinLateral(newest)
    .select(teams.name, newest.email)
    .get();
// → readonly { name: string; email: string | null }[]
```

```
select "teams"."name" as "c0", "newest"."email" as "c1" from "teams" left join lateral (select "users"."email" as "email", "users"."created_at" as "createdAt" from "users" where "users"."team_id" = "teams"."id" order by "users"."created_at" desc limit $1) as "newest" on true
```

---

## Named queries as sources

`as('name')` on a select produces a **named query**: a row source that `from()`, every join method and `with()` accept, carrying one typed column per output key. The columns are reached by output key — `select(users.email.as('address')).as('recent')` exposes `recent.address` — and each keeps the family of the expression that produced it, so a text column keeps its pattern operators, an enum its casts, a temporal column its kind, and a `count()` under an alias compares and orders as the number it is:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, db } from 'voltis/database';

const busy = db().from(users)
    .select(users.teamId, count().as('members'))
    .groupBy(users.teamId)
    .as('busy');

// Inlined as a subquery source:
const crowded = await db().from(busy).where(busy.members.gt(5)).get();
// → readonly { teamId: number | null; members: number }[]

// Joined, by its output keys:
const named = await db().from(teams)
    .innerJoin(busy, busy.teamId.eq(teams.id))
    .select(teams.name, busy.members)
    .get();
```

```
select "busy"."teamId" as "c0", "busy"."members" as "c1" from (select "users"."team_id" as "teamId", count(*) as "members" from "users" group by "users"."team_id") as "busy" where "busy"."members" > $1
```

One `as()`, two placements: used on its own, a named query **inlines** as a parenthesised subquery under its alias, as above; declared in `with()`, it stands as a common table expression and is referenced by name (next section). A select with nothing selected over a single source names that source's columns; a **joined** query with nothing selected has a nested shape and no flat row, so it cannot be named — the types refuse the call, and a JavaScript caller sees:

```
The query cannot be built: a joined query with nothing selected has a nested shape and no flat row — select the columns it should expose
```

The name itself is guarded as well: an empty name or one holding a NUL character (`a query name must be a non-empty name without NUL characters`), and an output key starting with `$`, which is reserved for the named query's own metadata (`an output key may not start with '$' — the prefix is reserved for the named query's metadata (key '$id')`).

A named query — and a select builder — can also be interpolated into a `db().sql` template, with its binds renumbered into the statement: a named query splices as a row source (its subquery under its alias, ready for a `from` or a join), a select builder as its compiled statement inline, for the template to wrap as a subquery; see [Tagged templates — What an interpolation becomes](../tagged-templates.md#what-an-interpolation-becomes). The write form, `returning().as('name')`, is covered under [Data-modifying CTEs](#data-modifying-ctes).

---

## Set operations

`union(other)`, `unionAll(other)`, `intersect(other)`, `intersectAll(other)`, `except(other)` and `exceptAll(other)` combine two selects into a **compound** whose row shape is the left side's. `union` de-duplicates the combined rows and `unionAll` keeps every row; the `intersect` and `except` pairs follow the same `All` convention:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const proEmails = db().from(users).select(users.email).where(users.plan.eq('pro'));
const unassigned = db().from(users).select(users.email).where(users.teamId.isNull());

const contacts = await proEmails.union(unassigned).orderBy(users.email.asc()).limit(50).get();
// → readonly { email: string }[]
```

```
(select "users"."email" as "c0" from "users" where "users"."plan" = $1::"plan") union (select "users"."email" as "c0" from "users" where "users"."team_id" is null) order by "c0" asc limit $2
```

What holds for a compound:

- **Compatible rows are a type-level guarantee.** The types refuse a right side whose row is not assignable to the left side's, and a left side with no flat row (a joined query with nothing selected). The builder performs **no runtime check** of the sides' shapes — an incompatible pair built in plain JavaScript reaches the server, which refuses it.
- **Set operations chain.** `a.union(b).unionAll(c)` nests the first compound as the left side of the second.
- **Ordering names a column the left side selects.** A compound has no sources of its own, so `orderBy()` on it is matched against the left select list and emitted by that item's output alias. Ordering by anything else is refused when the statement compiles:

  ```
  The query cannot be built: ordering a set operation needs one of its selected columns — the compound has no sources of its own
  ```

- **Only ordering, `limit()` and `offset()` apply to the compound.** Every select-only clause — `where()`, `distinct()`, `distinctOn()`, `groupBy()`, `having()`, `window()`, `select()`, a join, a row lock, `value()` / `pluck()`, and the walks `chunk()`, `paginate()` and `paginateByOffset()` — is refused at the call, pointing at the sides:

  ```
  The query cannot be built: where() applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining
  ```

  Apply such a clause to a side *before* combining. The row terminals, `count()` and the `exists()` / `notExists()` terminals run over the compound as a whole.
- **A side whose WITH clause writes is refused** when the compound compiles, before any SQL — see [Data-modifying CTEs](#data-modifying-ctes).
- **Encrypted columns in the projection** are admitted by `unionAll()` only — every other set operation compares rows, and ciphertext never compares equal; see [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## Common table expressions

`with(...named)` on a connection, the `DB` facade or a transaction handle heads a statement with common table expressions. It takes one or more named queries and waits for the statement they head: `from(source)` for a read, or one of the write verbs under [Data-modifying CTEs](#data-modifying-ctes). A second `with(...more)` on the chain adds members. Members are emitted in declaration order, and a member may select from one declared before it:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const pros = db().from(users).select(users.id, users.teamId).where(users.plan.eq('pro')).as('pros');
const proTeams = db().from(pros).select(pros.teamId).as('pro_teams');

const rows = await db().with(pros, proTeams)
    .from(teams)
    .where(teams.id.in(db().from(proTeams).select(proTeams.teamId).single()))
    .get();
```

```
with "pros" as (select "users"."id" as "id", "users"."team_id" as "teamId" from "users" where "users"."plan" = $1::"plan"), "pro_teams" as (select "pros"."teamId" as "teamId" from "pros") select "teams"."id" as "c0", "teams"."name" as "c1", "teams"."parent_id" as "c2", "teams"."created_at" as "c3" from "teams" where "teams"."id" in (select "pro_teams"."teamId" as "teamId" from "pro_teams")
```

Inside the statement, a declared member is referenced by its bare name wherever it appears — as the `from()` source, in a join, inside a subquery — and the statement expands the member's columns from the declaration. A member's column names are its output keys, so renaming a column is `.as('key')` on the select item before naming the query. A select headed only by read members is a read; one member that writes makes the whole statement a write (next section).

`with()` is a step, not a statement: inspection and execution live on what it heads — `db().with(pros).from(pros).toSql()`, never on the chain itself.

The refusals:

- `with()` with no members: `with() needs at least one named query`.
- Two members under one name — `with(a.as('x'), b.as('x'))`, or `.with(x).with(x)`: `with() names 'x' twice`.
- A source that reuses a declared member's **name** for a **different** query is refused when the statement compiles rather than silently replaced by the declaration:

  ```
  The query cannot be built: the source 'busy' shadows the with-clause member 'busy' but is a different query — reference the named query with() declared, or alias the source differently
  ```

---

## Recursive queries

`recursive(name, base, (self) => step)` — imported from `voltis/database` — declares a recursive member at the query rather than the verb. `base` is the anchor select; `self` is the member's own reference, typed from the base's flat row, for the step to join; the member is the `union all` of the base and the step. `with()` emits `with recursive` whenever any member was declared this way, so `with()` stays the single CTE verb. The step's reference to `self` is resolved by the member itself and is never a free alias. Select the same columns, in the same order, in both queries — the server checks the union's shape; the builder does not.

Walking an organisation tree down from one team through `teams.parentId`:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, recursive } from 'voltis/database';

const rootId = 1;

const tree = recursive(
    'tree',
    db().from(teams).select(teams.id, teams.name, teams.parentId).where(teams.id.eq(rootId)),
    (self) => db().from(teams)
        .select(teams.id, teams.name, teams.parentId)
        .innerJoin(self, teams.parentId.eq(self.id))
);

const descendants = await db().with(tree).from(tree).orderBy(tree.id.asc()).get();
// → readonly { id: number; name: string; parentId: number | null }[]
```

```
with recursive "tree" as ((select "teams"."id" as "id", "teams"."name" as "name", "teams"."parent_id" as "parentId" from "teams" where "teams"."id" = $1) union all (select "teams"."id" as "id", "teams"."name" as "name", "teams"."parent_id" as "parentId" from "teams" inner join "tree" on "teams"."parent_id" = "tree"."id")) select "tree"."id" as "c0", "tree"."name" as "c1", "tree"."parentId" as "c2" from "tree" order by "tree"."id" asc
```

The root row comes back with its descendants at every depth; a second root and everything under it never enter the walk. The member is an ordinary named query afterwards — `tree.name` is a typed column, and `from(tree)` selects by its keys. The name is checked like any other: an empty or NUL-bearing name is refused with the message quoted under [Named queries as sources](#named-queries-as-sources).

---

## Data-modifying CTEs

A write with `returning()` becomes a named query with `as('name')` — on an insert, an update, a delete or a merge — with one typed column per returned key. Such a member stands **only** inside `with()`: the server admits a data-modifying statement in a `with` clause and nowhere else, so using it as a plain source, without declaring it, is refused when the statement compiles:

```
The query cannot be built: the named query 'removed' is a data-modifying statement — it stands only in a with clause; declare it with with()
```

The chain's write arms — `insert(target)`, `update(target)`, `delete(target)` and `merge(target)`, the last followed by `using(...)` as on [Upserts and merge](./upserts-and-merge.md#merge) — head a write with the members declared before it. Moving rows from one table to another is a delete that returns what it removed, read by the insert that follows:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/ArchivedUsersTable.ts
import { bigint, now, table, text, timestamptz } from 'voltis/database';

export const archivedUsers = table('archived_users', {
    id: bigint().asNumber().primaryKey(),       // users.id, copied — not generated here
    email: text(),
    archivedAt: timestamptz().default(now()),
});
```

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const removed = db().delete(users).where(users.plan.eq('free')).returning(users.id, users.email).as('removed');

const archived = await db().with(removed)
    .insert(archivedUsers)
    .columns(archivedUsers.id, archivedUsers.email)
    .from(db().from(removed).select(removed.id, removed.email))
    .execute();
// → the number of rows inserted

// Or read back what the delete removed:
const readBack = await db().with(removed).from(removed).get();
// → readonly { id: number; email: string }[]
```

```
with "removed" as (delete from "users" where "users"."plan" = $1::"plan" returning "users"."id" as "id", "users"."email" as "email") insert into "archived_users" ("id", "email") select "removed"."id" as "id", "removed"."email" as "email" from "removed"
```

What changes once a member writes:

- **The statement is write-natured.** The write runs wherever the statement runs, so a select headed by a writing member routes to the write side and flags sticky read-your-writes like any write — a keyset page over it included. `explain({ analyze: true })` over such a select is refused, because analysing would perform the write behind a debugging verb; see [Inspecting and explaining — explain()](./debugging.md#explain) and [Read/write splitting — How queries route](../read-write-splitting.md#how-queries-route).
- **Naming a write commits it.** `returning().as('name')` runs the write's own execution guard at the call: an update or delete with no `where()` and no `allowUnrestricted()` is refused there with `UnrestrictedWriteError`, before any `with()` is built — the same guard `execute()` applies ([Writing — The unrestricted-write guard](./writing.md#the-unrestricted-write-guard)).
- **The member's columns are what it returns.** `returning()` with nothing listed exposes the target's own columns; `returning(a, b)` exposes those — the [returning()](./writing.md#returning) rules.
- **A call that would send the statement more than once is refused**, before any SQL, since the write would run each time: `chunk()`, whose every batch is a statement ([Chunking — What every keyset walk requires](./chunking.md#what-every-keyset-walk-requires)), and `paginateByOffset({ withTotal: true })`, whose total is a second one ([Pagination — Offset pagination](./pagination.md#offset-pagination)). Every other terminal — `get()`, `first()`, `firstOrFail()`, `value()`, `pluck()`, `count()`, `exists()` and `notExists()`, `stream()`, a `paginate()` page, a `paginateByOffset()` page without its total — sends the statement once, so the write runs once per call. To read such a query in pieces, use `stream()`: one statement through one cursor, so the write runs once however many round trips its rows take.
- **The write stands at the top of the statement.** Postgres runs an INSERT, UPDATE, DELETE or MERGE in a WITH clause only there, so the builder keeps it there: a `count()` that wraps the whole query (after `distinct()`, grouping, `having`, limits or a lock) and the `exists()` / `notExists()` terminals carry the clause above their wrapper, and an inline `count()` leaves it where it was. A WITH clause that only reads stays where it was, inside the wrapped query. For `db().with(removed).from(removed).select(removed.id).exists()`, the clause sits above the wrapper:

  ```
  with "removed" as (delete from "users" where "users"."plan" = $1::"plan" returning "users"."id" as "id", "users"."email" as "email") select exists (select "removed"."id" as "id" from "removed") as "c0"
  ```

- **Anywhere else, it is refused.** A select whose WITH clause writes cannot stand inside another statement: as a subquery through `single()`, an `exists()` or `in()` subquery, a named query used as a source or a join, another `with()` member, or an insert's select. It is refused with `QueryBuildError` when the statement holding it compiles — from `toSql()` as much as from a terminal — before any SQL, and the message names the position:

  ```
  The query cannot be built: a subquery cannot carry a WITH clause that writes — Postgres runs an INSERT, UPDATE, DELETE or MERGE in a WITH clause only at the top of a statement; declare it with with() on the statement that holds this one, as with(changed).from(changed) or with(changed).insert(target)
  ```

  A side of a set operation is refused the same way, with no outer statement to declare the write on:

  ```
  The query cannot be built: a set operation's side cannot carry a WITH clause that writes — Postgres runs an INSERT, UPDATE, DELETE or MERGE in a WITH clause only at the top of a statement; run the write as a statement of its own
  ```

  Lifting a nested writing clause to the top of the outermost statement, so these positions run, is *Not yet implemented*.
- **A tagged template does not check where it puts one.** A select builder interpolated into a `db().sql` template is spliced whole, its writing member included, and the builder cannot see where the template places it. As the whole template — `` db().sql`${moved}` `` — the member stands at the top of the statement, and the write runs once. Inside the template's own SQL — `` db().sql`select count(*) from (${moved}) as moved` `` — nothing refuses it before the server does: Postgres rejects the statement (SQLSTATE `0A000`, as a [`QueryExecutionError`](../errors.md#queryexecutionerror)), and, like any statement it rejects, that aborts a transaction the template runs in. Wrap such a select with the builder instead, whose refusal comes before any SQL, or declare the write with `with()` on the statement that holds it. A named query is different: it splices as a row source, so a writing member inside one is refused when the template compiles.

---

## Related

- [Reading](./reading.md#terminals) — the terminals `exists()` / `notExists()` run a query outright, and the unresolved-reference guard a correlated subquery relies on.
- [Writing](./writing.md#returning) — `returning()` and the unrestricted-write guard that `returning().as()` runs.
- [Expressions](./expressions.md#the-operators-every-column-has) — `in()` given a `single()` subquery beside the list form, and the combinators a subquery expression joins.
- [Pagination](./pagination.md#keyset-pagination) — a select headed by `with()` pages like any other; a set operation cannot be paginated or chunked.
- [Locking reads](./locking.md#nested-locks) — a lock inside a named query, a CTE member or a subquery is declared by the statement that carries it.
- [Tagged templates](../tagged-templates.md#what-an-interpolation-becomes) — splicing a select builder or a named query into a `db().sql` template.
- [Soft deletes](./soft-deletes.md) — a subquery, a named query, a CTE body and each side of a set operation, filtered by their own builder on a table with the `softDeletes` option.
