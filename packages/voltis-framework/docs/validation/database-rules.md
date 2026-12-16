# Database rules

**`.unique(column)`** and **`.exists(column)`** check a field's value against a column of one of your [`table()` declarations](../database/schema/declaring-tables.md) in PostgreSQL. `.unique()` fails when a row already holds the value, such as an email already registered. `.exists()` fails when no row holds it, such as a team id that names no team. On a table with the [`softDeletes` option](../database/schema/declaring-tables.md#declaring-a-table), `.unique()` counts retired rows too and `.exists()` leaves them out — see [Retired rows](#retired-rows). Each check is one query, run when the value is validated: on the write side of the table's connection, or inside the transaction already open.

The rules take the column itself (`users.email`), never a table or column name in a string. Renaming a column is therefore a type error at every rule that checks it, and the types refuse a column the field's values cannot be compared with.

`.unique()` is a pre-check, not a guarantee. Two requests can pass it at the same moment, and only the table's unique constraint stops the second insert, which fails with `UniqueViolationError`. [The duplicate-key race](#the-duplicate-key-race) shows how to turn that failure into the same field error the rule gives.

---

## Checking a value

Chain the rule onto a string or number field, with the column it checks:

```typescript
// modules/Accounts/Interface/Requests/RegisterUserRequest.ts
import { RequestValidation, v } from 'voltis/validation';
import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export class RegisterUserRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().bail().email().unique(users.email),
            teamId: v.number().bail().integer().exists(teams.id),
        });
    }
}
```

The controller validates it like any form request, with `await context.request.validate(RegisterUserRequest)`. A failed check is a field error like any other: a taken email and a team that does not exist fail the request with a 422, and the `ValidationException`'s errors read:

```
{
    "email": ["The email has already been taken."],
    "teamId": ["The selected team id is invalid."]
}
```

