# Keys and relations

A declaration records the **primary key** and the **foreign keys** — the facts every keyset walk and every reference stands on, and the ones the [ORM](../orm/index.md) works by: a repository finds, tracks and writes rows by their primary key, and its relations follow the foreign keys. Neither is emitted as DDL: both are checked at declaration ([Declaring tables — declaration checks](./declaring-tables.md#declaration-checks)), `schema:validate` resolves each foreign key's target against the other declarations ([Validating schemas](./validating-schemas.md)), and nothing compares key types or checks the database.

---

## Primary keys

Declare the key either on one column or through the `primaryKey` option — never both:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { foreignId, idPrimaryKey, table, text } from 'voltis/database';

// One column. idPrimaryKey() is the default key: a 64-bit identity the
// database generates. On any column, .primaryKey() records the key and
// sets it not-null, whatever came before it in the chain; a .nullable()
// after it is refused at declaration, because a primary key is never null.
export const notes = table('notes', {
    id: idPrimaryKey(),
    body: text(),
});

// A composite key, in the order given. The option is typed to the
// declared property names, so an unknown name is a type error first.
export const teamRoles = table('team_roles', {
    userId: foreignId(() => users.id),
    teamId: foreignId(() => teams.id),
    role: text(),
}, { primaryKey: ['userId', 'teamId'] });
```

Several columns flagged `.primaryKey()` also form a composite key, in declaration order. A table declaring neither form has an empty `$primaryKey` — the builder never guesses one. The query builder reads such a table as it reads any other, but the ORM finds, tracks and writes rows by their key, so a repository over it is refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) the first time it reads, stages or writes, before any SQL, and a relation to it the first time a read, a load or a filter asks for the relation. The repository's `make()` reads no key, so it is not refused; staging the row it builds is.

Refused at declaration: the key declared both ways, `primaryKey: []`, an entry of the `primaryKey` option that is not a declared column, and a column named twice — messages under [Declaring tables — checks inside `table()`](./declaring-tables.md#checks-inside-table).

### Keys are 64-bit by default

`idPrimaryKey()` is the key for a new table, and it is what [`create:table`](./schema-files.md#createtable) scaffolds: a `bigint` identity the database generates, read back as a `number`. `uuidPrimaryKey()` is the other key helper — a `uuid` the database fills with `uuidv7()` when an insert omits it, scaffolded by `create:table --uuid`, and referenced by a `uuid()` column. A table repository's `make()` fills it in the app instead when the values leave it out, with a UUIDv7 of its own, so a new row has its key before it is committed ([Table repositories](../orm/table-repositories.md)). A column that holds another table's key has that key's type, so it is `foreignId(() => teams.id)` beside an `idPrimaryKey()` — see [A foreign key has its key's type](#a-foreign-key-has-its-keys-type).

`serial()` and `integer()` are 32-bit and stop at 2,147,483,647: declare them only to match an existing table that is already keyed that way.

### Keyset walks need a key

The key matters beyond identity: every keyset walk is keyed by it. `chunk()` needs a declared table with a primary key as the query's first source, and `paginate()` appends the primary key to your ordering as the tie-breaker that makes every row unique — a table without one must be ordered explicitly before it can be paged. See [Chunking](../query-builder/chunking.md#what-every-keyset-walk-requires) and [Pagination](../query-builder/pagination.md#ordering-into-a-keyset).

---

## The key helpers

The helpers wrap the conventional key declarations. Each hands back a fresh declaration per call, with an optional column name as its last argument:

| Helper | Declares | Cell | In an insert |
|---|---|---|---|
| `idPrimaryKey(columnName?)` | `bigint().asNumber().identity().primaryKey()` | `number` | no key — the database generates it |
| `uuidPrimaryKey(columnName?)` | `uuid().default(uuidv7()).primaryKey()` | `string` | optional — `uuidv7()` fills it when omitted, or a table repository's `make()` does in the app |
| `foreignId(() => other.id, columnName?)` or `foreignId(() => other.id, options, columnName?)` | `bigint().asNumber().references(target, options)` | `number` | required — chain `.nullable()` for an optional relation |

`foreignId()` is the column that matches an `idPrimaryKey()`. Its second argument is either the column name or the [reference options](#actions-and-deferrability), with the column name after them:

```typescript
// modules/Projects/Infrastructure/Persistence/Schema/ProjectsTable.ts
import { foreignId, idPrimaryKey, table, text } from 'voltis/database';
import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const projects = table('projects', {
    id: idPrimaryKey(),
    name: text(),
    teamId: foreignId(() => teams.id, { onDelete: 'cascade' }),
    ownerId: foreignId(() => users.id, 'owner_user_id'),
    reviewerId: foreignId(() => users.id, { onDelete: 'set null' }, 'reviewer_user_id').nullable(),
});
```

---

## Foreign keys

`references(() => other.column, options?)` records a single-column foreign key on any column, and `foreignId()` is its 64-bit shorthand. The constraint is named `<table>_<column>_fkey`, from the bare table name and the SQL column name — `projects_team_id_fkey` above. The target is a thunk, stored uncalled, so two tables that reference each other declare cleanly in either order.

No constraint is emitted from the reference and nothing is enforced on its account — the database carries the real constraint — and the query builder infers no JOIN from it. The ORM does read it:

- **Relations** find the columns they match rows by from the declared foreign keys ([Relations over foreign keys](#relations-over-foreign-keys), below).
- **A commit orders its writes** by the foreign keys among the tables it writes: a referenced table's INSERTs before those of the tables that reference it, and DELETEs the other way round. A key declared `deferrable: 'initially deferred'` is checked at COMMIT, so it orders nothing ([The unit of work](../orm/unit-of-work.md)).
- **An owned part's `via` column** must be NOT NULL and carry a one-column foreign key to its owner's key, not declared initially deferred, since that key is what orders the part's writes after its owner's ([Aggregate repositories](../orm/aggregate-repositories.md)).

An encrypted column carries no reference: ciphertext is random per write, so a foreign key over it matches nothing, and it is refused at declaration in either chain order ([Encrypted columns](../query-builder/encrypted-columns.md#what-is-refused-and-why)).

### Actions and deferrability

The options are a `ReferenceOptions`, exported as a type: `onDelete` and `onUpdate` take a `ForeignKeyAction`, and `deferrable` takes a `ConstraintDeferrability`. Both are exported from `voltis/database` as constants beside their literals:

| Option | Literal | Constant |
|---|---|---|
| `onDelete`, `onUpdate` | `'cascade'` | `ForeignKeyAction.Cascade` |
| | `'restrict'` | `ForeignKeyAction.Restrict` |
| | `'set null'` | `ForeignKeyAction.SetNull` |
| | `'set default'` | `ForeignKeyAction.SetDefault` |
| | `'no action'` | `ForeignKeyAction.NoAction` |
| `deferrable` | `'initially immediate'` | `ConstraintDeferrability.InitiallyImmediate` |
| | `'initially deferred'` | `ConstraintDeferrability.InitiallyDeferred` |

```typescript
// Illustrative — assumes the users table from Declaring tables
import { ConstraintDeferrability, foreignId, ForeignKeyAction } from 'voltis/database';

foreignId(() => users.id, { onDelete: ForeignKeyAction.Cascade, deferrable: ConstraintDeferrability.InitiallyDeferred });
```

An omitted `onDelete` or `onUpdate` is the server's default, `NO ACTION`, and is recorded as omitted, so it stays distinguishable from an explicit `'no action'`; an omitted `deferrable` is not deferrable. A value outside the vocabulary is refused at declaration — the match is exact, so `'CASCADE'` is refused too:

```
Invalid schema definition: references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received 'bogus'
```

```
Invalid schema definition: references() takes deferrable of 'initially immediate' or 'initially deferred' — received 'later'
```

### A foreign key has its key's type

**A foreign-key column has exactly its key's type.** Postgres accepts a narrower one without complaint: an `integer()` column referencing an `idPrimaryKey()` creates cleanly, because the two integer types compare with each other. Nothing fails until the key passes 2,147,483,647, and from then on every write of such an id into the narrower column is refused as out of range (SQLSTATE `22003`). `schema:validate` does not compare the two types, so match them in the declaration: `foreignId()` beside an `idPrimaryKey()`, a `uuid()` beside a `uuidPrimaryKey()`, `integer()` beside a `serial()` or `integer()` key, and the same pairing for each column of a composite key.

```typescript
// Illustrative — a uuid key, and the column that references it
import { table, text, uuid, uuidPrimaryKey } from 'voltis/database';

export const tenants = table('tenants', {
    id: uuidPrimaryKey(),
    name: text(),
});

export const sites = table('sites', {
    id: uuidPrimaryKey(),
    tenantId: uuid().references(() => tenants.id),
    host: text().unique(),
});
```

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

## Composite foreign keys

A foreign key over several columns is a table-level declaration, in the `foreignKeys` callback: `foreignKey(...columns).references(() => [...targets], options?)`, chained with `.name(name)`. It references one table's key tuple — the target list names one column of that table per referencing column, in order:

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/InvitationsTable.ts
import { bigint, foreignKey, idPrimaryKey, table } from 'voltis/database';
import { memberships } from '@modules/Accounts/Infrastructure/Persistence/Schema/MembershipsTable';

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

`memberships`' primary key is `['userId', 'teamId']` ([Constraints and indexes](./constraints-and-indexes.md#table-level-declarations) declares the table), so the target is a whole key. The referencing columns are plain `bigint().asNumber()` — a `foreignId()` would record a single-column reference of its own — and the callback follows the rules every table-level declaration does: a function, returning an array of `foreignKey(...).references(...)` declarations over the table's own plain columns, each listed once. Without `.name()`, the constraint is named `<table>_<columns>_fkey`.

### A composite key to the table's own key

A composite self-reference names the table's own `const` in its thunk, annotated `readonly ReferencedColumn[]` for the same reason as [the single-column form](#a-foreign-key-to-the-tables-own-key):

```typescript
// modules/Files/Infrastructure/Persistence/Schema/TreeNodesTable.ts
import { bigint, foreignKey, table } from 'voltis/database';
import type { ReferencedColumn } from 'voltis/database';

export const treeNodes = table('tree_nodes', {
    treeId: bigint().asNumber(),
    nodeId: bigint().asNumber(),
    parentTreeId: bigint().asNumber().nullable(),
    parentNodeId: bigint().asNumber().nullable(),
}, {
    primaryKey: ['treeId', 'nodeId'],
    foreignKeys: (nodes) => [
        foreignKey(nodes.parentTreeId, nodes.parentNodeId)
            .references((): readonly ReferencedColumn[] => [treeNodes.treeId, treeNodes.nodeId]),
    ],
});
```

Name the `const`, not the callback's parameter. The parameter is a reference `table()` builds for its callbacks, not the one it returns, so `schema:validate` can match its columns only by the table's name, while the `const`'s columns resolve by identity ([What a foreign key may reference](#what-a-foreign-key-may-reference)).

---

## What a foreign key may reference

A foreign key references a **whole primary key** or a **whole `unique()` constraint** of its target table — a column's own `.unique()` or a table-level `unique(...)` — in any column order. `schema:validate` checks this across the declarations, and reports anything else as `reference-not-key`:

- **Every column of the key, and no other.** A subset or a superset of a composite key is not a key.
- **A unique index does not count.** `schema:validate` accepts a primary key or a unique constraint only, so an `index(...).unique()` target is reported as `reference-not-key` — even though Postgres itself accepts a plain unique index there. Declare the target with `unique()`.
- **Identity first, then the name.** A target column is matched to its table by the column object itself: the reference a scanned file exports, an exported `alias()` of it, or the table's own `const` in a self-reference. When no scanned declaration owns the object — a table declared inline or left unexported, an unexported `alias()`, a callback parameter — the target is matched by the name its columns qualify by instead: the table's name, or the alias's name for an alias, which usually matches no scanned table. Exactly one scanned table may carry it.

[Validating schemas — foreign-key findings](./validating-schemas.md#foreign-key-findings) lists what each failure reports.

### What is not checked

- **Column types across the key.** Nothing compares a foreign-key column's type with its target's — [a foreign key has its key's type](#a-foreign-key-has-its-keys-type) is yours to keep.
- **The number of columns.** Nothing compares the referencing columns with the targets: one column referencing a two-column key, or a target list naming one column twice, declares and validates without a finding. Match them by hand.
- **The database.** Nothing checks that the constraint, or the key it references, exists.

---

## Relations over foreign keys

A table repository declares its relations in a `relations` field, and each relation finds the columns it matches rows by from the foreign keys declared here — no join condition is written by hand. The Blog module's `PostRepository`, over a `posts` table whose `authorId` is a `foreignId(() => users.id)`:

```typescript
// Illustrative — the relations field of PostRepository, from Table repositories
public readonly relations = relations(posts, {
    author: belongsTo(users, posts.authorId),
    comments: hasMany(comments, {
        author: belongsTo(users, comments.authorId),
    }),
    tags: belongsToMany(tags, postTags),
});
```

The object after `comments` declares the related table's own relations, loaded through this one ([Relations — nested relations](../orm/relations.md#nested-relations)).

How each kind finds its key:

- **`belongsTo(target, via)`** follows the foreign key on `via`, a column of the owner's table, to the related table.
- **`hasOne(target)` and `hasMany(target)`** follow the related table's one foreign key to the owner. When it has several, name the one to follow after the table, `hasMany(comments, comments.postId)`, with any nested relations after it.
- **`belongsToMany(target, pivot)`** follows the pivot's foreign keys: exactly one to the owner and one to the related table. A pivot joining a table to itself is refused: such a relation is *Not yet implemented*.
- **Only one-column foreign keys are followed.** A [composite foreign key](#composite-foreign-keys) is still recorded and still orders a commit's writes, but no relation follows it.
- **The related table needs a primary key**, since the rows a relation loads are tracked by their key.

A relation the declarations cannot support — no foreign key to follow, several with none named, one over several columns — is refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror), naming the relation and the fix, the first time a read, a load or a filter asks for it. A relation loads with one batched query per relation per level, two for a `belongsToMany()` (its pivot, then the rows it links), and none where no row, owner or pivot, holds a key to match; never a JOIN or a query per row.

**Retired rows.** When the related table has the [`softDeletes` option](./declaring-tables.md#declaring-a-table), every kind of relation leaves its retired rows out, in loads and filters alike, unless the handle asks for them with `withTrashed()`. A `belongsTo()` whose key holds a retired row loads `null`, which is why a `belongsTo()` to such a table is typed `| null`; a pivot's retired rows link nothing.

**Rows the key points at.** A `belongsTo()` whose key points at no row at all — not even a retired one — is refused with [`RelationIntegrityError`](../errors.md#relationintegrityerror) unless the relation is narrowed. The key is read as the load reads it: off the rows the load starts from — a read's own rows, or those handed to `load()` — as they hold it, an unsaved edit included, and off every related row the load reads, those a nested relation starts from included, as the database stores it. Since nothing on the framework's side enforces a reference, the database's own constraint is what keeps a dangling key from being stored; an unsaved edit to a starting row's key that names no row is refused the same way, and its fix is the edit.

Loading, narrowing, named loads, filters and what each load costs are on [Relations](../orm/relations.md).

---

## Related

- [Declaring tables](./declaring-tables.md) — `table()` and its `primaryKey` option, and the declaration checks for keys.
- [Column types](./columns.md) — `bigint()`, `uuid()` and the shared modifiers, `references()` among them.
- [Constraints and indexes](./constraints-and-indexes.md) — unique constraints, which a foreign key may target, and the table-level callbacks `foreignKeys` belongs to.
- [Validating schemas](./validating-schemas.md) — how `schema:validate` resolves each foreign key's target, and every finding it reports.
- [Generated and identity columns](./generated-and-identity-columns.md) — `identity()`, the identity behind `idPrimaryKey()`.
- [Chunking — what every keyset walk requires](../query-builder/chunking.md#what-every-keyset-walk-requires) — why a walk needs the primary key.
- [Pagination — ordering into a keyset](../query-builder/pagination.md#ordering-into-a-keyset) — the primary key as the tie-breaker every page is ordered by.
- [Relations](../orm/relations.md) — declaring and loading the relations that follow these foreign keys, with narrowing, named loads and filters.
- [Table repositories](../orm/table-repositories.md) — the finders that take a table's primary key, and `make()`'s key for a new row.
