# Constraints and indexes

A `table()` declaration records the indexes and constraints a table carries beside its columns, so the declaration describes the whole table and not only its row shape. There are two forms: a fact on the column itself — `.unique()`, `.index()`, `.references()` — and a table-level declaration in the settings object's callbacks, which receive the built table reference, so an index over `users.email` is written against the same column object a query would use.

Every one of them is **recorded only**. Nothing here creates an index or a constraint; `schema:validate` checks the recorded facts against the app's other declarations, never against the database; and the database must carry the same objects under the same names — see [Declaring tables — the database must match the declaration](./schema.md#the-database-must-match-the-declaration).

---

## Column-level facts

- **`unique()`** — a unique constraint over the one column, named `<table>_<column>_key`.
- **`index()`** — a btree index over the one column, named `<table>_<column>_idx`.
- **`references(() => other.column, options?)`** — a single-column foreign key, named `<table>_<column>_fkey`. The target is a thunk, stored uncalled, so two tables that reference each other declare cleanly in either order. `options` takes `onDelete` and `onUpdate` — `'cascade'`, `'restrict'`, `'set null'`, `'set default'` or `'no action'`, the `ForeignKeyAction` union — and `deferrable` — `'initially immediate'` or `'initially deferred'`, the `ConstraintDeferrability` union. An omitted option is the server's default.
- **`comment(text)`** — the column's comment.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts
import { citext, foreignId, idPrimaryKey, table, text, timestamps } from 'voltis/database';
import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable';

export const users = table('users', {
    id: idPrimaryKey(),
    email: citext().unique(),
    displayName: text().index().comment('Shown in the header'),
    teamId: foreignId(() => teams.id, { onDelete: 'set null' }).nullable(),
    ...timestamps(),
});
```

`foreignId()` is `bigint().asNumber().references(...)`, the key that matches an `idPrimaryKey()` — the key helpers are on [Generated and identity columns](./generated-and-identity-columns.md#the-key-and-timestamp-helpers).

**A foreign-key column has exactly its key's type.** Postgres accepts a narrower one without complaint: an `integer()` column referencing an `idPrimaryKey()` creates cleanly, because the two integer types compare with each other. Nothing fails until the key passes 2,147,483,647, and from then on every write of such an id into the narrower column is refused as out of range (SQLSTATE `22003`). `schema:validate` does not compare the two types, so match them in the declaration: `foreignId()` beside an `idPrimaryKey()`, `integer()` beside a `serial()` or `integer()` key, and the same pairing for each column of a composite key.

An encrypted column takes none of these: ciphertext is random per write, so a unique constraint over it constrains nothing, an index serves no lookup and a foreign key matches nothing. Each is refused at declaration in either chain order; `comment()` and `nullable()` stay allowed ([Encrypted columns](./encrypted-columns.md#what-is-refused-and-why)).

### A foreign key to the table's own key

A hierarchy keeps its parent in the same table: a category's parent category, a comment's parent comment, an employee's manager. The column references the table being declared, so its thunk carries a return type, `ReferencedColumn` from `voltis/database`:

```typescript
// modules/Catalogue/Infrastructure/Persistence/Schema/CategoriesTable.ts
import { foreignId, idPrimaryKey, table, text } from 'voltis/database';
import type { ReferencedColumn } from 'voltis/database';