- **The payload's type does not change.** `email` is still a `string` and `teamId` still a `number`. A database rule decides only whether the value passes.
- **Both rules are async.** Every validation entry point already awaits, so nothing changes at the call site.
- **Both channels run them.** An HTTP form request and a console [`CommandValidation`](../console/input-and-validation.md#commandvalidation) check the same way. Each channel coerces its wire strings first, so a form body's `teamId=7` and a command's argument `7` are both checked as the number `7`.

---

## Which columns a field can check

| Field | Columns it can check |
|---|---|
| `v.string()` | `text()`, `varchar()`, `citext()` and `uuid()`, with `uuidPrimaryKey()` included; a plain `bigint()` or `bigserial()`, whose int8 arrives as a string |
| `v.number()` | `smallint()`, `integer()` and `serial()`; an int8 read as a number (`bigint().asNumber()`, which `idPrimaryKey()` and `foreignId()` declare) |

A nullable column is checked like any other; the rule never checks a `null` value. A column reached through [`alias()`](../database/schema/declaring-tables.md#aliases) is checked under its alias.

The column's family and SQL type decide what the field can check, not its cell type alone. The types refuse:

- `numeric()`, `real()` and `doublePrecision()`: decimal and float equality is not the exact equality a check needs;
- `json()`, `jsonb()` and `tsvector()`: a document or a search vector is not compared as text;
- an `enumType()` column, which compares as its enum type, and a `oneOf()` column, which holds only its listed values while a free string field could hand it anything;
- an [encrypted column](../database/query-builder/encrypted-columns.md): ciphertext is random per write, so no stored value compares equal to the input;
- an int8 read the other field's way (a plain `bigint()` on `v.number()`, `bigint().asNumber()` on `v.string()`), and an int8 read with `asBigInt()`, which fits neither field;
- anything that is not a declared table's column: an expression such as `users.email.lower()`, a named query's or CTE's column, the table itself, or a name in a string.

Two kinds of column look like a declared table's column to the types, so they are refused [when the chain is built](#misuse-fails-when-the-chain-is-built) instead: a [values source](../database/schema/declaring-tables.md#typed-values-lists)'s column, and a column built by another installed copy of the framework.

---

## The value check

Before a database rule queries, the field checks the value against the column's SQL type. A value the column cannot hold fails the field under the built-in `type` key with `The :attribute is invalid.`, and it is never sent.

The check exists because the server refuses a value it cannot read as the column's type. A refused statement is an error, not an answer, and inside a transaction it aborts the caller's whole transaction. A value outside the column's type cannot be stored either, so no row could hold it.

| Column | Accepts |
|---|---|
| `text`, `varchar`, `citext` | any string without a NUL (`\u0000`) and without a lone surrogate: half of a UTF-16 pair, which has no UTF-8 form. A string field refuses a NUL before any rule, so the value check meets one only on a field built with `allowNulCharacter` |
| `uuid` | PostgreSQL's `uuid` input form, matched as the whole value: 32 hex digits in either case, a hyphen allowed after any group of four, and optional matching braces |
| `smallint` | a safe integer from −32768 to 32767 |
| `integer`, `serial` | a safe integer from −2147483648 to 2147483647 |
| an int8 read as a number | a safe integer, so `1.5`, `2 ** 53` and the infinities fail |
| a plain `bigint()` or `bigserial()` | decimal digits with an optional leading `-`, within the int8 range; compared as a `bigint`, never rounded through a `number`. A `+`, a space or an exponent fails |

- **A field has one value check,** however many database rules it chains. It covers every column the field checks, so a value fails the field once. A column that cannot hold the value is never queried.
- **It runs where the first database rule sits in the chain.** A `.bail()` before that rule stops the chain at the value check.
- **`.message(text)` after a database rule overrides that rule's message,** never the value check's. Override the value check through `<field>.type` in `messages()`. The key is shared with the field's own type check, so `email.type` replaces `The :attribute field must be a string.` as well.
- **The field's own type check runs first.** `NaN`, or a value of the wrong type, fails with the field's usual type message — `The :attribute field must be a number.` on a number field — and never reaches the value check.
- **So does the string ceiling.** A string longer than the [framework-level string ceiling](./schemas-and-fields.md#framework-level-string-ceiling) (65,536 characters by default) is refused before the value check, so it is never queried. A field that checks very long values raises the ceiling with `.max(n)` or `v.string({ maxBytes })`.

---

## Put `.bail()` first

A failed rule stops the rules after it only when `.bail()` was called before that rule was chained. So `v.string().email().unique(users.email)` still queries for `not-an-email`. Put `.bail()` first and the database rules last, and an invalid value stops at its first failure without a query:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { v } from 'voltis/validation';

// 'not-an-email' fails email() and never reaches unique().
v.string().bail().email().unique(users.email);

// 'not-an-email' fails email(), and unique() still queries.
v.string().email().unique(users.email);
```

The value check keeps a chain without `.bail()` safe: a value the column cannot hold is never sent. The query for a well-formed but invalid value still costs a round trip. See [Messages and errors — bail](./messages-and-errors.md#bail--positional-per-field).

A named rule is not a way to stop a check early. `.rule(name)` entries run after every chained rule, wherever they appear in the chain, so a [custom rule](./custom-rules.md) never runs before a database rule's query.

---

## Options

### `ignore`: the row being updated

`.unique(column, { ignore })` leaves one row out of the check by its primary key, so a user keeping their own email is not told it is taken:

```typescript
// Illustrative — inside a controller action, where `user` is the users row being updated
import { v } from 'voltis/validation';

const email = await context.request.body.as(
    'email',
    v.string().bail().email().unique(users.email, { ignore: user.id }),
);
```

- **It takes the key's own value:** a `string`, `number` or `bigint`, whichever the primary key's cells are. Leaving it out, or passing `undefined`, ignores nothing. `null` is refused.
- **It needs a single-column primary key of a text, uuid or integer type.** A table with no primary key, or a composite one, is refused. So is every `ignore` against a key of another type, such as a date or `numeric` key. Scope the check with `where` instead.
- **The value is checked against the key's type** when the chain is built. A value the key cannot hold is refused there, and the refusal never repeats the value.
- **Never take `ignore` from the payload.** A client could name another user's row and exempt it from the check. Take it from the authenticated user, or from the row the route resolved.
- **Only `.unique()` takes it.** There is no row to leave out of an `.exists()`.

### `where`: scoping the check

`where` is a boolean expression over the checked column's own table, ANDed into the check: a soft delete, a tenant, a status. A soft-delete scope lets a retired customer's email be registered again, since `.unique()` otherwise counts retired rows ([Retired rows](#retired-rows)):

```typescript
// modules/Billing/Infrastructure/Persistence/Schema/CustomersTable.ts
import { citext, idPrimaryKey, index, softDeletes, table } from 'voltis/database';

export const customers = table('customers', {
    id: idPrimaryKey(),
    email: citext(),
    ...softDeletes(),
}, {
    softDeletes: true,
    indexes: (customers) => [index(customers.email).unique().where(customers.deletedAt.isNull())],
});
```

```typescript
// modules/Billing/Interface/Requests/RegisterCustomerRequest.ts
import { RequestValidation, v } from 'voltis/validation';
import { customers } from '@modules/Billing/Infrastructure/Persistence/Schema/CustomersTable';

export class RegisterCustomerRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().bail().email().unique(customers.email, { where: customers.deletedAt.isNull() }),
        });
    }
}
```

- **Scope the constraint the same way.** The partial unique index above is what lets the database store a retired row's email again. A plain unique constraint would refuse the duplicate the rule let through.
- **It may reference only the checked column's table, under the same alias.** An expression over another table, or over the same table under another `alias()`, is refused by the types and again when the chain is built.
- **A correlated subquery passes,** because it reports only the outer table it correlates to. `exists(db().from(teams).where(teams.id.eq(users.teamId)))` is a `where` over `users`.
- **A subquery is built with `db()`, so it needs a booted application.** Build a schema whose `where` holds one inside `schema()` or a handler, rather than at module scope, which can run before the application boots.
- **A `sql` fragment is checked by the columns it interpolates, when the chain is built.** A fragment's type names no table, so the types accept any fragment. `` sql<boolean>`${users.name} is null` `` passes, and one interpolating another table's column is refused. SQL written as text inside a fragment is not seen.

### Options are fixed when the chain is built

Both options are captured when the chain is built. A form request's `schema()` receives no request, so a value that differs per request needs a chain built where the value is in scope. That covers `ignore: user.id` and a tenant's `where`. Build the chain inline, with `request.body.as(...)` as in the `ignore` example or with [`v.validate(data, shape)`](./form-requests.md#validating-without-a-form-request):

```typescript
// Illustrative — inside a controller action, where `team` is the tenant the request acts for
import { v } from 'voltis/validation';

