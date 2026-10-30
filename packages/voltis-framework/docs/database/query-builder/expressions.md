# Expressions

Every column of a declared table is an **expression**, and everything you do to one — compare it, combine it, order by it, wrap it in a function — produces another. Expressions are what `where()`, `select()`, `orderBy()`, `groupBy()` and `having()` accept, what the write builders assign, and what the helpers exported from `voltis/database` build. This page is the shared foundation; what an expression can do *beyond* it depends on its **family**, catalogued on [Operators by family](./operators.md), [JSON columns](./json.md), [Full-text search and vectors](./full-text-and-vectors.md) and [Aggregates and window functions](./aggregates-and-windows.md).

Two rules never bend. **Every value is a bind**: a value you pass to an operator travels to the server as a `$n` parameter, never as text. And an expression is **immutable**: each call returns a new one, so a condition can be built once, held in a variable and reused in as many queries as you like.

The examples on this page use the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

---

## The model

Three type-only names cover the model, all importable from `voltis/database` for annotations:

| Type | What it is | Where it goes |
|---|---|---|
| `Expression` | The base: a column reference (`users.email`), a helper's result (`count()`, `now()`, `coalesce(...)`), a derived value (`users.id.plus(1)`), a `sql` fragment. Carries a result type, the tables it references, its family and whether it can never be `NULL`. | A select item, an operand, a `groupBy()` key, a write value. |
| `BooleanExpression` | What every comparison and combinator produces. | `where()`, `having()`, a join condition, a `caseWhen()` condition, an aggregate `filter()`. |
| `OrderExpression` | What `asc()` and `desc()` produce: an expression with a direction and, optionally, a null placement. Not an expression itself — it has no operators. | `orderBy()`, `reorder()`, a window's `orderBy`. |

