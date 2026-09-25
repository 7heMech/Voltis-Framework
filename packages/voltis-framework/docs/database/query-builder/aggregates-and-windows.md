# Aggregates and window functions

An aggregate folds rows into one value; a window function computes a value per row from the rows around it. In the builder both are ordinary expressions from `voltis/database`: an aggregate lands in a select list under its own name, compares in `having()` like any other value, and gains a window with `.over(...)`. This page lists every aggregate with the type its result decodes to, `filter()` and `distinct()`, the window functions, named windows and frames, and the difference between the `count()` helper and the `count()` terminal.

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table), plus one table those lack — a ledger with an `int8`, an integer and a float column, because what `sum()` and `avg()` decode to depends on the column they run over:

```typescript
// modules/Billing/Infrastructure/Persistence/Schema/PaymentsTable.ts
import { bigint, doublePrecision, foreignId, idPrimaryKey, integer, table, timestamptz } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const payments = table('payments', {
    id: idPrimaryKey(),
    userId: foreignId(() => users.id),
    amountCents: bigint(),             // int8 — arrives as a string
    items: integer(),                  // int4 — arrives as a number
    weight: doublePrecision(),         // float8 — arrives as a number
    settledAt: timestamptz().nullable(),
});
```

---

## Aggregates

Every aggregate is a free function with a name of its own, so it needs no `.as()` — `count()` lands under `count`, `sum(...)` under `sum` — and `.as(name)` renames it ([Output keys](./expressions.md#output-keys)). Several aggregates answer in a type that is not their argument's, and the result type below follows the server's answer through the pinned type map — for columns; a derived expression takes the fallback described under [The string rule](#the-string-rule-and-the-expression-level-decode).

| Helper | Compiles to | Result type | Over no rows |
|---|---|---|---|
| `count(expression?)` | `count(*)`, or `count(expression)` — rows where it is not `NULL` | `number` — the one never-null aggregate | `0` |
| `countDistinct(expression)` | `count(distinct expression)` | `number` — never-null | `0` |
| `sum(expression)` | `sum(expression)` | `number \| null` over a `real()` / `doublePrecision()` column; `string \| null` over every other numeric column — and, as a **typed fallback**, over a derived numeric expression, whose SQL type the builder cannot read | `null` |
| `avg(expression)` | `avg(expression)` | the same rule as `sum` | `null` |
| `min(expression)` / `max(expression)` | `min(…)` / `max(…)` | the argument's own type `\| null` | `null` |
| `boolAnd(condition)` / `boolOr(condition)` | `bool_and(…)` / `bool_or(…)` | `boolean \| null` — **not** never-null | `null` |
| `stringAgg(expression, delimiter)` | `string_agg(expression, $n)` — the delimiter binds | `string \| null` — takes a string-typed argument | `null` |
| `arrayAgg(expression)` | `array_agg(expression)` | `readonly Element[] \| null` — the argument's type as an array | `null` |
| `jsonbAgg(expression)` | `jsonb_agg(expression)` | `readonly Element[] \| null` — a `jsonb` document | `null` |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { avg, count, countDistinct, db, max, sum } from 'voltis/database';

const perUser = await db().from(payments)
    .select(
        payments.userId,
        count().as('payments'),
        countDistinct(payments.items).as('distinctSizes'),
        sum(payments.amountCents).as('cents'),
        avg(payments.items).as('meanItems'),
        sum(payments.weight).as('weight'),
        max(payments.settledAt).as('lastSettled'),
    )
    .groupBy(payments.userId)
    .having(count().gt(1))
    .get();
// → readonly {
//       userId: number;
//       payments: number;            // count — never null
//       distinctSizes: number;
//       cents: string | null;        // sum over an int8 column is numeric — a string
//       meanItems: string | null;    // avg over an integer column is numeric — a string
//       weight: number | null;       // sum over float8 stays a number
//       lastSettled: Instant | null; // the column's own type
//   }[]
```

What the result carries as operators follows the aggregated family: a numeric result keeps the whole numeric surface (`count().gt(1)` in `having()`; `sum(payments.items).gte('10')` — a comparand follows the result's type, so a string result compares against a string), a temporal result keeps the ordering comparisons, and every other family keeps the operators every column has plus `asc()` / `desc()` — `min(users.email)` has no text operators and no `gt()`.

### The string rule, and the expression-level decode

`sum()` over an integer or `numeric()` column answers an `int8` or a `numeric`, `avg()` over one answers a `numeric`, and all of those stay **strings** under the type map — a value past 2⁵³ or with more precision than a double would otherwise lose digits silently ([Why `int8` and `numeric` stay strings](../values-and-types.md#why-int8-and-numeric-stay-strings)). Only a `real()` / `doublePrecision()` argument answers a float, and therefore a `number`. A derived numeric expression (`sum(payments.items.times(2))`) carries no SQL type, so the builder **types** its sum and average `string | null`; the server still answers by its own arithmetic, so an expression derived from a `real()` / `doublePrecision()` column (`sum(payments.weight.times(2))`) arrives as a `number` at runtime despite the `string` type. Derive over integer or `numeric()` columns when the type must be honest, or treat the cell as `unknown` before branching on it.

When a JavaScript number is what you want, declare the decode **on the expression**: `.asNumber()` and `.asBigInt()` exist on every derived numeric expression — an aggregate, an arithmetic result, `round(n)` — and the row assembler applies them to that one cell under the same guard as a `bigint().asNumber()` column ([Column types — Numbers](../schema/columns.md#numbers)).

```typescript
// Illustrative — assumes the payments table declared above
import { avg, db, sum } from 'voltis/database';

const totals = await db().from(payments)
    .select(
        sum(payments.amountCents).asNumber().as('cents'),     // number | null — guarded
        sum(payments.amountCents).asBigInt().as('exactCents'), // bigint | null — exact
        avg(payments.items).as('meanItems'),                   // string | null — read as text
    )
    .first();
```

- **`asNumber()` is the guarded integer decode.** A cell passes when its text is an integer within the safe range; a value past the ceiling **or a fractional value** fails the read with [`UnrepresentableNumericValueError`](../errors.md#unrepresentablenumericvalueerror), never a rounded number. An `avg()` is rarely whole, so `avg(...).asNumber()` refuses most of its own answers — read the string, or divide in the application.
- **`asBigInt()` is the exact decode** for integral text of any magnitude; a fractional cell is refused the same way.
- **Declare the decode last.** `asNumber()` / `asBigInt()` return a plain numeric expression, so `filter()`, `distinct()` and `over()` come before it: `sum(payments.items).filter(condition).asNumber()`.

The same guard already applies, without any declaration, to every cell the builder decodes to `number` on its own: the `count()` / `countDistinct()` results and the `rowNumber()` / `rank()` / `denseRank()` results are `int8` at the server and pass through it.

An encrypted column can be **counted** — `count(column)` counts its non-null cells, which ciphertext answers honestly — but every other aggregate over one is refused when the helper is called; the refusals and their reasons are on [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## filter() and distinct()

Both are methods on the aggregate expression, and both keep its output key.

- **`filter(condition)`** compiles to `filter (where …)` after the call and aggregates only the rows the condition admits — the SQL form of "count the pro users among everyone". It takes one boolean condition; combine several with `and()`.
- **`distinct()`** compiles to `count(distinct …)`, `sum(distinct …)` and so on. `countDistinct(expression)` is `count(expression).distinct()` under the key `countDistinct`.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, countDistinct, db, sum } from 'voltis/database';

const perTeam = await db().from(users)
    .select(
        users.teamId,
        count().as('members'),
        count().filter(users.plan.eq('pro')).as('proMembers'),
        countDistinct(users.plan).as('plansInUse'),
    )
    .groupBy(users.teamId)
    .get();
// → select "users"."team_id" as "c0", count(*) as "c1",
//          count(*) filter (where "users"."plan" = $1::"plan") as "c2",
//          count(distinct "users"."plan") as "c3"
//   from "users" group by "users"."team_id"

const distinctItems = await db().from(payments).value(sum(payments.items).distinct());
// → string | null — sum(distinct "payments"."items")
```

These shapes are refused when the method is called, before anything compiles:

- **A distinct aggregate cannot be windowed.** The server has no distinct form for a window function, so `countDistinct(x).over(...)` — or `.distinct()` followed by `.over()` — throws [`QueryBuildError`](../errors.md#querybuilderror):

  ```
  The query cannot be built: over() cannot window a distinct aggregate — the server has no distinct form for a window function (SQLSTATE 0A000); drop distinct() (count() rather than countDistinct()), or de-duplicate in a subquery and window over that
  ```

- **`distinct()` over an encrypted column** is refused: every ciphertext token is distinct, so `count(distinct …)` would be the row count. The message and the reasoning are on [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## Window functions

`.over(window)` turns an aggregate into a window function — the aggregate's own name, computed per row over its window — and completes the window-only helpers below, which exist only in the `.over(...)` form. A bare `count().over(...)` compiles to `count(*) over (…)` — the row count of each window, and with `over({})` the total row count beside every row, the usual shape for a total next to a page. The argument is a **window specification** or the **name** of a window the query declares; a specification is a plain object whose parts are all optional, and `over({})` is the empty `over ()`:

| Part | Holds | Compiles to |
|---|---|---|
| `partitionBy` | expressions | `partition by …` |
| `orderBy` | ordering expressions — `users.createdAt.desc()` | `order by …` |
| `frame` | a frame — [below](#frames) | `rows …` / `range …` |

| Helper | Compiles to | Result type |
|---|---|---|
| `rowNumber()` | `row_number()` | `number` — never-null |
| `rank()` | `rank()` | `number` — never-null; ties share a rank and leave a gap |
| `denseRank()` | `dense_rank()` | `number` — never-null; ties share a rank, no gap |
| `ntile(buckets)` | `ntile($n)` — the bucket count binds | `number` — never-null, 1-based |
| `lag(expression, offset = 1)` | `lag(expression, $n)` | the argument's type `\| null` — `null` past the partition's edge |
| `lead(expression, offset = 1)` | `lead(expression, $n)` | the argument's type `\| null` |
| `firstValue(expression)` | `first_value(expression)` | the argument's type |
| `lastValue(expression)` | `last_value(expression)` | the argument's type |

Every window result keeps its helper's name as its output key (`rowNumber`, `lag`, …) and `.as()` renames it; a windowed aggregate keeps the aggregate's key and its nullability — `sum(...).over(...)` is still `string | null`, and `.asNumber()` applies to it after `.over()`. A `filter()` declared before `.over()` is kept: `sum(x).filter(c).over(w)` compiles to `sum(x) filter (where c) over (w)`. Results follow the same lens as the aggregates: numeric results keep the numeric surface, temporal ones keep ordering, the rest keep the operators every column has.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, db, lag, rank, rowNumber, sum } from 'voltis/database';

const ranked = await db().from(payments)
    .select(
        payments.id,
        payments.userId,
        rowNumber().over({ partitionBy: [payments.userId], orderBy: [payments.id.asc()] }).as('nthPayment'),
        rank().over({ orderBy: [payments.items.desc()] }).as('sizeRank'),
        lag(payments.amountCents).over({ partitionBy: [payments.userId], orderBy: [payments.id.asc()] }).as('previousCents'),
        sum(payments.items).over({ partitionBy: [payments.userId] }).asNumber().as('userItems'),
        count().over({}).as('total'),
    )
    .orderBy(payments.userId.asc(), payments.id.asc())
    .get();
// → readonly {
//       id: number; userId: number;
//       nthPayment: number; sizeRank: number;
//       previousCents: string | null;   // the int8 column's own type, null on a user's first payment
//       userItems: number | null;       // the windowed sum, decoded
//       total: number;                  // count(*) over () — every row carries the row count
//   }[]
```

A window helper is also an ordering expression — `orderBy(rowNumber().over({ orderBy: [users.createdAt.desc()] }).asc())` orders by the numbered position.

### Named windows

`window(name, specification)` on the select declares a window once, and `.over('name')` refers to it; the declaration compiles into the statement's `window` clause. The name is a value the builder checks, not an identifier you write in SQL:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db, rowNumber, sum } from 'voltis/database';

const byUser = await db().from(payments)
    .select(
        payments.id,
        rowNumber().over('byUser').as('nth'),
        sum(payments.items).over('byUser').as('runningItems'),
    )
    .window('byUser', { partitionBy: [payments.userId], orderBy: [payments.id.asc()] })
    .get();
// → select "payments"."id" as "c0", row_number() over "byUser" as "c1", sum("payments"."items") over "byUser" as "c2"
//   from "payments" window "byUser" as (partition by "payments"."user_id" order by "payments"."id" asc)
```

Both sides are checked. A name must be non-empty and free of `NUL`, on `window()` and on `.over()` alike; declaring the same name twice on one query is refused; and a window helper used without `.over(...)` at all, or `.over('w')` naming a window the query never declared, is refused when the statement compiles — any terminal or `toSql()`. Each is a [`QueryBuildError`](../errors.md#querybuilderror):

```
The query cannot be built: a window name must be a non-empty name without NUL characters
The query cannot be built: the query already declares a window called 'byUser'
The query cannot be built: row_number() is a window call and needs .over(...) — a window specification, or a window declared on the query
The query cannot be built: the query declares no window called 'byUser' — declare it with .window(name, spec)
```

### Frames

A frame narrows the window to the rows around the current one. It is written with **string literals** — the frame vocabulary is not exported from `voltis/database`, so a frame or a window specification is never annotated with a type name: `frame: { mode, start, end? }`, where `mode` is `'rows'` or `'range'` and each bound is `{ bound, offset? }` with `bound` one of `'unbounded preceding'`, `'preceding'`, `'current row'`, `'following'`, `'unbounded following'`.

- `'preceding'` and `'following'` **need** an `offset` — a non-negative safe integer, which binds as a parameter (`rows $1 preceding`). The other bounds take none.
- `end` is optional: a frame with only a `start` compiles to the single-bound form (`rows $1 preceding`), which the server reads as ending at the current row.

```typescript
// Illustrative — assumes the payments table declared above
import { db, sum } from 'voltis/database';

const trailing = await db().from(payments)
    .select(
        payments.id,
        sum(payments.items)
            .over({
                orderBy: [payments.id.asc()],
                frame: { mode: 'rows', start: { bound: 'preceding', offset: 2 } },
            })
            .asNumber()
            .as('lastThreeItems'),
        sum(payments.items)
            .over({
                orderBy: [payments.id.asc()],
                frame: { mode: 'range', start: { bound: 'unbounded preceding' }, end: { bound: 'current row' } },
            })
            .as('runningItems'),
    )
    .get();
// → … over (order by "payments"."id" asc rows $1 preceding) …
//   … over (order by "payments"."id" asc range between unbounded preceding and current row) …
```

A malformed bound is refused when `.over()` or `window()` is called:

```
The query cannot be built: a 'preceding' frame bound needs a non-negative integer offset
The query cannot be built: a 'current row' frame bound takes no offset
```

### Argument checks and encrypted columns

`ntile(buckets)` needs a positive safe integer; `lag()` and `lead()` need a non-negative safe-integer offset. Each refuses at the call, echoing what it received:

```
The query cannot be built: ntile() needs a positive integer bucket count — received 0
The query cannot be built: lag() needs a non-negative integer offset — received -1
The query cannot be built: lead() needs a non-negative integer offset — received 1.5
```

Ciphertext is refused wherever a window would compare cells: `partitionBy` on an encrypted column (every row would form its own partition) and `lag()` / `lead()` / `firstValue()` / `lastValue()` over one are both refused at the call — [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) has the messages.

---

## Terminal count() and expression count()

The helper and the terminal share the name `count()` and are different things:

- **The helper** — `count()` imported from `voltis/database` — is an **expression**: a select item, a `having()` operand, something to `.filter()`, `.distinct()` or `.over()`. It runs nothing on its own.
- **The terminal** — `.count()` on a select builder — **runs the query** and resolves to a `number`: `select count(*)` over it, inline when the count is a plain filter over the sources and as a counted derived table when `distinct`, grouping, `having`, limits, a lock or a set operation change what one row is.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { count, db } from 'voltis/database';

const total = await db().from(users).where(users.plan.eq('pro')).count();
// → number — the terminal: runs `select count(*) from "users" where …`

const perPlan = await db().from(users).select(users.plan, count()).groupBy(users.plan).get();
// → readonly { plan: 'free' | 'pro'; count: number }[] — the helper, one count per group
```

Both decode through the same safe-integer guard. The terminal's wrapping rule, its `count(expression)` form and its refusal on a query that must be wrapped are on [Reading — Terminals](./reading.md#terminals).

---

## Postgres notes

- **A lock cannot sit beside an aggregate, a `group by` or a window function.** The server refuses `select count(*) … for update`, a grouped locking select and a windowed one alike (`FOR UPDATE is not allowed with aggregate functions`, SQLSTATE `0A000`), and the refusal surfaces as a [`QueryExecutionError`](../errors.md#queryexecutionerror). The `count()` and `exists()` terminals are the exception: on a locking select they wrap the locked select as a derived table — `count(*)` over it, `exists (…)` around it — keeping the lock inside — [Locking reads — Terminals under a lock](./locking.md#terminals-under-a-lock).
- **The ranking functions are `int8`s.** `row_number()`, `rank()` and `dense_rank()` arrive as text and are decoded to `number` under the safe-integer guard, like `count()`; `ntile()` is an `integer` and arrives as a `number` directly.
- **`avg()` over an integer column is `numeric`**, so its text carries the server's full scale (`'2.5000000000000000'`); `.asNumber()` refuses it as a fraction. `sum()` over an integer column is whole — `int8` over `smallint()` / `integer()`, `numeric` over `bigint()` — so `.asNumber()` is the right decode for it within the safe range.
- **`sum(distinct …)` and `avg(distinct …)`** are what `distinct()` compiles to on those aggregates — the server de-duplicates the argument's values before folding them.

---

## Related

- [Expressions — Never-null](./expressions.md#never-null) — which aggregates and window functions the row type and the keyset walks treat as never `NULL`, and why `boolAnd()` / `boolOr()` are not among them.
- [Reading — Grouping](./reading.md#grouping) — `groupBy()` / `having()`, the clauses an aggregate lands in; [Terminals](./reading.md#terminals) owns the `count()` terminal's wrapping rule.
- [Operators by family — Numeric](./operators.md#numeric) — the arithmetic and comparisons an aggregate result carries, including `round(n)` and its string answer.
- [Values and types — Why `int8` and `numeric` stay strings](../values-and-types.md#why-int8-and-numeric-stay-strings) — the type map behind `sum()` / `avg()` answering text.
- [Errors — `UnrepresentableNumericValueError`](../errors.md#unrepresentablenumericvalueerror) — what a guarded decode throws past the safe range or on a fraction, and how to resolve it.
- [Encrypted columns — What is refused, and why](./encrypted-columns.md#what-is-refused-and-why) — the aggregate, distinct and partition refusals over ciphertext.
