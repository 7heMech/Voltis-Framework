# Declaring tables

A table declaration is the query builder's source of truth: `table()` turns a plain object of column builders into a **table reference** — one typed column per property (`users.email`), the `$`-prefixed metadata beside them, and the row shapes every read and write is typed against. Everything the builder knows about your schema comes from these declarations; nothing is read from the database.

Every declaration check runs inside `table()` and the column builders themselves — at module load, so a wrong declaration fails at boot, never at the first query.

---

## Declaring a table

`table(name, columns, options?)` takes the table name, an object mapping **property names** to column builders, and an optional settings object. The canonical tables used throughout these pages:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/AccountsTables.ts
import { enumType, integer, jsonb, now, serial, table, text, timestamptz } from 'voltis/database';

type UserSettings = {
    theme: 'light' | 'dark';
    newsletter: boolean;
};

export const planType = enumType('plan', ['free', 'pro']);

export const teams = table('teams', {
    id: serial().primaryKey(),
    name: text(),
    parentId: integer().nullable(),
    createdAt: timestamptz().default(now()),
});

export const users = table('users', {
    id: serial().primaryKey(),
    email: text(),
    name: text().nullable(),
    plan: planType.default('free'),
    teamId: integer().nullable().references(() => teams.id),
    settings: jsonb<UserSettings>().nullable(),
    createdAt: timestamptz().default(now()),
});
```

What the declaration gives you:

- **A column per property.** `users.email` is a typed column reference carrying the operators of its family — see [Column types](./columns.md) for every builder and [Expressions](./expressions.md) for what a column can do.
- **The `$` metadata** — `users.$name`, `users.$columns`, `users.$except(...)` and the rest, described under [The table's metadata](#the-tables-metadata). Because the prefix is reserved, a property starting with `$` is refused.
- **The row shapes** — `$row`, `$insert` and `$update` — described under [The three shapes](#the-three-shapes).

`enumType()` is declared once and reused as a column builder on any table; `planType.default('free')` is checked against the enum's values, by the types and again at declaration.

The settings object (its type is not exported — write it as a literal):

| Setting | Meaning |
|---|---|
| `schema` | Schema qualification — `table('users', { … }, { schema: 'tenant' })` emits `"tenant"."users"`. It is an option, never parsed out of the name: `table('tenant.users', …)` declares a table whose name contains a dot. The schema also becomes part of an encrypted column's default purpose — see [Encrypted columns](./encrypted-columns.md#the-purpose-contract). |
| `columnNaming` | The property-to-column naming rule — [Column naming](#column-naming). Omitted ≡ `ColumnNaming.SnakeCase`. |
| `primaryKey` | A composite primary key — [Primary keys](#primary-keys). |

---

## Column naming

You write property names in code; the builder resolves each to a column name once, at declaration, and records it. Rows always carry **property** names — the column name appears only in the emitted SQL.

The rule is `ColumnNaming.SnakeCase` unless the `columnNaming` setting says otherwise:

| Property | Column under `SnakeCase` |
|---|---|
| `createdAt` | `created_at` |
| `teamId` | `team_id` |
| `userID` | `user_id` |
| `address2Line` | `address2_line` |
| `HTTPServer` | `http_server` |
| `already_snake` | `already_snake` |

`ColumnNaming.AsIs` makes the property name the column name, camel case included — for an existing schema that was named that way:

```typescript
import { ColumnNaming, serial, table, text, timestamptz } from 'voltis/database';

export const audit = table('audit', {
    auditId: serial().primaryKey(),             // column "auditId"
    actorName: text(),                          // column "actorName"
    happenedAt: timestamptz('happened_at'),     // column "happened_at" — the override wins
}, { columnNaming: ColumnNaming.AsIs });
```

A **per-column override** is the column builder's own argument — `text('email_address')`, `timestamptz('happened_at')`, `vector(3, 'embedding_vector')` — and outranks either rule. Every column builder takes it as its optional last argument except `enumType(typeName, values)`, which takes none.

Two properties that resolve to the same column name — `userId` beside `user_id`, or two overrides spelling one name — are refused at declaration, naming both properties; see [Declaration checks](#declaration-checks).

---

## Primary keys

Declare the key either on one column or through the `primaryKey` setting — never both:

```typescript
import { integer, serial, table, text } from 'voltis/database';

