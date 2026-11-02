# Column types

Every column in a [`table()` declaration](./declaring-tables.md) starts as a call to one of the column helpers exported from `voltis/database`. The helper decides, at once, the **SQL type** the column holds, the **cell type** a row carries for it — `string`, `number`, `Instant`, a literal union, a declared JSON shape — and the **operator family** its reference exposes in a query, so `users.email` offers `like()` where `users.createdAt` offers `before()`. Modifiers chained onto the helper refine the declaration one fact at a time: nullability, a default, the primary key, a reference, a unique constraint, an index, a comment, a collation, an identity or a generation expression, a decode, an array.

Every helper takes an optional column-name argument that overrides the table's naming rule for that one column, always as its **last** argument — `integer('legacy_id')`, `varchar(255, 'legacy_name')`, `vector(3, 'embedding_vector')`; `enumType()` is the exception — it takes none — and the spread helpers `timestamps()` and `softDeletes()` take no argument at all. A declaration is immutable: every modifier returns a new declaration and leaves the receiver as it was, which is what makes one enum declaration safe to share between tables.

---

## The families

| Helper | SQL type | Cell type | Operators |
|---|---|---|---|
| `smallint()` | `int2` | `number` | [Numeric](../query-builder/operators.md#numeric) |
| `integer()` | `int4` | `number` | [Numeric](../query-builder/operators.md#numeric) |
| `serial()` | `serial` | `number` — filled by its sequence, so the insert key is optional | [Numeric](../query-builder/operators.md#numeric) |
| `bigint()` | `int8` | `string` — `number` or `bigint` with a [declared decode](#numbers) | [Numeric](../query-builder/operators.md#numeric) |
| `bigserial()` | `bigserial` | `string` — as `bigint()`, and the insert key is optional | [Numeric](../query-builder/operators.md#numeric) |
| `real()` | `float4` | `number` | [Numeric](../query-builder/operators.md#numeric) |
| `doublePrecision()` | `float8` | `number` | [Numeric](../query-builder/operators.md#numeric) |
| `numeric()`, `numeric(precision)`, `numeric(precision, scale)` | `numeric` — `numeric(p)` records a scale of 0 | `string` | [Numeric](../query-builder/operators.md#numeric) |
| `text()` | `text` | `string` | [Text](../query-builder/operators.md#text) |
| `varchar()`, `varchar(length)` | `varchar` | `string` | [Text](../query-builder/operators.md#text) |
| `citext()` | `citext` | `string` | [Text](../query-builder/operators.md#text) |
| `uuid()` | `uuid` | `string` | [Text](../query-builder/operators.md#text) — without the pattern operators |
| `enumType(name, values)` | the named enum type | the literal union of `values` | [Enum](../query-builder/operators.md#enum) |
| `boolean()` | `boolean` | `boolean` | [Boolean](../query-builder/operators.md#boolean) |
| `timestamptz()`, `timestamptz(precision)` | `timestamptz` | `Instant` | [Temporal](../query-builder/operators.md#temporal) |
| `timestamp()`, `timestamp(precision)` | `timestamp` | `LocalDateTime` | [Temporal](../query-builder/operators.md#temporal) |
| `date()` | `date` | `LocalDate` | [Temporal](../query-builder/operators.md#temporal) |
| `time()`, `time(precision)` | `time` | `LocalTime` | [Temporal](../query-builder/operators.md#temporal) |
| `jsonb<Shape>()` | `jsonb` | `Shape` | [JSON](../query-builder/json.md) |
| `json<Shape>()` | `json` | `Shape` | [JSON](../query-builder/json.md) — the narrowed surface |
| `bytea()` | `bytea` | `Uint8Array` | [Binary](../query-builder/operators.md#binary) |
| `vector(n)` | `vector`, `n` dimensions | `readonly number[]` | [Vectors](../query-builder/full-text-and-vectors.md#vectors) |
| `tsvector()` | `tsvector` | `string` — an opaque text form | [Full-text](../query-builder/full-text-and-vectors.md#full-text-search) |

The cell type is what `typeof users.$row` carries for the column and what an insert or update value must be; `nullable()` widens it with `| null`. The cell types follow the module's [type map](../values-and-types.md#the-postgres-type-map) — an `int8` is a `string` for the same reason there as here.

A declaration built from several families at once, as a reference for the sections below:

```typescript
// modules/Catalogue/Infrastructure/Persistence/Schema/ProductsTable.ts
import { bigint, boolean, idPrimaryKey, integer, jsonb, now, numeric, table, text, timestamptz, uuid, uuidv7 } from 'voltis/database';

type Dimensions = {
    widthMm: number;
    heightMm: number;
};

export const products = table('products', {
    id: idPrimaryKey(),
    publicId: uuid().default(uuidv7()),
    sku: text(),
    status: text().oneOf(['draft', 'live', 'retired']),
    price: numeric(),
    stock: integer().default(0),
    viewCount: bigint().asNumber(),
    tags: text().array(),
    dimensions: jsonb<Dimensions>().nullable(),
    isFeatured: boolean().default(false),
    createdAt: timestamptz().default(now()),
});

// typeof products.$row →
// {
//     id: number; publicId: string; sku: string; status: 'draft' | 'live' | 'retired';
//     price: string; stock: number; viewCount: number; tags: readonly string[];
//     dimensions: Dimensions | null; isFeatured: boolean; createdAt: Instant;
// }
```

---

## Shared modifiers

Every family carries the same shared modifiers. Each returns the declaration with one fact changed and records it on the declaration; nullability, a default, the primary key and a generation expression are read by the builder's typing and statement shapes. A reference and a unique constraint are read by the [ORM](../orm/index.md) — relations and a commit's write order follow the references, and duplicate translations and upserts match the unique constraints — while an index and a comment are recorded only. None of them emits DDL, and `schema:validate` checks only the references among them, against the other declarations, never against the database ([Validating schemas](./validating-schemas.md)).

- **`nullable()`** — the cell type gains `| null`, and the column's key becomes optional in the insert shape. Available on every family, an encrypted column included.
- **`default(value)`** — a value of the cell type, or a server-side expression such as `now()`, `currentDate()`, `uuidv7()` or `genRandomUuid()` ([Server-side values](../query-builder/expressions.md#server-side-values)). The default is **recorded, and applied by the database**: an insert that omits the column leaves it to the database, which fills the value under its own definition of the column. The framework fills a defaulted column in the app in these cases instead: a table's `timestamps` option stamps its two times ([The timestamp helpers](#the-timestamp-helpers)), and a table repository's `make()` gives a one-column `uuid` primary key with a default a UUIDv7 of its own when the values leave it out ([Table repositories](../orm/table-repositories.md)). The insert key becomes optional. A `null` default is outside the value type — declare the column `nullable()` and omit it instead.
- **`primaryKey()`** — records the column as the primary key and sets it not-null, whatever came before it in the chain. A composite key is the `primaryKey` option of `table()`; the two forms exclude each other — see [Keys and relations — primary keys](./keys-and-relations.md#primary-keys). A new table's key is `idPrimaryKey()`, a 64-bit identity the database generates.
- **`references(() => other.column, options?)`** — records a foreign-key target as a thunk, so two tables that reference each other declare cleanly in either order, with the key's `onDelete` / `onUpdate` actions and its deferrability. The referencing column has the key's own type — `foreignId(() => teams.id)` for an `idPrimaryKey()` — and a column referencing its own table annotates the thunk's return type. No constraint is emitted and the query builder infers no JOIN from it; the ORM's relations find the columns they match rows by from it, and a commit orders its writes by it. [Keys and relations — foreign keys](./keys-and-relations.md#foreign-keys) has the whole of it.
- **`unique()`**, **`index()`** — a unique constraint or a btree index over the one column, recorded under Postgres's own name ([Constraints and indexes](./constraints-and-indexes.md#column-level-facts)).
- **`comment(text)`** — the column's comment, recorded.
- **`generatedAs(() => expression, options?)`** — the database computes the column, so the key leaves the write shapes ([Generated and identity columns](./generated-and-identity-columns.md#generated-columns)).

Some modifiers belong to particular families: `identity()` on `smallint()`, `integer()` and `bigint()` ([Generated and identity columns](./generated-and-identity-columns.md#identity-columns)), and `collate(name)` on the text family except `uuid()` — the collation the column compares and sorts under, recorded.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { foreignId, idPrimaryKey, now, timestamptz } from 'voltis/database';

idPrimaryKey();                                // number; no insert key (the database generates it)
foreignId(() => teams.id).nullable();          // number | null; the key's own type, recorded, nothing enforced
timestamptz().default(now());                  // Instant; the database stamps the row
```

Chain order is free. The family-specific modifiers — `oneOf()`, `asNumber()` / `asBigInt()`, `array()`, `configuration()`, `encrypted()`, `collate()`, `identity()` — live on the family's own declaration class, and the shared modifiers hand back that same class, so a family modifier may follow a shared one. Alongside that freedom: `array()` lifts a bare element and refuses one that already carries a modifier, so nullability and defaults go on the array, after `array()`; `text().default('x').encrypted()` is refused at declaration, exactly as `text().encrypted().default('x')` is; and `.nullable()` is refused after `primaryKey()` or `identity()`, while before them it is overridden to not-null.

```typescript
// Illustrative — chain order
import { bigint, integer, text } from 'voltis/database';

text().oneOf(['draft', 'live']).nullable();   // ✓
text().nullable().oneOf(['draft', 'live']);   // ✓ the same declaration
bigint().nullable().asNumber();               // ✓
integer().array().nullable();                 // ✓ the array first, its nullability after

// integer().nullable().array() — refused at declaration: array() lifts a bare element
```

---

## Arrays

`.array()` lifts a scalar declaration into the array family over that element type — one dimension. The SQL type is the element's with `[]` appended and the cell type is `readonly Element[]`, so `text().array()` is a `text[]` column carrying `readonly string[]`. The array declaration starts fresh — not nullable, no default, not a key — and **nullability and defaults are declared on the array**, after `array()`, where they apply to the array cell rather than to its elements. The element's column-name override travels onto the array:

```typescript
// modules/Catalogue/Infrastructure/Persistence/Schema/ListingsTable.ts
import { idPrimaryKey, integer, table, text } from 'voltis/database';

export const listings = table('listings', {
    id: idPrimaryKey(),
    tags: text().array(),                       // text[] — readonly string[]
    scores: integer().array().nullable(),       // int4[] — readonly number[] | null
    oldIds: integer('legacy_ids').array(),      // the column is legacy_ids, not old_ids
    statuses: text().oneOf(['open', 'closed']).array(), // readonly ('open' | 'closed')[]
});
```

The element kinds an array may be declared over are exactly those whose array the driver reads back as the type the declaration promises: `boolean`, `smallint`, `integer`, `bigint`, `real`, `doublePrecision`, `text`, `varchar`, `uuid`, `bytea`, `json`, `jsonb`, `date`, `time`, `timestamp` and `timestamptz`. Each element arrives as its scalar would — an `int8[]` is an array of exact digit **strings**, a `timestamptz[]` an array of `Instant`s, a `jsonb[]` an array of parsed documents ([Delegated types](../values-and-types.md#delegated-types-same-contract-driver-parsed)).

Every other element kind is refused at declaration with `SchemaDefinitionError`, because its cells would arrive as something other than the declared type and nothing would say so — `numeric()`, `serial()`, `bigserial()`, `citext()`, an `enumType(…)`, `vector(n)` and `tsvector()`:

```
Invalid schema definition: an array of 'numeric' would not read back as the type it declares — the driver parses the built-in array types only. Declare the element as one of those (an enum's values as text().oneOf([...]), citext as text()) or hold the collection in a jsonb column.
```

An element carrying a declared decode is refused too — `bigint().asNumber().array()` — because a decode converts one cell, not each element:

```
Invalid schema definition: an array element cannot carry the 'number' decode — a declared decode converts ONE cell, not each element, so the elements would arrive undecoded under a type that says otherwise. Drop the decode and convert the elements where you read them.
```

Element decoding covers the readable kinds above only: there is no per-element `asNumber()`, so an `int8[]` stays an array of strings and is converted where it is read. There is no second dimension — an array declaration has no `array()` of its own — and no array of ciphertext: an encrypted declaration has no `array()`, and an array has no `encrypted()`. Containment, overlap and element tests, `append()` / `prepend()` / `remove()` and `length()` are on the [Arrays](../query-builder/operators.md#arrays) operator family.

---

## Numbers

`smallint()`, `integer()`, `serial()`, `real()` and `doublePrecision()` arrive as `number`, which represents every value those types can hold. `bigint()`, `bigserial()` and `numeric()` arrive as **strings**: an `int8` past 2⁵³ and an arbitrary-precision `numeric` both lose digits in a `number`, and the type map refuses silent loss ([Why `int8` and `numeric` stay strings](../values-and-types.md#why-int8-and-numeric-stay-strings)).

When a `number` is what you want from an `int8` column, say so on the declaration. `bigint()` and `bigserial()` carry two decodes, and the decode changes the cell type on both the read and the write side:

```typescript
// modules/Billing/Infrastructure/Persistence/Schema/AccountsTable.ts
import { bigint, bigserial, numeric, table } from 'voltis/database';

export const accounts = table('accounts', {
    id: bigserial().primaryKey(),       // string — an int8 key, exact at any magnitude
    balance: bigint(),                  // string — undecoded
    viewCount: bigint().asNumber(),     // number — guarded: refused past the safe range
    serialNumber: bigint().asBigInt(),  // bigint — exact
    price: numeric(),                   // string — no decode exists
});
```

- **`asNumber()`** is the **guarded** decode. A cell passes when its text is a run of ASCII digits, with an optional leading minus sign, that parses to a safe integer — between `Number.MIN_SAFE_INTEGER` and `Number.MAX_SAFE_INTEGER`. Anything else fails the read loud: a value past the safe range, a fraction, exponential notation, surrounding whitespace. A SQL `NULL` is a value under every decode and passes through as `null`.
- **`asBigInt()`** is the **exact** decode: integral text of any magnitude becomes a `bigint`; a fraction or non-integral text is refused the same way.

The refusal is `UnrepresentableNumericValueError`, naming the declared decode and echoing the offending result text, capped at 64 characters — the cell as the server formatted it, which, in a row a write returns, can be the very value the write bound:

```
A numeric result value cannot be represented as the declared 'number' decode: received '9007199254740993'. Read the cell undecoded to receive its exact text form, or constrain the data or the expression to the representable domain.
```

Bending the value to the nearest representable one is exactly the corruption the guarded decode exists to prevent, so the read fails instead: the query rejects and the connection survives. Inside a `stream()` the same refusal ends the stream — [Streaming › Failures](../query-builder/streaming.md#failures) describes what a failed stream releases. In the row a unit-of-work commit's INSERT returns, the refusal fails the commit. An INSERT the commit ran on its own has stood by then, so the commit fails with [`CommitIntegrityError`](../errors.md#commitintegrityerror) (`rolledBack: false`), carrying this error as its `cause`, the row stored and the commit's staged writes cleared; an INSERT inside a transaction rolls back, its writes still staged, and this error propagates as itself ([The unit of work — Lost connections and answers that do not match](../orm/unit-of-work.md#lost-connections-and-answers-that-do-not-match)). A key that may pass `Number.MAX_SAFE_INTEGER` is read with `asBigInt()`, or undecoded.

`numeric(precision)` takes a precision from 1 to 1000 and `numeric(precision, scale)` a scale from -1000 to 1000, each a whole number; anything else is refused at declaration:

```
Invalid schema definition: numeric() takes a precision between 1 and 1000 — received 0
```

```
Invalid schema definition: numeric() takes a scale between -1000 and 1000 — received 1001
```

`numeric()` **declares no decode**: there is no `asNumber()` or `asBigInt()` on the declaration, because the integer decode would refuse every fractional value and a float decode would lose precision silently. A derived numeric expression over any column — `sum()`, `avg()`, `plus()`, `round(n)` — exposes an expression-level `asNumber()` / `asBigInt()` for the one result it produces; [Aggregates](../query-builder/aggregates-and-windows.md#aggregates) owns that surface.

---

## Text

The text family is `text()`, `varchar()`, `citext()` and `uuid()` — every one a `string` cell, every one with the [Text](../query-builder/operators.md#text) operators, with two distinctions:

- `varchar(length)` records a length, a whole number from 1 to 10485760, and `varchar()` none; `citext()` is the extension type that compares case-insensitively, and the extension must exist in the database ([Requirements](./index.md#requirements-and-what-it-is-not)).
- `uuid()` is text **without the pattern operators** — a uuid is compared, never matched, so `like()` and its siblings are absent from the reference at the type level.

**`oneOf([...])`** narrows a text column's cell type to a literal union. It is a member of the text family only — `text()`, `varchar()`, `citext()` and `uuid()` carry it, nothing else does — and it is a **type refinement, not an enum**: values bind as ordinary text, and the column's SQL type is unchanged. A value outside the list is a compile error at the call; nothing at the builder checks a bound value at run time, and the database holds no constraint unless one exists there.

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/ArticlesTable.ts
import { idPrimaryKey, table, text } from 'voltis/database';

export const articles = table('articles', {
    id: idPrimaryKey(),
    slug: text(),
    status: text().oneOf(['draft', 'published']),
});

// typeof articles.$row.status → 'draft' | 'published'
// articles.status.eq('archived') — a type error: not a member of the union
```

At declaration `oneOf([])` and a list with a repeated value are refused with `SchemaDefinitionError`:

```
Invalid schema definition: oneOf() needs at least one value
```

```
Invalid schema definition: oneOf() values must be distinct
```

`oneOf()` chains in any order with the shared modifiers, and it cannot combine with `encrypted()` — [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) explains why.

A `varchar` length outside its domain is refused at declaration:

```
Invalid schema definition: varchar() takes a length between 1 and 10485760 — received 0
```

**`collate(name)`** records the collation a `text()`, `varchar()` or `citext()` column compares and sorts under — `text().collate('C')` for byte-order comparison, or a locale such as `'de-DE-x-icu'`. It is recorded, not emitted, so the database column must carry the same collation. `uuid()` has no collation: `uuid().collate(...)` is refused, as is an empty or NUL-bearing name, and a collation cannot combine with `encrypted()`, because ciphertext sorts by nothing:

```
Invalid schema definition: collate() applies to text(), varchar() and citext() columns only — received a 'uuid' column
```

```
Invalid schema definition: collate() takes a non-empty collation name without NUL characters
```

---

## Enums

`enumType(typeName, values)` declares a Postgres enum type as a column family of its own — a distinct type, not text. Declare it once and use it as any other column helper, on as many tables as need it:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { enumType } from 'voltis/database';

export const planType = enumType('plan', ['free', 'pro']);

// users: { …, plan: planType.default('free'), … }
// typeof users.$row.plan → 'free' | 'pro'
```

- The cell type is the **literal union** of the values, so a value outside it is a compile error at the call.
- Every bound value carries the type's cast — `$1::"plan"` for one value, `= any($1::"plan"[])` for an `in()` list bound as one array — so a comparison is made as the enum on every path. A label the type does not declare is refused by the server.
- `asc()` / `desc()` order by the type's **declaration order** — `'free'` before `'pro'` because it was declared first — never alphabetically. The operators are the [Enum](../query-builder/operators.md#enum) family.
- The name may be schema-qualified — `enumType('app.plan', [...])` — and it is the type every cast names: there is no separate type-name override, so it must match the type as it exists in the database. The name, and its schema half, must be an identifier (letters, digits and underscores, not starting with a digit).
- `enumType()` takes **no column-name argument**: the column is always named from its property under the table's [naming rule](./declaring-tables.md#column-naming).
- **`default(value)`** is checked against the values at declaration; an expression default is recorded as given.

Each of these is refused with `SchemaDefinitionError` at declaration — the default outside the values, a name that is not an identifier, no values, an empty or NUL-bearing value, and a repeated value:

```
Invalid schema definition: the default 'enterprise' is not one of the enum 'plan' values
```

```
Invalid schema definition: the enum type name 'my plan' must be an identifier, optionally schema-qualified as 'schema.name'
```

```
Invalid schema definition: an enum needs at least one value
```

```
Invalid schema definition: an enum value must be a non-empty string without NUL characters
```

```
Invalid schema definition: enum values must be distinct
```

An enum column cannot be an array (`planType.array()` is refused — the refusal names `text().oneOf([...])` as the stand-in for an array of labels).

---

## Temporal

One helper per temporal SQL type, each carrying one datetime primitive — the SQL type decides the primitive, and the primitive decides which parts the column exposes:

| Helper | SQL type | Cell type | Meaning |
|---|---|---|---|
| `timestamptz()` | `timestamptz` | `Instant` | An absolute instant. Its date parts exist only behind `atZone()`. |
| `timestamp()` | `timestamp` | `LocalDateTime` | A zone-free wall datetime; parts extract directly. |
| `date()` | `date` | `LocalDate` | A calendar date. |
| `time()` | `time` | `LocalTime` | A wall time. |

The primitives are the framework's own ([The type model](../../datetime/type-model.md)); a row carries them back in exactly these shapes, and every one binds outward as a native temporal literal, never as JSON. The comparisons, the parts, `plus()` / `minus()` with a `Duration` and `atZone()` are the [Temporal](../query-builder/operators.md#temporal) operator family.

```typescript
// modules/Scheduling/Infrastructure/Persistence/Schema/EventsTable.ts
import { date, idPrimaryKey, now, table, time, timestamp, timestamptz } from 'voltis/database';

export const events = table('events', {
    id: idPrimaryKey(),
    startsAt: timestamptz(),                // Instant
    wallClockStart: timestamp(),            // LocalDateTime
    day: date(),                            // LocalDate
    doorsOpen: time().nullable(),           // LocalTime | null
    createdAt: timestamptz().default(now()),
});
```

The primitives carry **millisecond** precision while the server stores microseconds by default, and a server-generated value — `default(now())` included — is the one place that difference bites. The rule and its reasoning are on [Values and types › Temporal precision](../values-and-types.md#temporal-precision-declare-columns-at-precision-3): declare temporal columns at precision 3 in the database. `timestamptz(3)`, `timestamp(3)` and `time(3)` record that precision on the declaration as well, and the `timestamps()` helper declares it for you; the physical column must carry it.

A precision is a whole number from 0 to 6, and anything else is refused at declaration; `date()` takes none:

```
Invalid schema definition: timestamptz() takes a fractional-seconds precision between 0 and 6 — received 7
```

### The timestamp helpers

The timestamp helpers declare the conventional timestamp columns, spread into the column map:

| Helper | Declares |
|---|---|
| `timestamps()` | `{ createdAt, updatedAt }`, each `timestamptz(3).default(now())` — the helper only declares the columns; the table's `timestamps: true` option, which means these columns, is what makes repository commits and query-builder writes stamp both on an insert of values and `updatedAt` on an update ([Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions), [ORM — Timestamps](../orm/timestamps.md)). Columns declared another way are named instead: `timestamps: { createdAt: 'publishedAt', updatedAt: 'editedAt' }` |
| `softDeletes()` | `{ deletedAt }`, a `timestamptz(3).nullable()` — the helper only declares the column; the table's `softDeletes: true` option, which means this column, is what makes every query-builder read, repository read and relation load hide retired rows (`withTrashed()` opts out, and a query-builder or repository read can ask for retired rows alone with `onlyTrashed()`) and a repository's `remove()` retire a row rather than delete it (`hardDelete()` deletes) — [Query builder — Soft deletes](../query-builder/soft-deletes.md), [ORM — Soft deletes](../orm/soft-deletes.md). A column declared another way is named instead: `softDeletes: 'archivedAt'` |

```typescript
// modules/Billing/Infrastructure/Persistence/Schema/CreditNotesTable.ts
import { idPrimaryKey, numeric, softDeletes, table, text, timestamps } from 'voltis/database';

export const creditNotes = table('credit_notes', {
    id: idPrimaryKey(),
    number: text().unique(),
    total: numeric(12, 2),
    ...timestamps(),       // createdAt, updatedAt
    ...softDeletes(),      // deletedAt
}, { timestamps: true, softDeletes: true });
```

Each call hands back fresh declarations, so two tables spreading `timestamps()` share nothing. `TimestampColumns` and `SoftDeleteColumns`, exported as types, name the two spread shapes, for a column map that annotates them.

---

## JSON

`jsonb<Shape>()` and `json<Shape>()` declare a document column over a **declared shape** — a typed lens, not validation: the shape is what the row carries and what a write must supply, and nothing checks stored documents against it. With no shape the cell is `unknown`.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { jsonb } from 'voltis/database';

type UserSettings = {
    theme: 'light' | 'dark';
    newsletter: boolean;
};

jsonb<UserSettings>().nullable();   // users.settings — UserSettings | null
jsonb();                            // unknown
```

`jsonb` and `json` share the family and differ in what the server offers them. `jsonb` has the full surface — leaves and paths, containment and key tests, rewrites in an update. `json` is deliberately narrower: path access, `arrayLength()` and `toJsonb()`, with every operator the server refuses on `json` typed away and refused again at the call. Prefer `jsonb()` unless the exact text of the document must be preserved. [JSON columns](../query-builder/json.md#jsonb-and-json) owns all of it — the operators, the leaf casts, the shapes and the prototype-safe read. Both helpers carry `.encrypted()` ([Encrypted columns](../query-builder/encrypted-columns.md#declaring)) and both may be `.array()` elements.

---

## Binary

`bytea()` holds arbitrary bytes and arrives as a `Uint8Array` — concretely a Node `Buffer`, which is one ([Delegated types](../values-and-types.md#delegated-types-same-contract-driver-parsed)); a write takes a `Uint8Array` too. A table repository's row types the cell `Readonly<Uint8Array>`, and inside a request it hands the cell out as a copy at each read: assigning one of its bytes is a compile error, a method such as `fill()` changes only the copy, and the cell changes by assigning a new array ([Table repositories](../orm/table-repositories.md)). The family is **equality only** — the operators every column has, nothing more — and is the [Binary](../query-builder/operators.md#binary) family. It is the honest home for data that is not text, NUL bytes included, and it may be declared as an array element (`bytea().array()`).

---

## Vectors

`vector(dimensions, columnName?)` declares a pgvector column — the extension's `vector` type — with its dimension count. The `vector` extension must be installed in the database; the builder emits no DDL, `create extension` included ([Requirements](./index.md#requirements-and-what-it-is-not)). Because the type is an extension's, every cell arrives in pgvector's text form (`[1,0,0]`) and the row decoder parses it to `readonly number[]` — the family's own decode, not a modifier.

```typescript
// modules/Search/Infrastructure/Persistence/Schema/EmbeddingsTable.ts
import { idPrimaryKey, table, text, vector } from 'voltis/database';

export const embeddings = table('embeddings', {
    id: idPrimaryKey(),
    label: text(),
    embedding: vector(3),               // readonly number[] — three components
    draft: vector(1536).nullable(),     // readonly number[] | null
});
```

The dimension count must be a positive safe integer, or the declaration is refused:

```
Invalid schema definition: vector() needs a positive integer dimension count — received 0
```

The declared count is then checked against every value bound for the column before the statement reaches the wire — the one dimension check the builder makes. That check, the distance operators, `dimensions()` and nearest-neighbour ordering are on [Full-text search and vectors › Vectors](../query-builder/full-text-and-vectors.md#vectors). A vector cannot be an array element, and a vector index is not yet declarable — see [Still not declarable](#still-not-declarable).

---

## Full-text

`tsvector()` declares a full-text search column. Its cell type is `string`, but the text form is opaque — the column exists to be searched with `matches()`, never read. Chain **`.configuration('english')`** to pin the text search configuration every search over the column parses under:

```typescript
// modules/Knowledge/Infrastructure/Persistence/Schema/DocumentsTable.ts
import { idPrimaryKey, table, text, tsvector } from 'voltis/database';

export const documents = table('documents', {
    id: idPrimaryKey(),
    body: text(),
    search: tsvector().configuration('english').nullable(),
});
```

Without a configuration, a search string parses under the **session's** `default_text_search_config`, which differs between servers — so a column indexed under `'english'` declares it once, and every `matches()` over it agrees with the index. `configuration()` chains in any order with the shared modifiers, and refuses an empty or NUL-bearing name:

```
Invalid schema definition: configuration() takes a non-empty text search configuration name without NUL characters
```

`matches()`, the query parsers, ranking and headlines are on [Full-text search and vectors › Full-text search](../query-builder/full-text-and-vectors.md#full-text-search). A `tsvector` cannot be an array element.

---

## Encrypted columns

`.encrypted()` on a text-family declaration (`text().encrypted()`) or a JSON one (`jsonb<Shape>().encrypted({ purpose })`) moves the column into the encrypted family: the cell type stays the plaintext's, the stored column is `text` holding the Encryption module's token, and the builder encrypts before a value is bound and decrypts as rows are assembled. It chains in any order with the shared modifiers — `text().encrypted().nullable()` and `text().nullable().encrypted()` are the same declaration — and an encrypted column carries no default, no primary key, no reference, no unique constraint or index, no generation expression, no `oneOf()`, no collation, no `varchar` length and no `array()`. What it can and cannot do, the purpose contract, the rename hazard and the `Lockbox` interop are all on [Encrypted columns](../query-builder/encrypted-columns.md).

---

## Still not declarable

A few facts stay **absent from the declaration surface** — not accepted and ignored, simply not there — and the database alone carries them:

- **A vector index** — `index()` takes `btree`, `gin`, `gist`, `hash` and `brin`; pgvector's `hnsw` and `ivfflat` methods and their operator classes are not yet declarable.
- **A second array dimension**, and a column-name override for an enum column.

Each is a fact about the current builder, not a hidden default. The declaration is trusted, never checked against the catalogue — a column declared differently from the one the database holds surfaces later, as a server error or a failed decode, or not at all, as [Declaring tables](./declaring-tables.md#what-the-declaration-does-not-do) describes.

---

## Related

- [Declaring tables](./declaring-tables.md) — `table()`, column naming, the `$` metadata and the `$row` / `$insert` / `$update` shapes these helpers feed.
- [Keys and relations](./keys-and-relations.md) — primary keys, the `idPrimaryKey()` / `uuidPrimaryKey()` / `foreignId()` helpers, and `references()` in full.
- [Constraints and indexes](./constraints-and-indexes.md) — `unique()` and `index()` on a column, and the table-level `index()`, `unique()`, `check()` and `foreignKey()` declarations.
- [Generated and identity columns](./generated-and-identity-columns.md) — `identity()`, `generatedAs()`, and what a write may not set.
- [Operators by family](../query-builder/operators.md) — every operator a column's family exposes, one table per family.
- [Expressions › Casting](../query-builder/expressions.md#casting) — `cast(expression, integer())`: the column helpers as cast targets, and how a cast changes a value's family.
- [Encrypted columns](../query-builder/encrypted-columns.md) — `.encrypted()` in full: the purpose contract, what is refused and why, and working with the tokens yourself.
- [Values and types › The Postgres type map](../values-and-types.md#the-postgres-type-map) — the pinned parsers the cell types above follow, and why `int8` and `numeric` stay strings.
- [Errors › `SchemaDefinitionError`](../errors.md#schemadefinitionerror) — the error every declaration refusal on this page raises, and where it surfaces.
