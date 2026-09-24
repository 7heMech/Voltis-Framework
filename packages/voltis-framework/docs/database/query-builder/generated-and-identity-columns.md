# Generated and identity columns

Two kinds of column take their value from the database rather than from a write: an **identity column**, filled by its own sequence, and a **generated column**, computed from an expression over the row's other columns. Both are ordinary columns to read — `$row` keeps them, and every select and `returning()` hands them back — and both leave the insert and update shapes, so a write that names one is a type error at the call and a `QueryBuildError` at run time.

---

## Identity columns

`identity()` declares `GENERATED … AS IDENTITY` on `smallint()`, `integer()` and `bigint()` — the integer types only. It implies not-null and takes no `default()`, since the sequence is the default. The generation decides what an insert may do:

- **`identity()`** and **`identity({ generation: 'always' })`** — the sequence fills the column and a supplied value is refused, so the key leaves the insert and update shapes.
- **`identity({ generation: 'by default' })`** — the sequence fills the column when an insert omits it and a supplied value wins, like `serial()`; the key is optional in an insert.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable.ts
import { bigint, integer, table, text } from 'voltis/database';

export const teams = table('teams', {
    id: bigint().asNumber().identity().primaryKey(),
    legacyNumber: integer().identity({ generation: 'by default' }),
    name: text(),
});

// typeof teams.$insert → { name: string; legacyNumber?: number } — no `id` key at all
```

`serial()` and `bigserial()` remain what they were: a sequence-filled column whose insert key is optional. For a new table's key, reach for `idPrimaryKey()`, the 64-bit identity among [the key helpers](#the-key-and-timestamp-helpers).

---

## Generated columns

`generatedAs(() => expression, options?)` declares `GENERATED ALWAYS AS (…)` on any column but an encrypted one: the database computes the value from the row's other columns, the key leaves both write shapes, and a read hands the computed value back. The column is **virtual** — computed on read, taking no space — unless `{ stored: true }` keeps it on disk, where an index can reach it. It takes no `default()`, and it may be `nullable()`.

The expression is a thunk because it names the table's own columns, and the table reference does not exist while its columns are being declared. For the same reason the thunk needs an explicit return type when it references them — `GeneratedExpression<Cell>`, exported from `voltis/database`. Without it the compiler infers the thunk's return type from its body, which needs the type of the table, which is still being computed, and the whole table collapses to `any`.

```typescript
// modules/Content/Infrastructure/Persistence/Schema/ArticlesTable.ts
import { idPrimaryKey, table, text, timestamps } from 'voltis/database';
import type { GeneratedExpression } from 'voltis/database';

export const articles = table('articles', {
    id: idPrimaryKey(),
    title: text(),
    slug: text().generatedAs((): GeneratedExpression<string> => articles.title.lower(), { stored: true }),
    ...timestamps(),
});

// typeof articles.$row    → { id: number; title: string; slug: string; createdAt: Instant; updatedAt: Instant }
// typeof articles.$insert → { title: string; createdAt?: Instant; updatedAt?: Instant }
```

Postgres's own rules for a virtual column travel with the declaration and are yours to keep, since nothing validates them yet: a virtual generated column cannot have a user-defined type, and its expression may use built-in functions and types only — so a column of an enum, `citext` or vector type, or one computed through them, is declared `stored: true`. The server refuses what it does not support when the table is created; keep the declaration in step with what it accepted.

---

## What a write may not do

The insert and update shapes carry no key for a generated column, and every write site refuses one at run time with one message shape, the verb naming the call — `values() cannot set 'slug' of 'articles' — the database generates its value; omit the key and read it back with returning()`. `values()`, `set()`, `increment()` / `decrement()`, `columns(...).from(select)`, `doUpdateFromExcluded(...)` and a merge's `thenInsert()` / `thenUpdate()` all funnel through it. A values list refuses a generated declaration outright, since a `VALUES` list has no table to compute one. `onConflict()` over an identity key is legitimate — it names the column and sets nothing.

```typescript
// Illustrative — assumes the articles table declared above
import { db } from 'voltis/database';

const created = await db().insert(articles)
    .values({ title: 'Hello, world' })
    .returning(articles.id, articles.slug)
    .get();
// → readonly { id: number; slug: string }[] — both generated, both read back
```

---

## The key and timestamp helpers

The helpers wrap the conventional declarations. Each hands back a fresh declaration per call, with the column name as its last argument where it takes one:

| Helper | Declares |
|---|---|
| `idPrimaryKey(columnName?)` | `bigint().asNumber().identity().primaryKey()` — a `number` cell, generated always, no insert key |
| `uuidPrimaryKey(columnName?)` | `uuid().default(uuidv7()).primaryKey()` — a `string` cell, optional in an insert |
| `foreignId(() => other.id, options?, columnName?)` | `bigint().asNumber().references(target, options)` — the key that matches an `idPrimaryKey()`; chain `.nullable()` for an optional relation |
| `timestamps()` | `{ createdAt, updatedAt }` as `timestamptz(3).default(now())`, spread into the column map — nothing updates `updatedAt` on an update |
| `softDeletes()` | `{ deletedAt }` as `timestamptz(3).nullable()`, spread into the column map — nothing filters retired rows out of a query |

`TimestampColumns` and `SoftDeleteColumns` name the two spread shapes, for a column map that annotates them.

---

## Related

- [Column types](./columns.md) — the column builders these modifiers and helpers sit on.
- [Declaring tables — the three shapes](./schema.md#the-three-shapes) — how a generated column leaves `$insert` and `$update` while `$row` keeps it.
- [Writing](./writing.md) — `values()`, `set()` and `returning()`, where the write refusal lands and the generated value comes back.
- [Constraints and indexes](./constraints-and-indexes.md) — the reference `foreignId()` records, and the constraints a table records beside these columns.
- [Expressions — server-side values](./expressions.md#server-side-values) — `now()` and `uuidv7()`, the defaults the helpers use.
