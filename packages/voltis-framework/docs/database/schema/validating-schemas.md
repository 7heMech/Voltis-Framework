# Validating schemas

**`schema:validate`** checks the app's `table()` declarations **against each other** — what no single `table()` call can check about itself: a table declared twice, a foreign key whose target is not another table's key, an enum type declared with two value lists, a schema file that fails to import. It runs bootless and from source, in development and CI, and touches no database.

Whether the declarations match the database is yours to keep until [migrations](./index.md#coming-later) arrive — [Declaring tables — the database must match the declaration](./declaring-tables.md#the-database-must-match-the-declaration) is the checklist.

---

## Running it

```bash
bun voltis schema:validate
bun voltis schema:validate -v
```

Run it from the app root. It takes no arguments or options of its own, only the global flags: `-v` lists every file it scans, `--quiet` silences the success line and the listing — the findings, the failure line and a refusal still print — and `--ansi` / `--no-ansi` force colour and the glyphs on or off.

A clean run prints one line on stdout and exits `0`:

```
Schema valid: 2 table(s), 1 enum type(s) across 2 file(s) (Accounts).
```

The counts are the declared tables, the distinct enum types — an enum and the copy a column's `.default()` makes of it count once — the files that imported, and the modules those files belong to. With `-v`, a `Scanning <file>` line for each file comes first, in scan order.

A run with findings prints each on stderr as two lines — where it is, then what is wrong — followed by a summary, and exits `1`:

```
[Accounts] modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts — users
  the foreign key 'users_team_id_fkey' of 'users' references 'teams' columns (legacyId), which are neither its primary key nor one of its unique constraints — a foreign key references a whole primary key or a whole unique constraint
Schema validation failed: 1 problem(s) in 1 file(s).
```

The first line is the module in brackets, the file, and — when the finding has one — the table; with colour on, it opens with a `✗`. The findings are sorted by module, file, table, kind and message, and the summary counts them and the files they are reported under.

The other outcomes:

- **No schema files.** An app root with a `modules/` or `shared/` directory but no schema files in them prints a comment and exits `0`: `No schema files found under modules/*/Infrastructure/Persistence/Schema/ or shared/Infrastructure/Persistence/Schema/ — nothing to validate.`
- **No scan roots.** An app root with neither a `modules/` nor a `shared/` directory — the root of a deployed bundle, typically, which carries no source — is refused, exit `1`: `No schema roots to scan under '<path>' — schema:validate reads modules/*/Infrastructure/Persistence/Schema/ and shared/Infrastructure/Persistence/Schema/ from source, so it runs in development against the app root, never against a production bundle.`

Every string it prints that came off disk or out of your code — paths, module and table names, messages — is sanitised: control characters are stripped, so a multi-line error message prints as one line.

---

## What it scans

- **The module and shared trees:** `modules/*/Infrastructure/Persistence/Schema/**/*.ts` and `shared/Infrastructure/Persistence/Schema/**/*.ts`, nested directories included. The directory names are matched exactly, case included, and only `.ts` files are read.
- **Skipped:** anything under a `node_modules/`, `tests/`, `dist/` or `build/` directory, and `*.test.ts`, `*.spec.ts` and `*.d.ts` files. Each rule matches whole path segments, case-sensitively, so `TestsTable.ts` and a `Distribution/` directory are scanned. Files and directories whose names start with a dot are skipped too.
- **One file at a time, in path order** across both trees — `modules/…` before `shared/…`, and a barrel `index.ts` before `UsersTable.ts`.
- **Symbolic links are followed** — a linked file, directory, module or tree — but a file's real path must stay inside the app root: one that resolves outside it is reported as `outside-root` and never imported. A dangling link is skipped.
- **The owning module** is the directory under `modules/`, or `shared` for the shared tree.

Importing a file runs it: its module scope, and everything it imports, executes. That is why nothing in the schema directories should do work at module scope ([Schema files — the schema directories](./schema-files.md#the-schema-directories)).

---

## What it registers

Every top-level export of an imported file — `default` included — is examined, and recognised by class:

- **A table reference** — anything `table()` or `alias()` returned — registers its table. Tables are keyed by the declaration, so a barrel re-export, a second export name or an exported `alias()` adds an export site to the same table; only a second `table()` call is a second table.
- **An `enumType()` declaration** registers its enum type. An enum is also reached through each enum column of a registered table, and the copies its modifiers make (`planType.default('free')`) register under the same type.
- **Anything else is skipped**, silently: functions, constants, column declarations that are not enums, and a reference nested inside an object.
- **A table reference built by a second installed copy of `voltis/database`** cannot be validated by this one. It is reported as `foreign-copy`.

---

## Bootless imports

The files are imported with no booted application: no config tree, no `.env`, no database and no bound facades. A file that reads one of those at module scope — `config()`, `env()`, `db()` or a facade — throws one of the errors those reads throw when nothing is booted: `ConfigNotBootstrappedError`, `EnvAccessError` or `GlobalServiceNotBoundError`. Those errors are recognised by class, subclasses included, never by message, and reported as `import-needs-application` with one fixed message:

```
[Accounts] modules/Accounts/Infrastructure/Persistence/Schema/ConfiguredTable.ts
  this file, or something it imports, needs a booted application — schema:validate runs bootless; keep declarations free of config(), db() and facade calls at module scope
```

Every other import failure is `import-failed`, naming what was thrown — its `name` and message for an error, the value itself otherwise. A declaration refusal is the usual case, and when its `SchemaDefinitionError` knows the table, the table is named in the header:

```
[Accounts] modules/Accounts/Infrastructure/Persistence/Schema/BrokenTable.ts — audits
  importing this file failed — SchemaDefinitionError: Invalid schema definition for table 'audits', column 'user_id': properties 'userId' and 'user_id' both map to the column 'user_id'
```

A file that fails to import registers nothing, so its tables take no part in the checks across declarations. A refused declaration fails every scanned file that imports it as well, and each reports the same `import-failed` message, naming the refused table in its header.

---

## Findings

A finding is reported under the module and file it concerns, and names its table when there is one. A table's findings go under the first file, in scan order, that exports it — a barrel `index.ts` only when it sorts first. The kind names in these tables label this page; the command prints only the message.

### Import findings

| Finding | Reported when | Message |
|---|---|---|
| `import-needs-application` | The file, or something it imports, read `config()`, `env()`, `db()` or a facade at module scope | `this file, or something it imports, needs a booted application — schema:validate runs bootless; keep declarations free of config(), db() and facade calls at module scope` |
| `import-failed` | Importing the file threw anything else | `importing this file failed — <name>: <message>` |
| `import-failed` | The file was removed while the scan ran | `this file could not be resolved on disk — <reason> — it was removed while the scan ran; it was not imported` |
| `outside-root` | The file's real path escapes the app root | `this file resolves to '<real path>', outside the application root — it was not imported` |
| `foreign-copy` | An export looks like a table reference but a second copy of the framework built it | `the export '<name>' looks like a table reference but was not built by this copy of the framework — a second copy of voltis/database is installed; declarations from it cannot be validated` |

### Table and enum findings

| Finding | Reported when | Message |
|---|---|---|
| `duplicate-table` | One table identity — `schema.name`, or the bare name — is declared by more than one `table()` call | `table '<table>' is declared <n> times — <file> (<export>), <file> (<export>); one module owns a table, and the others import its declaration` |
| `enum-conflict` | One enum type is declared with different value lists | `enum type '<type>' is declared with <n> different value lists — <sites> with ["free","pro"]; <sites> with ["free","pro","enterprise"]; declare the type once and import it` |

`duplicate-table` counts `table()` calls and lists every export site of each. A plain `users` and a `tenant.users` are different identities. An enum's value lists are compared in order; identical lists are no conflict, and neither is one type name in two schemas. Each enum site is an export (`planType`) or a table's column (`users.plan`):

```
[Accounts] modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts
  enum type 'plan' is declared with 2 different value lists — modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts (planType), modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts (users.plan) with ["free","pro"]; modules/Billing/Infrastructure/Persistence/Schema/SubscriptionsTable.ts (billingPlan), modules/Billing/Infrastructure/Persistence/Schema/SubscriptionsTable.ts (subscriptions.plan) with ["free","pro","enterprise"]; declare the type once and import it
```

### Foreign-key findings

Each foreign key's target is read by calling its `references()` thunk, and each target column is matched to a table:

1. **By identity** — the column object belongs to a registered table: its exported reference, an exported `alias()` of it, or the table's own `const` in a self-reference.
2. **By name**, only when no registered table owns the object — a table declared inline or left unexported, an unexported `alias()`, a `table()` callback's parameter. The target's table name — an alias's name, for an alias — is matched against the unqualified names of the registered tables, and exactly one must match.

The matched table's key is then checked ([Keys and relations — what a foreign key may reference](./keys-and-relations.md#what-a-foreign-key-may-reference)). A foreign key yields one finding at most — for a composite one, on its first failing target — and every message opens with the constraint it is about, `the foreign key '<name>' of '<table>'`:

| Finding | Reported when | Message |
|---|---|---|
| `reference-unresolvable` | The `references()` thunk threw | `<foreign key> could not resolve its target — the references() thunk threw: <name>: <message>` |
| `reference-unresolvable` | The thunk returned something that is not a column — `undefined`, a string, an empty list | `<foreign key> references something that is not a column — a references() thunk returns column references, such as () => teams.id` |
| `reference-unresolvable` | The target columns belong to several tables | `<foreign key> references columns of <n> different tables (<table>, <table>) — one foreign key references one table` |
| `reference-target-unknown` | Matched by name, and no scanned table carries it | `<foreign key> references '<table>.<column>', and no scanned file exports a table named '<table>' — a table declared inline, outside Infrastructure/Persistence/Schema/, is invisible to this scan` |
| `reference-target-ambiguous` | Matched by name, and several scanned tables carry it | `<foreign key> references '<table>.<column>', and <n> scanned tables are named '<table>' (<table>, <table>) while none of them owns the referenced column object — import the target's declaration and reference its column` |
| `reference-column-unknown` | Matched by name, and that table declares no such property | `<foreign key> references '<table>.<column>', but '<table>' declares no column '<column>'` |
| `reference-not-key` | The target columns are not a whole primary key or a whole unique constraint | `<foreign key> references '<table>' columns (<column>, <column>), which are neither its primary key nor one of its unique constraints — a foreign key references a whole primary key or a whole unique constraint` |

The foreign key is named as its constraint would be — `<table>_<columns>_fkey`, or the name `.name()` gave it — and the columns in these messages are property names.

---

## What it does not check

- **The database.** Nothing compares a declaration with the live catalogue.
- **Column types across a foreign key.** An `integer()` column referencing an `idPrimaryKey()` validates cleanly — [a foreign key has its key's type](./keys-and-relations.md#a-foreign-key-has-its-keys-type) is yours to keep.
- **Column counts.** One column referencing a two-column key, or a target list naming one column twice, validates without a finding.
- **A unique index as a target.** Only a primary key or a `unique()` constraint counts, so an `index(...).unique()` target is reported as `reference-not-key`.

---

## In CI

It needs no database, `.env`, config or boot — only the source tree — and it exits `1` on any finding, so it runs as a pipeline step as it is:

```bash
bun voltis schema:validate
```

---

## Related

- [Schema files](./schema-files.md) — the directories it scans, imports across modules, and the declarations it cannot see.
- [Keys and relations](./keys-and-relations.md) — what a foreign key may reference, and the type rule it does not check.
- [Declaring tables — the database must match the declaration](./declaring-tables.md#the-database-must-match-the-declaration) — the checklist for everything it does not compare.
- [Declaring tables — declaration checks](./declaring-tables.md#declaration-checks) — the refusals an `import-failed` finding carries.
- [Serve and production — the two dispatch tiers](../../console/serve-and-production.md#the-two-dispatch-tiers) — the bootless tier it runs on.
- [Output — verbosity and quiet](../../console/output.md#verbosity-and-quiet) — what `-v` and `--quiet` show and hide.