// One column: .primaryKey() records the key and sets it not-null, whatever
// came before it in the chain; a .nullable() after it is refused at
// declaration, because a primary key is never null.
export const notes = table('notes', {
    id: serial().primaryKey(),
    body: text(),
});

// A composite key, in the order given. The setting is typed to the
// declared property names, so an unknown name is a type error first.
export const memberships = table('memberships', {
    userId: integer(),
    teamId: integer(),
    role: text(),
}, { primaryKey: ['userId', 'teamId'] });
```

Several columns flagged `.primaryKey()` also form a composite key, in declaration order. A table declaring neither form has an empty `$primaryKey` — the builder never guesses one.

The key matters beyond identity: every keyset walk is keyed by it. `chunk()` needs a declared table with a primary key as the query's first source, and `paginate()` appends the primary key to your ordering as the tie-breaker that makes every row unique — a table without one must be ordered explicitly before it can be paged. See [Chunking](./chunking.md#what-every-keyset-walk-requires) and [Pagination](./pagination.md#ordering-into-a-keyset).

Refused at declaration: the key declared both ways, `primaryKey: []`, a `primaryKey` entry that is not a declared column, and a column named twice — messages under [Declaration checks](#declaration-checks).

---

## The table's metadata

The `$`-prefixed members can never collide with a column, because a `$`-prefixed property is refused at declaration.

| Member | What it is |
|---|---|
| `$row` | The select shape — type-level only; read it as `typeof users.$row`. |
| `$insert` | The insert shape — type-level only. |
| `$update` | The update shape — type-level only. |
| `$name` | The table name, unchanged under `alias()`. |
| `$alias` | The alias this reference qualifies its columns by — equal to `$name` for `table()`, the alias for `alias()`. |
| `$columns` | Every column reference, in declaration order. |
| `$primaryKey` | The key's column references, in the declared order; empty when the table declares no key. |
| `$column(name)` | One column by its property name — the same object the property holds. |
| `$except(...columns)` | A column set: every column except the listed ones, in declaration order. |

The shapes are also reachable through exported type aliases, and `TableReference` names what `table()` and `alias()` return:

```typescript
// Illustrative — uses the users table declared above
import type { InferInsert, InferRow, InferUpdate, TableReference } from 'voltis/database';

type UserRow = InferRow<typeof users>;          // ≡ typeof users.$row
type NewUser = InferInsert<typeof users>;       // ≡ typeof users.$insert
type UserPatch = InferUpdate<typeof users>;     // ≡ typeof users.$update

// For one table, `typeof users` is the same type. A function that takes
// any declared table or alias places no requirement on the column map:
function describeTable(reference: TableReference<string, {}>): string
{
    return `${reference.$name} as ${reference.$alias} (${reference.$columns.length} columns)`;
}
```

### `$column(name)`

Programmatic access by property name, typed to the declared properties — `users.$column('email')` is `users.email`. An undeclared name is a type error first and a `QueryBuildError` at run time:

```
The query cannot be built: table 'users' (as 'users') declares no column 'nickname'
```

### `$except(...columns)`

Every column of the table except the ones listed. `select()` and `returning()` expand the set exactly as they expand a whole table reference, and interpolated into a tagged template it splices as a comma-separated list of alias-qualified column names:

```typescript
// Illustrative — uses the users table declared above
import { db } from 'voltis/database';

const publicColumns = users.$except(users.settings);

const rows = await db().from(users).select(publicColumns).get();
// → rows without `settings`; every other column keeps its type

const created = await db().insert(users).values({ email: 'ada@example.com' }).returning(publicColumns).first();

const raw = await db().sql`select ${users.$except(users.settings)} from ${users}`;
// → select "users"."id", "users"."email", … from "users"
```

Only the table's own columns are accepted: a column of another table — or of the un-aliased table when the set is taken over an alias — is a type error and, at run time, a `QueryBuildError`:

```
The query cannot be built: $except() on 'users' only accepts its own columns — received a column of 'teams'
```

The template path adds refusals of its own: a set that excludes every column has nothing to splice and is refused there, and a set still holding an encrypted column is refused there too, because a tagged template never decrypts — exclude the column. See [Tagged templates](../tagged-templates.md#what-an-interpolation-becomes) and [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## The three shapes

Every declaration derives the row shapes the verbs are typed by:

| Shape | Keys | Values |
|---|---|---|
| `$row` — what a read hands back | every column | the cell type, `\| null` when the column is `nullable()` |
| `$insert` — what `values()` takes | required unless the database can fill the column in | the cell type; a key is **optional** when the column is `nullable()`, carries a `default()`, or is `serial()` / `bigserial()` |
| `$update` — what `set()` takes | every column optional | the cell type |

For the canonical `users`:

```typescript
// Illustrative — the shapes of the users table declared above
type UserRow = typeof users.$row;
// → { id: number; email: string; name: string | null; plan: 'free' | 'pro';
//     teamId: number | null; settings: UserSettings | null; createdAt: Instant }

