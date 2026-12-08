# Declaring tables

A table declaration is the source of truth for the query builder and the [ORM](../orm/index.md): `table()` turns a plain object of column builders into a **table reference** — one typed column per property (`users.email`), the `$`-prefixed metadata beside them, and the row shapes every read and write is typed against. Everything the builder and the repositories know about your schema comes from these declarations; nothing is read from the database.

Every declaration check runs inside `table()`, the column builders and the constraint helpers themselves — at module load, so a wrong declaration fails at boot, never at the first query. A repository's own declarations over a table are checked later rather than at import: its owned parts and duplicate translations, including whether the foreign keys and unique keys they name are declared here, the first time the repository reads, stages or writes, and each relation's foreign keys the first time a read, a load or a filter asks for that relation ([Table repositories](../orm/table-repositories.md), [Relations](../orm/relations.md)).

---

## The database must match the declaration

A declaration describes a table; nothing creates it. Voltis emits no DDL for your tables, with one exception, the users table: `auth:install-tables` creates it from the declaration you give `Auth.configure()`, with the columns `userColumns()` declares and its timestamp and soft-delete columns, and names the columns of your own it left for you to add. Every other statement it emits is for the framework's own tables — the queue's through `queue:install-tables` ([Connections and drivers](../../queue/connections-and-drivers.md)), the session's through `session:install-table` ([Sessions — Commands and pruning](../../session/commands-and-pruning.md#sessioninstall-table)), the mail history's through `mail:install-table` ([Mail — The mail history](../../mail/mail-history.md)) and auth's tables of reset links, magic links and verification codes through `auth:install-tables` — and has no migrations yet, so the Postgres tables are kept in step with the `table()` declarations **by hand** — with the basic migrations the MVP ships, plain SQL files `db:migrate` runs ([Migrations](../migrations.md)) — and nothing checks them against a live database — `schema:validate` checks declarations against each other only ([Validating schemas](./validating-schemas.md)). A declaration that disagrees with the table surfaces later, as a server error or a failed decode, or not at all ([What the declaration does not do](#what-the-declaration-does-not-do)).

What to verify against the database for every declared table, since the declaration records each of these and the builder relies on them:

