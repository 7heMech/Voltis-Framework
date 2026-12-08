# Schema

A **table declaration** is the typed source of truth that queries and repositories stand on. `table()` turns a plain object of column builders into a table reference: one typed column per property, the keys, constraints and indexes the table carries, and the row shapes every read and write is typed against. Everything the framework knows about your tables comes from these declarations.

A declaration is checked when its file is imported, so a wrong one fails at module load, never at the first query, and `schema:validate` checks the declarations against each other. Nothing is checked against the database, and no DDL is emitted for it: a declaration describes a table that must already exist, and keeping the two in step is yours until [migrations](#coming-later) arrive.

---

## The shape of a declaration

- **A declaration is an immutable value.** Every modifier returns a new declaration and leaves its receiver as it was, so one column or enum declaration is safe to share between tables.
- **A wrong declaration is refused at import.** The declaration checks run inside `table()`, the column builders and the constraint helpers, and throw `SchemaDefinitionError` naming the problem.
- **Rows carry property names.** You write `createdAt`; the builder resolves it to the column `created_at` once, at declaration, and the column name appears only in the emitted SQL.
- **Facts are recorded; the database applies them.** A default, a key, a constraint, an index, a comment, an identity or a generation expression is recorded on the declaration; the database carries the real thing, and must match it. The framework reads what it records — the ORM's relations follow the foreign keys, a commit orders its writes by them, and duplicate translations and upserts match by the unique keys — and fills a defaulted column in the app only where it writes the value itself: the times a table's `timestamps` option names, and the UUIDv7 a table repository's `make()` gives a defaulted one-column `uuid` key ([Column types — shared modifiers](./columns.md#shared-modifiers)).
- **Table options opt a table into behaviour.** The `softDeletes`, `timestamps` and `versionColumn` options, given in `table()`'s third argument, are declared once and honoured by the query builder and the ORM: the soft-delete filter on reads, the creation and update times stamped on writes, and the version UPDATEs move — [Declaring tables — declaring a table](./declaring-tables.md#declaring-a-table) has each option's exact reach.
- **Checks across declarations are a command.** Whether a foreign key's target is another table's key, or one table is declared twice, is a question no single `table()` call can answer — `schema:validate` answers it.
- **One `<Name>Table.ts` per table.** Declarations live in a module's `Infrastructure/Persistence/Schema/` directory, one file per table, each exporting a camelCase reference named after its table.
- **Keys are 64-bit by default.** `idPrimaryKey()` is a new table's key, and `foreignId()` is the column that references one.

---

## Where declarations live

`modules/<Module>/Infrastructure/Persistence/Schema/` holds the tables a module owns, and `shared/Infrastructure/Persistence/Schema/` holds the tables no single module owns. `bun voltis create:table` writes there and `bun voltis schema:validate` scans there. A `table()` declared anywhere else is legal and fully typed, but invisible to the scan — [Schema files](./schema-files.md) has the rules.

---

## A quick tour

Scaffold a table:

```bash
bun voltis create:table teams -m Accounts
```

The generator writes the file and prints what to do next:

```
Table created: modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable.ts

Next steps:

  Declare the table's columns in the generated file
  Import it where it is queried: import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable'
  Check the declarations together: bun voltis schema:validate
```

Declare the columns — here the two tables most examples in this section and the query builder's use:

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

Check them together:

```bash
bun voltis schema:validate
```

```
Schema valid: 2 table(s), 1 enum type(s) across 2 file(s) (Accounts).
```

Then query them, typed from the declarations:

```typescript
// Illustrative — assumes the users and teams tables above
import { db } from 'voltis/database';

const members = await db().from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .select(users.email, teams.name.as('team'))
    .where(users.plan.eq('pro'))
    .get();
// → readonly { email: string; team: string }[]
```

---

## How declarations fit the framework

- **The query builder** types every query from the declarations: each column carries the operators of its family, and each row arrives in the declared shape. See [Query builder](../query-builder/index.md).
- **Repositories** read and write a table's rows through the ORM. A concrete repository extends one of the app's two shared bases in `shared/Infrastructure/Persistence/`, each over the framework's own from `voltis/database`, and names the declaration it persists in its `table` field. A `TableRepository` hands back the table's rows as tracked objects in the declared shape, and an `AggregateRepository` maps each row to a domain aggregate root and back, through `toDomain()` and `toRow()`; `bun voltis create:repository` scaffolds either, with `--aggregate` for the second. Both tiers, the unit of work they commit through, and relations and owned parts are taught in the [ORM](../orm/index.md) section.

  ```typescript
  // Illustrative — assumes a User aggregate root with a reconstitute() factory, and the tables above
  import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
  import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
  import type { InferInsert, InferRow } from 'voltis/database';

  // A team is read and written as its row.
  export class TeamRepository extends TableRepository<typeof teams>
  {
      protected readonly table = teams;
  }

  // A user is read as a User, and written back as its row.
  export class UserRepository extends AggregateRepository<typeof users, User>
  {
      protected readonly table = users;

      protected toDomain(row: InferRow<typeof users>): User
      {
          return User.reconstitute(row.id, row.email, row.plan);
      }

      protected toRow(user: User): InferInsert<typeof users>
      {
          // … the root's fields, back under the row's property names
      }
  }
  ```

- **The domain model** is not the row. Entities and value objects under `Domain/` are the model, and a row is never a hand-written class — see [The domain model — the domain model, rows and tables](../../core-concepts/domain-model.md#the-domain-model-rows-and-tables).
- **Errors.** A declaration refusal is `SchemaDefinitionError`, a member of the `DatabaseError` family ([Errors](../errors.md#schemadefinitionerror)). `schema:validate` reports its findings on the terminal and exits `1`; it never throws into your app.

---

## Requirements and what it is not

- **PostgreSQL 18 or later** — the floor the Database module boots against ([Monitoring — the boot health check](../monitoring.md#the-boot-health-check)).
- **The declaration is trusted, never verified.** Nothing compares it with the database's catalogue — a wrong declaration surfaces as a server error, a failed decode, or not at all. [Declaring tables — the database must match the declaration](./declaring-tables.md#the-database-must-match-the-declaration) is the checklist.
- **Extensions must exist.** `vector(n)` needs pgvector and `citext()` needs `citext` installed in the database; nothing emits `create extension`.
- **It is not a migration tool yet.** No DDL is emitted and no catalogue is read; migrations are coming, built on these declarations ([Coming later](#coming-later)).
- **`schema:validate` runs from source.** It is a development and CI command; a production bundle carries no schema files to scan ([Validating schemas](./validating-schemas.md)).

---

## Coming later

**Migrations are coming.** A later release will render DDL from the declarations and add migrations that apply it, so keeping the database in step is no longer a job done by hand. The plan is for the declarations to be the source of truth: you describe what the tables should look like, Voltis works out what has to change, and it writes that change as a migration file for you to review before it runs. Until then, create and change your tables with the basic migrations the MVP ships, plain SQL files `db:migrate` runs ([Migrations](../migrations.md)), and [Declaring tables — the database must match the declaration](./declaring-tables.md#the-database-must-match-the-declaration) is the checklist.

Also under consideration for the schema — ideas, not commitments:

- **Checking the live database** — compare the declarations with the database, and report a missing table or a column that differs from its declaration.
- **Inspecting the schema** — console commands that list the declared tables and show one in full, and the same view of the live database.
- **A sharper `schema:validate`** — checking a foreign key's column types and column count against its target, and accepting a plain unique index as one.
- **A runtime schema registry** — every declared table known to the application at boot, so code can look a table up without importing its file.
- **Vector indexes** — pgvector's `hnsw` and `ivfflat` methods on `index()`, with their operator classes.
- **More column types** — ranges, `inet`, `interval`, `char(n)` and a first-class `money` column, each with its own query-builder operators.

---

## Further reading

The example app's `DatabaseDemo` module (`apps/example-app/modules/DatabaseDemo/`) declares its tables with factories — `declareDemoTeams()` and `declareDemoUsers()` under `Infrastructure/Persistence/Schema/` — so the routes and the `db:query-demo` command each run over their own physical copy. Each declaration sits beside the bootstrap DDL it stands for, and `demoUsers.teamId` is a real foreign key to the teams table. Its tier-1 repository, `DemoUserRepository`, extends the shared `TableRepository<typeof demoUsers>` with a `belongsTo()` relation to the teams table. The Calendar module's `CalendarEventRepository` is a tier-2 one: it extends the shared `AggregateRepository<typeof calendarEvents, CalendarEvent>`, mapping each row of its `calendar_events` table to a `CalendarEvent` and back.

---

## Documentation

**Declaring**

- [Declaring tables](./declaring-tables.md) — `table()` and its options, keeping the database in step, column naming, the `$` metadata and the table's type marks, the three row shapes, aliases, typed values lists and every declaration check.
- [Column types](./columns.md) — every column helper by family with its cell type, the shared modifiers, arrays, the numeric decodes, text and collations, enums, temporal kinds and the timestamp helpers, JSON, vectors and full-text.
- [Keys and relations](./keys-and-relations.md) — primary keys and why keys are 64-bit, the key helpers, foreign keys with their actions and deferrability, composite and self-referencing keys, what a foreign key may reference, and the relations that follow foreign keys.
- [Constraints and indexes](./constraints-and-indexes.md) — `unique()`, `index()` and `comment()` on a column, the table-level `index()`, `unique()` and `check()` declarations, how they are named, and the unique keys the ORM reads.
- [Generated and identity columns](./generated-and-identity-columns.md) — `identity()` and `generatedAs()`, and what a write may not set.

**Files and checks**

- [Schema files](./schema-files.md) — the schema directories, imports across modules, declarations outside them, bootless declaration files, and `create:table`.
- [Validating schemas](./validating-schemas.md) — `schema:validate`: running it, what it scans and registers, bootless imports, every finding with its message, and what it does not check.