export const categories = table('categories', {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => categories.id).nullable(),   // null for a top-level category
});
```

The thunk names `categories` while its columns are still being declared. Without the annotation the compiler infers the thunk's return type from its body, which needs the type of `categories`, which is still being computed, so the whole table collapses to `any` (TS7022). With the annotation, the body is checked once the table's type exists. A generation expression over the table's own columns needs `GeneratedExpression` for the same reason ([Generated and identity columns](./generated-and-identity-columns.md#generated-columns)).

---

## Table-level declarations

The settings object of `table()` takes a callback per kind of declaration, each handed the built table reference:

| Setting | The callback returns | Built with |
|---|---|---|
| `indexes` | `readonly IndexDefinition[]` | `index(...items)` over columns, expressions and ordered columns (`users.createdAt.desc()`), chained with `.unique()`, `.using(method)`, `.where(condition)`, `.include(...columns)` and `.name(name)` |
| `uniques` | `readonly UniqueConstraintDefinition[]` | `unique(...columns)`, chained with `.nullsNotDistinct()` and `.name(name)` |
| `checks` | `readonly CheckConstraintDefinition[]` | `check(name, condition)` — the name is always explicit, since a check has no column list to derive one from |
| `foreignKeys` | `readonly ForeignKeyDefinition[]` | `foreignKey(...columns).references(() => [target, ...], options?)`, chained with `.name(name)` — the composite form; a single-column key is `.references()` on the column |

`using()` takes an `IndexMethod`: `'btree'`, the default, or `'gin'`, `'gist'`, `'hash'` or `'brin'`. A column's own `oneOf()` remains the column-level check.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/MembershipsTable.ts
import { bigint, check, foreignId, foreignKey, idPrimaryKey, index, integer, table, text, timestamptz, unique } from 'voltis/database';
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

export const invitations = table('invitations', {
    id: idPrimaryKey(),
    userId: bigint().asNumber(),
    teamId: bigint().asNumber(),
}, {
    foreignKeys: (invitations) => [
        foreignKey(invitations.userId, invitations.teamId)
            .references(() => [memberships.userId, memberships.teamId], { onDelete: 'cascade' })
            .name('invitations_membership_fkey'),
    ],
});
```

A callback may only use the table's own columns: another table's column, or a column of an alias of the table, is refused at declaration. Each callback must return an array of the declarations its helper builds — a `foreignKey(...)` handed back without its `.references()` is refused by name. A composite foreign key references one table's key tuple: the target list names one column of that table per referencing column, in order.

---

## Names

Postgres's own convention, so a declared name and the name the server would have chosen agree:

| Declaration | Default name |
|---|---|
| The primary key | `<table>_pkey` |
| A unique constraint | `<table>_<columns>_key` — `users_team_id_email_key` |
| An index | `<table>_<labels>_idx` — a column's name, a function's name for a function expression, `expr` for anything else: `users_team_id_idx`, `users_lower_idx`, `users_expr_idx` |
| A foreign key | `<table>_<columns>_fkey` |

`.name(name)` replaces the default; `check()` always takes one. A name over Postgres's 63-byte identifier limit — measured in UTF-8 bytes — is refused rather than truncated, since the server would shorten it silently and two long names could collapse onto one prefix. Two declarations on one table resolving to one name are refused as well, which is what happens when a column's own `unique()` meets a table-level `unique()` over the same column: keep one, or name one.

---

## What is checked, and where

The declaration checks — ownership, the callback shapes, the 63-byte limit, the encrypted refusals, empty lists and expressions in plain-column positions — throw `SchemaDefinitionError` at module load and are listed with their messages under [Declaring tables — declaration checks](./schema.md#declaration-checks). Whether a foreign key's target is a scanned table's primary key or unique constraint is a question across declarations, answered by `schema:validate` ([Schema files and validation](./schema-files-and-validation.md)).

A vector index is not yet declarable — `using()` has no `hnsw` or `ivfflat` — see [Column types — still not declarable](./columns.md#still-not-declarable).

---

## Related

- [Declaring tables](./schema.md) — `table()`, its settings, primary keys, and keeping the database in step with the declaration.
- [Column types](./columns.md) — the column builders and the shared modifiers the column-level facts sit beside.
- [Generated and identity columns](./generated-and-identity-columns.md) — `identity()`, `generatedAs()`, and the key and timestamp helpers used above.
- [Schema files and validation](./schema-files-and-validation.md) — where declarations live, `create:table`, and what `schema:validate` checks across them.
- [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why) — why an encrypted column takes no constraint or index.
- [Upserts and merge](./upserts-and-merge.md) — `onConflict(...columns)` targets a unique constraint or index by its columns, `onConflictOnConstraint(name)` by its name.