- the table name and its schema;
- every column name, under the [naming rule](#column-naming) and the per-column overrides;
- every SQL type, with its `varchar` length, `numeric` precision and scale, temporal precision and collation;
- not-null on every column that is not `nullable()`;
- every default, a value or an expression such as `now()` or `uuidv7()`;
- the primary key ([Keys and relations](./keys-and-relations.md#primary-keys));
- every unique constraint and index, column-level and table-level, under the recorded names — the [convention](./constraints-and-indexes.md#names), or the name `.name()` gave;
- every check constraint from `check()`, by name and condition;
- every foreign key with its actions and deferrability ([Keys and relations](./keys-and-relations.md#foreign-keys));
- every identity column and its generation, always or by default;
- every generated column, with the same expression and the same stored or virtual choice;
- every enum type and its values, in the declared order;
- table and column comments;
- an encrypted column stored as `text`.

Migrations are coming: a later release will render DDL from the declarations and add migrations that apply it ([Schema — coming later](./index.md#coming-later)). Until then, the declaration is the checklist. Where the declarations live and how a table file is scaffolded is on [Schema files](./schema-files.md), and what the validation command checks on [Validating schemas](./validating-schemas.md); how the declared tables, their rows and the domain model relate is on [The domain model — rows and tables](../../core-concepts/domain-model.md#the-domain-model-rows-and-tables). A repository over a table — tier 1, handing out its rows, or tier 2, mapping them to aggregate roots — reads the same declaration; the [ORM](../orm/index.md) owns that side.

---

## Declaring a table

`table(name, columns, options?)` takes the table name, an object mapping **property names** to column builders, and an optional object of table options. The canonical tables used throughout these pages and the query builder's, one file per table as [Schema files](./schema-files.md) describes — `users` imports `teams` from its file to reference it:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable.ts
import { foreignId, idPrimaryKey, now, table, text, timestamptz } from 'voltis/database';
import type { ReferencedColumn } from 'voltis/database';

export const teams = table('teams', {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => teams.id).nullable(),
    createdAt: timestamptz().default(now()),
});
```

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts
import { enumType, foreignId, idPrimaryKey, jsonb, now, table, text, timestamptz } from 'voltis/database';
import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable';

type UserSettings = {
    theme: 'light' | 'dark';
    newsletter: boolean;
};

export const planType = enumType('plan', ['free', 'pro']);

export const users = table('users', {
    id: idPrimaryKey(),
    email: text().unique(),
    name: text().nullable(),
    plan: planType.default('free'),
    teamId: foreignId(() => teams.id).nullable(),
    settings: jsonb<UserSettings>().nullable(),
    createdAt: timestamptz().default(now()),
});
```

What the declaration gives you:

- **A column per property.** `users.email` is a typed column reference carrying the operators of its family — see [Column types](./columns.md) for every builder and [Expressions](../query-builder/expressions.md) for what a column can do.
- **The `$` metadata** — `users.$name`, `users.$columns`, `users.$except(...)` and the rest, described under [The table's metadata](#the-tables-metadata). Because the prefix is reserved, a property starting with `$` is refused.
- **The row shapes** — `$row`, `$insert` and `$update` — described under [The three shapes](#the-three-shapes).

`enumType()` is declared once and reused as a column builder on any table; `planType.default('free')` is checked against the enum's values, by the types and again at declaration.

`teams.parentId` references the table's own key, so its thunk carries a `ReferencedColumn` return type. `users.teamId` points at another table and needs none. [Keys and relations](./keys-and-relations.md#a-foreign-key-to-the-tables-own-key) explains why, and `users.email` is a `unique()` column the upserts in [Upserts and merge](../query-builder/upserts-and-merge.md) conflict on.

The table options (their type is not exported — write them as a literal):

| Option | Meaning |
|---|---|
| `schema` | Schema qualification — `table('users', { … }, { schema: 'tenant' })` emits `"tenant"."users"`. It is an option, never parsed out of the name: `table('tenant.users', …)` declares a table whose name contains a dot. The schema also becomes part of an encrypted column's default purpose — see [Encrypted columns](../query-builder/encrypted-columns.md#the-purpose-contract). |
| `columnNaming` | The property-to-column naming rule — [Column naming](#column-naming). Omitted ≡ `ColumnNaming.SnakeCase`. |
| `primaryKey` | A composite primary key — [Keys and relations — primary keys](./keys-and-relations.md#primary-keys). |
| `softDeletes` | Soft deletes: query-builder reads, repository reads and relation loads hide the rows it marks retired, and a repository's `remove()` retires a row rather than deleting it — [Column types — the timestamp helpers](./columns.md#the-timestamp-helpers), [Query builder — Soft deletes](../query-builder/soft-deletes.md) and [ORM — Soft deletes](../orm/soft-deletes.md). A query-builder write's target runs as written. `true` means the `deletedAt` column `softDeletes()` declares; a string names a nullable `timestamptz` column declared another way. |
| `timestamps` | Repository commits and query-builder writes stamp the creation and update times — [Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions) and [ORM — Timestamps](../orm/timestamps.md). `true` means the `createdAt` and `updatedAt` columns `timestamps()` declares; `{ createdAt: 'publishedAt', updatedAt: 'editedAt' }` names two `timestamptz` columns declared another way, neither of them generated. |
| `versionColumn` | Optimistic locking: every UPDATE a repository commit or the query builder sends moves the version on by one, except a query-builder write that sets the version itself or says `withoutVersioning()`, and a commit's UPDATE of an object it saves or restores requires the version the request holds for it: the one it was loaded with, or the one a commit in the request moved it to — [Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions) and [ORM — Optimistic locking](../orm/optimistic-locking.md). `true` means a column named `version`; a string names one declared another way. The column is a NOT NULL `smallint()`, `integer()`, `bigint()`, `serial()` or `bigserial()` outside the primary key, not generated, that the database fills when an INSERT leaves it out — a default such as `integer().default(1)`, an identity by default, or the sequence behind `serial()` / `bigserial()`. |
| `comment` | The table comment, recorded. |
| `connection` | The connection the table is declared on. The query builder does not route by it — addressing a connection stays `db(name)` — but repositories and their commits do: a repository reads and writes the table on that connection, and a commit writes the table's staged objects there ([The unit of work](../orm/unit-of-work.md)). Omitted, they use the default connection. A commit writes through one connection, so a commit with writes for tables on more than one connection is refused with [`CommitSpansConnectionsError`](../errors.md#commitspansconnectionserror), before any SQL. The [database validation rules](../../validation/database-rules.md#where-the-check-runs) read it too, to choose the connection their checks run on. |
| `indexes`, `uniques`, `checks`, `foreignKeys` | Callbacks receiving a reference to the table being declared and returning table-level declarations — [Constraints and indexes](./constraints-and-indexes.md#table-level-declarations), and for `foreignKeys` [Keys and relations — composite foreign keys](./keys-and-relations.md#composite-foreign-keys). |

The types check the `true` forms: `softDeletes: true` on a table that declares no `deletedAt`, `timestamps: true` without both `createdAt` and `updatedAt`, `versionColumn: true` without a `version` column, and a `timestamps` object with a key beside `createdAt` and `updatedAt` are compile errors. A string or an object form names any declared property, so whether its column has the right type, nullability or default is checked when `table()` runs, as a `SchemaDefinitionError` listed under [Checks inside `table()`](#checks-inside-table).

---

## Column naming

You write property names in code; the builder resolves each to a column name once, at declaration, and records it. Rows always carry **property** names — the column name appears only in the emitted SQL.

The rule is `ColumnNaming.SnakeCase` unless the `columnNaming` option says otherwise:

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
import { ColumnNaming, idPrimaryKey, table, text, timestamptz } from 'voltis/database';

export const audit = table('audit', {
    auditId: idPrimaryKey(),                    // column "auditId"
    actorName: text(),                          // column "actorName"
    happenedAt: timestamptz('happened_at'),     // column "happened_at" — the override wins
}, { columnNaming: ColumnNaming.AsIs });
```

A **per-column override** is the column builder's own argument — `text('email_address')`, `timestamptz('happened_at')`, `vector(3, 'embedding_vector')` — and outranks either rule. Every column builder takes it as its optional last argument except `enumType(typeName, values)`, which takes none.

Two properties that resolve to the same column name — `userId` beside `user_id`, or two overrides spelling one name — are refused at declaration, naming both properties; see [Declaration checks](#declaration-checks).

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

// A function that takes any declared table or alias places no
// requirement on the column map:
function describeTable(reference: TableReference<string, {}>): string
{
    return `${reference.$name} as ${reference.$alias} (${reference.$columns.length} columns)`;
}
```

### The table's type marks

`typeof users` is more than `TableReference<'users', …>`: `table()` also marks the type for the options it was declared with and without, and the ORM and the builder read the marks to decide what compiles. A mark exists only in the types — no value carries it at runtime, as with `$row`:

- **A table declared without `softDeletes`** is marked as one whose rows are never retired, so a `belongsTo()` to it over a NOT NULL foreign key is typed as the related row, without `| null`, and `restore()` and `onlyTrashed()` on its repository, and `onlyTrashed()` on its repository query, are compile errors.
- **A table declared without `timestamps`** is marked as one nothing stamps, so `withTimestamps()` on an update of it is a compile error.
- **A table declared without `versionColumn`** is marked as one whose rows hold no version, so `versionOf()` and `expectVersion()` on its repository are compile errors.
- **A table declared with the `primaryKey` option** is marked with its key's property names, so a repository's finders take that key as they take one flagged with `.primaryKey()`, and, when the option names one `uuid` column with a default, a table repository's `make()` row is typed with the key `make()` fills.

The marks appear in hovers and type errors as `$`-prefixed members — `$noSoftDeletes`, `$noTimestamps`, `$noVersionColumn` and `$declaredPrimaryKey` — and their types are not exported. `alias()` keeps every mark its table carries, an alias of an alias included.

Annotate with `typeof users`, never with a hand-written `TableReference<…>`: that type carries no marks, so it reads every table as one that may have each option. A `belongsTo()` to it is typed `| null`, and an update's `withTimestamps()` and a repository's `versionOf()`, `expectVersion()`, `restore()` and `onlyTrashed()` — its query's `onlyTrashed()` too — compile, then refuse at runtime with `QueryBuildError` on a table that lacks the option. Nor does it show a key the `primaryKey` option names — a key flagged with `.primaryKey()` keeps its flags, and shows — so over such a type:

- **A repository's finders take either form of key**: a string, number or bigint cell of one of the table's columns, or an object of its cells. A column of another kind — a timestamp, bytes, an array, a boolean — or one typed `unknown` or `any`, such as an untyped `json()` document, adds no cell form; a key of such a kind is found through `typeof` the table. The finder checks the form against the key at the call, before any SQL, for every key of a `findMany()` list: a plain object for a one-column key, and anything but an object naming every key column for a composite one — a bare cell included, which compiles there — is refused with `QueryBuildError`. A cell of the right form then meets the key judge, as every key does ([Table repositories — How keys are matched](../orm/table-repositories.md#how-keys-are-matched)). Code that reads a key typed this way — the `key` a `notFoundError()` override receives, say — narrows it first (`typeof key === 'object'`).
- **`make()`'s row leaves out a uuid key the option names**, though `make()` fills it.

`TableReference<string, {}>`, as above, is for code that takes any table and reads only what every table has.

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

The template path adds refusals of its own: a set that excludes every column has nothing to splice and is refused there, and a set still holding an encrypted column is refused there too, because a tagged template never decrypts — exclude the column. See [Tagged templates](../tagged-templates.md#what-an-interpolation-becomes) and [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why).

---

## The three shapes

Every declaration derives the row shapes the verbs are typed by:

| Shape | Keys | Values |
|---|---|---|
| `$row` — what a read hands back | every column | the cell type, `\| null` when the column is `nullable()` |
| `$insert` — what `values()` takes | required unless the database can fill the column in; a generated column has **no key** | the cell type; a key is **optional** when the column is `nullable()`, carries a `default()`, is `serial()` / `bigserial()`, or is an identity generated by default — an identity generated always or a `generatedAs()` column has no key at all |
| `$update` — what `set()` takes | every writable column optional; a generated column has no key | the cell type |

For the canonical `users`:

```typescript
// Illustrative — the shapes of the users table declared above
type UserRow = typeof users.$row;
// → { id: number; email: string; name: string | null; plan: 'free' | 'pro';
//     teamId: number | null; settings: UserSettings | null; createdAt: Instant }

type NewUser = typeof users.$insert;
// → only `email` is required — `id` is generated, so it has no key at all;
//   `plan` and `createdAt` carry defaults, and `name`, `teamId` and
//   `settings` are nullable

type UserPatch = typeof users.$update;
// → every key optional, and no `id` — a generated column has no write key
```

`Instant` comes from `voltis/datetime`; the cell type of every builder is listed on [Column types](./columns.md#the-families).

These rules follow from the shapes:

- **`undefined` is never a value.** Absence is expressed by omitting the key. `{ name: undefined }` is refused at the `values()` / `set()` call with a `QueryBuildError` (`values() sets 'name' to undefined — undefined is never a value: omit the key to leave the column to its default, or bind null`), so a missing variable or a mistyped property fails at the call rather than binding as `NULL`. An app that turns on `exactOptionalPropertyTypes` gets a type error against `$insert` and `$update` as well; the app template leaves that option off, so the refusal at the call is the guard. A nullable column's cell admits `null`, never `undefined`.
- **A `default()` is applied by the database.** The declaration records it and makes the key optional; when a row omits the column, the server fills it in — unless the framework writes the column itself. It does for the times a table's `timestamps` option names, which its writes stamp ([Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions)), and for a table repository's new-row key: `make()` gives a one-column `uuid` primary key that carries a default — flagged with `.primaryKey()`, as `uuidPrimaryKey()` declares it, or named by the `primaryKey` option — a UUIDv7 made in the app when the values leave it out, whatever the default declares, so the row has its key before it is committed ([Table repositories](../orm/table-repositories.md)).
- **A `references(() => other.column, options)` emits no constraint and enforces nothing.** The builder never joins on it or checks a value against it, and `schema:validate` checks its target against the other declarations ([Keys and relations — what a foreign key may reference](./keys-and-relations.md#what-a-foreign-key-may-reference)). The ORM reads it: relations find the columns they match rows by from the declared foreign keys, a commit orders its writes by them, and an owned part's `via` column needs one to its owner ([Keys and relations — foreign keys](./keys-and-relations.md#foreign-keys)).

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

Joins, and how an alias shapes the nested row, are covered on [Reading](../query-builder/reading.md#joins). An encrypted column reached through an alias derives the same purpose as the bare table's — the owner is the declared table, never the alias ([Encrypted columns](../query-builder/encrypted-columns.md#the-purpose-contract)).

An empty alias, or one containing a NUL character, is refused at the `alias()` call with a `QueryBuildError`, and so is an alias named `__proto__`, which as a row key would set the prototype:

```
The query cannot be built: a table alias must be a non-empty name without NUL characters
```

```
The query cannot be built: a table alias cannot be '__proto__' — as a row key it would set the prototype, not a property
```

---

## Typed values lists

`valuesSource(alias, columns, rows)` declares a `VALUES` list as a typed row source — for `from()`, a join, or a `merge(...).using(...)` input ([Upserts and merge](../query-builder/upserts-and-merge.md#merge)). The column builders exist to give every cell its cast: that is what lets the server type a values list under bound parameters, and what makes an enum cell compare as the enum rather than as text.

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
- **A generated column is not declarable here.** A `VALUES` list has no table to compute one, so an identity generated always or a `generatedAs()` declaration is refused; declare the column plain. An identity generated by default and a `serial()` are accepted.

Every check runs at the `valuesSource()` call, as a `QueryBuildError` — the alias first, then the column and row counts, then each column, then the rows, row by row:

| Refused | Message |
|---|---|
| An empty alias, or one containing NUL | `a values source alias must be a non-empty name without NUL characters` |
| An alias named `__proto__` | `a values source alias cannot be '__proto__' — as a row key it would set the prototype, not a property` |
| No columns | `a values source needs at least one column — 'incoming' declares none` |
| No rows | `a values source needs at least one row — 'incoming' has none` |
| A column key that is empty, starts with `$`, or contains NUL | `a values source column needs a non-empty name without a '$' prefix or NUL characters — received '$sku'` |
| A column key `__proto__` (as a computed key) | `a values source column cannot be '__proto__' — as a row key it would set the prototype, not a property` |
| A column declared `.encrypted()` | `a values source cannot declare an encrypted column — 'secret' of 'incoming' would bind its rows in the clear; keep plaintext out of a values source and insert it with values() instead` |
| A generated column — an identity generated always, or `generatedAs()` | `a values source cannot declare a generated column — 'id' of 'incoming' would be computed by a table, and a values list has no table; declare it as a plain column` |
| A row missing a column, or holding `undefined` | `row 1 of values source 'incoming' has no value for 'quantity' — every row supplies every column; bind null for NULL` |

---

## Declaration checks

A wrong declaration throws `SchemaDefinitionError` where it is evaluated — inside `table()`, `enumType()`, a column builder or a constraint helper — which for a module-level declaration is at import time. The message is `Invalid schema definition`, followed by the table and column when the check knows them, then the problem:

```
Invalid schema definition for table 'users', column 'user_id': properties 'userId' and 'user_id' both map to the column 'user_id'
```

The error carries `tableName` and `columnName`. A column builder (`enumType()`, `oneOf()`, `vector()`, `.array()`, `.encrypted()`, …) or a constraint helper and its chained steps (`index()`, `unique()`, `.where()`, `.name()`, `.references()`, …) runs before `table()` sees what it built — even when it is called inside a callback — so both fields are `null` and the message carries no table prefix. The checks `table()` runs itself carry the table name, with `columnName` set when a property is at fault and `null` for a table-level problem; `columnName` is the **property** name, never the SQL column name.

### Checks inside `table()`

| Refused | Message |
|---|---|
| An empty table name, or one containing NUL | `a table name must be a non-empty identifier without NUL characters` |
| An empty `schema` option, or one containing NUL | `a schema name must be a non-empty identifier without NUL characters` |
| A table declaring no columns — `table('x', {})` | `a table needs at least one column — a select over it would have nothing to project` |
| An empty property name, or one containing NUL | `a column property must be a non-empty name without NUL characters` |
| A table named `__proto__` | `a table name cannot be '__proto__' — as a row key it would set the prototype, not a property` |
| A property starting with `$` | `a column property may not start with '$' — the prefix is reserved for the table's metadata` |
| A column property named `__proto__` (as a computed key) | `a column property cannot be '__proto__' — as a row key it would set the prototype, not a property` |
| A resolved column name that is empty or contains NUL (an override such as `text('')`) | `a column name must be a non-empty identifier without NUL characters` |
| Two properties mapping to one column name | `properties 'userId' and 'user_id' both map to the column 'user_id'` |
| The key declared both ways | `declare the primary key once — either .primaryKey() on a column or the primaryKey option, not both` |
| `primaryKey: []` | `the primaryKey option needs at least one column` |
| A `primaryKey` entry that is not a declared column | `the primaryKey option names 'nope', which is not a declared column` |
| A `primaryKey` entry listed twice | `the primaryKey option names a column twice` |
| `softDeletes: true` with no `deletedAt` column | `the softDeletes option is true, which means the deletedAt column softDeletes() declares, and no deletedAt column is declared; spread ...softDeletes() into the columns, or name the column that marks a row retired` |
| A `softDeletes` name that is not a declared column | `the softDeletes option names 'archivedAt', which is not a declared column` |
| A soft-delete column that is NOT NULL, or not a `timestamptz` | `the softDeletes column must be nullable — a live row holds null in it; declare it as softDeletes() does, timestamptz(3).nullable()` — or `must be a timestamptz — it records the instant the row was retired; …` |
| `timestamps: true` without both of its columns | `the timestamps option is true, which means the createdAt and updatedAt columns timestamps() declares, and no 'createdAt' or 'updatedAt' column is declared; spread ...timestamps() into the columns, or name the two columns to stamp` — naming only the columns missing |
| A `timestamps` object naming a column that is not declared | `the timestamps option names 'editedAt' for its updatedAt, which is not a declared column` |
| A timestamp column that is not a `timestamptz`, or that is generated | `the timestamps column 'loggedAt' must be a timestamptz — a stamped time is an instant; declare it as timestamps() does, timestamptz(3).default(now())` — or `must not be generated — the database would compute it, and writes stamp it; …` |
| `versionColumn: true` with no `version` column | `the versionColumn option is true, which means a column named version, and none is declared; declare version: integer().default(1), or name the column that versions each row` |
| A `versionColumn` name that is not a declared column | `the versionColumn option names 'revision', which is not a declared column` |
| A version column that cannot hold the version | `the versionColumn 'version' is nullable, and a version must hold a number on every row; declare the version as a NOT NULL integer with a default, such as integer().default(1)` — the reason is one of `is nullable, …`, `is a text, and a version counts in an integer`, `is part of the primary key, which never changes, and every UPDATE moves the version`, `is generated, so the database computes it, and every UPDATE writes the version`, and `has no default, and an INSERT leaves the version to the database` |
| One column named for two of the `softDeletes`, `timestamps` and `versionColumn` options | `the column 'deletedAt' is named for two jobs among the softDeletes, timestamps and versionColumn options, and each needs a column of its own` |
| A `softDeletes`, `timestamps` or `versionColumn` value of another shape — `false`, `null`, a `timestamps` object with a key beside `createdAt` and `updatedAt` — which a cast or plain JavaScript can pass | `the timestamps option takes true, for the createdAt and updatedAt columns timestamps() declares, or an object with exactly the keys createdAt and updatedAt, each the property name of a declared column`; the other two read alike, and none echoes the value |
| An empty `comment` option, or one containing NUL | `a table comment must be non-empty without NUL characters` |
| An empty `connection` option, or one containing NUL | `a connection name must be a non-empty identifier without NUL characters` |
| A constraint option that is not a function — `indexes: [index(users.email)]` | `the indexes callback of 'users' must be a function — received object` |
| A constraint callback returning something other than an array | `the indexes callback of 'users' must return an array` |
| A constraint callback returning the wrong declaration | `the indexes callback of 'users' must return index() declarations — item 2 is not one`; a `foreignKey(...)` without its `.references()`: `the foreignKeys callback of 'users' must return foreignKey(...).references(...) declarations — item 1 has no references()` |
| A constraint or index using another table's column, or an alias's | `the indexes callback of 'users' may only use its own columns — item 2 references 'teams'` |
| A generated name over 63 UTF-8 bytes, for a table-level declaration or the primary key | `the generated index name '…' is 71 bytes — over Postgres's 63-byte identifier limit, so it would be truncated; name it explicitly with .name('…')` — the primary key's ends `shorten the table name` |
| A generated name over 63 UTF-8 bytes, for a column's own `unique()`, `index()` or `references()` | `the generated foreign key name '…' is 73 bytes — over Postgres's 63-byte identifier limit, so it would be truncated; a column's own references() or foreignId() cannot take a name, so declare the foreign key in the table's foreignKeys callback instead, where .name('…') is available, or shorten the table or column name` — a `unique()` or `index()` names its own callback, `uniques` or `indexes` |
| An explicit name over 63 UTF-8 bytes | `the index name '…' is 71 bytes — over Postgres's 63-byte identifier limit, so Postgres would truncate it; choose a shorter name` |
| Two declarations resolving to one name, one of them a column's own `unique()`, `index()` or `references()` | `two indexes or constraints on 'users' resolve to the name 'users_email_key' — a column's own unique()/index()/references() already declares one; drop one of the two or name one explicitly with .name('…')` |
| Two table-level declarations resolving to one name, or a declaration named `<table>_pkey` on a table with a primary key | `two indexes or constraints on 'users' resolve to the name 'users_team_id_idx' — drop one of the two, or give one a different name` |

### Checks inside the constraint helpers

| Refused | Message |
|---|---|
| `index()` with no items | `index() needs at least one column or expression` |
| `unique()`, `foreignKey()` or `include()` with no columns | `unique() needs at least one column` — likewise for `foreignKey()` and `include()` |
| An expression, or any other value that is not a column, where a plain column is required | `unique() takes plain columns — received an expression` — likewise `received a string`, `a number`, `null`, `undefined`, `an object` and the rest, and for `foreignKey()` and `include()` |
| A column named twice in `unique()`, `foreignKey()` or one `include()` call (`index()` has no such rule) | `unique() names the column 'email' twice — list each column once` |
| An index item that is neither a column, an expression nor an ordered column | `index() takes columns, expressions and ordered columns — item 1 is none of these` |
| An encrypted column in an index | `index() cannot include the encrypted column 'journal' — ciphertext is random per write, so an index over it serves no lookup` — `include()` says the same, and an encrypted item that is not a plain column is named by its position, `'item 1'` |
| An encrypted column in a unique constraint | `unique() cannot include the encrypted column 'journal' — ciphertext is random per write, so a unique constraint over it constrains nothing` |
| An encrypted column in a foreign key | `foreignKey() cannot include the encrypted column 'journal' — ciphertext is random per write, so a foreign key over it matches nothing` |
| `using()` outside the vocabulary | `using() takes one of btree, gin, gist, hash or brin — received 'hnsw'` |
| A `where()` or `check()` condition that is not an expression — a condition that is not boolean is a type error only | `where() takes a boolean expression`; `check() takes a boolean expression` |
| `name('')`, or a name containing NUL | `name() takes a non-empty identifier without NUL characters` |
| `check('', …)`, or a name containing NUL | `check() needs a non-empty constraint name without NUL characters` |
| `foreignKey(...).references()` without a thunk | `references() takes a thunk returning the referenced columns — received string` |
| `references()` with an action or deferrability outside the vocabulary | `references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received 'bogus'`; `references() takes deferrable of 'initially immediate' or 'initially deferred' — received 'later'` |

### Checks inside the column builders

Each of these is explained on the page that owns the builder; the messages are collected here so every refusal a declaration can reach is in one place.

| Refused | Message | Page |
|---|---|---|
| `enumType(name, [])` | `an enum needs at least one value` | [Column types](./columns.md#enums) |
| An enum value that is empty or contains NUL | `an enum value must be a non-empty string without NUL characters` | [Column types](./columns.md#enums) |
| A repeated enum value | `enum values must be distinct` | [Column types](./columns.md#enums) |
| An enum type name that is not an identifier | `the enum type name 'my plan' must be an identifier, optionally schema-qualified as 'schema.name'` | [Column types](./columns.md#enums) |
| An enum `.default(value)` outside its values | `the default 'gold' is not one of the enum 'plan' values` | [Column types](./columns.md#enums) |
| `.nullable()` after `.primaryKey()` | `a primary key column cannot be nullable — primaryKey() implies not-null, so drop the nullable() modifier` | [Keys and relations](./keys-and-relations.md#primary-keys) |
| `oneOf([])` | `oneOf() needs at least one value` | [Column types](./columns.md#text) |
| `oneOf([...])` with a repeated value | `oneOf() values must be distinct` | [Column types](./columns.md#text) |
| `oneOf([...])` combined with `.encrypted()` | `oneOf() and encrypted() cannot combine — a check constraint over ciphertext checks nothing` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| `tsvector().configuration('')`, or a name containing NUL | `configuration() takes a non-empty text search configuration name without NUL characters` | [Column types](./columns.md#full-text) |
| `vector(n)` where `n` is not a positive safe integer | `vector() needs a positive integer dimension count — received 0` | [Column types](./columns.md#vectors) |
| `.array()` over an element kind the driver cannot read back | `an array of 'plan' would not read back as the type it declares — the driver parses the built-in array types only. Declare the element as one of those (an enum's values as text().oneOf([...]), citext as text()) or hold the collection in a jsonb column.` | [Column types](./columns.md#arrays) |
| `.array()` over an element carrying `asNumber()` / `asBigInt()` | `an array element cannot carry the 'number' decode — a declared decode converts ONE cell, not each element, so the elements would arrive undecoded under a type that says otherwise. Drop the decode and convert the elements where you read them.` | [Column types](./columns.md#arrays) |
| An encrypted column with a `default()` | `an encrypted column cannot carry a default — the database would store that plaintext in the clear for every row that omits the column` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| An encrypted column with `.primaryKey()` | `an encrypted column cannot carry a primary key — ciphertext is random per write and identifies nothing` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| An encrypted column with `.references(...)` | `an encrypted column cannot carry a reference — ciphertext is random per write and matches nothing` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| `.encrypted({ purpose: '' })`, or a purpose containing NUL | `encrypted({ purpose }) needs a non-empty purpose without NUL characters` | [Encrypted columns](../query-builder/encrypted-columns.md#declaring) |
| `varchar(n)` outside 1 to 10485760, or not an integer | `varchar() takes a length between 1 and 10485760 — received 0` | [Column types](./columns.md#text) |
| `numeric(p)` outside 1 to 1000, or not an integer | `numeric() takes a precision between 1 and 1000 — received 0` | [Column types](./columns.md#numbers) |
| `numeric(p, s)` with a scale outside -1000 to 1000, or not an integer | `numeric() takes a scale between -1000 and 1000 — received 1001` | [Column types](./columns.md#numbers) |
| `timestamptz(p)`, `timestamp(p)` or `time(p)` outside 0 to 6, or not an integer | `timestamptz() takes a fractional-seconds precision between 0 and 6 — received 7` | [Column types](./columns.md#temporal) |
| `comment('')`, or a comment containing NUL | `comment() takes a non-empty comment without NUL characters` | [Column types](./columns.md#shared-modifiers) |
| `collate('')`, or a collation containing NUL | `collate() takes a non-empty collation name without NUL characters` | [Column types](./columns.md#text) |
| `uuid().collate(...)` | `collate() applies to text(), varchar() and citext() columns only — received a 'uuid' column` | [Column types](./columns.md#text) |
| `collate()` combined with `.encrypted()` | `collate() and encrypted() cannot combine — ciphertext is random per write, so a collation over it orders nothing` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| `varchar(n)` combined with `.encrypted()` | `varchar(255) and encrypted() cannot combine — the stored column is text holding a token longer than any plaintext; declare text().encrypted() instead` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| `.references()` or `foreignId()` given something other than a thunk | `references() takes a thunk returning the referenced column — received string` | [Keys and relations](./keys-and-relations.md#foreign-keys) |
| `.references()` or `foreignId()` with an action or deferrability outside the vocabulary | as the constraint helpers' `references()` above | [Keys and relations](./keys-and-relations.md#actions-and-deferrability) |
| `identity()` outside `smallint()`, `integer()` and `bigint()` | `identity() applies to smallint(), integer() and bigint() columns only — received a 'serial' column` | [Generated and identity columns](./generated-and-identity-columns.md#identity-columns) |
| `identity()` with a generation outside the vocabulary, `null` included | `identity() takes generation 'always' or 'by default' — received 'sometimes'` — `received 'null'` for `null` | [Generated and identity columns](./generated-and-identity-columns.md#identity-columns) |
| `identity()` declared twice | `identity() is declared twice — a column has one identity` | [Generated and identity columns](./generated-and-identity-columns.md#identity-columns) |
| An identity column with a `default()`, in either order | `an identity column cannot carry a default — its sequence is the default; drop default()` | [Generated and identity columns](./generated-and-identity-columns.md#identity-columns) |
| `.nullable()` after `identity()` | `an identity column cannot be nullable — identity() implies not-null, so drop the nullable() modifier` | [Generated and identity columns](./generated-and-identity-columns.md#identity-columns) |
| `identity()` with `generatedAs()`, in either order | `a column cannot be both an identity and generated — drop one of identity() and generatedAs()` | [Generated and identity columns](./generated-and-identity-columns.md) |
| `generatedAs()` declared twice | `generatedAs() is declared twice — a column has one generation expression` | [Generated and identity columns](./generated-and-identity-columns.md#generated-columns) |
| A generated column with a `default()`, in either order | `a generated column cannot carry a default — the database computes its value; drop default()` | [Generated and identity columns](./generated-and-identity-columns.md#generated-columns) |
| `generatedAs()` without a thunk, or with a non-boolean `stored` | `generatedAs() takes a thunk returning the generation expression — received string`; `generatedAs() takes stored as a boolean — received yes` | [Generated and identity columns](./generated-and-identity-columns.md#generated-columns) |
| `.array()` over an element carrying a modifier | `array() lifts a bare element — 'nullable()' was declared on the element; declare nullable(), default(), primaryKey(), references(), unique(), index(), comment() and generatedAs() on the array, after array()` | [Column types](./columns.md#arrays) |
| `.array()` over an identity column | `array() cannot lift an identity column — an identity is one integer column with its own sequence, and an array of them has none` | [Column types](./columns.md#arrays) |
| An encrypted column with `.unique()` | `an encrypted column cannot carry a unique constraint — ciphertext is random per write, so equal plaintexts never collide and the constraint constrains nothing` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| An encrypted column with `.index()` | `an encrypted column cannot carry an index — ciphertext is random per write, so an index over it serves no lookup` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |
| An encrypted column with `generatedAs()` | `an encrypted column cannot carry a generation expression — the database would compute and store its value in the clear` | [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) |

The encrypted refusals are enforced in the declaration itself, so no chain order can smuggle a default, key, reference, unique constraint, index or generation expression past them: `text().encrypted().default('x')` throws, and `text().default('x').encrypted()` reaches the same refusal the moment the declaration becomes encrypted ([Column types — shared modifiers](./columns.md#shared-modifiers)).

The reference entry for the class, with its `code`, is on [Errors](../errors.md#schemadefinitionerror).

---

## What the declaration does not do

- **No DDL is emitted.** `table()` describes a table that must already exist; nothing here creates or alters it — a declared index or constraint is recorded, never created ([The database must match the declaration](#the-database-must-match-the-declaration)).
- **The declaration is trusted, never verified.** Nothing compares it with the database's catalogue — not at boot, not at query time. A type that needs an extension (`vector`, `citext`) needs that extension installed.
- **A vector's dimension count is checked in both directions.** A bound vector is checked against the declared dimension count before it reaches the wire, as a `QueryBuildError` — `a vector comparand must have 3 dimensions to match the column — received 2` — and a vector cell read back is checked against it too, failing the read with `UnrepresentableNumericValueError` when the stored width disagrees. Beyond it, an encrypted column checks its plaintext's kind at the call, the declared decodes check the text they read, the [database validation rules](../../validation/database-rules.md) check a value against their column's SQL type before their query runs, and a repository's key finders judge each key cell against an integer, `uuid` or text key column, answering a key the server could not read, and a cell that is not a string, a number, a bigint or a boolean — an array, a `Date`, bytes — as not found, with nothing sent for it ([Table repositories — How keys are matched](../orm/table-repositories.md#how-keys-are-matched)); no other value is checked against its declaration.
- **A mismatch surfaces later, or not at all.** A table or column the database does not have is the server's error at run time ([`QueryExecutionError`](../errors.md#queryexecutionerror)). A column declared under the wrong type is not detected: the cell arrives as whatever the driver parsed it as, under a row type that says otherwise. Only the declared decodes — `asNumber()`, `asBigInt()` and a vector's parse — fail loud, with `UnrepresentableNumericValueError`, when the text they receive is not what they expect; and an `.encrypted()` declaration over a column whose cells are not tokens of its purpose fails the read with `ColumnDecryptionError`.

---

## Related

- [Column types](./columns.md) — every column builder by family, the shared modifiers, arrays, decodes and what is still not declarable.
- [Keys and relations](./keys-and-relations.md) — primary keys, the key helpers and foreign keys, including the reference `users.teamId` records.
- [Constraints and indexes](./constraints-and-indexes.md) — the column-level and table-level constraints and indexes a declaration records, and how they are named.
- [Generated and identity columns](./generated-and-identity-columns.md) — `identity()`, `generatedAs()`, and why their keys leave the write shapes.
- [Schema files](./schema-files.md) — where declarations live, imports across modules, and `create:table`.
- [Validating schemas](./validating-schemas.md) — what `schema:validate` checks across the declarations, and every finding it reports.
- [Reading](../query-builder/reading.md) — `from()`, what comes back, joins over an alias, and how `select()` expands a table or a column set.
- [Encrypted columns](../query-builder/encrypted-columns.md) — `.encrypted()`, the refusals it adds at declaration, and the purpose derived from the table and schema names.
- [Values and types — Typing your rows](../values-and-types.md#typing-your-rows) — the cell type behind every column and the `type`-alias rule for row shapes.
- [Table repositories](../orm/table-repositories.md) — a repository over a declared table: its finders, `make()` and the staging verbs, typed by the shapes and marks on this page.
- [Errors — `SchemaDefinitionError`](../errors.md#schemadefinitionerror) — the reference entry, its `code`, and the rest of the builder's error family.
- [Connections and drivers](../../queue/connections-and-drivers.md) — `queue:install-tables`, which creates the queue's own tables.