type NewUser = typeof users.$insert;
// → only `email` is required — `id` is serial, `plan` and `createdAt` carry
//   defaults, `name`, `teamId` and `settings` are nullable

type UserPatch = typeof users.$update;
// → every key optional
```

`Instant` comes from `voltis/datetime`; the cell type of every builder is listed on [Column types](./columns.md#the-families).

These rules follow from the shapes:

- **`undefined` is never a value.** Absence is expressed by omitting the key. `{ name: undefined }` is refused at the `values()` / `set()` call with a `QueryBuildError` (`values() sets 'name' to undefined — undefined is never a value: omit the key to leave the column to its default, or bind null`), so a missing variable or a mistyped property fails at the call rather than binding as `NULL`; under `exactOptionalPropertyTypes` — the framework compiles with it — it is a type error against `$insert` and `$update` as well. A nullable column's cell admits `null`, never `undefined`.
- **A `default()` is applied by the database, never client-side.** The declaration records it and makes the key optional; when a row omits the column, the server fills it in. A `references(() => other.column)` is likewise recorded only — the builder enforces nothing on its account.

Declare a JSON column's shape (`jsonb<UserSettings>()`) as a `type` alias, as the canonical block does — the form the module's row types use everywhere; see [Typing your rows](../values-and-types.md#typing-your-rows) for why an `interface` cannot stand as a row type on the raw verbs.

---

## Aliases

`alias(table, name)` builds a second reference to a declared table under a **query-local** alias — the self-join and repeated-join primitive. The new reference shares the declaration: `$name` stays the table name, `$alias` becomes the alias, every column qualifies by it, and the original reference is untouched.

```typescript
// Illustrative — uses the teams table declared above
import { alias, db } from 'voltis/database';

const parent = alias(teams, 'parent');

const rows = await db()
    .from(teams)
    .innerJoin(parent, parent.id.eq(teams.parentId))
    .select(teams.name, parent.name.as('parentName'))
    .get();
// → … from "teams" inner join "teams" as "parent" on "parent"."id" = "teams"."parent_id"
```

Joins, and how an alias shapes the nested row, are covered on [Reading](./reading.md#joins). An encrypted column reached through an alias derives the same purpose as the bare table's — the owner is the declared table, never the alias ([Encrypted columns](./encrypted-columns.md#the-purpose-contract)).

An empty alias, or one containing a NUL character, is refused at the `alias()` call with a `QueryBuildError`:

```
The query cannot be built: a table alias must be a non-empty name without NUL characters
```

---

## Typed values lists

`valuesSource(alias, columns, rows)` declares a `VALUES` list as a typed row source — for `from()`, a join, or a `merge(...).using(...)` input ([Upserts and merge](./upserts-and-merge.md#merge)). The column builders exist to give every cell its cast: that is what lets the server type a values list under bound parameters, and what makes an enum cell compare as the enum rather than as text.

```typescript
// Illustrative — uses the planType enum declared above
import { db, text, valuesSource } from 'voltis/database';

const incoming = valuesSource('incoming', { email: text(), plan: planType }, [
    { email: 'ada@example.com', plan: 'pro' },
    { email: 'grace@example.com', plan: 'free' },
]);

