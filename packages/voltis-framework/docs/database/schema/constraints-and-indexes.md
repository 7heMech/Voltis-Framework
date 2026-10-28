# Constraints and indexes

A `table()` declaration records the **unique constraints**, **indexes** and **check constraints** a table carries beside its columns, so the declaration describes the whole table and not only its row shape. There are two forms: a fact on the column itself — `.unique()`, `.index()`, `.comment()` — and a table-level declaration in the table options' callbacks, which receive a reference to the table being declared, so an index over `users.email` is written with the same column API a query uses. Keys — the primary key and foreign keys — have a page of their own, [Keys and relations](./keys-and-relations.md).

Nothing here creates an index or a constraint, and nothing checks one against the database: the database must carry the same objects under the same names — see [Declaring tables — the database must match the declaration](./declaring-tables.md#the-database-must-match-the-declaration). `schema:validate` reads the unique constraints only as foreign-key targets. The [ORM](../orm/index.md) reads the **unique keys** — the unique constraints, the unique indexes over plain columns, and the primary key — as [Unique keys and the ORM](#unique-keys-and-the-orm) describes. The other indexes, the check constraints and the comments are recorded only.

---

## Column-level facts

- **`unique()`** — a unique constraint over the one column, named `<table>_<column>_key`.
- **`index()`** — a btree index over the one column, named `<table>_<column>_idx`.
- **`comment(text)`** — the column's comment.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/ProfilesTable.ts
import { citext, idPrimaryKey, table, text, timestamps } from 'voltis/database';

export const profiles = table('profiles', {
    id: idPrimaryKey(),
    handle: citext().unique(),
    displayName: text().index().comment('Shown in the header'),
    ...timestamps(),
}, { timestamps: true });
```

A column's own foreign key, `.references()`, is a column-level fact too, named `<table>_<column>_fkey` — it is on [Keys and relations — foreign keys](./keys-and-relations.md#foreign-keys).

An encrypted column takes neither a unique constraint nor an index: ciphertext is random per write, so a unique constraint over it constrains nothing and an index serves no lookup. Both are refused at declaration in either chain order; `comment()` and `nullable()` stay allowed ([Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why)).

---

## Table-level declarations

The options of `table()` take a callback per kind of declaration, each handed a reference to the table being declared:

| Option | The callback returns | Built with |
|---|---|---|
| `indexes` | `readonly IndexDefinition[]` | `index(...items)` over columns, expressions and ordered columns (`users.createdAt.desc()`), chained with `.unique()`, `.using(method)`, `.where(condition)`, `.include(...columns)` and `.name(name)` |
| `uniques` | `readonly UniqueConstraintDefinition[]` | `unique(...columns)`, chained with `.nullsNotDistinct()` and `.name(name)` |
| `checks` | `readonly CheckConstraintDefinition[]` | `check(name, condition)` — the name is always explicit, since a check has no column list to derive one from |
| `foreignKeys` | `readonly ForeignKeyDefinition[]` | `foreignKey(...columns).references(...)` — a composite foreign key, on [Keys and relations — composite foreign keys](./keys-and-relations.md#composite-foreign-keys) |

`using()` takes an `IndexMethod`: `'btree'`, the default, or `'gin'`, `'gist'`, `'hash'` or `'brin'`. A column's own `oneOf()` narrows the cell type only and records no constraint — declare a `check()` when the database enforces the list.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/MembershipsTable.ts
import { check, foreignId, index, integer, table, text, timestamptz, unique } from 'voltis/database';
import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const memberships = table('memberships', {
    userId: foreignId(() => users.id),
    teamId: foreignId(() => teams.id),
    role: text().oneOf(['member', 'admin']),
    seats: integer(),
    invitationCode: text().nullable(),
    joinedAt: timestamptz(3),
}, {
    primaryKey: ['userId', 'teamId'],
    comment: 'Who belongs to which team',
    indexes: (memberships) => [
        index(memberships.teamId, memberships.joinedAt.desc()),
        index(memberships.joinedAt).where(memberships.role.eq('admin')).name('memberships_admins_idx'),
    ],
    uniques: (memberships) => [unique(memberships.teamId, memberships.invitationCode).nullsNotDistinct()],
    checks: (memberships) => [check('memberships_seats_positive', memberships.seats.gt(0))],
});
```

Every callback follows the same rules, and each is checked at declaration:

- **It is a function.** An option given anything else — `indexes: [index(users.email)]`, an array rather than a callback — is refused.
- **It returns an array** of the declarations its own helper builds: `index()` for `indexes`, `unique()` for `uniques`, `check()` for `checks` and `foreignKey(...).references(...)` for `foreignKeys`. A `foreignKey(...)` handed back without its `.references()` is refused by name.
- **It uses the table's own columns.** Another table's column, or a column of an alias of the table, is refused.
- **Plain columns are listed once.** `unique()`, `foreignKey()` and `include()` take plain columns — an expression, or any value that is not a column, is refused — and refuse a column named twice. `index()` takes expressions and ordered columns as well, and has no such rule.

The messages are listed under [Declaring tables — declaration checks](./declaring-tables.md#declaration-checks).

---

## Names

Postgres's own convention, so a declared name and the name the server would have chosen agree:

| Declaration | Default name |
|---|---|
| The primary key | `<table>_pkey` |
| A unique constraint | `<table>_<columns>_key` — `users_team_id_email_key` |
| An index | `<table>_<labels>_idx` — a column's name, a function's name for a function expression, `expr` for anything else: `users_team_id_idx`, `users_lower_idx`, `users_expr_idx` |
| A foreign key | `<table>_<columns>_fkey` |

The names are built from the bare table name and the SQL column names. `.name(name)` replaces the default; `check()` always takes one.

A name over Postgres's 63-byte identifier limit — measured in UTF-8 bytes — is refused rather than truncated, since the server would shorten it silently and two long names could collapse onto one prefix. A generated name that is too long is refused with advice that fits where it was declared. A table-level declaration's refusal asks for an explicit `.name()`. A column's own `unique()`, `index()` or `references()`, `foreignId()` included, takes no name, so its refusal asks you to declare it in the table's `uniques`, `indexes` or `foreignKeys` callback instead, where `.name()` is available, or to shorten the table or column name.

Two declarations on one table resolving to one name are refused as well. When one of the two is a column's own `unique()`, `index()` or `references()` — a column-level `unique()` meeting a table-level `unique()` over the same column is the usual case — the message says so; when both are table-level declarations, it asks you to drop one or give one a different name. Either way, keep one or name one.

---

## Unique constraints and the `.unique()` validation rule

Two methods named `unique()` meet at a unique column, and they do different jobs:

- **`text().unique()` in a declaration** records the unique constraint the database carries. The constraint is the guarantee: the server refuses a second row holding the value.
- **`v.string().unique(users.email)` on a validation field** is the [database rule](../../validation/database-rules.md) that pre-checks the constraint. It runs one query, so a user is told their email is taken before an insert is tried.

Keep both. The rule cannot replace the constraint, since two requests can pass the check at once. The constraint alone gives the loser a server error rather than a field error. When an insert loses the race, it fails with [`UniqueViolationError`](../errors.md#uniqueviolationerror). Its `constraintName` is the name the server reports. For `users.email` that is `users_email_key` when the database carries the [conventional name](#names), and for a unique index it is the index's name. The errors page shows how to turn it into the rule's 422. A repository's commit can raise the application's own error instead, through a duplicate translation ([Unique keys and the ORM](#unique-keys-and-the-orm)).

A rule scoped with `where` needs the constraint scoped the same way. A soft-delete scope needs a partial unique index, such as `index(customers.email).unique().where(customers.deletedAt.isNull())`. Otherwise the constraint refuses a value the rule let through. On a table with the [`softDeletes` option](./declaring-tables.md#declaring-a-table), `.unique()` counts retired rows as taken unless its `where` leaves them out — as a plain unique constraint does, since it covers retired rows too — while `.exists()` leaves them out ([Database rules](../../validation/database-rules.md)). The filter itself is on [Query builder — Soft deletes](../query-builder/soft-deletes.md).

---

## Unique keys and the ORM

A repository reads a table's **unique keys** from its declaration: its unique constraints, column-level and table-level, its unique indexes over plain columns — an index over an expression is not one — and its primary key, each under the name the declaration records for it.

- **Duplicate translations.** Each entry of a repository's `duplicates`, made with `duplicateOf(columns, translate)`, must name exactly the columns of one unique key, and no key may be translated twice; both are checked with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) the first time the repository reads, stages or writes, before any SQL. A commit's write, or a table repository's upsert, that breaks that key then throws what the translation returns, in place of the [`UniqueViolationError`](../errors.md#uniqueviolationerror). The violation is matched to its key by the name the server reports, so a key the database names differently from its declaration is not translated — keep the [names](#names) in step. A partial unique index can be translated.
- **Upserts.** A table repository's `firstOrCreate()` and `updateOrCreate()` match by exactly the columns of one unique key. A partial unique index does not count, since an upsert's conflict target names columns, never the index's predicate ([Upserts](../orm/upserts.md)).

How a translation is declared, and what a commit does when a new row's key collides, is on [Table repositories](../orm/table-repositories.md).

---

## What is checked, and where

The declaration checks — the callback rules, the 63-byte limit, name collisions, the encrypted refusals, empty lists and values that are not plain columns — throw `SchemaDefinitionError` at module load, and are listed with their messages under [Declaring tables — declaration checks](./declaring-tables.md#declaration-checks). Whether a foreign key's target is another table's key is a question across declarations, answered by `schema:validate` — see [Keys and relations — what a foreign key may reference](./keys-and-relations.md#what-a-foreign-key-may-reference) and [Validating schemas](./validating-schemas.md).

A vector index is not yet declarable — `using()` has no `hnsw` or `ivfflat` — see [Column types — still not declarable](./columns.md#still-not-declarable).

---

## Related

- [Declaring tables](./declaring-tables.md) — `table()`, its options, keeping the database in step with the declaration, and every declaration check's message.
- [Keys and relations](./keys-and-relations.md) — the primary key, `references()` and composite foreign keys, the other constraints a table records.
- [Column types](./columns.md) — the column builders and the shared modifiers the column-level facts sit beside.
- [Generated and identity columns](./generated-and-identity-columns.md) — `identity()`, `generatedAs()`, and the stored generated column an index can reach.
- [Validating schemas](./validating-schemas.md) — what `schema:validate` checks across the declarations these facts belong to.
- [Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why) — why an encrypted column takes no constraint or index.
- [Upserts and merge](../query-builder/upserts-and-merge.md) — `onConflict(...columns)` targets a unique constraint or index by its columns, `onConflictOnConstraint(name)` by its name.
- [Database rules](../../validation/database-rules.md) — the `.unique()` validation rule that pre-checks a unique constraint, and `.exists()`.
- [Errors — `UniqueViolationError`](../errors.md#uniqueviolationerror) — the insert a unique constraint refuses, carrying the name the server reports for the constraint.
- [Table repositories — Duplicate keys](../orm/table-repositories.md#duplicate-keys--duplicateof) — `duplicateOf()`, which turns a broken unique key into the application's own error at commit.
