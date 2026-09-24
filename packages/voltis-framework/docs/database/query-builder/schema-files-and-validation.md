# Schema files and validation

Tables are declared in one place by convention: `modules/<Module>/Infrastructure/Persistence/Schema/`, or `shared/Infrastructure/Persistence/Schema/` for a table no single module owns — one `<Name>Table.ts` per table, exporting the declaration as a camelCase reference named after the table (`UsersTable.ts` exports `users`). That directory is where `create:table` writes and what `schema:validate` scans. A `table()` declared anywhere else is legal and fully typed, and invisible to the scan — keep it for ad hoc use.

Nothing binds a declaration to the application at boot. A declaration is imported by the code that queries it, like any other module.

---

## `create:table`

```bash
bun voltis create:table users -m Accounts
bun voltis create:table CalendarEvents -m Calendar
bun voltis create:table audit --shared --uuid
```

The generator writes `<Name>Table.ts` under the module's schema directory — the shared one with `--shared` — exporting the declaration over the snake-cased table name: `CalendarEvents` and `calendar-events` both declare `'calendar_events'` and export `calendarEvents`. The file carries an `idPrimaryKey()` and the `timestamps()` pair, with the columns left as a TODO; `--uuid` swaps in `uuidPrimaryKey()`. An existing file is never overwritten without `--force`, and a name that would export a reserved word, or one of the identifiers the file imports, is refused — pick another name.

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts — as generated
import { idPrimaryKey, table, timestamps } from 'voltis/database';

/**
 * The users table as the query builder types it — a
 * declaration, not a migration: table() emits no DDL, so the database
 * must be kept in step with what is declared here.
 */
export const users = table('users', {
    id: idPrimaryKey(),
    // TODO: declare the table's columns.
    ...timestamps(),
});
```

It is one of the [`create:*` commands](../../console/generators.md), and like the others it runs without booting the app.

---

## `schema:validate`

```bash
bun voltis schema:validate
bun voltis schema:validate -v
```

The command imports every file under the two schema roots and checks the declarations **against each other** — what no single `table()` call can check about itself:

| Finding | Meaning |
|---|---|
| `duplicate-table` | One table identity (`schema.name`, or the bare name) is declared in two places. One module owns a table; the others import its declaration. |
| `reference-target-unknown` | A foreign key's target is not a table any scanned file exports — a table declared inline, outside the schema directories, is invisible to the scan. |
| `reference-target-ambiguous` | Several scanned tables carry the target's name and none of them owns the referenced column object — import the target's declaration and reference its column. |
| `reference-column-unknown` | The target table declares no such column. |
| `reference-not-key` | The target columns are neither the table's whole primary key nor one of its whole unique constraints. |
| `reference-unresolvable` | The `references()` thunk threw, or returned something that is not a column. |
| `enum-conflict` | One enum type name is declared with two different value lists — declare the type once and import it. |
| `import-failed` | Importing the file threw: a declaration-time refusal such as a `SchemaDefinitionError`, reported with its message. |
| `import-needs-application` | The file, or something it imports, read `config()`, `env()` or a facade at module scope. The command runs without a booted application, so keep declarations free of those calls. |

Rarer findings guard the scan itself: `outside-root`, a file whose real path escapes the app root and is therefore not imported, and `foreign-copy`, a table reference built by a second installed copy of the framework, which cannot be validated.

Every finding names the owning module, the file and, when there is one, the table. The command exits `1` on any finding and `0` otherwise, and `-v` lists the files it scanned:

```
[Accounts] modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts — users
  the foreign key 'users_team_id_fkey' of 'users' references 'teams' columns (legacyId), which are neither its primary key nor one of its unique constraints — a foreign key references a whole primary key or a whole unique constraint
Schema validation failed: 1 problem(s) in 1 file(s).
```

It runs in development against the app root: a production bundle has no source tree to scan, and the command says so.

**What it does not check.** Nothing compares a declaration with the database. Whether the tables exist with these columns, types, keys and indexes is yours to keep — [Declaring tables — the database must match the declaration](./schema.md#the-database-must-match-the-declaration) lists what to verify. Live checks against the catalogue are planned for a later release.

---

## Related

- [Declaring tables](./schema.md) — `table()` and everything a declaration records, and the manual checklist for keeping the database in step.
- [Constraints and indexes](./constraints-and-indexes.md) — the foreign keys, unique constraints and indexes the validator reasons about.
- [Generated and identity columns](./generated-and-identity-columns.md) — `idPrimaryKey()`, `uuidPrimaryKey()` and `timestamps()`, which the generated file uses.
- [Generators](../../console/generators.md) — the `create:*` family and how to write your own.
- [Serve and production](../../console/serve-and-production.md#the-two-dispatch-tiers) — the bootless tier both commands run on.