const pros = await db().from(incoming).where(incoming.plan.eq('pro')).get();
// → … from (values ($1::text, $2::"plan"), ($3::text, $4::"plan")) as "incoming"("email", "plan")
//   where "incoming"."plan" = $5::"plan"
```

The rules of a values list:

- **Every row supplies every column** — a values list has no defaults. A row that omits a key (or holds `undefined`) is refused, naming the one-based row and the column. Declare a column `nullable()` and bind `null` for a NULL cell.
- **Column names are the keys as written.** No naming rule applies; `incoming.plan` is `"incoming"."plan"`.
- **Every cell binds under its column's cast** — the rows are bound parameters, never spliced text.
- **An encrypted column is not declarable here.** A values list binds its rows as written and never crosses the cipher boundary, so declaring one would send plaintext in the clear; insert such data with `values()` instead.

Every check runs at the `valuesSource()` call, as a `QueryBuildError`:

| Refused | Message |
|---|---|
| An empty alias, or one containing NUL | `a values source alias must be a non-empty name without NUL characters` |
| No columns | `a values source needs at least one column — 'incoming' declares none` |
| No rows | `a values source needs at least one row — 'incoming' has none` |
| A column key that is empty, starts with `$`, or contains NUL | `a values source column needs a non-empty name without a '$' prefix or NUL characters — received '$sku'` |
| A column declared `.encrypted()` | `a values source cannot declare an encrypted column — 'secret' of 'incoming' would bind its rows in the clear; keep plaintext out of a values source and insert it with values() instead` |
| A row missing a column | `row 1 of values source 'incoming' has no value for 'quantity' — every row supplies every column; bind null for NULL` |

---

## Declaration checks

A wrong declaration throws `SchemaDefinitionError` where it is evaluated — inside `table()`, `enumType()` or a column builder — which for a module-level declaration is at import time. The message is `Invalid schema definition`, followed by the table and column when the check knows them, then the problem:

```
Invalid schema definition for table 'users', column 'user_id': properties 'userId' and 'user_id' both map to the column 'user_id'
```

The error carries `tableName` and `columnName`. A check inside a column builder (`enumType()`, `oneOf()`, `vector()`, `.array()`, `.encrypted()`, …) fires before any table exists, so both are `null` and the message carries no table prefix. A check inside `table()` carries the table name, with `columnName` set when a column is at fault and `null` for a table-level problem.

### Checks inside `table()`

| Refused | Message |
|---|---|
| An empty table name, or one containing NUL | `a table name must be a non-empty identifier without NUL characters` |
| An empty `schema` setting, or one containing NUL | `a schema name must be a non-empty identifier without NUL characters` |
| A table declaring no columns — `table('x', {})` | `a table needs at least one column — a select over it would have nothing to project` |
| An empty property name, or one containing NUL | `a column property must be a non-empty name without NUL characters` |
| A table named `__proto__` | `a table name cannot be '__proto__' — as a row key it would set the prototype, not a property` |
| A property starting with `$` | `a column property may not start with '$' — the prefix is reserved for the table's metadata` |
| A column property named `__proto__` (as a computed key) | `a column property cannot be '__proto__' — as a row key it would set the prototype, not a property` |
| A resolved column name that is empty or contains NUL (an override such as `text('')`) | `a column name must be a non-empty identifier without NUL characters` |
| Two properties mapping to one column name | `properties 'userId' and 'user_id' both map to the column 'user_id'` |
| The key declared both ways | `declare the primary key once — either .primaryKey() on a column or the primaryKey setting, not both` |
| `primaryKey: []` | `the primaryKey setting needs at least one column` |
| A `primaryKey` entry that is not a declared column | `the primaryKey setting names 'nope', which is not a declared column` |
| A `primaryKey` entry listed twice | `the primaryKey setting names a column twice` |

### Checks inside the column builders

Each of these is explained on the page that owns the builder; the messages are collected here so every refusal a declaration can reach is in one place.