const email = await context.request.body.as(
    'email',
    v.string().bail().email().unique(users.email, { where: users.teamId.eq(team.id) }),
);
```

---

## Retired rows

On a table declared with the [`softDeletes` option](../database/schema/declaring-tables.md#declaring-a-table), a retired row is one whose soft-delete column is set, and `.unique()` and `.exists()` treat it differently:

- **`.unique()` counts retired rows too.** A plain unique constraint covers every row, retired ones included, so a value a retired row holds still fails the insert. The check reads the table with retired rows in.
- **`.exists()` leaves retired rows out.** A retired row is gone to the application, so a value only a retired row holds names nothing that exists. The check keeps the read filter every query-builder read of the table gets.
- **A `where` still narrows either rule.** It is ANDed into the check as on any table, which is how the `customers` example above lets a retired customer's email be registered again: its `where` leaves retired rows out of `.unique()`, and its partial index leaves them out of the constraint.
- **A table without the option checks every row.** Spreading `...softDeletes()` declares the column only; nothing is filtered until the table also sets the `softDeletes` option.

The read filter itself, and the `withTrashed()` view `.unique()` reads through, are described in [Query builder — Soft deletes](../database/query-builder/soft-deletes.md).

---

## Where the check runs

- **One query, selecting the checked column only.** With `ignore`, the check `.unique(users.email, { ignore: 42 })` runs:

  ```sql
  select exists (select "users"."email" as "email" from "users" where "users"."email" = $1 and "users"."id" <> $2) as "c0"
  ```

  The value binds first, then `ignore`, then any `where` binds.
- **On the write side.** A replica could lag behind the primary and answer from stale rows, so the check reads the primary.
  - Inside a `transaction()` callback on the table's connection, the check joins the transaction's session, as every query on that connection does.
  - A transaction on another connection, or a `beginTransaction()` handle, is not joined.
  - In a read-side transaction, joining means the check runs on the read side. The first write-pinned statement in that transaction logs a warning on the `Database` channel.
  - A check never marks the request [sticky](../database/read-write-splitting.md#sticky-read-your-writes).
- **On the table's connection.** That is the table's [`connection` option](../database/schema/declaring-tables.md#declaring-a-table) when it declares one, and the default connection otherwise. The connection is resolved each time a value is validated, never when the chain is built.
- **The comparison follows the column's type and collation.** A `citext` column compares case-insensitively. A `text` column compares under its collation, which is exact under a deterministic one.
- **The value is compared exactly as validated.** It is taken after coercion, `prepare()` and any `.default()`, and never normalised further. A `café` written with a combining accent is sent as written.
- **A functional unique index is not mirrored.** For an index such as `lower(email)`, declare the column `citext()`, or normalise the value in `prepare()`.

---

## When the check runs

- **On the value after defaults:** `.default(x)` checks `x` like a supplied value.
- **Only on a present value.** An absent optional field, or a `null` on a nullable field, is never checked.
- **Only after the field's type check passes.** A value of the wrong type fails there and is never queried.
- **Identical checks share one query within a run.** Two checks are identical when they have the same rule, column, `ignore` value, `where` expression and value.
  - Two fields carrying the same check on the same value run one query between them.
  - An array holding the same id twice checks it once.
  - `where` expressions compare by identity, so two separately built but equal expressions still query separately. Build a shared scope once and reuse it.
  - A failed query fails every check sharing it.
  - The sharing lasts one validation run, so validating the same payload again queries again.
- **On the console,** a handler that calls `input.validate(SameClass)` twice reuses the first run, because the `Input` keeps the run of the class it last validated. Validating another class in between starts a fresh run. The [auto-prompt](../console/prompts.md#auto-prompting-for-missing-arguments) re-runs the whole schema for each answer, so an earlier field's check runs again with every later answer.

---

## Arrays

A rule on an array's element checks every element, one query per distinct element, one after another. Bound the array with `.max(n)`:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { v } from 'voltis/validation';

v.schema({
    teamIds: v.array(v.number().bail().integer().exists(teams.id)).max(50),
});
```

