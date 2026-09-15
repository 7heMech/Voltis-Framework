# Column types

Every column in a [`table()` declaration](./schema.md) starts as a call to one of the column helpers exported from `voltis/database`. The helper decides, at once, the **SQL type** the column holds, the **cell type** a row carries for it — `string`, `number`, `Instant`, a literal union, a declared JSON shape — and the **operator family** its reference exposes in a query, so `users.email` offers `like()` where `users.createdAt` offers `before()`. Modifiers chained onto the helper refine the declaration one fact at a time: nullability, a default, the primary key, a decode, an array.

Every helper takes an optional column-name argument (`integer('legacy_id')`) that overrides the table's naming rule for that one column; `enumType()` is the exception — it takes none. A declaration is immutable: every modifier returns a new declaration and leaves the receiver as it was, which is what makes one enum declaration safe to share between tables.

---

## The families

| Helper | SQL type | Cell type | Operators |
|---|---|---|---|
| `smallint()` | `int2` | `number` | [Numeric](./operators.md#numeric) |
| `integer()` | `int4` | `number` | [Numeric](./operators.md#numeric) |
| `serial()` | `serial` | `number` — filled by its sequence, so the insert key is optional | [Numeric](./operators.md#numeric) |
| `bigint()` | `int8` | `string` — `number` or `bigint` with a [declared decode](#numbers) | [Numeric](./operators.md#numeric) |
| `bigserial()` | `bigserial` | `string` — as `bigint()`, and the insert key is optional | [Numeric](./operators.md#numeric) |
| `real()` | `float4` | `number` | [Numeric](./operators.md#numeric) |
| `doublePrecision()` | `float8` | `number` | [Numeric](./operators.md#numeric) |
| `numeric()` | `numeric` | `string` | [Numeric](./operators.md#numeric) |
| `text()` | `text` | `string` | [Text](./operators.md#text) |
| `varchar()` | `varchar` | `string` | [Text](./operators.md#text) |
| `citext()` | `citext` | `string` | [Text](./operators.md#text) |
| `uuid()` | `uuid` | `string` | [Text](./operators.md#text) — without the pattern operators |
| `enumType(name, values)` | the named enum type | the literal union of `values` | [Enum](./operators.md#enum) |
| `boolean()` | `boolean` | `boolean` | [Boolean](./operators.md#boolean) |
| `timestamptz()` | `timestamptz` | `Instant` | [Temporal](./operators.md#temporal) |
| `timestamp()` | `timestamp` | `LocalDateTime` | [Temporal](./operators.md#temporal) |
| `date()` | `date` | `LocalDate` | [Temporal](./operators.md#temporal) |
| `time()` | `time` | `LocalTime` | [Temporal](./operators.md#temporal) |
| `jsonb<Shape>()` | `jsonb` | `Shape` | [JSON](./json.md) |
| `json<Shape>()` | `json` | `Shape` | [JSON](./json.md) — the narrowed surface |
| `bytea()` | `bytea` | `Uint8Array` | [Binary](./operators.md#binary) |
| `vector(n)` | `vector`, `n` dimensions | `readonly number[]` | [Vectors](./full-text-and-vectors.md#vectors) |
| `tsvector()` | `tsvector` | `string` — an opaque text form | [Full-text](./full-text-and-vectors.md#full-text-search) |

The cell type is what `typeof users.$row` carries for the column and what an insert or update value must be; `nullable()` widens it with `| null`. The cell types follow the module's [type map](../values-and-types.md#the-postgres-type-map) — an `int8` is a `string` for the same reason there as here.

A declaration built from several families at once, as a reference for the sections below:

```typescript
// modules/Catalogue/Infrastructure/Persistence/Schema/ProductsTable.ts
import { bigint, boolean, integer, jsonb, now, numeric, serial, table, text, timestamptz, uuid, uuidv7 } from 'voltis/database';

type Dimensions = {
    widthMm: number;
    heightMm: number;
};

export const products = table('products', {
    id: serial().primaryKey(),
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

Every family carries the same shared modifiers. Each returns the declaration with one fact changed and records it on the declaration; nullability, a default and the primary key are read by the builder's typing and statement shapes, while a reference is recorded only — none of them emits DDL or is checked against the database.

- **`nullable()`** — the cell type gains `| null`, and the column's key becomes optional in the insert shape. Available on every family, an encrypted column included.
- **`default(value)`** — a value of the cell type, or a server-side expression such as `now()`, `currentDate()`, `uuidv7()` or `genRandomUuid()` ([Server-side values](./expressions.md#server-side-values)). The default is **recorded, never applied client-side**: an insert that omits the column leaves it to the database, which fills the value under its own definition of the column — the only honest behaviour. The insert key becomes optional. A `null` default is outside the value type — declare the column `nullable()` and omit it instead.
- **`primaryKey()`** — records the column as the primary key and sets it not-null, whatever came before it in the chain. A composite key is the `primaryKey` setting of `table()`; the two forms exclude each other — see [Primary keys](./schema.md#primary-keys).
- **`references(() => other.column)`** — records a foreign-key target as a thunk, so two tables that reference each other declare cleanly in either order. The thunk is stored uncalled and the reference is **recorded only**: no join is inferred from it and no constraint is emitted.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { integer, now, serial, timestamptz } from 'voltis/database';

serial().primaryKey();                         // number; optional in an insert (the sequence fills it)
integer().nullable().references(() => teams.id); // number | null; recorded, nothing enforced
timestamptz().default(now());                  // Instant; the database stamps the row
```

Order matters in one way. The family-specific modifiers — `oneOf()`, `asNumber()` / `asBigInt()`, `array()`, `configuration()`, `encrypted()` — live on the family's own declaration class, and the shared modifiers hand back the family-agnostic base. So a family modifier comes **first** in a chain, and one placed after a shared modifier is a type error:

```typescript
// Illustrative — chain order
import { bigint, integer, text } from 'voltis/database';

text().oneOf(['draft', 'live']).nullable();   // ✓ the refinement first
bigint().asNumber().nullable();               // ✓
integer().array().nullable();                 // ✓ the array first, its nullability after

// text().nullable().oneOf(['draft', 'live']) — a type error: nullable() returned the base declaration
// integer().nullable().array()              — a type error, for the same reason
```

---

## Arrays

`.array()` lifts a scalar declaration into the array family over that element type — one dimension. The SQL type is the element's with `[]` appended and the cell type is `readonly Element[]`, so `text().array()` is a `text[]` column carrying `readonly string[]`. The array declaration starts fresh — not nullable, no default, not a key — and **nullability and defaults are declared on the array**, after `array()`, where they apply to the array cell rather than to its elements. The element's column-name override travels onto the array:

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts
import { integer, serial, table, text } from 'voltis/database';

export const posts = table('posts', {
    id: serial().primaryKey(),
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

Element decoding covers the readable kinds above only: there is no per-element `asNumber()`, so an `int8[]` stays an array of strings and is converted where it is read. There is no second dimension — an array declaration has no `array()` of its own — and no array of ciphertext: an encrypted declaration has no `array()`, and an array has no `encrypted()`. Containment, overlap and element tests, `append()` / `prepend()` / `remove()` and `length()` are on the [Arrays](./operators.md#arrays) operator family.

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

The refusal is `UnrepresentableNumericValueError`, naming the declared decode and echoing the offending result text (capped at 64 characters — it is a value the server formatted, never a bound parameter):

```
A numeric result value cannot be represented as the declared 'number' decode: received '9007199254740993'. Read the cell undecoded to receive its exact text form, or constrain the data or the expression to the representable domain.
```

Bending the value to the nearest representable one is exactly the corruption the guarded decode exists to prevent, so the read fails instead: the query rejects and the connection survives. Inside a `stream()` the same refusal ends the stream — [Streaming › Failures](./streaming.md#failures) describes what a failed stream releases.

`numeric()` **declares no decode**: there is no `asNumber()` or `asBigInt()` on the declaration, because the integer decode would refuse every fractional value and a float decode would lose precision silently. A derived numeric expression over any column — `sum()`, `avg()`, `plus()`, `round(n)` — exposes an expression-level `asNumber()` / `asBigInt()` for the one result it produces; [Aggregates](./aggregates-and-windows.md#aggregates) owns that surface.

---

## Text

The text family is `text()`, `varchar()`, `citext()` and `uuid()` — every one a `string` cell, every one with the [Text](./operators.md#text) operators, with two distinctions:

- `varchar()` takes no length; `citext()` is the extension type that compares case-insensitively, and the extension must exist in the database ([Requirements](./index.md#requirements-and-what-it-is-not)).
- `uuid()` is text **without the pattern operators** — a uuid is compared, never matched, so `like()` and its siblings are absent from the reference at the type level.

**`oneOf([...])`** narrows a text column's cell type to a literal union. It is a member of the text family only — `text()`, `varchar()`, `citext()` and `uuid()` carry it, nothing else does — and it is a **type refinement, not an enum**: values bind as ordinary text, and the column's SQL type is unchanged. A value outside the list is a compile error at the call; nothing at the builder checks a bound value at run time, and the database holds no constraint unless one exists there.

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/ArticlesTable.ts
import { serial, table, text } from 'voltis/database';

export const articles = table('articles', {
    id: serial().primaryKey(),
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

`oneOf()` comes before the shared modifiers (`text().oneOf([...]).nullable()`), and it cannot combine with `encrypted()` — [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) explains why.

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
- `asc()` / `desc()` order by the type's **declaration order** — `'free'` before `'pro'` because it was declared first — never alphabetically. The operators are the [Enum](./operators.md#enum) family.
- The name may be schema-qualified — `enumType('app.plan', [...])` — and it is the type every cast names: there is no separate type-name override, so it must match the type as it exists in the database. The name, and its schema half, must be an identifier (letters, digits and underscores, not starting with a digit).
- `enumType()` takes **no column-name argument**: the column is always named from its property under the table's [naming rule](./schema.md#column-naming).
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

The primitives are the framework's own ([The type model](../../datetime/type-model.md)); a row carries them back in exactly these shapes, and every one binds outward as a native temporal literal, never as JSON. The comparisons, the parts, `plus()` / `minus()` with a `Duration` and `atZone()` are the [Temporal](./operators.md#temporal) operator family.

```typescript
// modules/Scheduling/Infrastructure/Persistence/Schema/EventsTable.ts
import { date, now, serial, table, time, timestamp, timestamptz } from 'voltis/database';

export const events = table('events', {
    id: serial().primaryKey(),
    startsAt: timestamptz(),                // Instant
    wallClockStart: timestamp(),            // LocalDateTime
    day: date(),                            // LocalDate
    doorsOpen: time().nullable(),           // LocalTime | null
    createdAt: timestamptz().default(now()),
});
```

The primitives carry **millisecond** precision while the server stores microseconds by default, and a server-generated value — `default(now())` included — is the one place that difference bites. The rule and its reasoning are on [Values and types › Temporal precision](../values-and-types.md#temporal-precision-declare-columns-at-precision-3): declare temporal columns at precision 3 in the database. The declaration here carries no precision of its own.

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

`jsonb` and `json` share the family and differ in what the server offers them. `jsonb` has the full surface — leaves and paths, containment and key tests, rewrites in an update. `json` is deliberately narrower: path access, `arrayLength()` and `toJsonb()`, with every operator the server refuses on `json` typed away and refused again at the call. Prefer `jsonb()` unless the exact text of the document must be preserved. [JSON columns](./json.md#jsonb-and-json) owns all of it — the operators, the leaf casts, the shapes and the prototype-safe read. Both helpers carry `.encrypted()` ([Encrypted columns](./encrypted-columns.md#declaring)) and both may be `.array()` elements.

---

## Binary

`bytea()` holds arbitrary bytes and arrives as a `Uint8Array` — concretely a Node `Buffer`, which is one ([Delegated types](../values-and-types.md#delegated-types-same-contract-driver-parsed)); a write takes a `Uint8Array` too. The family is **equality only** — the operators every column has, nothing more — and is the [Binary](./operators.md#binary) family. It is the honest home for data that is not text, NUL bytes included, and it may be declared as an array element (`bytea().array()`).

---

## Vectors

`vector(dimensions, columnName?)` declares a pgvector column — the extension's `vector` type — with its dimension count. The `vector` extension must be installed in the database; the builder emits no DDL, `create extension` included ([Requirements](./index.md#requirements-and-what-it-is-not)). Because the type is an extension's, every cell arrives in pgvector's text form (`[1,0,0]`) and the row decoder parses it to `readonly number[]` — the family's own decode, not a modifier.

```typescript
// modules/Search/Infrastructure/Persistence/Schema/EmbeddingsTable.ts
import { serial, table, text, vector } from 'voltis/database';

export const embeddings = table('embeddings', {
    id: serial().primaryKey(),
    label: text(),
    embedding: vector(3),               // readonly number[] — three components
    draft: vector(1536).nullable(),     // readonly number[] | null
});
```

The dimension count must be a positive safe integer, or the declaration is refused:

```
Invalid schema definition: vector() needs a positive integer dimension count — received 0
```

The declared count is then checked against every value bound for the column before the statement reaches the wire — the one client-side check the builder can make for a declaration. That check, the distance operators, `dimensions()` and nearest-neighbour ordering are on [Full-text search and vectors › Vectors](./full-text-and-vectors.md#vectors). A vector cannot be an array element, and no index is declared here — see [Not declarable yet](#not-declarable-yet).

---

## Full-text

`tsvector()` declares a full-text search column. Its cell type is `string`, but the text form is opaque — the column exists to be searched with `matches()`, never read. Chain **`.configuration('english')`** to pin the text search configuration every search over the column parses under:

```typescript
// modules/Knowledge/Infrastructure/Persistence/Schema/DocumentsTable.ts
import { serial, table, text, tsvector } from 'voltis/database';

export const documents = table('documents', {
    id: serial().primaryKey(),
    body: text(),
    search: tsvector().configuration('english').nullable(),
});
```

Without a configuration, a search string parses under the **session's** `default_text_search_config`, which differs between servers — so a column indexed under `'english'` declares it once, and every `matches()` over it agrees with the index. `configuration()` comes before the shared modifiers, as above, and refuses an empty or NUL-bearing name:

```
Invalid schema definition: configuration() takes a non-empty text search configuration name without NUL characters
```

`matches()`, the query parsers, ranking and headlines are on [Full-text search and vectors › Full-text search](./full-text-and-vectors.md#full-text-search). A `tsvector` cannot be an array element.

---

## Encrypted columns

`.encrypted()` on a text-family declaration (`text().encrypted()`) or a JSON one (`jsonb<Shape>().encrypted({ purpose })`) moves the column into the encrypted family: the cell type stays the plaintext's, the stored column is `text` holding the Encryption module's token, and the builder encrypts before a value is bound and decrypts as rows are assembled. It comes before the shared modifiers — `text().encrypted().nullable()` — and an encrypted column carries no default, no primary key, no reference, no `oneOf()` and no `array()`. What it can and cannot do, the purpose contract, the rename hazard and the `Lockbox` interop are all on [Encrypted columns](./encrypted-columns.md).

---

## Not declarable yet

A declaration says what a column holds and how its values are typed. These facts about a column are **absent from the declaration surface** — not accepted and ignored, simply not there — and the database alone carries them:

- **Uniqueness** — no `unique()`; a unique constraint exists only where the database defines it, and `onConflict(...columns)` targets it by its columns, `onConflictOnConstraint(name)` by its name.
- **Indexes** — no index of any kind is declared, a vector index included.
- **Lengths, precision and scale** — `varchar()` takes no length, `numeric()` no precision or scale, and the temporal helpers no fractional precision; the [precision-3 rule](../values-and-types.md#temporal-precision-declare-columns-at-precision-3) is a property of the physical column.
- **Check constraints** — `oneOf()` narrows the TypeScript type and is recorded; it enforces nothing at the database.
- **Collation**, a second array dimension, and a column-name override for an enum column.

Each is a fact about the current builder, not a hidden default. The declaration is trusted, never checked against the catalogue — a column declared differently from the one the database holds surfaces later, as a server error or a failed decode, or not at all, as [Declaring tables](./schema.md#what-the-declaration-does-not-do) describes.

---

## Related

- [Declaring tables](./schema.md) — `table()`, column naming, primary keys, the `$` metadata and the `$row` / `$insert` / `$update` shapes these helpers feed.
- [Operators by family](./operators.md) — every operator a column's family exposes, one table per family.
- [Expressions › Casting](./expressions.md#casting) — `cast(expression, integer())`: the column helpers as cast targets, and how a cast changes a value's family.
- [Encrypted columns](./encrypted-columns.md) — `.encrypted()` in full: the purpose contract, what is refused and why, and working with the tokens yourself.
- [Values and types › The Postgres type map](../values-and-types.md#the-postgres-type-map) — the pinned parsers the cell types above follow, and why `int8` and `numeric` stay strings.
- [Errors › `SchemaDefinitionError`](../errors.md#schemadefinitionerror) — the error every declaration refusal on this page raises, and where it surfaces.