| Refused | Message | Page |
|---|---|---|
| `enumType(name, [])` | `an enum needs at least one value` | [Column types](./columns.md#enums) |
| An enum value that is empty or contains NUL | `an enum value must be a non-empty string without NUL characters` | [Column types](./columns.md#enums) |
| A repeated enum value | `enum values must be distinct` | [Column types](./columns.md#enums) |
| An enum type name that is not an identifier | `the enum type name 'my plan' must be an identifier, optionally schema-qualified as 'schema.name'` | [Column types](./columns.md#enums) |
| An enum `.default(value)` outside its values | `the default 'gold' is not one of the enum 'plan' values` | [Column types](./columns.md#enums) |
| `.nullable()` after `.primaryKey()` | `a primary key column cannot be nullable — primaryKey() implies not-null, so drop the nullable() modifier` | [Primary keys](#primary-keys) |
| `oneOf([])` | `oneOf() needs at least one value` | [Column types](./columns.md#text) |
| `oneOf([...])` with a repeated value | `oneOf() values must be distinct` | [Column types](./columns.md#text) |
| `oneOf([...])` combined with `.encrypted()` | `oneOf() and encrypted() cannot combine — a check constraint over ciphertext checks nothing` | [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) |
| `tsvector().configuration('')`, or a name containing NUL | `configuration() takes a non-empty text search configuration name without NUL characters` | [Column types](./columns.md#full-text) |
| `vector(n)` where `n` is not a positive safe integer | `vector() needs a positive integer dimension count — received 0` | [Column types](./columns.md#vectors) |
| `.array()` over an element kind the driver cannot read back | `an array of 'plan' would not read back as the type it declares — the driver parses the built-in array types only. Declare the element as one of those (an enum's values as text().oneOf([...]), citext as text()) or hold the collection in a jsonb column.` | [Column types](./columns.md#arrays) |
| `.array()` over an element carrying `asNumber()` / `asBigInt()` | `an array element cannot carry the 'number' decode — a declared decode converts ONE cell, not each element, so the elements would arrive undecoded under a type that says otherwise. Drop the decode and convert the elements where you read them.` | [Column types](./columns.md#arrays) |
| An encrypted column with a `default()` | `an encrypted column cannot carry a default — the database would store that plaintext in the clear for every row that omits the column` | [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) |
| An encrypted column with `.primaryKey()` | `an encrypted column cannot carry a primary key — ciphertext is random per write and identifies nothing` | [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) |
| An encrypted column with `.references(...)` | `an encrypted column cannot carry a reference — ciphertext is random per write and matches nothing` | [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) |
| `.encrypted({ purpose: '' })`, or a purpose containing NUL | `encrypted({ purpose }) needs a non-empty purpose without NUL characters` | [Encrypted columns](./encrypted-columns.md#declaring) |

The encrypted refusals are enforced in the declaration itself, so no chain order can smuggle a default, key or reference past them: `text().encrypted().default('x')` throws, and a declaration that already carries one reaches the same refusal the moment it becomes encrypted. In a typed chain `.encrypted()` comes first — `text().default('x').encrypted()` is a type error, because `.default()` hands back the family-agnostic base declaration that has no `.encrypted()` ([Column types — shared modifiers](./columns.md#shared-modifiers)).

The reference entry for the class, with its `code`, is on [Errors](../errors.md#schemadefinitionerror).

---

## What the declaration does not do

- **No DDL is emitted.** `table()` describes a table that must already exist; nothing here creates, alters or indexes it.
- **The declaration is trusted, never verified.** Nothing compares it with the database's catalogue — not at boot, not at query time. A type that needs an extension (`vector`, `citext`) needs that extension installed.
- **One client-side safeguard exists, in both directions.** A bound vector is checked against the declared dimension count before it reaches the wire, as a `QueryBuildError` — `a vector comparand must have 3 dimensions to match the column — received 2` — and a vector cell read back is checked against it too, failing the read with `UnrepresentableNumericValueError` when the stored width disagrees. No other value is checked against its declaration in either direction.
- **A mismatch surfaces later, or not at all.** A table or column the database does not have is the server's error at run time ([`QueryExecutionError`](../errors.md#queryexecutionerror)). A column declared under the wrong type is not detected: the cell arrives as whatever the driver parsed it as, under a row type that says otherwise. Only the declared decodes — `asNumber()`, `asBigInt()` and a vector's parse — fail loud, with `UnrepresentableNumericValueError`, when the text they receive is not what they expect; and an `.encrypted()` declaration over a column whose cells are not tokens of its purpose fails the read with `ColumnDecryptionError`.

---

## Related

- [Column types](./columns.md) — every column builder by family, the shared modifiers, arrays, decodes and what is not declarable yet.
- [Reading](./reading.md) — `from()`, what comes back, joins over an alias, and how `select()` expands a table or a column set.
- [Encrypted columns](./encrypted-columns.md) — `.encrypted()`, the refusals it adds at declaration, and the purpose derived from the table and schema names.
- [Chunking](./chunking.md#what-every-keyset-walk-requires) — why a keyset walk needs the primary key, and what else it requires.
- [Values and types — Typing your rows](../values-and-types.md#typing-your-rows) — the cell type behind every column and the `type`-alias rule for row shapes.
- [Errors — `SchemaDefinitionError`](../errors.md#schemadefinitionerror) — the reference entry, its `code`, and the rest of the builder's error family.