An array longer than its declared bound is refused with that bound's own message before any element is checked, so it costs no queries. The bound is `.max(n)`, `.between(_, n)` or `.size(n)`. Without a declared bound, the limit is the framework's item cap, `validation.maxArrayItems` (1000 by default). That is also checked before any element, so a longer array is refused without a query. A `.max(n)` above the cap raises that field's ceiling to `n`, and the queries it allows with it. See [Schemas and fields — a declared bound is checked before the items](./schemas-and-fields.md#a-declared-bound-is-checked-before-the-items).

`.unique()` means two different things around an array:

- **On the array, `.unique()` checks the items against each other,** in memory. It runs only when every element has passed.
- **On the element, `.unique(column)` checks each item against the table.**

Their messages are addressed apart: `emails.unique` for the array's distinctness, and `emails.*.unique` for the elements' database rule.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { v } from 'voltis/validation';

v.schema({
    emails: v.array(v.string().bail().email().unique(users.email)).unique(),
});
```

---

## Messages

| Rule | Message key | Default message |
|---|---|---|
| `.unique(column)` | `unique` | `The :attribute has already been taken.` |
| `.exists(column)` | `exists` | `The selected :attribute is invalid.` |
| The value check | `type` | `The :attribute is invalid.` |

Override them per field in `messages()`, as `email.unique`, `teamId.exists` or `email.type`. The `type` key is shared with the field's own type check. `.message(text)` straight after a rule overrides that rule alone. `:attribute` follows `attributes()`, like every message. See [Messages and errors](./messages-and-errors.md).

---

## When a check cannot run

A check that cannot be answered says nothing about the user's input, so its failure is never turned into a field error. The validation run rejects with the failure itself, and it reaches your exception handlers like any other error:

| Failure | When |
|---|---|
| `GlobalServiceNotBoundError` (from `voltis/container`), naming `db()` | the Database module is not bound, because the value is validated outside a booted application |
| [`DatabaseNotConfiguredError`](../database/errors.md#databasenotconfigurederror) | `database.default` is `null`, and the table names no connection |
| [`UnknownConnectionError`](../database/errors.md#unknownconnectionerror) | the table's `connection` option names a connection `config/database.ts` does not declare |
| [`DatabaseClosedError`](../database/errors.md#databaseclosederror) | the database layer has already shut down |
| a connection or query failure | the check could not reach the server, or the server failed the query |

In a UTF-8 database, the value check has already confirmed the column can hold the value, so a server error on the check query is never the user's input. Inside a transaction, the failed statement has already aborted the transaction as well.

---

## Misuse fails when the chain is built

`.unique()` and `.exists()` resolve their column and options as the chain is built. Anything they cannot check is refused there with a [`QueryBuildError`](../database/errors.md#querybuilderror), before that field's value is validated and without a database. The types refuse most of these already. These are the refusals for a value forced past the types, and for what the types cannot express.

A chain is built when its schema is:

- at import, for a schema declared at module scope;
- each time a form request or a command validation validates, since each run builds the class afresh;
- each time the code runs, for a chain built inline with `request.body.as(...)` or `v.validate(...)`;
- during the run that applies a `.when()` branch, for the rules inside it. A refusal there rejects that run, after other fields have been validated.

A refused call adds nothing to the field.

Each message follows the `The query cannot be built: ` prefix, and names `exists()` in place of `unique()` for that rule:

| Refused | Message |
|---|---|
| A column no `table()` declaration built: a named query's, a CTE's, a values source's, or one from another installed copy of the framework | `unique() cannot find the table declaration 'recent.email' belongs to — it checks a column of a table() declaration, such as users.email; a named-query, CTE or values-source column has no declaration, and a column built by another installed copy of the framework is unknown to this one` |
| Something that is not a column at all | `unique() checks a column of a table() declaration, such as users.email — received an expression` (or `an object`, `a string`, `null`, …) |
| An encrypted column | `unique() cannot check the encrypted column 'journals.entry' — ciphertext is random per write, so no stored value compares equal to the input` |
| A column a string field cannot compare with | `unique() on a string field cannot check the int8 column 'users.teamId' — a string field checks a text, varchar, citext or uuid column, or a plain bigint()` |
| A column a number field cannot compare with | `unique() on a number field cannot check the text column 'users.email' — a number field checks smallint(), integer(), serial(), or an int8 read with asNumber()` |
| `ignore: null` | `unique()'s ignore option takes the primary-key value of the row being updated — null ignores nothing; leave the option out instead` |
| `ignore` on a table without a single-column primary key | `unique()'s ignore option needs a table with a single-column primary key — 'memberships' has a composite one; scope the check with the where option instead` (or `has none`) |
| An `ignore` value the primary key cannot hold | `unique()'s ignore option is not a value the primary key 'users.id' (int8) can hold — pass the key of the row being updated` |
| A `where` that is not an expression | `unique()'s where option takes a boolean expression over 'users', such as users.deletedAt.isNull()` |
| A `where` over another table or alias | `unique()'s where option may only reference 'users', the checked column's table — it references 'teams'` |

