# Schema files

Tables are declared in one place by convention: a module's `Infrastructure/Persistence/Schema/` directory, one **`<Name>Table.ts`** per table, exporting the declaration as a camelCase reference named after the table (`UsersTable.ts` exports `users`). That directory is where `create:table` writes and what `schema:validate` scans.

Nothing binds a declaration to the application at boot. A declaration is imported by the code that uses it, like any other module: a query, or a repository, which names its table in its `table` field ([Table repositories](../orm/table-repositories.md)).

---

## The schema directories

- **`modules/<Module>/Infrastructure/Persistence/Schema/`** holds the tables a module owns, and **`shared/Infrastructure/Persistence/Schema/`** the tables no single module owns. The directory is the owner: `schema:validate` labels a finding with the module it sits under, or `shared`.
- **Nested directories are part of it.** `Schema/Archive/LedgerEntriesTable.ts` is as much a schema file as `Schema/UsersTable.ts`.
- **One table per file, named after it.** `UsersTable.ts` exports `users`, a `const` named after the table. An enum type is exported from the file of the table that owns it, as `planType` sits beside `users`.
- **A barrel adds an export site, not a table.** An `index.ts` that re-exports the directory's declarations is scanned like any other file; a re-exported table is the same declaration, so it counts once.
- **The directory holds declarations.** `schema:validate` imports every file in it, so anything that does work at module scope — a query, a config read, a fixture that writes — runs during the scan; keep that elsewhere. A pure export, such as a function that builds DDL text, is imported and skipped.

---

## Imports across modules

A table has one owner. Another module that queries it, or references it from a foreign key, imports the owner's declaration through the path alias — `@modules/…` for a module's table, `@shared/…` for a shared one:

```typescript
// modules/Billing/Infrastructure/Persistence/Schema/SubscriptionsTable.ts
import { foreignId, idPrimaryKey, table, timestamps } from 'voltis/database';
import { planType, users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const subscriptions = table('subscriptions', {
    id: idPrimaryKey(),
    userId: foreignId(() => users.id),
    plan: planType,
    ...timestamps(),
}, { timestamps: true });
```

The enum travels the same way: `plan: planType` reuses the owner's enum declaration. Declaring the table again in the second module — a second `table('users', …)` — is not a view onto the first but a second declaration of one table, and `schema:validate` reports it as a `duplicate-table` ([Validating schemas — findings](./validating-schemas.md#findings)); an enum declared again with other values is an `enum-conflict`.

---

## Declarations outside the directories

A `table()` declared anywhere else — inline in a service, a console command or a test — is legal and fully typed, and the query builder takes it like any other. `schema:validate` never sees it: nothing checks it against the other declarations, and a scanned table whose foreign key points at it is reported as `reference-target-unknown`. Keep inline declarations for ad hoc use, such as a one-off script or a test's own table.

---

## Declaration files are bootless

