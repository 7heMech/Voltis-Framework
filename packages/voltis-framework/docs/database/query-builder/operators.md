# Operators by family

Every column reference carries the operators [every column has](./expressions.md#the-operators-every-column-has) — `eq`, `ne`, `in`, `notIn`, `isNull`, `isNotNull`, `isDistinctFrom`, `isNotDistinctFrom`, `asc`, `desc` and `as` — plus a set decided by the column's **family**: the column helper you declared it with (`integer()`, `text()`, `timestamptz()`, `text().array()` …) picks the family, and the family picks the operators — a `timestamptz` column has `after()` and a `text` column has `startsWith()`, and TypeScript shows you exactly that set and nothing else.

This page is the catalogue of those family sets. Each section lists the family's members with the SQL each one compiles to, then shows one of them in use. The JSON, full-text and vector families have pages of their own and appear here only as pointers:

| Family | Declared by | Operators documented on |
|---|---|---|
| Numeric | `smallint`, `integer`, `serial`, `bigint`, `bigserial`, `real`, `doublePrecision`, `numeric` | [Numeric](#numeric) below |
| Text | `text`, `varchar`, `citext`, `uuid` | [Text](#text) below |
| Enum | `enumType(...)` | [Enum](#enum) below |
| Boolean | `boolean` | [Boolean](#boolean) below |
| Temporal | `timestamptz`, `timestamp`, `date`, `time` | [Temporal](#temporal) below |
| Array | a scalar element helper from the readable set followed by `.array()` — which element types are admitted is on [Column types](../schema/columns.md#arrays) | [Arrays](#arrays) below |
| Binary | `bytea` | [Binary](#binary) below |
| JSON | `jsonb`, `json` | [JSON columns](./json.md) — leaves, documents and rewrites |
| Full-text | `tsvector` | [Full-text search and vectors](./full-text-and-vectors.md#full-text-search) |
| Vector | `vector(n)` | [Full-text search and vectors](./full-text-and-vectors.md#vectors) |

The same rules hold across every family. **Every argument is bound**: a value travels as a parameter and an expression contributes its own SQL — nothing on this page splices text. And **no operand takes `null`**: a comparison against an unknown matches nothing and an arithmetic operand of `null` yields `null` for every row, so the builder refuses the call and points you at `isNull()` / `isNotNull()`, the null-safe pair, or `coalesce()` — see [Null semantics](./expressions.md#null-semantics).

The examples below use the `users` table from [Declaring tables](../schema/declaring-tables.md#declaring-a-table) plus this small table, which supplies the column kinds `users` lacks:

```typescript
// modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts
import { boolean, bytea, date, idPrimaryKey, integer, numeric, table, text, time, timestamp, uuid } from 'voltis/database';

export const invoices = table('invoices', {
    id: idPrimaryKey(),
    reference: text(),
    externalId: uuid(),
    quantity: integer(),
    unitPrice: numeric(),
    paid: boolean().default(false),
    issuedOn: date(),
    dueAt: timestamp().nullable(),
    openedAt: time().nullable(),
    tags: text().array(),
    receipt: bytea().nullable(),
});
```

---

## Numeric

The numeric family carries the ordering comparisons and the arithmetic. Every arithmetic result is numeric again, so the operators chain, and a result keeps the receiver's declared decode (a `bigint().asNumber()` column's `plus(1)` still decodes as a number). A JSON leaf carries the same ordering members in its own form — see [Leaves and paths](./json.md#leaves-and-paths).

| Member | Compiles to | Example |
|---|---|---|
| `gt(value)` | `>` | `invoices.quantity.gt(10)` |
| `gte(value)` | `>=` | `invoices.quantity.gte(invoices.id)` |
| `lt(value)` | `<` | `invoices.quantity.lt(100)` |
| `lte(value)` | `<=` | `invoices.quantity.lte(100)` |
| `between(low, high)` | `between … and …` | `invoices.quantity.between(1, 100)` |
| `notBetween(low, high)` | `not between … and …` | `invoices.quantity.notBetween(1, 100)` |
| `plus(amount)` | `+` | `invoices.quantity.plus(1)` |
| `minus(amount)` | `-` | `invoices.quantity.minus(1)` |
| `times(factor)` | `*` | `invoices.quantity.times(3)` |
| `dividedBy(divisor)` | `/` | `invoices.quantity.dividedBy(2)` |
| `modulo(divisor)` | `%` | `invoices.quantity.modulo(7)` |
| `abs()` | `abs(…)` | `invoices.quantity.abs()` |
| `round()` | `round(…)` — to the nearest integer, in the receiver's own type | `invoices.unitPrice.round()` |
| `round(decimalPlaces)` | `round(…::numeric, $n)` — a numeric **string** | `invoices.unitPrice.round(2)` |
| `negate()` | `-…` — the operand is parenthesised only when it is itself an operator expression | `invoices.quantity.negate()` |

A comparand or operand is a value of the column's cell type or an expression of that type — `invoices.quantity.gte(invoices.id)` compares two columns. Because a `numeric` or `bigint` column's cells are strings unless a decode is declared (see [why `int8` and `numeric` stay strings](../values-and-types.md#why-int8-and-numeric-stay-strings)), their comparands are strings too: `invoices.unitPrice.gt('100')` binds the text, and the column establishes the type the server reads it as.

```typescript
// Illustrative — assumes the invoices table declared above
import { db } from 'voltis/database';

const lines = await db().from(invoices)
    .select(
        invoices.id,
        invoices.quantity.times(3).as('tripled'),
        invoices.unitPrice.round(2).as('price'),
    )
    .where(invoices.quantity.between(1, 100))
    .get();
// → "invoices"."quantity" * $1 …  round("invoices"."unit_price"::numeric, $2) …
//   where "invoices"."quantity" between $3 and $4
// → lines[0].tripled is a number; lines[0].price is a string such as '19.99'
```

The bare and the places form of `round` differ on purpose. The server rounds to a number of places for `numeric` alone, so `round(decimalPlaces)` casts its receiver to `numeric` and answers `numeric` — a string under the pinned type map, exactly as `sum()` over an integer column is; casting back to a float would bend the value the map exists to protect. `round()` with no argument is the one-argument server function and keeps the receiver's own type. `round(0)` is the places form, not the bare one. The places count must be a non-negative safe integer, or the call is refused:

```
The query cannot be built: round() takes a non-negative integer number of decimal places — received -1
```

---

## Text

The text family — `text`, `varchar` and `citext`, plus `uuid` as a compared-only member — carries the pattern operators and the text functions. There are no ordering comparisons on text.

| Member | Compiles to | Example |
|---|---|---|
| `like(pattern)` | `like` — the pattern bound as given | `users.email.like('a%')` |
| `notLike(pattern)` | `not like` | `users.email.notLike('%spam%')` |
| `ilike(pattern)` | `ilike` | `users.name.ilike('ada%')` |
| `notIlike(pattern)` | `not ilike` | `users.email.notIlike('%SPAM%')` |
| `startsWith(prefix)` | `like` over the escaped prefix plus `%` | `users.email.startsWith('ada')` |
| `endsWith(suffix)` | `like` over `%` plus the escaped suffix | `users.email.endsWith('@example.com')` |
| `contains(fragment)` | `like` over `%`, the escaped fragment, `%` | `users.email.contains('example')` |
| `regex(pattern)` | `~` | `users.email.regex('^[a-z]+@')` |
| `iregex(pattern)` | `~*` | `users.email.iregex('^ADA')` |
| `lower()` | `lower(…)` | `users.email.lower()` |
| `upper()` | `upper(…)` | `users.email.upper()` |
| `length()` | `length(…)` — a `number` | `users.email.length()` |
| `trim()` | `trim(…)` | `users.email.trim()` |
| `concat(other)` | `\|\|` | `users.email.concat('!')` |
| `toTsVector(configuration)` | `to_tsvector($n::regconfig, …)` | `users.email.toTsVector('english')` |

`lower()`, `upper()`, `trim()` and `concat()` stay in the text family, so they chain (`users.email.upper().concat('!')`); `length()` moves to the numeric family, so it takes the arithmetic and the ordering comparisons. `concat()` takes a value or a text expression, nullable or not.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const matches = await db().from(users)
    .select(users.id, users.email.lower().as('address'), users.email.length().as('size'))
    .where(users.email.endsWith('@example.com'))
    .where(users.name.ilike('ada%'))
    .get();
// → lower("users"."email") …  length("users"."email") …
//   where "users"."email" like $1 and "users"."name" ilike $2
//   $1 = '%@example.com', $2 = 'ada%'
```

### LIKE escaping

The pattern operators fall into two groups. `like`, `notLike`, `ilike`, `notIlike`, `regex` and `iregex` bind the pattern **verbatim** — every metacharacter in it is yours, so `like('a%_b')` means what it says under the server's rules. `startsWith`, `endsWith` and `contains` treat their argument as **data**: `%`, `_` and `\` inside it are escaped with a backslash before the surrounding `%` is added, so a literal `%` in a prefix stays literal. The escaping lives in the bound value, never in the statement text — the condition still rides the plain `like` operator:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
const compiled = db().from(users).where(users.email.startsWith('50%')).toSql();
// → … where "users"."email" like $1   with $1 = '50\%%'
```

### `uuid` has no patterns

A `uuid` column is in the text family, but a uuid is compared, never matched: the whole text set — the pattern operators and the text functions alike — is left off its type, so `invoices.externalId.like(...)` (and `invoices.externalId.lower()`) is a compile error; a `uuid` column's type carries only the operators every column has. The runtime refuses the pattern operators, should one be reached without types:

```
The query cannot be built: pattern operators are not available on a uuid column — a uuid is not text; compare it with eq() or in()
```

`eq()`, `in()` and the rest of the operators every column has work on a `uuid` as on any other column.

### `toTsVector(configuration)`

`toTsVector()` turns a text expression into a full-text document under the named configuration. The configuration argument is required here — an empty name is refused, and there is no `null` form for the server's default as the query parsers have — and it binds cast to `regconfig`, so an unknown configuration fails loud at the server. What to do with the result — `matches()`, ranking and the parsers — is on [Full-text search](./full-text-and-vectors.md#full-text-search).

---

## Enum

An enum column declared with `enumType()` carries the operators every column has and nothing pattern-shaped — an enum is a type of its own, not text — and no ordering comparisons: `asc()` / `desc()` order rows, in the type's **declaration order**, but there is no `gt()`. What the family adds is a cast: every bound value carries the type's name, so a value compares as the enum on every path.

| Member | Compiles to | Example |
|---|---|---|
| `eq(value)` / `ne(value)` | `= $n::"plan"` / `<> $n::"plan"` | `users.plan.eq('pro')` |
| `in(values)` / `notIn(values)` | `= any($n::"plan"[])` / `<> all($n::"plan"[])` | `users.plan.in(['free', 'pro'])` |
| `asc()` / `desc()` | `order by … asc` — declaration order | `users.plan.asc()` |

The value type is the literal union of the declared values, so an undeclared label is a compile error rather than a server rejection:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const anyPlan = await db().from(users)
    .where(users.plan.in(['free', 'pro']))
    .orderBy(users.plan.asc())
    .get();
// → where "users"."plan" = any($1::"plan"[]) order by "users"."plan" asc
```

A schema-qualified type (`enumType('app.plan', [...])`) carries both halves of its name into the cast. To match an enum by pattern, cast it into the text family; to compare text as the enum, cast the other way — both are [`cast()`](./expressions.md#casting):

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { cast, text } from 'voltis/database';

const startsWithP = cast(users.plan, text()).startsWith('p');
// → "users"."plan"::text like $1

const asPlan = cast(users.email, planType).eq('pro');
// → "users"."email"::"plan" = $1::"plan"
```

---

## Boolean

The boolean family carries the combinators in method form and the three-valued tests.

| Member | Compiles to | Example |
|---|---|---|
| `and(other)` | `… and …` | `invoices.paid.and(invoices.quantity.gt(0))` |
| `or(other)` | `… or …` | `invoices.paid.or(invoices.quantity.eq(0))` |
| `not()` | `not …` | `invoices.paid.not()` |
| `isTrue()` | `… is true` | `invoices.paid.isTrue()` |
| `isFalse()` | `… is false` | `invoices.paid.isFalse()` |

Every comparison on this page produces a boolean expression, so `and()` / `or()` / `not()` are available on any condition, not only on a boolean column. Same-operator nesting flattens (`a.and(b.and(c))` compiles as one `and` list) while a different operator inside stays nested and parenthesised, so precedence can never change the meaning. The free functions — `and(...)`, `or(...)`, `not(...)`, `anyOf(...)`, `allOf(...)`, `noneOf(...)` — are the same combinators without a receiver, documented under [Combinators](./expressions.md#combinators).

`isTrue()` and `isFalse()` are the three-valued tests: `x is true` is **false** for a `NULL`, where `x = true` is unknown. The difference shows the moment a condition is negated — `invoices.paid.isTrue().not()` keeps the rows whose flag is `NULL`, and `invoices.paid.eq(true).not()` drops them, because `not` of unknown is still unknown. A boolean column is itself a condition, so `where(invoices.paid)` compiles as written.

```typescript
// Illustrative — assumes the invoices table declared above
import { db } from 'voltis/database';

const settled = await db().from(invoices)
    .where(invoices.paid.isTrue().or(invoices.quantity.eq(0)))
    .get();
// → where "invoices"."paid" is true or "invoices"."quantity" = $1
```

---

## Temporal

The temporal family — `timestamptz`, `timestamp`, `date` and `time` — carries the ordering comparisons under temporal names, shifting by a `Duration`, and the date parts. Which parts a column exposes depends on its kind — the table under [`atZone(zone)` and the parts](#atzonezone-and-the-parts) says which.

| Member | Compiles to | Example |
|---|---|---|
| `before(value)` | `<` | `users.createdAt.before(now())` |
| `after(value)` | `>` | `users.createdAt.after(lastWeek)` |
| `gt` / `gte` / `lt` / `lte` / `between` / `notBetween` | as on the [numeric family](#numeric) | `users.createdAt.between(from, to)` |
| `plus(duration)` | `+ $n::interval` | `users.createdAt.plus(Duration.ofDays(30))` |
| `minus(duration)` | `- $n::interval` | `users.createdAt.minus(Duration.ofHours(2))` |
| `atZone(zone)` | `(… at time zone $n)` — `timestamptz` only | `users.createdAt.atZone('Europe/London')` |
| `year()` / `month()` / `day()` | `extract(year from …)::int` — a `number` | `invoices.issuedOn.year()` |
| `hour()` / `minute()` / `second()` | `extract(hour from …)::int` — a `number` | `invoices.dueAt.hour()` |
| `date()` / `time()` | `…::date` / `…::time` | `invoices.dueAt.date()` |

`before()` and `after()` are `lt()` and `gt()` under the names a date reads best with. A comparand is a value of the column's primitive — an `Instant` for `timestamptz`, a `LocalDateTime` for `timestamp`, a `LocalDate` for `date`, a `LocalTime` for `time` — or a temporal expression such as `now()` / `currentDate()`; the primitive binds as a native temporal literal.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import { Duration, Instant } from 'voltis/datetime';

const lastWeek = Instant.now().minus(Duration.ofDays(7));

const recent = await db().from(users)
    .where(users.createdAt.after(lastWeek))
    .get();
// → where "users"."created_at" > $1
```

### Shifting by a `Duration`

`plus()` and `minus()` take a [`Duration`](../../datetime/durations.md#single-unit-factories) and bind its ISO 8601 form cast to `interval`, so `plus(Duration.ofDays(30))` compiles to `+ $1::interval` with `P30D` bound. A **negative** duration binds its magnitude and flips the operator instead — `plus(Duration.ofDays(-1))` compiles to `- $1::interval` with `P1D` — because the server reads an interval literal's sign per field and rejects the leading sign the primitive renders.

A `date` column shifts by **date-level units only**: years, months, weeks and days. The shift casts back to `date`, exact because a date-level shift always lands on midnight. A duration carrying hours, minutes, seconds or milliseconds is refused with the cast that makes time arithmetic meaningful:

```
The query cannot be built: a date shifts by date-level units only (years, months, weeks, days) — for time arithmetic cast it first, as cast(column, timestamp()).plus(duration)
```

```typescript
// Illustrative — assumes the invoices table declared above
import { currentDate, db } from 'voltis/database';
import { Duration } from 'voltis/datetime';

const overdue = await db().from(invoices)
    .where(invoices.issuedOn.plus(Duration.ofDays(30)).before(currentDate()))
    .get();
// → where ("invoices"."issued_on" + $1::interval)::date < current_date   with $1 = 'P30D'
```

### `atZone(zone)` and the parts

A `timestamptz` is an absolute instant, and its calendar parts do not exist until a zone fixes the day boundary — the same moment is Tuesday in one zone and Wednesday in another. So a `timestamptz` column exposes no part directly: `atZone(zone)` binds an IANA zone name and answers a wall-clock datetime in that zone, and the parts hang off that. The zone-free kinds extract directly, each only the parts it carries:

| Column kind | Exposes |
|---|---|
| `timestamptz` (`Instant`) | `atZone(zone)` only — every part is on the zoned value |
| `timestamp` (`LocalDateTime`) and a zoned value | `year()`, `month()`, `day()`, `hour()`, `minute()`, `second()`, `date()`, `time()` |
| `date` (`LocalDate`) | `year()`, `month()`, `day()` |
| `time` (`LocalTime`) | `hour()`, `minute()`, `second()` |

The types show exactly that table. The runtime enforces the `timestamptz` rows fail-closed for a caller without types — a part asked of a `timestamptz` without `atZone()`, and `atZone()` on a zone-free kind, are refused; which parts a `date` or `time` column carries is the types' contract alone, and a part the kind lacks reaches the server:

```
The query cannot be built: date parts on a timestamptz need atZone(zone) first — the day boundary depends on the zone
```

```
The query cannot be built: atZone() applies to a timestamptz — a zone-free temporal already has its parts directly
```

```
The query cannot be built: atZone() needs a non-empty IANA time zone name
```

Every part is a `number` in the numeric family, so it takes the arithmetic and the comparisons — `invoices.issuedOn.month().eq(6)` compiles to `extract(month from "invoices"."issued_on")::int = $1`. **`second()` truncates**: `extract(second …)` answers a fractional value and a cast to `int` would round, so `:59.6` would answer `60` — a second of no minute — and the builder emits `floor(extract(second from …))::int` instead. `date()` and `time()` project a datetime onto its calendar date and its wall time, each carrying the projected kind so its comparisons take that kind's primitive (a `LocalDate`, a `LocalTime`) and a keyset boundary casts back to it — the projected value's type keeps the full part surface, so a part the projected kind lacks (`date().hour()`) is a server error rather than a compile error.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const byLocalDay = await db().from(users)
    .select(
        users.createdAt.atZone('Europe/London').date().as('day'),
        users.createdAt.atZone('Europe/London').hour().as('hour'),
    )
    .get();
// → ("users"."created_at" at time zone $1)::date …  extract(hour from ("users"."created_at" at time zone $2))::int …
// → byLocalDay[0].day is a LocalDate; byLocalDay[0].hour is a number
```

---

## Arrays

A column declared with `.array()` carries the containment and overlap tests, the element test, its length and the rewrites. Each whole-array argument binds as **one** Postgres array parameter. `tags.in([['a', 'b'], ['c']])` tests equality with either whole array, using one parameter per candidate and OR between comparisons; `notIn()` uses AND between inequalities. These membership lists can contain arrays of different lengths and arrays holding null elements. A null candidate itself is refused, as for scalar membership.

| Member | Compiles to | Example |
|---|---|---|
| `contains(other)` | `@> $n` | `invoices.tags.contains(['a', 'b'])` |
| `containedBy(other)` | `<@ $n` | `invoices.tags.containedBy(['a', 'b', 'c'])` |
| `overlaps(other)` | `&& $n` | `invoices.tags.overlaps(['q1', 'q2'])` |
| `includes(element)` | `@> $n` with a one-element array bound | `invoices.tags.includes('urgent')` |
| `length()` | `array_length(…, $n)` — the dimension `1` bound; `number \| null` | `invoices.tags.length()` |
| `append(element)` | `array_append(…, $n)` | `invoices.tags.append('archived')` |
| `prepend(element)` | `array_prepend($n, …)` | `invoices.tags.prepend('first')` |
| `remove(element)` | `array_remove(…, $n)` | `invoices.tags.remove('urgent')` |

`includes(x)` is `contains([x])` — one operator serves both shapes. Containment follows the server's own rule that every array contains the empty array, so `contains([])` matches every row. `length()` is nullable because an empty array has no first dimension: the server answers `NULL` for it, and the type says `number | null`.

```typescript
// Illustrative — assumes the invoices table declared above
import { db } from 'voltis/database';

const urgent = await db().from(invoices)
    .where(invoices.tags.includes('urgent'))
    .where(invoices.tags.overlaps(['q1', 'q2']))
    .get();
// → where "invoices"."tags" @> $1 and "invoices"."tags" && $2
//   $1 = ['urgent'], $2 = ['q1', 'q2']
```

`append()`, `prepend()` and `remove()` are array-valued, so they stay in the family and belong in an update's `set()`. Each binds one element, which must be a database value — `null` is a legal element, since an array may hold `NULL`s — and names itself when it is not:

```typescript
// Illustrative — assumes the invoices table declared above
const archived = await db().update(invoices)
    .set({ tags: invoices.tags.append('archived') })
    .where(invoices.id.eq(1))
    .execute();
// → update "invoices" set "tags" = array_append("invoices"."tags", $1) where "invoices"."id" = $2
```

```
The query cannot be built: the element given to append() is undefined, not a database value — use null for SQL NULL
```

The same one-array bind is how a list binds everywhere in the builder: `users.id.in([3, 7, 42])` compiles to `"users"."id" = any($1)` with the whole list as a single parameter — see [The value domain](../values-and-types.md#the-value-domain) for what a bound array may hold. Which element kinds an array column can read back is a declaration matter, on [Column types](../schema/columns.md#arrays).

---

## Binary

A `bytea` column carries the operators every column has and nothing more: equality and membership against a `Uint8Array`, the null-safe pair and the null tests. There are no pattern, ordering or arithmetic members — there is nothing a byte string means that they could ask.

| Member | Compiles to | Example |
|---|---|---|
| `eq(value)` / `ne(value)` | `= $n` / `<> $n` | `invoices.receipt.eq(bytes)` |
| `isNull()` / `isNotNull()` | `is null` / `is not null` | `invoices.receipt.isNull()` |

```typescript
// Illustrative — assumes the invoices table declared above
import { db } from 'voltis/database';

const receipt = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

const matching = await db().from(invoices)
    .where(invoices.receipt.eq(receipt))
    .get();
// → where "invoices"."receipt" = $1
```

The cell arrives as a `Uint8Array`, and a bound `Uint8Array` travels as `bytea` bytes — see [Sending values](../values-and-types.md#sending-values). Declaring one is on [Column types](../schema/columns.md#binary).

---

## Derived values keep a family

An expression's operators come from its **family**, not from its TypeScript type — and a derived value carries the family of the expression it derives from. That is why the surfaces on this page chain: `users.email.upper()` is still text, so it takes `.concat('!')`; `invoices.quantity.minus(1)` is still numeric, so it takes `.abs()`; `users.createdAt.plus(Duration.ofDays(30))` is still temporal, so it takes `.before(now())`. Where a member changes the kind of value, it changes the family with it: text's `length()` and every date part are numeric, `date()` / `time()` are temporal of the projected kind, and `toTsVector()` is full-text.

The fallback and conditional helpers follow the same rule. `coalesce()`, `greatest()` and `least()` carry the family of their **first expression argument**; `nullif()` carries its expression's; a `caseWhen(...).else(...)` settles on its first expression branch. So `coalesce(users.name, users.email).upper()` compiles, and a numeric `case` keeps `gt()`. A derived value built from **values alone** — `coalesce('a', 'b')` — has no family to carry and keeps equality alone. The runtime picks the expression class from the same family the types show, so what autocomplete offers is exactly what the object has.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { coalesce, db } from 'voltis/database';

const labels = await db().from(users)
    .select(coalesce(users.name, users.email).upper().as('label'))
    .get();
// → upper(coalesce("users"."name", "users"."email"))
```

[`cast()`](./expressions.md#casting) is the one operation that changes a family on purpose: its target is a column declaration, and the result takes the target's family surface. `cast(users.id, text())` leaves the arithmetic behind and takes the patterns — `.startsWith('1')` compiles to `"users"."id"::text like $1`; `cast(users.email, integer())` does the reverse; `cast(invoices.issuedOn, timestamp())` is how a `date` gains time-level arithmetic, exactly as the refusal above suggests. An enum target restores the enum's casts, a temporal target its kind, and an encrypted column can be neither the source nor the target of a cast — see [Encrypted columns](./encrypted-columns.md).

---

## Related

- [Column types](../schema/columns.md) — the helpers that decide a column's family, `.array()`, the numeric decodes and the enum, temporal and binary declarations.
- [Expressions](./expressions.md) — the operators every column has, null semantics, the free combinators, `cast()` and the fallback helpers whose derived values this page describes.
- [JSON columns](./json.md) — the `jsonb` / `json` family: leaves, documents and rewrites.
- [Full-text search and vectors](./full-text-and-vectors.md) — what `toTsVector()` feeds, the query parsers, and the vector distance operators.
- [Durations](../../datetime/durations.md) — the `Duration` primitive that `plus()` / `minus()` bind, its factories and its sign.
- [Values and types](../values-and-types.md) — the value domain every argument here binds within, and why `numeric` and `int8` are strings.