---

## The duplicate-key race

`.unique()` answers whether a value is free when the check runs, and the next insert can make that answer stale. Two requests can both pass the check before either one inserts.

The table's unique constraint is what stops the second insert. That insert fails with [`UniqueViolationError`](../database/errors.md#uniqueviolationerror), which carries the violated constraint's name as the server reports it. For `email: text().unique()`, that is `users_email_key`, the declared name, which the database carries when it matches the declaration. Match that name and throw the rule's message as a `ValidationException`, and the request that lost the race gets the same 422 the rule would have given. [Errors — `UniqueViolationError`](../database/errors.md#uniqueviolationerror) has the pattern, inside a transaction and outside one. A repository can declare the translation once instead: `duplicateOf()` turns a unique violation a commit meets on that key, writing one of the repository's objects, into the error its callback returns. See [Table repositories](../database/orm/table-repositories.md).

- **Keep the constraint.** Without a unique constraint in the database, nothing stops the duplicate. The rule is the friendly error, and the constraint is the guarantee.
- **`.exists()` has the same window, and only a foreign key closes it.** With one, a write that references a row deleted after the check fails with a [`QueryExecutionError`](../database/errors.md#queryexecutionerror), SQLSTATE `23503`. Without one, the write succeeds and stores a value no row holds.
- **NULLs pass the rule.** The rule never checks a `null`, but a constraint declared [`nullsNotDistinct()`](../database/schema/constraints-and-indexes.md#table-level-declarations) treats NULLs as equal. A second NULL there passes the rule and fails at the insert.
- **Skipping a duplicate needs no pre-check.** Where a duplicate should simply be skipped, `insert(...).onConflict(users.email).doNothing()` resolves the race in the database. Under the default read-committed isolation it aborts nothing. See [Upserts and merge](../database/query-builder/upserts-and-merge.md#donothing-and-onconflictdonothing).

---

## Requirements

- **PostgreSQL, through the Database module.** Each check is a query on one of your configured connections.
- **A booted application when a value is validated.** The rules reach the database through `db()`, and building a chain needs no database.
- **A database that matches the declaration.** The check queries the table and column by the names the declaration records. See [Declaring tables — the database must match the declaration](../database/schema/declaring-tables.md#the-database-must-match-the-declaration).

---

## Planned

Not yet implemented:

- **One query per rule for an array.** An array's elements checked with a single query per rule, in place of one query per distinct element.
- **Concurrent async rules.** A schema's async rules, the database checks included, running in parallel across fields rather than one after another.
- **A cap on concurrent async rules.** A limit on how many async rules one validation run starts at once, so concurrency cannot fan out into an unbounded number of queries.
- **Under consideration:** an opt-in way to refuse text that is not well-formed, so a lone surrogate from user input fails as a field error rather than reaching the database layer.

---

## Related

- [Rules reference](./rules.md#database-rules) — the database rules beside every other rule, with their messages.
- [Form Requests](./form-requests.md) — the `RequestValidation` class these schemas live in, and inline validation without one.
- [Messages and errors](./messages-and-errors.md) — `messages()`, `.message(text)`, `:attribute`, and how `.bail()` orders a chain.
- [Errors — `UniqueViolationError`](../database/errors.md#uniqueviolationerror) — the write that loses the race, and the pattern that turns it into the rule's 422.
- [Constraints and indexes](../database/schema/constraints-and-indexes.md) — the unique constraints and partial indexes that make `.unique()` a guarantee.
- [Query builder — Soft deletes](../database/query-builder/soft-deletes.md) — the read filter `.exists()` keeps and `.unique()` reads past.
- [Declaring tables](../database/schema/declaring-tables.md) — `table()`, and the `connection` and `softDeletes` options a check follows.
- [Read/write splitting](../database/read-write-splitting.md) — the write side a check reads, and why a check never marks a request sticky.
- [Input and validation](../console/input-and-validation.md) — `CommandValidation`, where the same rules check a command's arguments.