Two more shapes complete the picture. `.as(alias)` yields an **aliased expression** — a select or returning item carrying its expression under an output key. It is a concept, not a type you import: it has no operators and cannot be aliased again, so compose first and alias last ([Output keys](#output-keys)). And a single-column select becomes an expression through its `single()` method — a scalar in a select list, a comparison operand, or the list of an `in()` ([Subqueries as values](./composing-queries.md#subqueries-as-values)).

**References resolve outward.** An expression remembers which tables it names — the `'users'` in `BooleanExpression<'users'>`. A query can run only when every alias its expressions reference is one of its own sources: an outer column with no source is refused at the terminal, at compile time ([Unresolved references](./reading.md#unresolved-references)). A subquery keeps what it lacks as *free* references and its outer query resolves them, which is all a correlated subquery needs.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { and, coalesce, db } from 'voltis/database';
import type { BooleanExpression, Expression, OrderExpression } from 'voltis/database';

function isPaidMember(): BooleanExpression<'users'>
{
    return and(users.plan.eq('pro'), users.teamId.isNotNull());
}

function displayName(): Expression<string, 'users'>
{
    return coalesce(users.name, users.email);
}

const newestFirst: OrderExpression<'users'> = users.createdAt.desc();
const members = await db().from(users)
    .where(isPaidMember())
    .orderBy(newestFirst)
    .select(users.id, displayName().as('label'))
    .get();
// → { id: number; label: string }[]
```

---

## The operators every column has

Whatever its family, every column reference — and every expression derived from one — carries this set:

| Operator | Compiles to | Notes |
|---|---|---|
| `eq(value)` | `… = $n` | The comparand is a value of the column's type, or an expression of that type from any table. |
| `ne(value)` | `… <> $n` | |
| `in(list)` | `… = any($n)` for scalar expressions | The whole scalar list is **one** array bind. Array expressions compare each whole array separately, joined with OR. `in([])` matches nothing. |
| `notIn(list)` | `… <> all($n)` for scalar expressions | Array expressions compare each whole array separately, joined with AND. `notIn([])` matches every row. |
| `in(query.single())` / `notIn(query.single())` | `… in (select …)` / `… not in (select …)` | A single-column select as the list; its binds join the statement's. |
| `isNull()` | `… is null` | On every column, nullable or not. |
| `isNotNull()` | `… is not null` | |
| `isDistinctFrom(value \| null)` | `… is distinct from $n` | The null-safe inequality — the one pair that accepts `null`. |
| `isNotDistinctFrom(value \| null)` | `… is not distinct from $n` | The null-safe equality. |
| `asc()` / `desc()` | `… asc` / `… desc` | An `OrderExpression` — [Ordering expressions](#ordering-expressions). |
| `as(alias)` | an output key | [Output keys](#output-keys). |

A comparand may be another expression: the two tables are then both referenced, and nothing is bound.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const inTeams = await db().from(users).where(users.teamId.in([1, 2, 3])).get();
// → where "users"."team_id" = any($1) — one array bind: [[1, 2, 3]]

const namedAfterTeam = await db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .where(users.name.eq(teams.name))
    .get();
// → where "users"."name" = "teams"."name" — no bind at all

const rootTeams = db().from(teams).select(teams.id).where(teams.parentId.isNull());
const inRootTeams = await db().from(users).where(users.teamId.in(rootTeams.single())).get();
// → where "users"."team_id" in (select "teams"."id" as "id" from "teams" where "teams"."parent_id" is null)
```

A family may cast a comparand on the way in — an enum column compares as `"users"."plan" = $1::"plan"` — so the server compares like with like; the family pages cover each family's own casts and the operators it adds on top of this set.

---

## Null semantics

SQL's three-valued logic is where silent bugs live: `x = null` is *unknown* for every row, so a comparison against it matches nothing and never says why. The builder refuses to build that statement.

- **A `null` comparand is refused.** `eq(null)`, `ne(null)` and every other operator that takes an operand — `gt`, `between`, `plus`, `like`, `concat`, … — reject `null` at the type level, and a call that reaches the runtime anyway is refused when it is built:

  ```
  The query cannot be built: a null operand makes the expression unknown for every row — a comparison then matches nothing and a computation yields null; test for null with isNull() / isNotNull(), compare null-safely with isDistinctFrom() / isNotDistinctFrom(), or coalesce() the operand
  ```

- **A list holding `null` is refused.** `x <> all(array[1, null])` is `NULL` for every row — the classic silent `notIn` bug — so a `null` element is refused when the list is built, naming its position:

  ```
  The query cannot be built: the list given to in() holds null at position 1 — a null never matches in a list; test for it with isNull() instead
  ```

- **`isNull()` / `isNotNull()` ask the null question.** They exist on every column, nullable or not — a declared `NOT NULL` column still reads `NULL` on the unmatched side of a left join, which is the anti-join idiom.
- **`isDistinctFrom()` / `isNotDistinctFrom()` are the null-safe comparisons.** They are the one pair that accepts `null`, and they bind it as a parameter (`is distinct from $1` with `[null]`). Against a value, `isDistinctFrom(1)` keeps the `NULL` rows that `ne(1)` would drop; between two nullable columns, `isNotDistinctFrom()` treats two `NULL`s as equal.
- **`coalesce()` is the answer when a nullable value must take part.** Give the operand a fallback and compare the result: `coalesce(users.name, users.email).eq('ada')` — see [Fallbacks and conditionals](#fallbacks-and-conditionals).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const notInTeamOne = await db().from(users).where(users.teamId.isDistinctFrom(1)).get();
// → where "users"."team_id" is distinct from $1 — rows with no team included

const orphans = await db().from(users)
    .leftJoin(teams, teams.id.eq(users.teamId))
    .where(teams.id.isNull())
    .get();
// → the anti-join: users whose team_id matches no team

const sameParent = await db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .where(users.teamId.isNotDistinctFrom(teams.parentId))
    .get();
// → where "users"."team_id" is not distinct from "teams"."parent_id" — two NULLs compare equal
```

Assignment is the one direction where `null` is welcome: `set({ name: null })` and an insert row's `null` cell mean SQL `NULL` and bind it — see [Writing](./writing.md).

---

## Combinators

Chained `where()` calls conjoin ([Filtering](./reading.md#filtering)); the free combinators build the rest of the logic. Each takes conditions and returns a `BooleanExpression`:

| Helper | Meaning |
|---|---|
| `and(a, b, …)` | Every condition holds. |
| `or(a, b, …)` | At least one holds. |
| `not(condition)` | The condition does not hold. |
| `anyOf(list, predicate)` | The predicate, mapped over the list and combined with `or`. |
| `allOf(list, predicate)` | The predicate, mapped over the list and combined with `and`. |
| `noneOf(list, predicate)` | The negation of `anyOf` — no element satisfies the predicate. |

`and` and `or` are n-ary and **structural**: the compiled tree follows what you wrote, with parentheses wherever a different operator nests inside, so precedence can never change the meaning. Same-operator nesting flattens — `and(a, and(b, c))` compiles as one `a and b and c` — while `or` inside `and` stays grouped. One condition passes through as itself. `anyOf` / `allOf` / `noneOf` take any list — a set of columns, a set of values — and apply one predicate to each element.

A combinator with nothing to combine is refused rather than answering a constant — the message names the helper:

```
The query cannot be built: and() needs at least one condition
```

The same combinators exist as methods on any condition — `a.and(b)`, `a.or(b)`, `a.not()` — beside the three-valued `isTrue()` / `isFalse()`; those belong to the [boolean family](./operators.md#boolean).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { allOf, and, anyOf, db, noneOf, not, or } from 'voltis/database';

const search = 'ada';
const blocked = ['spam@example.com', 'bot@example.com'];

const matches = await db().from(users)
    .where(and(
        users.plan.eq('pro'),
        or(users.email.eq(search), users.name.eq(search)),
        not(users.teamId.isNull()),
    ))
    .get();
// → where "users"."plan" = $1::"plan" and ("users"."email" = $2 or "users"."name" = $3) and not ("users"."team_id" is null)

const mentioned = await db().from(users)
    .where(anyOf([users.email, users.name], (column) => column.eq(search)))
    .get();
// → where "users"."email" = $1 or "users"."name" = $2

const allowed = await db().from(users)
    .where(allOf(blocked, (address) => users.email.ne(address)))
    .get();
// → where "users"."email" <> $1 and "users"."email" <> $2

const none = await db().from(users)
    .where(noneOf(blocked, (address) => users.email.eq(address)))
    .get();
// → where not ("users"."email" = $1 or "users"."email" = $2)
```

---

## Ordering expressions

`asc()` and `desc()` turn any expression into an `OrderExpression` — a column, a `coalesce()`, a `count()`, a `sql` fragment. `nullsFirst()` and `nullsLast()` set the null placement explicitly; without one, the server's own default applies (PostgreSQL sorts `NULL` after every value ascending and before every value descending). An `OrderExpression` fits an ordering position only — `orderBy()`, `reorder()`, a window's `orderBy` — and cannot be compared or used as an operand.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { coalesce, db } from 'voltis/database';

const ordered = await db().from(users)
    .orderBy(users.name.asc().nullsLast(), users.id.desc())
    .get();
// → order by "users"."name" asc nulls last, "users"."id" desc

const byLabel = await db().from(users).orderBy(coalesce(users.name, users.email).asc()).get();
// → order by coalesce("users"."name", "users"."email") asc
```

An encrypted column cannot order rows — ciphertext has no meaningful order ([Encrypted columns](#encrypted-columns)) — and the keyset walks accept only keys that can never be `NULL` ([Never-null](#never-null)). `orderBy()` versus `reorder()`, `latest()` / `oldest()` and `inRandomOrder()` are on [Reading](./reading.md#ordering).

---

## Output keys

Every select or returning item lands on the row under an **output key**, and the key is the row's property name. Which key an item gets is decided by what it is:

- **A column** lands under its property name as declared — `users.teamId` becomes `row.teamId`, whatever the column is called in the database.
- **A free function with a name of its own** — every aggregate, every window function, the server-side values, the full-text `tsRank()` / `tsRankCd()` / `tsHeadline()` helpers and `mergeAction()` — lands under that name: `count()` under `count`, `now()` under `now`, `sum(...)` under `sum`, `rowNumber()` under `rowNumber`.
- **Everything else needs `.as(name)`** — a derived value (`users.id.plus(1)`), `coalesce()` and its siblings, a `caseWhen()`, a `cast()`, a `sql` fragment, a `single()` subquery. Handing one to `select()` bare is a type error, and a call that reaches the runtime is refused when the select list is built:

  ```
  The query cannot be built: a select() item needs an output key — give the expression an alias with .as(name); columns and free functions carry their own
  ```

`.as()` names the key and nothing else: the result carries no operators, so it is always the last call in a chain. An alias must be a non-empty name without `NUL` characters, and `'__proto__'` is refused outright — assigned on a row object it would set the prototype, not a property:

```
The query cannot be built: an output alias cannot be '__proto__' — assigned on a row object it sets the prototype, not a property
```

Two items landing on one key are refused — the rules for renaming and expanding whole tables are on [What comes back](./reading.md#what-comes-back). Output keys belong to the row, not the statement: the compiled SQL aliases every item positionally (`"c0"`, `"c1"`, …), which is what `toSql()` shows ([Inspecting and explaining](./debugging.md#tosql)).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, db, now } from 'voltis/database';

const perTeam = await db().from(users)
    .select(users.teamId, count().as('members'), now())
    .groupBy(users.teamId)
    .get();
// → { teamId: number | null; members: number; now: Instant }[]
```

---

## Never-null

Some expressions cannot be `NULL` by construction, and the builder tracks that fact in the type and at runtime. It matters twice:

- **In the row type.** A selected value is widened with `| null` when a source it references is made nullable by an outer join; a never-null expression keeps its type — `count()` over a left join is still a `number`.
- **In a keyset walk.** `paginate()` accepts a never-null expression as an ordering key, where a nullable one is refused; `chunk()` keys on the first source's primary key — or a `by` tuple of its declared columns — and reads never-null from the declaration alone ([What every keyset walk requires](./chunking.md#what-every-keyset-walk-requires)).

The never-null set:

| Expression | Why |
|---|---|
| `count()`, `countDistinct()` | A count is a number even over no rows. |
| `exists(...)`, `notExists(...)` | A boolean answer, always. |
| `rowNumber()`, `rank()`, `denseRank()`, `ntile(n)` | The ranking window functions number every row. |
| `now()`, `currentDate()`, `random()`, `genRandomUuid()`, `uuidv7()` | The server always produces a value. |
| `mergeAction()` | Every returned row of a `merge` took an arm. |
| `coalesce(...)`, `greatest(...)`, `least(...)` | Never-null **when any argument is**: a never-null expression, or a plain value. |

Everything else makes no such claim, however unlikely a `NULL` looks: `sum()`, `avg()`, `min()`, `max()` and the other aggregates (`boolAnd()` / `boolOr()` are `boolean | null` — `NULL` over no rows), `lag()` / `lead()` / `firstValue()` / `lastValue()`, `nullif()`, `cast()`, a `caseWhen()`, a `single()` subquery and a `sql` fragment. A **column reference** is never-null only through its declaration — the keyset walks read a declared `NOT NULL` column's definition, but as an expression it promises nothing — which has one practical consequence for the fallback helpers: `coalesce(users.name, users.email)` is *not* never-null (both arguments are columns), while `coalesce(users.name, 'anonymous')` is (a plain value settles it).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { coalesce, count, db } from 'voltis/database';

const joined = await db().from(users)
    .leftJoin(teams, teams.id.eq(users.teamId))
    .select(
        users.id,
        teams.name.as('teamName'),
        coalesce(teams.name, 'no team').as('teamLabel'),
        count().as('members'),
    )
    .groupBy(users.id, teams.name)
    .get();
// → { id: number; teamName: string | null; teamLabel: string; members: number }[]
```

---

## Fallbacks and conditionals

| Helper | Meaning | Result |
|---|---|---|
| `coalesce(a, b, …)` | The first non-null argument. | The family of its first expression argument; never-null when any argument is. |
| `nullif(expression, value)` | `NULL` when the two are equal, the expression otherwise. | The expression's own family, nullable. |
| `greatest(a, b, …)` | The largest argument; `NULL` only when every argument is. | As `coalesce`. |
| `least(a, b, …)` | The smallest argument; `NULL` only when every argument is. | As `coalesce`. |
| `caseWhen(condition, value).when(condition, value).else(value)` | The first branch whose condition holds. | Typed by its branches; the family of the first expression branch. |

Arguments may be expressions or plain values, mixed freely; a value binds. `coalesce()`, `greatest()` and `least()` with no arguments are refused:

```
The query cannot be built: coalesce() needs at least one argument
```

A `caseWhen()` chain reads as it compiles: `caseWhen(...)` opens the first branch, `.when(...)` adds one, `.else(...)` closes the expression. Every branch widens the result by its value's type; **without `else()` the result carries `| null`**, because a row matching no branch yields `NULL`. The family settles on the **first expression branch** — a `case` over `users.id` is numeric and keeps `gt()` — and `else()` is what hands back that family's operators, so an unclosed `case` and a `case` whose branches are all plain values are *opaque*: equality, the null tests and ordering only. Give such a value a family with a [`cast()`](#casting) when you need more.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { caseWhen, coalesce, db, greatest, least, now, nullif } from 'voltis/database';

const rows = await db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .select(
        users.id,
        coalesce(users.name, users.email).as('label'),
        nullif(users.name, '').as('nameOrNull'),
        greatest(users.createdAt, teams.createdAt).as('newest'),
        least(users.createdAt, now()).as('earliest'),
        caseWhen(users.plan.eq('pro'), 'paid').else('free tier').as('tier'),
        caseWhen(users.plan.eq('pro'), 10).when(users.teamId.isNull(), 0).as('score'),
    )
    .get();
// → { id: number; label: string; nameOrNull: string | null; newest: Instant; earliest: Instant;
//     tier: string; score: number | null }[]

// A case over a numeric column keeps the numeric operators once else() closes it:
const seniorPros = await db().from(users)
    .where(caseWhen(users.plan.eq('pro'), users.id).else(0).gt(100))
    .get();
// → where case when "users"."plan" = $1::"plan" then "users"."id" else $2 end > $3
```

A `case` whose branches are all plain values is opaque, so it takes a `cast()` to a declaration before it can compare as a number:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { cast, caseWhen, db, integer } from 'voltis/database';

const scored = await db().from(users)
    .where(cast(caseWhen(users.plan.eq('pro'), 10).else(1), integer()).gt(5))
    .get();
// → where case when "users"."plan" = $1::"plan" then $2 else $3 end::int4 > $4
```

An encrypted column cannot appear in any argument or branch of these helpers ([Encrypted columns](#encrypted-columns)).

---

## Casting

`cast(expression, target)` casts an expression to the type a **column declaration** describes — the target is any helper from the schema DSL, so the cast vocabulary is the one you declare tables with, enum type names included:

- `cast(users.id, text())` compiles to `"users"."id"::text` and yields a **text** expression — the patterns and text functions replace the arithmetic.
- `cast(users.email, integer())` goes the other way — a numeric expression, `::int4`.
- `cast(users.createdAt, date())` is a temporal expression of the `date` kind; `cast(column, timestamp())` is how a `date` column gains time-level arithmetic.
- `cast(value, planType)` — an `enumType(...)` declaration as the target — yields an enum expression under the enum's own type name, `::"plan"`. Comparing an enum column already casts its comparand for you; the [enum family](./operators.md#enum) has the details.
- `cast(x, jsonb())` widens to the whole JSON surface, while `cast(x, json())` narrows exactly as a `json` column does — the members `json` lacks are refused at the type level and by name at runtime ([jsonb and json](./json.md#jsonb-and-json)).

The result is typed by the target declaration's cell type and carries the target family's operators, which is what makes a cast the one deliberate way to change a family — [Derived values keep a family](./operators.md#derived-values-keep-a-family) explains the rule it bends. A cast makes no never-null claim.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { cast, date, db, sql, text } from 'voltis/database';

const idsStartingWithOne = await db().from(users)
    .where(cast(users.id, text()).like('1%'))
    .get();
// → where "users"."id"::text like $1

const byDay = await db().from(users)
    .select(users.id, cast(users.createdAt, date()).as('day'))
    .get();
// → "users"."created_at"::date — day: LocalDate

const asPlan = cast(sql<string>`'pro'`, planType).as('plan');
// → ('pro')::"plan" — an enum expression, typed 'free' | 'pro'
```

Neither side of a cast may be encrypted: casting an encrypted column, or casting *to* an encrypted declaration, is refused — encryption happens at the execution boundary, never in the database ([Encrypted columns](./encrypted-columns.md#what-is-refused-and-why)).

---

## Server-side values

Five helpers produce a value on the server. Each is never-null, lands under its own name when selected bare, and is an expression like any other — a select item, a comparison operand, a write value, a declaration default:

| Helper | Compiles to | Type | Value |
|---|---|---|---|
| `now()` | `now()` | `Instant` | The transaction's start instant. |
| `currentDate()` | `current_date` | `LocalDate` | The session's date. |
| `random()` | `random()` | `number` | A `float8` in `[0, 1)`. |
| `genRandomUuid()` | `gen_random_uuid()` | `string` | A random (version 4) uuid. |
| `uuidv7()` | `uuidv7()` | `string` | A time-ordered (version 7) uuid. |

`uuidv7()` is a PostgreSQL 18 function — and PostgreSQL 18 is the floor the module boots against, so it is available on every supported server. It is the recommended generator for a uuid primary key: keys sort in insertion order, which keeps the index local and keeps the keyset walkers' promises — a fixed-boundary `chunk()` never visits a row inserted during the walk only when new keys sort after the boundary, which a random uuid cannot guarantee. Either uuid is text without the pattern operators — compare it with `eq()` or `in()`.

A declaration default — `uuid().primaryKey().default(uuidv7())`, `timestamptz().default(now())` — makes the column optional in an insert; the builder emits no DDL, so the database column must carry the same default — it is what fills the value when an insert omits the column ([Shared modifiers](../schema/columns.md#shared-modifiers)).

```typescript
// modules/Documents/Infrastructure/Persistence/Schema/DocumentsTable.ts
import { now, table, text, timestamptz, uuid, uuidv7 } from 'voltis/database';

export const documents = table('documents', {
    id: uuid().primaryKey().default(uuidv7()),
    title: text(),
    createdAt: timestamptz().default(now()),
});
```

```typescript
// Illustrative — assumes the users table from Declaring tables and the documents table above
import { currentDate, db, genRandomUuid, now, random, uuidv7 } from 'voltis/database';

const stamped = await db().from(users)
    .select(users.id, now(), currentDate(), random(), genRandomUuid(), uuidv7())
    .get();
// → select "users"."id" as "c0", now() as "c1", current_date as "c2", random() as "c3", gen_random_uuid() as "c4", uuidv7() as "c5" from "users"
// → { id: number; now: Instant; currentDate: LocalDate; random: number; genRandomUuid: string; uuidv7: string }[]

const created = await db().insert(documents).values({ title: 'Quarterly review' }).returning(documents.id).first();
// → insert into "documents" ("title") values ($1) returning "documents"."id" as "c0" — the key comes from the column's default

const touched = await db().update(users).set({ createdAt: now() }).where(users.id.eq(1)).execute();
// → update "users" set "created_at" = now() where "users"."id" = $1
```

---

## The `sql` fragment

When the algebra has no spelling for what you need, the free `sql` tag from `voltis/database` writes a **fragment expression** that composes into a builder — a select item, a `where()` condition, an ordering, a `groupBy()` key. It is the composing twin of the connection's executing tag: `db().sql` runs a statement on its own, while a free `` sql`…` `` is an expression inside a builder statement — one concept in two binding contexts, with the same interpolation rules ([Tagged templates](../tagged-templates.md#what-an-interpolation-becomes)).

What a `${…}` becomes inside a fragment:

| You interpolate | It becomes |
|---|---|
| A column reference — `${users.email}` | Its escaped, qualified identifier: `"users"."email"`. |
| A table reference — `${teams}` | Its escaped, schema-qualified name: `"teams"`. |
| Any other expression — `${users.plan.eq('pro')}` | Its compiled SQL — an operator expression wrapped in parentheses, so the surrounding text cannot change its grouping; its binds continue the statement's numbering. |
| Another fragment | Its text inlined, its binds renumbered. |
| A plain value — `${search}` | A bound `$n` parameter, always. |
| An array — `${[1, 2]}` | **One** array bind — pair it with `any(...)`. |
| `db().identifier('name')` | An escaped identifier for a name no declaration carries — `"name"`, never bound. |

A bind is written as `${value}` — never as a hand-written `$n`: the builder numbers the parameters, and `toDebugSql()` refuses a placeholder the statement has no parameter for ([Inspecting and explaining](./debugging.md#todebugsql)).

The builder knows nothing about a fragment beyond what you declare. The generic parameter is its result type — `sql<number>`, `sql<boolean>` — and it defaults to `unknown`, so a `where()` needs a boolean-typed fragment (`sql<boolean>`, or the type TypeScript infers for a fragment written inline in the position) and a comparison needs the operand's type; a write value (`set()`, `values()`) accepts a fragment as written, and the assignment is yours to get right. Its family is **opaque**: equality, the null tests and ordering, nothing family-specific — `cast()` it when you need a family's operators. It is never never-null, and it carries no default key, so a fragment in a select list takes `.as()`.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, sql } from 'voltis/database';

const domain = 'example.com';

const byDomain = await db().from(users)
    .select(users.id, sql<string>`split_part(${users.email}, '@', 2)`.as('domain'))
    .where(sql<boolean>`${users.email} ilike ${'%@' + domain}`)
    .orderBy(sql<number>`length(${users.email})`.desc())
    .get();
// → … split_part("users"."email", '@', 2) … where "users"."email" ilike $1 order by length("users"."email") desc — parameters: ['%@example.com']

const grouped = await db().from(users)
    .where(sql<boolean>`${users.plan.eq('pro')} and ${users.teamId} = any(${[1, 2]})`)
    .get();
// → where ("users"."plan" = $1::"plan") and "users"."team_id" = any($2) — the operator expression parenthesised, the list one bind
```

A fragment is the one escape hatch, with the escape hatch's duties: the text is yours and the server checks it — the algebra's compile-time guards stop at its edge. An encrypted column cannot be interpolated into one: the fragment binds as written and never encrypts, so the statement is refused when it compiles ([Encrypted columns](./encrypted-columns.md#what-is-refused-and-why)).

---

## Encrypted columns

An encrypted column is an operand **nowhere**. The database holds only its ciphertext — random per write — so a comparison could match nothing, an ordering would sort tokens and a computation would work on the token. The column refuses `eq()` / `ne()` / `in()` / `notIn()` / `isDistinctFrom()` / `isNotDistinctFrom()` and `asc()` / `desc()` twice over — the members take `never`, so the call is a compile error, and they throw for a call past the types — and it is refused just as firmly as the *other* side of a comparison, in every argument of `coalesce()` / `nullif()` / `greatest()` / `least()` / `caseWhen()`, as the source of a `cast()`, and inside a `sql` fragment. What ciphertext honestly supports stays: `isNull()` / `isNotNull()`, `as()`, `count()`, selecting the column and assigning a plain value. The full list, the reasons and the Encryption interop are on [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## Related

- [Operators by family](./operators.md) — the operators each family adds on top of this page's set, the method-form combinators, and why a derived value keeps its family.
- [Aggregates and window functions](./aggregates-and-windows.md) — `count()`, `sum()` and the rest, their decodes and nullability, `filter()`, `over()` and the ranking functions.
- [Reading](./reading.md) — where expressions go: `where()`, `select()` and output keys, joins and nullability, `orderBy()` and the terminals.
- [Composing queries](./composing-queries.md#subqueries-as-values) — `single()`, `exists()` / `notExists()` and correlated subqueries; the free references this page's model describes.
- [Tagged templates — what an interpolation becomes](../tagged-templates.md#what-an-interpolation-becomes) — the executing `sql` tag whose rules the fragment shares.
- [Encrypted columns](./encrypted-columns.md) — the one family that is an operand nowhere, and what it supports instead.