`schema:validate` imports every schema file with no booted application: no config tree, no `.env`, no database connection and no bound facades. A declaration file must therefore not read any of them at module scope — no top-level `config()` or `env()` call, and no `db()` or facade call. The command reports such a file as needing a booted application rather than as a broken declaration, and none of its declarations are checked ([Validating schemas — bootless imports](./validating-schemas.md#bootless-imports)). Anything a declaration needs at run time belongs in the code that queries it.

---

## `create:table`

```bash
bun voltis create:table users -m Accounts
bun voltis create:table CalendarEvents -m Calendar
bun voltis create:table audit-log --shared --uuid
```

It is one of the [`create:*` commands](../../console/generators.md), and like the others it runs on the bootless tier, with no config, `.env` or boot.

### Names

The `name` argument is the table's name, in any casing:

- **The file** is `<Name>Table.ts`, with the suffix never doubled: `users` and `UsersTable` both write `UsersTable.ts`.
- **The table name** is the snake-cased name: `CalendarEvents` and `calendar-events` both declare `'calendar_events'`.
- **The `const`** is the camelCase name, with a leading acronym lowered as one word: `CalendarEvents` exports `calendarEvents`, and `HTTPLog` exports `httpLog` over `'http_log'`.

`create:repository` and `create:resource` take a `--table` option and derive the same file and `const` names from it, so the repository or resource they write imports the declaration `create:table` wrote ([Generators — the `--table` option](../../console/generators.md#the---table-option)).

A name is refused, with nothing written, when its `const` would be a reserved word — `class`, or `NULL`, which lowers to `null` — or one of the identifiers the generated file imports: `table`, `idPrimaryKey`, `uuidPrimaryKey` and `timestamps`:

```
Cannot derive a class name from 'class'. 'class' would export the declaration as 'class', which is a reserved word or one of the identifiers the generated file imports. Name the table itself (e.g. 'Classes' or 'ClassRooms').
```

The bare word `table` is refused before that, because it names only the kind of file, with the guidance every generator gives for that. Every name refusal is an `InvalidGeneratorNameError` — [Generators — a name that cannot become a class](../../console/generators.md#a-name-that-cannot-become-a-class).

### Options

| Option | Effect |
|---|---|
| `-m`, `--module` | The target module. Omitted, a single module is targeted automatically; with several, an interactive run asks and a non-interactive run is refused with `Cannot prompt for '--module' while running non-interactively. Provide the value explicitly, or remove --no-interaction / run in a TTY.` |
| `--shared` | Write to `shared/Infrastructure/Persistence/Schema/` instead of a module's directory. |
| `--uuid` | Declare `uuidPrimaryKey()` as the key instead of `idPrimaryKey()`. |
| `--force` | Overwrite an existing file. Without it, an existing file is refused and left untouched: `'<path>' already exists. Pass --force to overwrite it.` |

### The generated file

The file declares the key and the `timestamps()` pair, stamped through the table's `timestamps: true` option, with the columns left as a TODO:

```typescript
// modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable.ts — as generated
import { idPrimaryKey, table, timestamps } from 'voltis/database';

/**
 * The calendar_events table as the query builder types it — a
 * declaration, not a migration: table() emits no DDL, so the database
 * must be kept in step with what is declared here.
 */
export const calendarEvents = table('calendar_events', {
    id: idPrimaryKey(),
    // TODO: declare the table's columns.
    ...timestamps(),
}, { timestamps: true });
```

With `--uuid`, the key and its import change and nothing else does:

```typescript
// shared/Infrastructure/Persistence/Schema/AuditLogTable.ts — as generated
import { table, timestamps, uuidPrimaryKey } from 'voltis/database';

/**
 * The audit_log table as the query builder types it — a
 * declaration, not a migration: table() emits no DDL, so the database
 * must be kept in step with what is declared here.
 */
export const auditLog = table('audit_log', {
    id: uuidPrimaryKey(),
    // TODO: declare the table's columns.
    ...timestamps(),
}, { timestamps: true });
```

### What it prints

The path it wrote, then its next steps — instructions, not shell commands:

```
Table created: modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable.ts

Next steps:

  Declare the table's columns in the generated file
  Import it where it is queried: import { calendarEvents } from '@modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable'
  Check the declarations together: bun voltis schema:validate
```

With `--shared`, the import names `@shared/Infrastructure/Persistence/Schema/<Name>Table` instead.

---

## Related

- [Validating schemas](./validating-schemas.md) — what `schema:validate` checks across the files in these directories, and every finding it reports.
- [Declaring tables](./declaring-tables.md) — `table()` and everything a declaration records, and keeping the database in step with it.
- [Keys and relations](./keys-and-relations.md) — `idPrimaryKey()`, `uuidPrimaryKey()` and the foreign keys a scaffolded table grows.
- [Column types — the timestamp helpers](./columns.md#the-timestamp-helpers) — the `timestamps()` pair every generated file spreads.
- [Generators](../../console/generators.md) — the `create:*` family, its refusals, and writing your own.
- [Table repositories](../orm/table-repositories.md) — the repository a module writes over a table it declares here.
- [Serve and production — the two dispatch tiers](../../console/serve-and-production.md#the-two-dispatch-tiers) — the bootless tier both schema commands run on.
- [The domain model — rows and tables](../../core-concepts/domain-model.md#the-domain-model-rows-and-tables) — how the declared tables, their rows and the domain model relate.
