# Errors

Every error the Database module defines extends one family base, **`DatabaseError`** — so a single `{ exceptions: [DatabaseError], handler: ... }` mapping on your `HttpKernel` covers every database failure mode, and `instanceof DatabaseError` is a reliable catch-all in your own code. Among the errors that reach you through the module, some do not belong to the family:

- **The errors you give it to throw** are your own classes: the one a call's `notFound` or a repository's overridden `notFoundError()` returns, and the one a `duplicateOf()` translation returns.
- **Freezing an object the ORM hands out** — `Object.freeze()`, `Object.seal()` or `Object.preventExtensions()` on a row or an entity — throws a `TypeError`, the language's own error class, in the object's own request, since a commit writes the object's key, version and times. No `DatabaseError` mapping catches it. From code that may not use the object, its [`RequestOwnedObjectError`](#requestownedobjecterror) refuses first. See [ORM — Where state lives — Freezing](./orm/where-state-lives.md#freezing).
- **Using the module before it boots** — `db()`, `DB.*`, a repository or `transactional()` before the Database module has booted, or `commit()`, `discard()`, `afterCommit()` and `clear()` inside a request scope then — throws the container's `GlobalServiceNotBoundError`, from `voltis/container`, whose message names the boot step that is missing. Outside any scope, `commit()`, `discard()` and `clear()` never reach that far, and `afterCommit()` is refused with [`UnitOfWorkUnavailableError`](#unitofworkunavailableerror) (`no-scope`), booted or not. See [The unit of work — Outside a request, and after one](./orm/unit-of-work.md#outside-a-request-and-after-one).

The family extends `Error` directly — not `DomainException` or `AppException` — because these are *mechanism* failures (a connection refused, a statement rejected, a pool exhausted), not business-rule violations. They dispatch through the exception system identically; the base only states what kind of failure they are. The domain layer's own mechanism errors, `DomainModelError` and its subclasses, are a family of their own, on [The domain model — Errors](../core-concepts/domain-model.md#errors).

These guarantees hold across the entire family:

- **Voltis never adds a statement's bound values** to any message or log — statement text and parameter *count* only. Values carry PII, tokens, and passwords. A refused option is named with the value it was given — a negative `limit`, an out-of-range transaction timeout — before any statement is built. The honest caveats: the **server's own message** is embedded verbatim in [`QueryExecutionError`](#queryexecutionerror), and for input-syntax errors (`22P02` invalid input syntax, `22003` out of range, …) Postgres quotes the offending literal in that message — which, with bound parameters, is the parameter value; handling that must stay value-free branches on `sqlState`, never on message text. And a decode failure ([`UnrepresentableTemporalValueError`](#unrepresentabletemporalvalueerror), [`UnrepresentableNumericValueError`](#unrepresentablenumericvalueerror)) quotes the result cell it could not represent, which, handed back by a RETURNING clause, can be the very value the statement bound — as a commit's INSERT hands back its row, whose decode failure propagates as itself or as the `cause` of [`CommitIntegrityError`](#commitintegrityerror).
- **Connection targets appear redacted** — `postgres://app_user:***@db.internal:5432/app_production` — whatever the failure.

---

## The family base — `DatabaseError`

| | |
|---|---|
| Extends | `Error` |
| `code` | abstract — every concrete class carries its own stable kebab-case literal |
| `cause` | every constructor accepts `{ cause }`; connection and query errors carry the original driver error there |

The `code` literals are stable API — branch on them (or on `instanceof`) rather than on message text, which is written for humans. The original driver error on `cause` is for programmatic inspection. A log writes its name, message, stack and codes (SQLSTATE, `errno`, `syscall`, `severity`), and never its other fields, such as `detail`, which can repeat a row's values: the framework limits its [log details](../logging/formatters.md#error-serialisation) to those codes.

---

## Boot and configuration errors

These fire during `Application.boot()` — never mid-request. See [Configuration — what gets validated at boot](./configuration.md#what-gets-validated-at-boot) for the order.

### `DatabaseConfigMissingError`

| | |
|---|---|
| `code` | `"database-config-missing"` |
| Fields | `missingKey: string` |
| Fires when | A required `database.*` key is absent — most commonly, `config/database.ts` is missing entirely. |

```
Required Database config key 'database.default' is not set. The Database module
needs a 'config/database.ts' file in your app, exporting the connection map (or
'default: null' for an app with no database). A new app made with 'bun create
voltis' has a complete 'config/database.ts', as does the starter in the Voltis
repository:
https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@<version>/packages/create-voltis/template/config/database.ts.
Copy the missing setting from it, or the whole file if your app has none, then
start the app again.
```

**Resolution:** create (or restore) `config/database.ts` — every config file is part of the app contract, including in production deployments.

### `DatabaseConfigInvalidError`

| | |
|---|---|
| `code` | `"database-config-invalid"` |
| Fields | `configKeyPath: string` |
| Fires when | A `database.*` key is present but structurally wrong — an unknown driver, a default naming no entry, a bad pool number, a malformed `ssl` block. |

```
Database config value 'database.connections.primary.driver' is invalid:
received 'mysql' — 'postgres' is the only supported driver. Fix it in your
app's 'config/database.ts' and reboot.
```

**Resolution:** the `configKeyPath` names the exact key — fix that value. Pool problems report on the *merged, per-side* path, e.g. `database.connections.primary.pool (read side).max`.

### `DatabaseEnvInvalidError`

| | |
|---|---|
| `code` | `"database-env-invalid"` |
| Fields | `variableName: string` |
| Fires when | `DatabaseSsl.fromEnv()` finds a `DB_SSL_*`-family combination (conventional or custom prefix) that cannot take effect — certificate material set while the mode variable is unset or `disable`, or both the inline-PEM and `*_PATH` form of one material set. Thrown while config files load, so the boot fails before anything connects. |

```
Database env value 'DB_SSL_CA_PATH' is invalid: certificate material
(DB_SSL_CA_PATH) is set while DB_SSL_MODE is unset — the material would
silently do nothing. Set DB_SSL_MODE to require, verify-ca or verify-full,
or remove the material variables. Fix it in your environment (.env or the
deploy platform) and reboot.
```

**Resolution:** the env sibling of `DatabaseConfigInvalidError` — the message steers to the environment, not `config/database.ts`, because that is where the fix lives. The refusal is the point: a TLS setting an operator supplies either takes effect or fails the boot saying why not. See [Configuration — environment variables](./configuration.md#environment-variables).

### `DatabaseBootCheckFailedError`

| | |
|---|---|
| `code` | `"database-boot-check-failed"` |
| Fields | `connectionName: string`, `reason: "unreachable" \| "unsupported"` |
| Fires when | `bootCheck: 'require'` and a configured connection was unreachable at boot — or, under `'warn'` and `'require'` alike, a connection answered from a PostgreSQL server below the supported floor (PostgreSQL 18), or from one whose `server_version_num` could not be read. |

```
The boot-time database check failed for connection 'primary': connect
ECONNREFUSED 127.0.0.1:5432. 'database.bootCheck' is "require", so the boot
aborts while this connection is unreachable — fix the target, or relax
bootCheck to "warn" if the app must boot without it.
```

```
The boot-time database check found connection 'primary' on an unsupported
server: the server is PostgreSQL 14.2 (server_version_num 140002) — Voltis
requires PostgreSQL 18 or later. The version floor is a compatibility
contract, so the boot aborts under every 'database.bootCheck' mode that runs
the check, "warn" and "require" alike — upgrade the server, or point the
connection at a supported one.
```

**Resolution:** for `unreachable`, the database, not the config, is the problem — restore reachability, or choose `'warn'` if this app should boot degraded. For `unsupported`, upgrade the server — no mode that runs the check boots against one below the floor; `'off'` skips the check, and with it the version floor. See [Monitoring — the boot health check](./monitoring.md#the-boot-health-check).

---

## Connection-selection errors

These fire at the point of *use*, when code reaches for a connection the config doesn't provide.

### `DatabaseNotConfiguredError`

| | |
|---|---|
| `code` | `"database-not-configured"` |
| Fields | — |
| Fires when | `database.default` is `null` and something used the default surface — `db()`, a `DB.*` verb, resolving `DatabaseConnection` from the container, a repository read or upsert over a table with no `connection` option, a `commit()` that writes what was staged for such a table, or `transactional()` with no `connection` option. Staging an object for such a table outside a transaction resolves no connection, so the `stage()` passes and the `commit()` throws — except through an aggregate repository with parts, whose first use checks that its parts' tables share the root's connection, which resolves the default, so its first `stage()` throws. |

```
No database is configured: 'database.default' is null. Point 'database.default'
at one of the entries in 'database.connections' (config/database.ts) before
using the default connection: db(), DB, an injected DatabaseConnection, or a
repository, commit() or transactional() over a table or call with no
'connection' option.
```

**Resolution:** either the app genuinely has no default database — then make the caller name a connection: `db('name')` for a query, the `connection` option on a table that lives on another database (its repositories read and its commits write there), and the `connection` option of `transactional()` — or `default` should name one of your entries.

### `UnknownConnectionError`

| | |
|---|---|
| `code` | `"database-unknown-connection"` |
| Fields | `connectionName: string`, `configuredConnectionNames: readonly string[]` |
| Fires when | `db('name')` / `DB.connection('name')` names an entry that isn't configured. |

```
No database connection named 'analytcs' is configured. Configured connections:
primary, analytics.
```

**Resolution:** almost always a typo — the message lists what *is* configured so it reads as one.

---

## Connection and pool errors

### `ConnectionFailedError`

| | |
|---|---|
| `code` | `"database-connection-failed"` |
| Fields | `targetDescription: string` |
| Fires when | A connection could not be **established** — refused socket, failed authentication, TLS rejection, a boot-check probe timing out, or a malformed target at resolution time. |

```
Could not establish a database connection to
postgres://app_user:***@db.internal:5432/app_production — connect ECONNREFUSED 10.0.4.12:5432.
```

The text after the dash is the driver's message, passed through as it is — here a refused socket, naming the address the host resolved to — or, for a target refused before any socket opens (a malformed URL, unusable TLS material) or a boot-check probe that timed out, Voltis's own description of what failed.

**Resolution:** the detail names the step that failed; the target (redacted) names where. Check reachability, credentials, and TLS material in that order.

### `ConnectionLostError`

| | |
|---|---|
| `code` | `"database-connection-lost"` |
| Fields | `targetDescription: string` |
| Fires when | An **established** connection is gone from under its user — the backend was terminated, the server restarted, the network dropped, including mid-query — or was closed deliberately while work still held it: a [pool drain](./pooling.md#the-shutdown-drain) force-closing the connection under an open [stream](./query-builder/streaming.md#failures) or transaction rejects the pending read with this rather than leaving it hanging. A failure in the pool's own housekeeping is never thrown to your code: a graceful close cut short because the peer never completed it is logged as a warning on the [`Database` channel](./monitoring.md#the-database-log-channel), with this error's message in the line's `error` field; a failed session reset at release is logged there and evicts the connection; and a failed usability probe after a stream read failure evicts it too — the stream's reader gets the read's own failure. |

```
The database connection to postgres://app_user:***@db.internal:5432/app_production
was lost — Connection terminated unexpectedly.
```

The text after the dash is the driver's message, passed through as it is, when the driver reported the loss: here the one a backend that vanished mid-query leaves, and the driver's `Connection terminated` when a pool drain force-closes a connection under a statement still running on it. When Voltis found the connection unusable itself, the text is Voltis's own description of what it found — a connection already closed or dead when a stream was opened or read on it, or a transaction's connection that closed before its COMMIT could be sent.

**Resolution:** usually infrastructure, not code. The pool destroys the dead connection and the next query gets a fresh one — see [checkout healing](./pooling.md#the-acquire-flow); a retry at the application level is often all a caller needs.

### `ConnectionAcquireTimeoutError`

| | |
|---|---|
| `code` | `"database-acquire-timeout"` |
| Fields | `connectionName: string`, `side: ConnectionSide`, `timeoutMs: number`, `poolStats: PoolStats` |
| Fires when | A caller's acquire ran past `acquireTimeoutMs` — waiting in the FIFO queue, or on a connection the pool was opening on its behalf. |

```
Acquiring a connection from the 'primary' (write) pool timed out after 10000ms —
10/10 connections in use, 0 creating, 3 callers waiting. Raise pool.max,
reduce query time, or check for connection leaks.
```

**Resolution:** the embedded snapshot is the diagnosis — at the ceiling with waiters means capacity; well under the ceiling with `creating` above zero means a connection *establishment* stalled (look at reachability, not sizing); well under the ceiling with nothing creating means something is holding connections. `poolStats` carries the same numbers for programmatic handling.

### `PoolClosedError`

| | |
|---|---|
| `code` | `"database-pool-closed"` |
| Fields | `connectionName: string`, `side: ConnectionSide` |
| Fires when | A query arrived after the pool was drained for shutdown — either as a waiting caller rejected by the drain, or a late acquire afterwards. |

```
The 'primary' (write) database pool is closed — it has been drained for
shutdown and connections can no longer be acquired from it.
```

**Resolution:** expected during shutdown — background work racing the drain should treat it as "we are stopping". Seeing it *outside* shutdown means something ran after `Application.shutdown()`.

### `DatabaseClosedError`

| | |
|---|---|
| `code` | `"database-closed"` |
| Fields | `connectionName: string` |
| Fires when | A connection was **requested** after the database layer shut down — `db()`, `DB.*`, or `connection()` called on the way down, for any name, including one never used before shutdown. |

```
The database layer is closed — it has been shut down and the 'analytics'
connection can no longer be opened. Work racing a graceful shutdown should
treat this as "the application is stopping".
```

**Resolution:** the manager-level sibling of `PoolClosedError` — that one fires when an already-held connection object touches its drained pool; this one fires at the door, so late work cannot open fresh, never-drained pools after the drain has run. Treat it exactly like `PoolClosedError`: "the application is stopping".

---

## Query-time errors

### `QueryExecutionError`

| | |
|---|---|
| `code` | `"database-query-failed"` |
| Fields | `sqlState: string \| null`, `sql: string`, `parameterCount: number` |
| Fires when | The **server** rejected or aborted a statement — syntax errors, constraint violations, cancelled statements, permission failures, or stacked multi-statement text through the single-statement verbs (SQLSTATE `42601`; the extended protocol executes none of it). The connection survives and returns to the pool. |

```
Database query failed (SQLSTATE 23503): insert or update on table "users"
violates foreign key constraint "users_team_id_fkey" — statement: insert into
"users" ("email", "team_id") values ($1, $2) — parameters: 2 (values withheld
by Voltis).
```

**Resolution:** `sqlState` is the branch point — Postgres SQLSTATE codes are stable and documented (`23503` foreign-key violation, `23502` not-null violation, `42P01` undefined table, …); the server's message plus the statement text localise the fault. The conditions with a handling of their own arrive as the typed subclasses below instead — [`DeadlockDetectedError`](#deadlockdetectederror), [`SerializationFailureError`](#serializationfailureerror), [`StatementTimeoutError`](#statementtimeouterror), [`LockNotAvailableError`](#locknotavailableerror) and [`UniqueViolationError`](#uniqueviolationerror) — each still a `QueryExecutionError`, so `instanceof QueryExecutionError` keeps matching them. The raw driver error rides `cause`. The suffix states Voltis's own conduct: no bound value is ever appended — but the server's message before it may quote one for input-syntax errors, per the [family caveat](#errors) above.

### `DeadlockDetectedError`

| | |
|---|---|
| `code` | `"database-deadlock-detected"` |
| Extends | `QueryExecutionError` — same fields (`sqlState`, `sql`, `parameterCount`), plus typed identity |
| Fires when | SQLSTATE `40P01`: the server broke a lock cycle by aborting this transaction as the victim. Can hit a bare statement too — two concurrent `UPDATE`s are enough. |

```
Database deadlock detected (SQLSTATE 40P01): deadlock detected — statement:
update accounts set balance = balance - $1 where id = $2 — parameters: 2
(values withheld by Voltis). Safe to retry: a re-run of the whole transaction
usually succeeds — the 'retries' transaction option automates it.
```

**Resolution:** retryable by design — Postgres expects the victim to re-run. Arm the `retries` transaction option (or `database.transactions.defaultRetries`) and the framework re-runs the whole callback from a fresh `BEGIN` with jittered backoff. Existing `instanceof QueryExecutionError` handling keeps matching — the subclass adds identity, not a fork.

### `SerializationFailureError`

| | |
|---|---|
| `code` | `"database-serialization-failure"` |
| Extends | `QueryExecutionError` — same fields (`sqlState`, `sql`, `parameterCount`), plus typed identity |
| Fires when | SQLSTATE `40001`: under repeatable-read or serialisable isolation, committing this transaction would have broken snapshot or serial-order guarantees — SSI can raise it as late as `COMMIT`. |

```
Database serialisation failure (SQLSTATE 40001): could not serialize access due
to read/write dependencies among transactions — statement: update stock set
quantity = quantity - $1 where sku = $2 — parameters: 2 (values withheld by
Voltis). Safe to retry: a re-run against a fresh snapshot usually succeeds —
the 'retries' transaction option automates it.
```

**Resolution:** the price of optimistic serialisability, not a bug — the loser re-runs against a fresh snapshot and usually wins. Arm `retries` and serialisable isolation becomes a one-option correctness story.

### `StatementTimeoutError`

| | |
|---|---|
| `code` | `"database-statement-timeout"` |
| Extends | `QueryExecutionError` — same fields (`sqlState`, `sql`, `parameterCount`), plus typed identity |
| Fires when | SQLSTATE `57014`: the server cancelled the statement at its `statement_timeout` — the entry's `statementTimeoutMs`, or a `SET LOCAL` inside a transaction. Cancellation is a query-level event, so **the connection survives** and returns to the pool healthy. |

```
Database statement timed out (SQLSTATE 57014): canceling statement due to
statement timeout — statement: select "events"."id" as "c0" from "events"
where "events"."day" = $1 — parameters: 1 (values withheld by Voltis). The
server cancelled the statement at its timeout and the connection survives —
raise the timeout for legitimately long work, or make the statement cheaper.
```

**Resolution:** decide which side is wrong — the budget or the query. Raise `statementTimeoutMs` for work that is legitimately long, or make the statement cheaper (an index, a narrower filter, a chunked walk). Catching it is a legitimate pattern for optional work: the timeout is the answer, not a failure to hide.

### `LockNotAvailableError`

| | |
|---|---|
| `code` | `"database-lock-not-available"` |
| Extends | `QueryExecutionError` — same fields (`sqlState`, `sql`, `parameterCount`), plus typed identity |
| Fires when | SQLSTATE `55P03`: a locking read could not take its lock — `lockForUpdate({ noWait: true })` found the rows held by another transaction, or the session's `lock_timeout` expired while waiting. |

```
Database row lock not available (SQLSTATE 55P03): could not obtain lock on row
in relation "accounts" — statement: select "accounts"."id" as "c0" from
"accounts" where "accounts"."id" = $1 for update nowait — parameters: 1
(values withheld by Voltis). Another transaction holds the row: wait for it
(drop noWait or raise lock_timeout), take unlocked rows instead (skipLocked),
or give up.
```

**Resolution:** the message names the honest choices — wait (drop `noWait`, or raise `lock_timeout`), take what is free (`skipLocked`, the queue-worker pattern), or give up and tell the caller the row is busy. Retrying immediately without one of those changes usually just loses the race again.

### `UniqueViolationError`

| | |
|---|---|
| `code` | `"database-unique-violation"` |
| Extends | `QueryExecutionError` — same fields (`sqlState`, `sql`, `parameterCount`), plus `constraintName: string \| null` |
| Fires when | SQLSTATE `23505`: the statement would have stored a value that a unique constraint or unique index already holds — typically an insert that lost a race to a duplicate after the [`.unique()` validation rule](../validation/database-rules.md) passed. `constraintName` is the violated constraint's name as the server reports it — for a unique index, the index's name — or `null` when the server's error names none. |

```
Database unique violation (SQLSTATE 23505): duplicate key value violates
unique constraint "users_email_key" — statement: insert into "users"
("email", "name") values ($1, $2) — parameters: 2 (values withheld by Voltis).
```

**Resolution:** not retryable — re-running the statement meets the same row. `constraintName` is an identifier the schema declared, never a value: the duplicate value appears only in the server's DETAIL, which stays inside `cause`. The server reports the name the database carries, which is the declared one when the database matches the declaration: `<table>_<column>_key` by the [naming convention](./schema/constraints-and-indexes.md#names), so `users_email_key` for `email: text().unique()`, the name `.name()` gave, or, for a unique index (a partial one included), the index's name. Compare it with that name, and turn the write that lost the race into the same field error the `.unique()` rule reports:

```typescript
// Illustrative — assumes the users table from Declaring tables
import { db, UniqueViolationError } from 'voltis/database';
import { ValidationException } from 'voltis/validation';

try
{
    await db().insert(users).values({ email, name }).execute();
}
catch (error)
{
    if (error instanceof UniqueViolationError && error.constraintName === 'users_email_key')
    {
        throw new ValidationException({ email: ['The email has already been taken.'] }, undefined, { cause: error });
    }

    throw error;
}
```

The `ValidationException` renders as the same 422 the rule gives — copy the rule's message, or your `messages()` override of it, so the two read alike.

- **Inside a transaction, the violation aborts the transaction.** Let the error leave the callback and catch it outside `transaction()`: the whole transaction rolls back, and the catch above turns the error into the 422. When the transaction must carry on past the duplicate, run the insert in [`trx.savepoint(...)`](./transactions.md#savepoints--partial-failure-without-losing-the-transaction) and put the `try` / `catch` around the `savepoint()` call — the scope rolls back to the savepoint, and the transaction continues.
- **A deferred unique constraint fails at `COMMIT`,** so only a catch outside the transaction sees it. Under serialisable isolation, losing the race can surface as a retryable [`SerializationFailureError`](#serializationfailureerror) instead.
- **Skipping a duplicate needs no pre-check:** `insert(users).values({ email, name }).onConflict(users.email).doNothing().returning(users.id).first()` resolves to `null` when the email was already taken — see [Upserts and merge](./query-builder/upserts-and-merge.md#donothing-and-onconflictdonothing). Under the default read-committed isolation it aborts nothing; a conflict on another unique constraint still raises, and under repeatable read or serialisable a conflict with a row the snapshot cannot see raises a `SerializationFailureError`.
- **`.exists()` has the same window, and only a foreign key closes it.** With one, a write that references a row deleted after the check fails with a plain `QueryExecutionError`, SQLSTATE `23503`. Without one, the write succeeds.
- **A repository can translate it for you.** Name the key with `duplicateOf()` in the repository's `duplicates`, and a commit's write — or a table repository's upsert — that breaks it throws the error the translation returns, with the violation as its `cause` unless the translation gave the error a `cause` of its own. A table with translations has its rows inserted one per statement, so the violation names the object that caused it. An INSERT that meets a stored row's primary key — a new object's, or an upsert's that matches by another unique key — throws [`UntrackedRowError`](#untrackedrowerror) (`primary-key-collision`) instead when no `duplicateOf()` translates the primary key, on the conditions [ORM — Table repositories — Duplicate keys](./orm/table-repositories.md#duplicate-keys--duplicateof) gives; a translation of the key wins.

### `EmptyResultError`

| | |
|---|---|
| `code` | `"database-empty-result"` |
| Fields | `sql: string` |
| Fires when | `scalar()`, a tagged handle's `value()`, or a query builder's `value(expression)` (and a `returning(...).value()`) promised a single value and the query produced no rows — or a row with no columns. |

```
The query was expected to produce at least one row but produced none —
statement: select balance from accounts where id = $1. Use selectOne()
(Row | null) on a raw read, or first() on a builder, for reads that may
legitimately match nothing.
```

**Resolution:** the message states it — a read that may match nothing belongs on the absence-typed read: `selectOne()` for a raw verb, [`first()`](./query-builder/reading.md#terminals) for a builder; `scalar()` and `value()` are for values that must exist.

### `RecordNotFoundError`

| | |
|---|---|
| `code` | `"database-record-not-found"` — declared as the `DatabaseRecordNotFoundCode` union, which also admits [`EntityNotFoundError`](#entitynotfounderror)'s own literal |
| Fields | `sql: string` |
| Fires when | A query builder's `firstOrFail()` matched no row. The `first()` sibling returns `Row \| null` for reads that may legitimately match nothing. A repository's lookup throws the subclass, `EntityNotFoundError`. |

```
The query was expected to find a record but matched none — statement: select
"users"."id" as "c0", "users"."email" as "c1" from "users" where
"users"."email" = $1 limit $2. Use first() (Row | null) for reads that may
legitimately match nothing.
```

**Resolution:** the builder's twin of `EmptyResultError` — `firstOrFail()` states that a row must exist, so the throw is the contract working. Where absence is a normal outcome, `first()` types it as `null` and the branch is yours. At the HTTP boundary the framework's default handler answers it with a generic `404 Not Found`, unlogged, and never with the statement text; a userland mapping of it runs first ([Exception handling — Database errors](../core-concepts/exception-handling.md#database-errors--404-and-409)). See [Reading — terminals](./query-builder/reading.md#terminals).

### `AmbiguousColumnError`

| | |
|---|---|
| `code` | `"database-ambiguous-column"` |
| Fields | `columnName: string`, `sql: string` |
| Fires when | `scalar()` (or a tagged handle's `value()`) promised the projection's **first column**, but that column's name recurs later in the projection. Duplicate names collapse to one key per row object (the last occurrence wins), so the promised cell is unrecoverable — answering would silently return the wrong column. |

```
A single-value read promises the first column, but its name 'id' recurs in
the projection and duplicate names collapse to one key per row — the first
column's cell is unrecoverable — statement: select a.id, b.id from authors a
join books b on b.author_id = a.id. Alias the columns distinctly (e.g.
'a.id as author_id, b.id as book_id').
```

**Resolution:** alias the duplicated columns distinctly (`a.id as author_id, b.id as book_id`). Only a duplicated **first** name fires this — a unique first column answers exactly, whatever collapses further right. Row reads are deliberately not guarded: `select a.*, b.*` is everyday join SQL, and the collapse there is a [documented edge](./running-queries.md#scalarsql-parameters).

### `UnrepresentableTemporalValueError`

| | |
|---|---|
| `code` | `"database-temporal-unrepresentable"` |
| Fields | `postgresTypeName: string` |
| Fires when | a temporal column value has no representation in the framework's datetime primitives — Postgres's `infinity` / `-infinity` specials, BC dates (the representable domain starts at year 1), or `time`'s legal `24:00:00`. Failing loud is the point: silently bending the value into a nearby representable one is exactly the corruption the [pinned type map](./values-and-types.md#the-postgres-type-map) exists to prevent. The query rejects; the connection survives. Met as a commit reads the row an INSERT it ran on its own returned, it arrives as the `cause` of [`CommitIntegrityError`](#commitintegrityerror) instead, since that INSERT has run; in a transaction — the commit's own, or yours — it propagates as itself. |

```
A Postgres 'date' value cannot be represented by the framework's datetime
primitives: received 'infinity'. The representable domain starts at year 1
and excludes the 'infinity' specials. Cast the column (for example ::text)
to read the raw form, or constrain the stored data to the representable
domain.
```

**Resolution:** cast the column to its raw text form (`::text`) where the special values are meaningful to you, or constrain the stored data. `infinity` bounds are often better expressed as `NULL` with an explicit meaning. A commit's INSERT hands back every column of its row and casts none, so a table the unit of work inserts into needs values and defaults the primitives can represent.

### `UnrepresentableNumericValueError`

| | |
|---|---|
| `code` | `"database-unrepresentable-numeric-value"` |
| Fields | `declaredDecode: string` — `number`, `bigint`, `vector`, or `vector(n)` for a column declared with a dimension count |
| Fires when | A numeric result value has no representation under the decode its column or expression declared — an `int8` or `numeric` result beyond `Number.MAX_SAFE_INTEGER` read as a `number`, a non-integral value read as a `bigint`, a malformed vector text form, or a vector cell of another width than its column declares. The same fail-loud principle as its temporal sibling: bending the value to the nearest representable one is the corruption the pinned type map exists to prevent. Met as a commit reads the row an INSERT it ran on its own returned, it arrives as the `cause` of [`CommitIntegrityError`](#commitintegrityerror) instead, since that INSERT has run; in a transaction — the commit's own, or yours — it propagates as itself. |

```
A numeric result value cannot be represented as the declared 'number' decode:
received '9007199254740993'. Read the cell undecoded to receive its exact text
form, or constrain the data or the expression to the representable domain.
```

**Resolution:** read the column as its honest type — `int8` and `numeric` arrive as strings by design, and `.asNumber()` is an explicit narrowing you opt into per column or expression ([Column types — numbers](./schema/columns.md#numbers)). Where the data genuinely exceeds the double's integer range, keep the string form (or a `bigint` decode) and do the arithmetic where the precision lives. The offending value is echoed capped at 64 characters: it is a **result** value the server formatted — though a RETURNING clause can hand back the very value the statement bound, as a commit's INSERT does for a column the application set — and a decode failure naming nothing would be undiagnosable.

### `ColumnDecryptionError`

| | |
|---|---|
| `code` | `"database-column-decryption-failed"` |
| Fields | `column: string` — the cell's output path (`journal`, or `users.journal` in a nested row) |
| Fires when | A cell of an **encrypted column** could not be decrypted while its row was being assembled: the stored token is malformed or has been tampered with, it was encrypted under a key the application no longer holds, or it belongs to another column's purpose — and, for a declaration that disagrees with the table, a cell that is not text at all (nothing this column's cipher ever wrote) or a JSON column whose decrypted plaintext does not parse. The read fails as a whole — a silent `null` would hide corruption or a missing key behind an absent value. Met as a commit reads the row an INSERT it ran on its own returned, it arrives as the `cause` of [`CommitIntegrityError`](#commitintegrityerror) instead, since that INSERT has run; in a transaction — the commit's own, or yours — it propagates as itself. |

```
The value in encrypted column 'journal' could not be decrypted: the stored
token is invalid or tampered with, was encrypted under a key this application
no longer holds, or belongs to another column's purpose (values withheld by
Voltis).
```

**Resolution:** the causes need different answers, so check them in order — a rotated `APP_KEY` needs its predecessor in `previousKeys` (rotation keeps reads working — see [Key rotation](../encryption/key-rotation.md)); a token written under a different purpose (moved between columns, a table or column renamed without pinning its `purpose`, or written by hand under the wrong one) needs the purpose it was sealed with ([Encrypted columns — the purpose contract](./query-builder/encrypted-columns.md#the-purpose-contract), [Purposes](../encryption/purposes.md)); genuinely corrupt storage needs restoring. The message names the column and never the cell: neither the ciphertext nor any plaintext appears in it.

### `SqlCompilationError`

| | |
|---|---|
| `code` | `"database-sql-compilation-failed"` |
| Fields | `parameterName: string \| null` |
| Fires when | A statement failed **client-side, before anything reached the server** — an unmatched or unused `:name`, an `undefined` value or interpolation, a value outside the database value domain (a class instance or a promise, which the driver would otherwise serialise as a JSON document, a function, or a string holding a lone surrogate or a NUL character, alone, in an array or in a JSON document), `$n` mixed into named mode, an invalid `identifier()`. The query builder raises it too, as a statement compiles, for a lone surrogate or a NUL in a bind it did not judge at the call — full-text search text, a JSON key or path, a `stringAgg()` delimiter, an encrypted column's cell — naming the placeholder: `Bound parameter $2 is a string holding a lone surrogate, not a database value — …`. See [Values and types — the value domain](./values-and-types.md#the-value-domain). |

```
Named parameter :tenantId has no matching key in the parameters object.
Keys provided: tenantid, status.
```

**Resolution:** always a call-site bug, and the message names the offending parameter or construct — key *names* only, never values. See [the parameter rules](./running-queries.md#parameters).

---

## Query-builder errors

Raised by the typed query builder and the declarations it reads: `SchemaDefinitionError` by `table()`, its column builders and its constraint helpers, and `QueryBuildError` by the builder, and by everything that builds statements on it — a repository's finders, queries, relation loading and upserts, a commit, and the database validation rules. Most of these fire **before anything reaches the server** — a declaration that cannot be honoured, or a query that would be a lie — which is the point: the builder's job is to make the wrong statement unwritable, and to fail at the call when the types cannot.

### `SchemaDefinitionError`

| | |
|---|---|
| `code` | `"database-schema-definition-invalid"` |
| Fields | `tableName: string \| null`, `columnName: string \| null` — both `null` for a check a column builder or a constraint helper makes, even one called inside a `table()` callback, since it runs before `table()` sees what it built; the table name alone when `table()` refuses the declaration as a whole or one of its table-level declarations; both when `table()` finds a property at fault. `columnName` holds the property name, never the SQL column name |
| Fires when | A `table()` declaration, a column builder or a constraint helper is illegal. Thrown where the declaration is evaluated, which for a module-level `table()` is **at import time** — a wrong declaration cannot reach a request. |

- **Inside `table()`.** A table with no columns; two properties mapping to one column; a `$`-prefixed property; a table or property named `__proto__`; an empty or NUL-bearing name, comment or connection name; a `primaryKey` option naming an unknown column or one twice; a constraint callback that is not a function, does not return an array, returns the wrong declarations or uses another table's column; a constraint or index name that is taken or over 63 bytes; a `softDeletes` option that is neither `true` nor a column name, names an unknown column, is `true` on a table with no `deletedAt` column, or means a column that is not a nullable `timestamptz`; a `timestamps` option that is neither `true` nor an object with exactly the keys `createdAt` and `updatedAt`, names an unknown column, is `true` on a table without both `createdAt` and `updatedAt`, or means a column that is not a `timestamptz` or is generated; a `versionColumn` option that is neither `true` nor a column name, names an unknown column, is `true` on a table with no `version` column, or means a column that is nullable, not an integer, in the primary key, generated, or not filled by the database when an INSERT leaves it out; or one column named for two of the `softDeletes`, `timestamps` and `versionColumn` options.
- **Inside a column builder.** An empty or NUL-bearing name or comment; `.nullable()` chained after `.primaryKey()` or `identity()`; `oneOf()` with no values or duplicates; an enum with no values or a default outside its values; a `vector()` dimension that is not a positive integer; a `varchar` length or a `numeric` or temporal precision outside its domain; a `collate()` on `uuid()` or with an empty name; an `identity()` generation outside its vocabulary or an `identity()` on a non-integer column; a `generatedAs()` without a thunk or with a non-boolean `stored`; an identity or generated column carrying a default or declared twice; an array over an element kind that cannot be read back or over an element carrying a modifier; a `references()` target that is not a thunk or an action or deferrability outside the vocabulary; or an encrypted column carrying a default, a primary key, a reference, a unique constraint, an index, a generation expression, a collation, a `varchar` length or `oneOf()`.
- **Inside a constraint helper.** An empty or NUL-bearing name; a `references()` target that is not a thunk or an action or deferrability outside the vocabulary; a constraint helper given something other than a plain column or a column twice; or an encrypted column carrying a reference, a unique constraint or an index.

See [Declaring tables — declaration checks](./schema/declaring-tables.md#declaration-checks).

```
Invalid schema definition for table 'users', column 'user_id': properties 'userId' and 'user_id' both map to the column 'user_id'
```

**Resolution:** always a declaration bug, and the message names the table and column when it knows them. Fix the declaration; there is no runtime configuration that changes the outcome. `schema:validate` reports it as an `import-failed` finding on the file that declares the table and on every scanned file that imports it, each naming the refused table ([Validating schemas — bootless imports](./schema/validating-schemas.md#bootless-imports)).

### `QueryBuildError`

| | |
|---|---|
| `code` | `"database-query-build-invalid"` — declared as the family's `DatabaseQueryBuildCode` union, which also admits `CursorDirectionError`'s own literal |
| Fields | none — the message carries the problem |
| Fires when | A builder was asked for something it cannot compile, or that would silently mislead. |

- **At a builder call.** An option outside its honest domain (a negative `limit`, a non-integer page size, `noWait` beside `skipLocked`); a `null` comparand or a `null` inside an `in()` list; an empty combinator; an `undefined` value; a string holding a lone surrogate, alone, in an array or in a JSON document (outside an encrypted column's cell); `when()` given a non-boolean; `orderBy()` or `reorder()` given something that is not an ordering expression; `withTrashed()` or `onlyTrashed()` naming a table that declares no `softDeletes` option or called on a set operation; `onlyTrashed()` on a merge; `__proto__` as an output key or as a source's alias; `excluded()` or `mergeAction()` outside the clause that gives them meaning; a `jsonb` operator on a `json` column; a lock on a query that is then streamed; every operation an [encrypted column](./query-builder/encrypted-columns.md#what-is-refused-and-why) refuses (a comparison by value or an ordering — on the column, on `excluded()` of it or on a `single()` selecting it — an expression over it, an aggregate, a window, a grouping, an `onConflict()` target); a generated column in a write — `values()`, `set()`, `increment()` / `decrement()`, `columns()`, an upsert's `doUpdate({ set })` or `doUpdateFromExcluded()`, a merge's `thenInsert()` / `thenUpdate()`; in a typed values list, a generated column or an alias or column named `__proto__`; and `withTimestamps()` on a table declared without the `timestamps` option — a compile error too, unless the table's type lost its mark.
- **When the statement compiles.** From a terminal, `toSql()` or a splice alike: `withTrashed()` or `onlyTrashed()` naming a table the statement does not read as a soft-delete source; `onlyTrashed()` naming no table on a statement that reads no table declaring the `softDeletes` option — on a write, none in its `from()` or `using()`, since the table a write changes is never filtered — rather than reading every row; `onlyTrashed()` on a table a join can fill with nulls when it declares no primary key; a `merge()` reading a soft-delete table as its source without `withTrashed()` (from `returning()` too); `distinctOn()` not leading the ordering; an `update` with no `set()`; an insert with no rows; a `columns(...).from(select)` whose select does not produce the listed columns in order; and a select whose own WITH clause writes standing anywhere but at the top of the statement — as a subquery, a `with()` member, a named query used as a source or a join, an insert's select, or a side of a set operation — since Postgres runs an INSERT, UPDATE, DELETE or MERGE in a WITH clause only there ([Composing queries — data-modifying CTEs](./query-builder/composing-queries.md#data-modifying-ctes); a select spliced into a tagged template's own SQL is not checked). The grammar raises it too when a write that stamps its table's timestamps is compiled without the time to stamp them with — only a compile that bypasses its builder can, since a builder reads the framework clock whenever it compiles. From a terminal or `toSql()`, though not as a splice, whose binds join the tagged template's own: a statement that binds more than the 65,535 parameters one PostgreSQL statement can carry — every parameter counts, its WITH clause's and an upsert arm's included — such as an `insert()` whose rows set that many values, or a repository's `findMany()` over a composite key, which binds a parameter per key column for each key it looks up.
- **When a walk is planned.** A keyset ordered by an expression that can be `NULL` (row comparison against `NULL` loses rows silently); `chunk()` over a query whose WITH clause writes, or `paginateByOffset({ withTotal: true })` over one — each would send the write more than once; `chunk()` over a source with no primary key; `paginate()` over an unordered one or a joined table without one; a join shape the walk cannot carry; and `distinct` under `paginate()`.
- **At `explain()`.** `explain({ analyze: true })` on a write, or `explain()` on `truncate`.
- **At a commit, before any SQL.** An object a `commit()` writes that holds `undefined` in a column, or has lost a property a loaded row held.
- **At a finder call, before any SQL.** A repository's `find()`, `findOrFail()` and `findMany()` given a key argument of the wrong shape: `null`, `undefined` or a plain object where the key is one column, and, for a composite key, anything but an object naming every key column and nothing else; `findMany()` checks every key of its list. Where the table's type shows its key, a wrong shape is a compile error too; where the type lost the mark of a key its `primaryKey` option names, a finder takes either form, a cell or an object, and this refusal is what checks it. An array, a `Date` or another object that is not a plain object is no wrong shape for a one-column key: on an integer, uuid or text key it is a key no row holds ([`EntityNotFoundError`](#entitynotfounderror)), and on a key column of another type it is bound as given when it is a database value, while one that is not — a `Map`, a promise — is refused as the lookup is built.
- **At a relation-loading call, before any SQL.** A table repository's `with()` or `load()` handed something that is not a relation handle, or a handle whose relations start from another table; two different relations under one name on one table's rows, in the same place of a load or in different places, which would fill the one property named after them — relations that differ in kind, in the table they relate, or in the foreign key or pivot they are declared with, such as another repository's relation beside this one's own, the `posts` under an `author` beside the `posts` under an `editor`, or a call's relation beside one its `defaultWith` loads (relations declared alike are one relation, whichever repository or instance declared them); a relation narrowed two different ways in one load, or asked for both with and without its retired rows (`withTrashed()`), or either differently from the repository's `defaultWith`; a relation's `where()` given a condition that is not over its related table alone; and `with()` on an aggregate repository's query.
- **At a soft-delete call, before any SQL.** A repository's `restore()` or `onlyTrashed()` — the repository's own, or its query's `onlyTrashed()` — on a table declared without the `softDeletes` option, whose rows are never retired — a compile error too, unless the table's type lost its mark.
- **At an optimistic-locking call.** `versionOf()` and `expectVersion()` on a repository whose table declares no `versionColumn` option — a compile error too, unless the table's type lost its mark; and `expectVersion()` when the version the caller saw is not an integer a version column can hold — a number that stays a safe integer when moved on, a bigint, or decimal digits, inside the range of an `int8` — naming what kind of value it was, never the value.
- **At an upsert call, before any SQL.** A table repository's `firstOrCreate()` and `updateOrCreate()` when the match is not exactly the columns of one unique key the table declares (a primary key, a unique constraint or a unique index that is not partial; the message lists them), when a match cell is `NULL`, which never conflicts, when a column is named in both the match and the values, when a value is `undefined`, and when the values name a versioned table's version column, which only its writes move.
- **When a relation filter is built, before any SQL.** `whereHas()` or `whereDoesntHave()` handed anything but a handle whose relations start from the query's table, or called on an aggregate repository's query; and a relation filter — those two, or a handle's `exists()` or `count()` — whose path reads a table on another connection than the filtered table's, since its subqueries run inside that table's query.
- **As a validation chain is built.** The database validation rules, when `.unique()` or `.exists()` is handed a column or option it cannot check; [Database rules](../validation/database-rules.md#misuse-fails-when-the-chain-is-built) lists every one.

```
The query cannot be built: chunk() needs a primary key on 'events' to walk by
```

Past the parameter limit, naming the statement's count:

```
The query cannot be built: the statement binds 70000 parameters, more than the
65535 one PostgreSQL statement can carry; split it into several statements of
at most 65535 parameters each
```

**Resolution:** a call-site bug in every case, and the message names both the refusal and the way to express what you meant. Nothing here is a server condition. Most refusals fail the same way every time. The value refusals (a `null`, an `undefined`, a lone surrogate) depend on the value bound. The parameter limit depends on how many rows or keys one call binds — an insert of a file's rows, a `findMany()` over composite keys a request supplies — so send such rows in several statements, and look such keys up in several calls ([Writing — insert](./query-builder/writing.md#insert)); a commit splits its own multi-row INSERTs, and its DELETEs over a composite key, under the limit ([ORM — The unit of work — Write order](./orm/unit-of-work.md#write-order)). A lone surrogate can arrive in user input, so check untrusted text with `isWellFormed()` before it reaches the builder ([Values and types — Unicode and encoding](./values-and-types.md#unicode-and-encoding)). Each refusal is documented on the page that owns the feature: [Declaring tables](./schema/declaring-tables.md#typed-values-lists), [Generated and identity columns](./schema/generated-and-identity-columns.md#what-a-write-may-not-do), [Upserts and merge](./query-builder/upserts-and-merge.md), [Reading](./query-builder/reading.md), [Composing queries](./query-builder/composing-queries.md), [Expressions](./query-builder/expressions.md), [Writing](./query-builder/writing.md), [Locking reads](./query-builder/locking.md), [Chunking](./query-builder/chunking.md#what-every-keyset-walk-requires), [Pagination](./query-builder/pagination.md), [Soft deletes](./query-builder/soft-deletes.md), [Inspecting and explaining](./query-builder/debugging.md), [Values and types](./values-and-types.md#the-value-domain) for the value domain, [Database rules](../validation/database-rules.md#misuse-fails-when-the-chain-is-built) for the validation rules' refusals, and, for a repository's refusals, [ORM — Relations](./orm/relations.md) for relation loading and filters, [ORM — Soft deletes](./orm/soft-deletes.md) for `restore()` and `onlyTrashed()`, [ORM — Optimistic locking](./orm/optimistic-locking.md) for `versionOf()` and `expectVersion()`, and [ORM — Upserts](./orm/upserts.md) for `firstOrCreate()` and `updateOrCreate()`.

### `UnrestrictedWriteError`

| | |
|---|---|
| `code` | `"database-unrestricted-write-refused"` |
| Fields | `verb: "update" \| "delete"`, `tableName: string` |
| Fires when | A builder `update` or `delete` was executed with no `where(...)` clause. The refusal is the framework's, not the server's: a `where` you forgot and a `where` you omitted deliberately look identical in SQL, and only one of them is what you meant. |

```
Refusing to delete every row of 'users': the statement has no where clause.
Add where(...) to target rows, or call allowUnrestricted() to state that
touching every row is intended.
```

**Resolution:** add the `where(...)`, or — when touching every row genuinely is the intent — say so with `allowUnrestricted()`. That method exists precisely so the intentional case is written down at the call site rather than inferred from an absence. A `where` that is always true — `where(users.id.isNotNull())` on a primary key, say — is not a guard: it is a `where` clause, and the builder does not read its meaning. The guard fires before the statement compiles, from `execute()`, the `returning()` terminals, `returning().as(name)` and `explain({ analyzeAndWrite: true })`; `toSql()` never trips it. See [Writing — the unrestricted-write guard](./query-builder/writing.md#the-unrestricted-write-guard).

### `LockOutsideTransactionError`

| | |
|---|---|
| `code` | `"database-lock-outside-transaction"` |
| Fields | `connectionName: string`, `strength: LockStrength` |
| Fires when | A statement carrying a row lock (`lockForUpdate()` and its siblings — at the top level, nested in a CTE or subquery, or inside a tagged template the locking select was spliced into) was run outside a transaction. A lock is held only for the duration of the transaction that took it, so outside one it is released at statement end and protects nothing. |

```
A 'for update' row lock on connection 'primary' was requested outside a
transaction. A lock outside a transaction is released at statement end and
protects nothing — run the query inside transaction(...) or on a transaction
handle.
```

**Resolution:** run the locking read inside `db().transaction(...)`, or on a transaction handle, together with the work the lock is protecting. The refusal is made by the connection that would run the statement, so a lock spliced in from anywhere is caught the same way — and inspection (`toSql()`, `toDebugSql()`) never throws for a lock. See [Locking reads](./query-builder/locking.md#a-lock-needs-a-transaction).

---

## Streaming and pagination errors

### `StreamIdleTimeoutError`

| | |
|---|---|
| `code` | `"database-stream-idle-timeout"` |
| Fields | `idleTimeoutMs: number`, `sql: string`, `parameterCount: number` |
| Fires when | A `stream()` went `streaming.idleTimeoutMs` (or the per-call `idleTimeoutMs`) without a pull. The watchdog closed its cursor and released its connection first — the error is what the **next** pull receives. Off by default: cutting off a slow consumer is an operator's decision. |

```
The stream was closed by the idle watchdog after 30000ms with no pull, and its
connection released — statement: select "events"."id" as "c0" from "events" —
parameters: 0 (values withheld by Voltis). A consumer that legitimately pauses
this long should raise idleTimeoutMs, or use chunk() to hold nothing between
batches.
```

**Resolution:** the honest answers are in the message. A consumer that legitimately pauses (waiting on a slow API, say) should raise its own `idleTimeoutMs`; a consumer that does not need to hold a connection at all should walk with `chunk()`, which holds nothing between batches. The watchdog exists because nothing else catches an abandoned stream: its suspended cursor looks *active* to the server, so `idle_in_transaction_session_timeout` and `idle_session_timeout` never fire on it, and it keeps its connection and its locks until something closes it. See [Streaming — what a stream holds](./query-builder/streaming.md#what-a-stream-holds--read-this-before-you-ship-one).

### `InvalidCursorError`

| | |
|---|---|
| `code` | `"database-cursor-invalid"` |
| Fields | none, and **no `cause`** — deliberately |
| Fires when | A cursor handed to `paginate({ after })` / `{ before }` / `{ cursor }` could not be used: it could not be decoded, it was issued under another protection mode or for a different query, ordering or `scope`, its cells do not match the walk, or it has been tampered with. |

```
The pagination cursor is invalid: it could not be decoded, it was issued for a
different query or ordering, or it has been tampered with. Request the first
page again.
```

**Resolution:** treat it as a client-facing 400 and start the walk again — a cursor is a position in one query's ordering, and nothing else can be made of it (the handler below shows the mapping; [Pagination — handling a bad cursor](./query-builder/pagination.md#handling-a-bad-cursor) has the pattern in context). The message is fixed and carries no `cause` on purpose: which cause fired (a failed decryption, a failed signature, a fingerprint mismatch, a malformed payload) is exactly what an attacker probing cursors wants to learn, so the class never distinguishes them. The request form of `paginate()` — `paginate(context.request, …)` — does the mapping itself: it translates this error into the client-facing `InvalidCursorException` (a `400` with the code `invalid_cursor`) with this error as its `cause`. See [Pagination — Errors](../pagination/errors.md#invalidcursorexception).

### `CursorDirectionError`

| | |
|---|---|
| `code` | `"database-cursor-direction"` |
| Extends | [`QueryBuildError`](#querybuilderror) |
| Fields | `givenAs`, `mintedAs` — each `"after"` or `"before"` |
| Fires when | A cursor the codec accepted was handed to the wrong side of the walk: a page's `nextCursor` passed as `before`, or its `previousCursor` as `after`. A cursor's direction is part of its payload — the boundary predicate is built for the direction the token was minted in — so the walk refuses rather than silently walking the other way. |

```
The query cannot be built: the cursor given to before was minted as a nextCursor — pass it as after
```

**Resolution:** a call-site bug: pass a page's `nextCursor` as `after` and its `previousCursor` as `before`. It subclasses `QueryBuildError`, so a handler for that class catches it too, and the two fields let a handler name the parameters involved without parsing the message. Only a cursor the codec accepted can reach it — a tampered or foreign cursor is `InvalidCursorError`.

---

## Transaction errors

Thrown by the transaction machinery itself, client-side — never translated from the server. Postgres's raw `25P02 in_failed_sql_transaction` never surfaces through the managed path; the typed errors below carry the honest story instead. The machinery they guard — settlement, savepoints, hooks, the leak net — lives on [Transactions](./transactions.md).

### `TransactionAbortedError`

| | |
|---|---|
| `code` | `"database-transaction-aborted"` |
| Fields | `connectionName: string` |
| Fires when | A transaction handle is used again after an earlier statement failure aborted the transaction — the classic "catch it and carry on" mistake. The ORIGINAL failure rides `cause`. Also thrown by `commit()` on an aborted manual handle, and by a `savepoint()` scope whose work swallowed its own failure. |

```
The transaction on connection 'primary' is aborted — an earlier statement
failed (attached as cause), and no further statements can run until it rolls
back. Let the failure propagate out of the callback (the transaction rolls
back automatically), or wrap fallible steps in trx.savepoint(...) so a failure
rolls back to the savepoint and the transaction carries on.
```

**Resolution:** the message teaches both remedies — let the callback throw, or structure the fallible step as a `trx.savepoint(...)` scope. Read `cause` for what actually failed.

### `TransactionSettledError`

| | |
|---|---|
| `code` | `"database-transaction-settled"` |
| Fields | `connectionName: string`, `settledOutcome: "committed" \| "rolled back"`, `work: "handle use" \| "unit-of-work change" \| "tracked read" \| "queue push" \| "after-commit work"` — what reached the transaction after it settled. `settledOutcome` is the outcome settlement had when the refusal was made: a COMMIT the server then refuses turns a `committed` into a rollback, which a refusal made while the COMMIT was in flight does not say |
| Fires when | Work reaches a transaction once it has begun to settle, and `work` names how. Through its handle (`handle use`): a lazy tagged query consumed after the callback returned, a statement on a spent handle, or a second `commit()` / `rollback()` on a manual handle. Or as a change to the unit of work (`unit-of-work change`), from work the transaction started and did not await: `stage()`, `remove()`, `hardDelete()` or `restore()` of an object on the transaction's connection, `unstage()` of such an object while it is staged, or a `discard()` that finds a write on that connection; an `afterCommit()`, or a `discard()` that finds a waiting callback, while the transaction is the innermost one the calling code runs in; or a `commit()` with writes for its connection, or with nothing to write but callbacks or events to hand on while it is the innermost. Each is refused before anything changes: nothing is staged, unstaged, dropped or queued, and the commit sends no SQL. A change for an object on another connection is not the transaction's, and is not refused. Or as the rows of a repository read or an upsert (`tracked read`) the transaction started and did not await, back after it began to settle: the statement ran inside the transaction, so the rows show what it changed, which a rollback undoes, and they are refused rather than tracked. A read that began after the transaction settled, and a read of a table on another connection, are not refused. Or as a job queued (`queue push`) by work the transaction started and did not await: the push came too late to stand or fall with the transaction, and nothing is stored or run. Or as work a framework module holds for the COMMIT (`after-commit work`), such as the event for a user `Auth.createUser()` inserted, handed over by work the transaction started and did not await: it came too late to wait for the COMMIT, and is not run. |

An upsert whose transaction begins to settle while its manual-handle check is pending is also refused as `handle use`, before any SQL. It cannot continue on a pooled connection outside the transaction it started in ([ORM — Upserts](./orm/upserts.md#where-the-write-runs)).

```
The transaction on connection 'primary' has already settled — it committed.
A transaction handle is single-use: its connection returned to the pool at
settlement, so work reaching the handle now never touches the database. Open
a new transaction for further statements.
```

From work the transaction left running, once it has begun to settle:

```
An object was staged, removed, restored or unstaged, the staged writes committed
or discarded, or an after-commit callback queued, by work the transaction on
connection 'primary' started and did not await, after that transaction had
settled — it committed. Work a transaction starts and does not await cannot
change the unit of work once the transaction has settled: a commit, from that
work or a later one, would write what is staged, and run what is queued, outside
the transaction. Await everything the transaction's work starts before the work
returns.
```

From a read the transaction started and did not await, whose rows came back once it had begun to settle:

```
The rows of a repository read or an upsert came back, after the transaction on
connection 'primary' had settled — it rolled back — from a read it started and
did not await. The read ran inside the transaction, so the rows show what the
transaction had changed, which a rollback undoes; they are not tracked. Await
everything the transaction's work starts before the work returns.
```

From a job queued by work the transaction left running, once it has settled:

```
A job was queued by work the transaction on connection 'primary' started and
did not await, after that transaction had settled — it committed. A job exists
only if every transaction around the call stands, and this one was over before
the job could stand or fall with it, so that work cannot queue one, even inside
a transaction it opens itself. Await everything the transaction's work starts
before the work returns.
```

**Resolution:** consume lazy queries inside the callback, settle a manual handle exactly once (`try` / `finally`), and await everything a transaction's work starts before the work returns. `work` says which case fired, and `settledOutcome` how the transaction settled. What a transaction owns of the unit of work is on [ORM — The unit of work — A transaction owns its work](./orm/unit-of-work.md#a-transaction-owns-its-work), and the calls its leftover work may no longer make, with those that stand apart, on [Work a settled transaction left running](./orm/unit-of-work.md#work-a-settled-transaction-left-running).

### `TransactionStreamOpenError`

| | |
|---|---|
| `code` | `"database-transaction-stream-open"` |
| Fields | `connectionName: string` |
| Fires when | A statement — a verb, a tagged handle, a raw statement, or a second `stream()` at its first pull — was issued on a transaction that has a stream open. A transaction is one connection running one statement at a time, and a stream holds that queue between pulls — so the statement would wait for the stream, while a consumer waiting on the statement would never pull again. |

```
The transaction on connection 'primary' has a stream open. A stream holds the
session's statement queue until it is consumed or closed, so a statement issued
now would wait behind it — and a consumer awaiting that statement would
deadlock itself. Consume or break out of the stream first, or stream outside
the transaction and write inside it.
```

**Resolution:** the refusal turns a deadlock into an error, so the fix is structural: finish or `break` out of the stream before issuing other statements, or use the shape the message recommends — stream outside the transaction, write inside it. Committing or rolling back never hits this: the framework closes an open stream first, as part of settling, and drops the rows it had fetched. See [Streaming — streams inside a transaction](./query-builder/streaming.md#streams-inside-a-transaction).

### `SavepointScopeConflictError`

| | |
|---|---|
| `code` | `"database-savepoint-scope-conflict"` |
| Fields | `connectionName: string`, `conflict: SavepointScopeConflict` (a union type from `voltis/database`) — `"outside-open-scope"`, `"scope-ended"`, `"child-scope-open"` or `"scope-open-at-commit"` |
| Fires when | Work broke the order [savepoint scopes run in](./transactions.md#one-scope-at-a-time). A transaction has one savepoint stack, so while a scope is open only work started inside it may use the transaction: a statement, a stream's first pull or a new scope from outside it — a sibling under `Promise.all`, or the code that opened the scope without awaiting it — is refused (`outside-open-scope`), and so is work — a statement, a stream, a new scope, a hook, a job queued with `queue()` or a delivery to a queued listener, or a change to the unit of work (staging, `unstage()`, `discard()` or `afterCommit()`) — that a scope started and did not await, once that scope has rolled back (`scope-ended`). Once the whole transaction has begun to settle, a change such work makes to the unit of work is refused with [`TransactionSettledError`](#transactionsettlederror) (`unit-of-work change`) instead: the transaction's end outranks the scope's. The savepoint a `commit()` writes through inside a read-write transaction is the exception to the `outside-open-scope` rule: a statement, a stream's first pull or a new scope from outside it waits for the commit's writes to finish, then meets the scope rules as they stand at that moment. A scope that finishes while a scope it started is still open rolls back, and both report `child-scope-open`. A transaction asked to commit while a scope is open rolls back instead (`scope-open-at-commit`); a manual `commit()` is refused and the transaction stays open. Refused before anything is sent. |

```
A statement was issued on connection 'primary' from outside the open savepoint
scope (savepoint 'voltis_savepoint_1'). While a scope is open, only work
started inside it may use the transaction — anything else would run inside
that savepoint and be undone with it. Await the scope before running other
work on the transaction, or move that work inside it.
```

**Resolution:** await each scope before starting the next — per-item savepoints run in a `for` loop, never under `Promise.all` — and await everything a scope starts before it returns. `conflict` says which rule was broken; the message names the savepoints involved. Plain statements under `Promise.all` are unaffected while no scope is open. See [Transactions — one scope at a time](./transactions.md#one-scope-at-a-time).

### `TransactionOptionsInvalidError`

| | |
|---|---|
| `code` | `"database-transaction-options-invalid"` |
| Fields | `optionName: string \| null` — `null` when the failure names no single option (a combination or context misuse) |
| Fires when | A transaction is asked for with options the runner refuses, before any socket is touched: a value outside its domain, `deferrable` without serialisable + read-only, a read-pinned `transaction()` without `readOnly: true`, a nested `transaction()` whose options contradict the transaction it joins (an explicit `retries` on a nested scope included), or `beginTransaction()` while a transaction is already active on the connection. |

```
'retries' is only honoured on the outermost transaction — remove it from this
nested transaction() call and set the retry policy on the outermost call or
via 'database.transactions.defaultRetries'; if this scope is a deliberate
partial-failure boundary, write it as trx.savepoint(...), which carries no
options at all.
```

**Resolution:** every message teaches its own fix; `optionName` carries the offender structurally for programmatic handling.

### `AfterCommitHookError`

| | |
|---|---|
| `code` | `"database-after-commit-hook-failed"` |
| Fields | `connectionName: string \| null` — `null` for a unit-of-work hook after a `commit()` that had nothing to write, outside any transaction, which involved no connection; `hookPosition: number` (1-based, in the order the hooks run: a commit's `afterCommit()` callbacks, then the hooks releasing the domain events of the aggregates it wrote, then those delivering the events declared on it) |
| Fires when | An `afterCommit` hook fails under the opt-in `afterCommitHookFailure: "throw"` policy — a transaction's hooks, the unit of work's `afterCommit()` callbacks, and the hooks that release a commit's domain events and deliver the events declared on a commit or a transaction, which follow the same policy. A failed event delivery's `cause` is the `EventDeliveryFailedError` naming the listener and the event. Under the default `"log"` policy this class is never thrown — failing hooks are logged at error level and the queue continues. |

```
An afterCommit hook (position 2) on connection 'primary' failed (failure
attached as cause). The transaction had already COMMITTED, so the database
changes are durable and only the hook's side effects are in doubt. The hooks
registered after this one were not run. Thrown because 'afterCommitHookFailure'
is "throw"; the default "log" mode logs a failed hook at error level and still
runs the rest.
```

Unit-of-work callbacks also run after a `commit()` that had nothing to write, outside any transaction. When one fails there:

```
An afterCommit callback (position 1) failed (failure attached as cause). It ran
after a commit() that had nothing to write, so no data was at stake. The
callbacks queued after this one were not run. Thrown because
'afterCommitHookFailure' is "throw"; the default "log" mode logs a failed
callback at error level and still runs the rest.
```

**Resolution:** the commit STOOD — treat this as a follow-up failure, not a transaction failure. The hook's own error rides `cause`; under `"throw"`, the hooks queued after the failing one did not run.

---

## Unit-of-work and repository errors

Thrown by repositories, the unit of work and the objects they hand out: refusals before any SQL is sent, the checks a commit makes on the database's answers, what a read finds — a lookup that matched no row, a row that does not match its declaration, an upsert that kept losing a race — and the refusals of an object used outside its request. They name tables, columns, entity classes and statement text — never a key or any other value an object holds. A table is named `schema.name` when it declares a schema, in a `tableName` field and in a message alike. How the unit of work stages, commits and holds its objects is on [ORM — The unit of work](./orm/unit-of-work.md).

### `EntityNotFoundError`

| | |
|---|---|
| `code` | `"database-entity-not-found"` |
| Extends | [`RecordNotFoundError`](#recordnotfounderror), so it answers `404 Not Found` at the HTTP boundary as that class does, and a userland mapping of that class covers repository lookups too |
| Fields | `operation: EntityNotFoundOperation` — the call that matched no row, `"findOrFail()"` or `"firstOrFail()"`; `tableName: string`; `sql: string` (inherited) |
| Fires when | A repository's `findOrFail()` matched no row and neither the call's `notFound` nor an overridden `notFoundError()` replaced the error, or a repository query's `firstOrFail()` matched no row and was given no `notFound`. A query has no key, so `notFoundError()` plays no part there. On a key column of a text, uuid or integer type — `text()`, `varchar()`, `citext()`, `uuid()`, `smallint()`, `integer()`, `bigint()`, `serial()` or `bigserial()`, so `idPrimaryKey()` and `uuidPrimaryKey()` keys too — a key cell given as a string, a number, a bigint or a boolean that the server cannot read as that type — an integer out of range or not an integer, a malformed uuid, text holding a NUL or a lone surrogate — is one no row holds, so `findOrFail()` throws without sending a query, naming the statement the lookup would send. So is a key cell on such a column that is not a string, a number, a bigint or a boolean — an array, a `Date`, bytes, any other object — whatever its string form: it is judged as given, before its string form is taken. A key the finders look up is sent as written, never rewritten. On a key column of any other type, a cell is sent as given when it is a database value, and the server decides; one that is not, such as a `Map` or a promise, is refused with [`QueryBuildError`](#querybuilderror) as the lookup is built. |

From `findOrFail()`:

```
No row of table 'users' matched — statement: select "users"."id" as "c0",
"users"."email" as "c1" from "users" where "users"."id" = $1 limit $2. Use
find() for lookups that may legitimately match nothing, or pass notFound to
findOrFail() to throw an error of your own.
```

From a repository query's `firstOrFail()`, which advises the query's own verbs:

```
No row of table 'users' matched — statement: select "users"."id" as "c0",
"users"."email" as "c1" from "users" where "users"."email" = $1 limit $2.
Use first() for queries that may legitimately match nothing, or pass notFound
to firstOrFail() to throw an error of your own.
```

**Resolution:** pass `notFound` to the call, or override the repository's protected `notFoundError(key, statementText)` for its key lookups, to throw an error of your own — a domain exception your handler maps to a 404, say; the override's `key` is typed `RepositoryKey<typeof yourTable>`, which `voltis/database` exports, and `statementText` is the lookup's statement, with no value in it. Where absence is a normal outcome, `find()` and a query's `first()` return `null`. The default 404, and a mapping of your own, are on [Exception handling — Database errors](../core-concepts/exception-handling.md#database-errors--404-and-409).

### `RepositoryDefinitionError`

| | |
|---|---|
| `code` | `"database-repository-definition-invalid"` |
| Fields | `repositoryName: string` — the repository's class name; for a relation filter built from a repository's handles before that repository is first used, the relations' own declaration, `relations(<table>, …)` |
| Fires when | A repository's declaration cannot work. |

- **When a read or a filter first asks for a relation, before any SQL.** A relation whose foreign key is missing, ambiguous or composite — a `belongsTo()` column that is not the owner's own or has no foreign key to the related table, a `hasOne()` / `hasMany()` whose related table has no foreign key to the owner or several with none named, or whose named column is not the related table's, a `belongsToMany()` pivot without exactly one foreign key to each side or joining a table to itself, a related table without a primary key, or a column the relation matches rows on — on either table or the pivot — of a type the ORM does not key rows by ([Table repositories — How keys are matched](./orm/table-repositories.md#how-keys-are-matched)).
- **At the repository's first read, `with()` or `load()`.** A relation named `where`, `withTrashed`, `onlyTrashed`, `exists` or `count`, with a `$` prefix, `__proto__`, or after a column of the table it hangs from; a `relations` field not made with `relations()` over the repository's own table; or a `defaultWith` that is not a list of handles of the repository's own relations.
- **At the repository's first read or write, before it sends any SQL — a read over no rows, or outside any request scope, included.** A table without a primary key, or with a primary-key column of a type the ORM does not key rows by; parts declared with `parts()` over another table than the repository's; a part that does not point at its owner the way the commit relies on — its `via` column must be a NOT NULL column of the part's own table, of a type the ORM keys rows by, with a foreign key to the owner's one-column primary key that is not checked only at `COMMIT`, outside the part table's own primary key, and the part's table must be on its owner's connection; or a `duplicateOf()` that names a column of another table, columns that no unique constraint, unique index or primary key of the table covers exactly, or a key another translation already names.
- **At a commit, before any SQL.** A new object that does not extend `Entity` on a table whose key the database generates, since the identity protocol is how an inserted object takes its key; a new entity whose id is pending over a composite key, over a key column not read as a string or a number, or over a key column the database does not fill (no default, identity, generation or `serial()` sequence); and an object of a versioned table whose version column holds no integer, since the table in the database does not match its declaration — refused the same way by `versionOf()` and `expectVersion()`.
- **Whenever the unit of work reads an aggregate's mapping.** An aggregate's `toRow()` — its root's, or a part's — returning a property its table does not declare: when a loaded entity is tracked, and at every commit that plans it, so a misspelt column fails on the mapping's first use rather than only when its value changes.
- **At a read, inside a request scope or outside one.** A row with no value in a declared primary-key column — read by a finder or a query, loaded by a relation or as a part, or handed back by an upsert after its write — since the table in the database does not have the key its declaration names; an `ownsOne()` part whose owner has several rows in the part's table; and a `hasOne()` relation whose owner has several rows in the related table.

A repository's version, timestamps and soft-delete column come from its table's `versionColumn`, `timestamps` and `softDeletes` options, which `table()` checks when the schema file loads ([`SchemaDefinitionError`](#schemadefinitionerror)).

From a `defaultWith` that is not a list:

```
The repository 'PostRepository' cannot work as declared: its defaultWith is
not a list. List handles of its own relations, such as defaultWith =
[this.relations.author].
```

**Resolution:** the message names the declaration and the fix — declaring a primary key, naming a foreign key explicitly, or correcting a column's type. A table keyed by a type the ORM does not key rows by is read and written through the query builder. How relations find their foreign keys is on [ORM — Relations](./orm/relations.md), and parts and `toRow()` on [ORM — Aggregate repositories](./orm/aggregate-repositories.md).

### `UnitOfWorkUnavailableError`

| | |
|---|---|
| `code` | `"database-unit-of-work-unavailable"` |
| Fields | `reason: UnitOfWorkUnavailableReason` (a union type from `voltis/database`) — `"no-scope"` or `"scope-ended"`; `operation: UnitOfWorkOperation` (a union type from `voltis/database`) — the call that was refused, as written: one of the unit of work's own verbs (`"stage()"`, `"commit()"`, …), a repository call that reads what it recorded for an object (`"versionOf()"`, `"expectVersion()"`), or a repository read or upsert that tracks what it loads (`"find()"`, `"paginate()"`, `"firstOrCreate()"`, …) |
| Fires when | The unit of work could not serve a call. It lives in a request scope — one per HTTP request, one per console command run, one per job attempt. Outside any scope, staging (`stage()`, `remove()`, `hardDelete()`, `restore()`, `unstage()`), `afterCommit()`, `versionOf()` and `expectVersion()` are refused (`no-scope`), while `commit()` writes nothing, any events declared on it waiting for the COMMIT of the transaction around the call or, outside any transaction, dispatched at once, every one checked before any is delivered, `discard()` and `clear()` do nothing, `transactional()` runs its work in a transaction, and reads hand back untracked objects. Once the scope a call belongs to has ended — a promise or timer that outlived its request — every call that needs the unit of work is refused (`scope-ended`), `transactional()` included: a read or an upsert that starts then is refused before it sends anything, and one whose scope ends while its statement runs is refused once its rows are back — an upsert's row has been written by then. A `commit()` whose scope ends while it runs is refused too: before any SQL when it has sent nothing, and once its statements are back otherwise, when its writes stand — or, inside a transaction, stand or fall with it. Nothing is applied to the request's objects, and its callbacks and events are dropped, which a warning counts; a commit whose connection was lost, or whose lone statement's answer did not match, keeps its own error. A `transactional()` call whose scope ends while it runs is refused as well: when its work would start in the ended scope or returns into it, which rolls its transaction back, and once a COMMIT that found the scope ended has stood, dropping the callbacks and events queued in it. `make()` is not refused there: it hands back a row no request owns, which staging then refuses. |

```
stage() needs the unit of work, which lives in a request scope, and no scope
is active: this code runs outside any HTTP request, console command or job (a
module's boot(), the serve process, or a command declaring runsInRequestScope
= false). Run work outside a request through container.runInScope(...), which
opens a scope of its own and ends it when the work settles.
```

After the scope ended:

```
commit() ran after the request scope it belongs to had ended, or was still
running when it ended: a promise or timer outlived the HTTP request, console
command or job that started it, and that scope's unit of work is gone. Await
the work before the handler, command or job returns.
```

**Resolution:** for `no-scope`, run the work inside a request or command, or run it through `container.runInScope(...)`, which opens a scope of its own and disposes its store with the work's outcome. For `scope-ended`, await the work before the handler, command or job returns.

### `CrossRequestEntityError`

| | |
|---|---|
| `code` | `"database-cross-request-entity"` |
| Fields | `tableName: string`, `entityName: string \| null` — the entity's class name, or `null` for a row |
| Fires when | An object another unit of work of the same request tracks is handed to this one — staged, removed, hard-deleted, restored, unstaged, asked for its version, or given to `load()` — or is met as a part of an aggregate this one stages when this one's `commit()` is planned, and the commit rejects: a command called in-process and its caller read and change each other's objects, but each stages only the objects its own unit of work tracks. Another request's object never gets this far: its own [`RequestOwnedObjectError`](#requestownedobjecterror) refuses it first. Outside any request scope, the calls that stage or read a version are refused with [`UnitOfWorkUnavailableError`](#unitofworkunavailableerror) (`no-scope`), and `load()` refuses a request's object with its `RequestOwnedObjectError` (`outside-request`) — except from work that request runs outside its frame through `RequestScope.runOutside()`, where the object answers but no unit of work is active, so `load()` of a tracked object is refused with this error. Refused before any SQL. |

```
The unit of work cannot use an entity of class 'Order' (table 'orders') that
another unit of work tracks — a command's called in-process, or its caller's,
since a command has a unit of work of its own: each stages only the objects it
tracks. Stage it through the unit of work that loaded it, or find it again
through this one's repositories.
```

**Resolution:** stage the object through the unit of work that loaded it — the caller's, or the command's — or find it again through this one's repositories.

### `RequestOwnedObjectError`

| | |
|---|---|
| `code` | `"database-request-owned-object"` |
| Fields | `reason: RequestOwnedObjectReason` (a union type from `voltis/database`) — `"other-request"`, `"outside-request"` or `"request-ended"`; `tableName: string \| null` — the table the object is tracked under, or `null` for one not tracked yet and for a value read off such an object (a document, an array, a `Map` or a `Set`); `entityName: string \| null` — the entity's class name, or `null` for a row and for such a value. With both `null`, the message names it `an object`. |
| Fires when | An object the ORM handed out — a row or an entity a repository loaded, a row from `make()`, an entity constructed inside a request — is read or written outside the request that owns it: from another request's scope, or from work another request runs outside its frame through `RequestScope.runOutside()` (`other-request`), typically through a singleton field or a cache the first request put it in; from code no request runs, such as a timer or a listener set at boot (`outside-request`); or after its own request has ended (`request-ended`), from a timer or a promise that outlived it. The refusal is the object's own, at the property, before any value leaves it — a read of `then` answers `undefined` there instead, so awaiting the object does not throw. The documents, arrays and relation rows read off the object, an entity's `Map`s and `Set`s, the setters of a `Date` it hands out, and an entity's methods and accessors refuse the same way, within the limits [ORM — Where state lives — Known limits](./orm/where-state-lives.md#known-limits) lists. A row or an entity the calling code may not use, stored on an object this request owns — assigned to it, given to `make()` or set in an entity's constructor, as the value or inside a plain object, an array or a `Map`'s values — is refused before it is stored. Every repository call that takes an object — `stage()`, `remove()`, `hardDelete()`, `restore()`, `unstage()`, `versionOf()`, `expectVersion()`, `load()` and `persisted()` — refuses another request's object, tracked or not, before any SQL, so it never enters this request's unit of work. Work the owning request runs outside its frame through `runOutside()` is still that request's, so the object answers there. A command called in-process is part of its caller's request: the two read and change each other's objects, each staging only its own ([`CrossRequestEntityError`](#crossrequestentityerror)). `container.runInScope()` work is a request of its own: an after-commit callback it queues inside an enclosing transaction runs at that transaction's COMMIT, after the work has ended, and cannot read its objects. What the object hands out, how a stored value is copied in, and how the object prints and logs are on [ORM — Where state lives](./orm/where-state-lives.md#every-object-belongs-to-its-request). |

```
a row of table 'users' belongs to the request it was loaded or made in, and
this is another request: an object the ORM hands out is usable only in its own
request. Find it again in this request, and keep per-request objects out of
singletons and caches.
```

```
a row of table 'users' belongs to the request it was loaded or made in, and
this code runs outside any request: an object the ORM hands out is usable only
in its own request. Read what you need inside the request, and hand on a copy,
never the object.
```

```
an entity of class 'Order' (table 'orders') belongs to a request that has
ended: an object the ORM hands out is usable only in its own request, and
never after it. Copy what you need while the request runs, or find it again
in the request that needs it.
```

**Resolution:** find the object again in the request that needs it. What a later request, a background task or an after-commit callback queued by work run through `runInScope()` needs from an object is copied out while its request runs — a row with `copyOf()`, an entity as a DTO built from what it exposes ([`copyOf()` refuses an entity](#uncopyableentityerror)), or a single value — never the object itself: a spread copies one level only, so the documents and relation rows it holds stay their request's own. See [ORM — Where state lives — Handing data on](./orm/where-state-lives.md#handing-data-on--copyof).

### `UntrackedRowError`

| | |
|---|---|
| `code` | `"database-untracked-row"` |
| Fields | `reason: UntrackedRowReason` (a union type from `voltis/database`) — `"not-request-owned"`, `"value-of-another-object"`, `"carries-generated-key"`, `"other-table"`, `"tracked-elsewhere"`, `"part-owned-elsewhere"`, `"primary-key-collision"`, `"not-tracked"`, `"deleted-by-commit"` or `"row-written-twice"`; `tableName: string` — the table asked for: the repository's, or the part's; `otherTableName: string \| null` — the table the object belongs to, for `other-table`, and `null` for every other reason; `entityName: string \| null` — the entity's class name, or `null` for a row; for `other-table` and `tracked-elsewhere` the object is named as it is held, so a row given to an aggregate repository is still named a row |
| Fires when | The unit of work cannot place an object. |

- **`not-request-owned`:** a plain object, which no repository handed out in a request — a literal, a copy, a row read with the query builder or outside any request scope, an entity built outside any request, or a domain object that does not extend `Entity` — since the unit of work tracks only objects that belong to their request.
- **`value-of-another-object`:** a value read off an object the ORM handed out — a jsonb document or a list cell of a row, a collection an entity holds — given to `stage()`, `remove()`, `hardDelete()`, `restore()`, `versionOf()`, `expectVersion()`, `persisted()` or `load()`, a document whose keys match the table's columns included: it belongs to the object it was read off, which writes it, never as a row or an entity of its own.
- **`carries-generated-key`:** an untracked object of this request that already carries a database-generated key, such as a new row given one by hand.
- **`other-table`:** an object of another table than the one asked for — one this request loaded from that table, through a repository or a relation, staged or committed there, one whose row a commit of this request deleted there, or a row `make()` made for it — given to any of the same calls, or met among the parts a commit writes, before any SQL, naming both tables. A table is its declaration: an `alias()` of it is the same table, and a table of the same name in another schema is another.
- **`tracked-elsewhere`:** an object of the table asked for that this request loaded, staged or deleted through a repository of another mapping of it, or made with `make()` as a row — a row where an aggregate repository's root is asked for, a root where a row is, or another aggregate repository's root — given to any of the same calls, or met among the parts a commit writes.
- **`part-owned-elsewhere`:** a part an aggregate holds that was loaded as a part of another owner, or of another of its owner's parts, or that the commit already writes as a part.
- **`primary-key-collision`:** an INSERT that collided with a stored row's primary key — a new object's, or that of a table repository's upsert matching by another unique key — when no `duplicateOf()` translates that key, on the conditions [ORM — Table repositories — Duplicate keys](./orm/table-repositories.md#duplicate-keys--duplicateof) gives, carrying the violation as its `cause`.
- **`not-tracked`:** an object this request holds no record of, such as a new one before the commit that inserts it or one read outside any request scope, given to `versionOf()` or `expectVersion()`, which read what the unit of work recorded for it.
- **`deleted-by-commit`:** an object whose row a commit of this request deleted, staged again through a repository of the table, and the mapping, its row was deleted from, on a table whose key the database generates — a key that cannot be inserted again — or given there to `versionOf()`, `expectVersion()` or `persisted()`. On a table whose key the application assigns, such an object is new again: staging it inserts its row again, and removing it does nothing. Given to a repository of another table, or of another mapping, it is refused as `other-table` or `tracked-elsewhere`.
- **`row-written-twice`:** a commit that would write one stored row through two objects — through each an UPDATE that saves, restores or retires it, a DELETE, or a write of a part the object owns — refused before any SQL, naming the object the commit planned second and never the key. A request holds two objects for one row when it reads the row again after a `chunk()` walk released it, after `clear()`, or after the rollback of the transaction that first loaded it, or reads it through two repositories that each keep their own, such as a table repository and an aggregate repository. A row is its table, whatever the mapping, and the key the object was loaded with, in the form the server stores it. An INSERT names no stored row, and neither does an object staged with nothing to write, unless the commit writes one of its parts; a removed owner's DELETE of its parts names the part rows its record holds. Nothing is written, and every staged write stays staged.

```
The unit of work cannot track a row of table 'users': it is a plain object,
which no repository handed out in this request — a literal, a copy, a row read
with the query builder or outside any request scope, an entity built outside
any request, or a domain object that does not extend Entity — and the unit of
work tracks only objects that belong to their request. Make a new row with
make(), find a stored one through its repository, or build the entity,
extending Entity, inside the request.
```

For `value-of-another-object`:

```
The unit of work cannot take a value read off an object it handed out — a jsonb
document or a list cell of a row, a collection an entity holds — through a
repository of table 'posts': the value belongs to the object it was read off and
is written with it, never as a row or an entity of its own. To store its values
as a new row, pass them to make(); to change the value, change the object it was
read off, and stage that.
```

For `other-table`, a `users` row given to a repository of `posts`:

```
The unit of work cannot take a row of table 'users' through a repository of
table 'posts': an object is written, handed back by persisted(), or given
relations by load(), only through a repository of the table it belongs to — the
one this request loaded it from, or staged or made it for.
```

For `tracked-elsewhere`, an aggregate's root given to a table repository of its table:

```
The unit of work cannot take an entity of class 'Order' (table 'orders') through
this repository: this request already holds the object through another
repository of the same table, which maps it differently — as a row where an
aggregate's root is asked for, or as a root where a row or another aggregate's
root is — and an object is written, handed back or given relations only where it
is held.
```

For `row-written-twice`:

```
The unit of work cannot write a row of table 'posts': this commit already writes
its row through another object, and a commit writes a row through one object
only, since two objects' writes to one row can undo each other, or fail against
the version one of them moved on. The request holds two objects for the row, as
when it is read again after a chunk() walk released it or after clear(), or read
through two repositories that each keep their own, such as a table repository
and an aggregate repository. Nothing was written, and what was staged stays
staged: change the row through one object, and unstage the other, or the
aggregate that holds it.
```

**Resolution:** for `not-request-owned`, make a new row with `make()`, find a stored one through its repository, or build the entity inside the request. For `value-of-another-object`, pass its values to `make()` to store them as a new row, or change the object it was read off and stage that. For `other-table`, stage the object, or hand it to `persisted()` or `load()`, through a repository of the table it belongs to, which `otherTableName` names. Otherwise, change the object the repository loaded, not a copy, and write an object through the repository that holds it. To move a part to another owner, remove it from the owner that holds it and give the new owner a new part. For a collision, find the stored row and change it, or give the new object a key of its own. For `not-tracked`, load the object through its repository in this request, or commit a new one first. For `deleted-by-commit`, create a new object to store the deleted row's values again. For `row-written-twice`, change the row through one object, and unstage the other, or the aggregate that holds it; in a `chunk()` walk, commit each batch's changes before the walk moves on, and in a retried `transactional()`, keep no object from a failed attempt for the next.

### `RowNotPersistedError`

| | |
|---|---|
| `code` | `"database-row-not-persisted"` |
| Fields | `tableName: string` |
| Fires when | `persisted(row)` is called on an object the unit of work holds no record of and places at the repository's table or nowhere: a row made with `make()` for that table before the commit that inserts it, a row read with the query builder or outside any request scope, or another object it places nowhere, such as an entity built in the request and never staged. An object it places elsewhere is refused before this with [`UntrackedRowError`](#untrackedrowerror): an object of another table — loaded, staged, committed or deleted through a repository of it, or made for it with `make()` — as `other-table`, an aggregate root of the table as `tracked-elsewhere`, and a value read off an object the ORM handed out as `value-of-another-object`. A row a commit of this request deleted from the table is refused with `UntrackedRowError` (`deleted-by-commit`) instead. |

```
persisted() was called on a row of table 'users' that the unit of work holds
no record of, so its stored columns are not known: a row made with make()
before the commit that inserts it, or one read with the query builder or
outside any request scope. Call commit() first, then persisted(row).
```

**Resolution:** call `commit()` first. Until then the row's database-filled columns — a generated key, defaults — do not exist, so the stored row's type would be a lie. A row a repository loaded inside a request needs no `persisted()`: it is typed in full already.

### `UncopyableEntityError`

| | |
|---|---|
| `code` | `"database-uncopyable-entity"` |
| Fields | `entityName: string` — the entity's class name |
| Fires when | `copyOf()` meets an entity the ORM hands out — one a repository loaded or one constructed inside a request, an aggregate root or one of its parts — as the value it is asked to copy, or inside a plain object, an array or a `Map`'s values it copies, such as a root's parts placed in a plain DTO. A `Set`'s members, a `Map`'s keys and any other class instance are kept as they are, not looked into — an entity constructed outside any request among them, which is handed back as it is. `copyOf()` copies a row and the values read off it, and a copy of an entity's fields would not be the entity, so nothing is handed back. The message names the class, never a value the entity holds. |

```
copyOf() copies a row and the values read off it, not an entity of class
'Order': a copy of its fields would carry none of its rules and none of its
#private state. Hand its data on as a DTO built from what the entity exposes.
```

**Resolution:** build a DTO from what the entity exposes — its getters, or a read model's answer — and hand that on, or hand on the entity's id and find it again where it is needed.

### `ImmutableColumnChangedError`

| | |
|---|---|
| `code` | `"database-immutable-column-changed"` |
| Fields | `tableName: string`, `entityName: string \| null`, `columnName: string`, `columnKind: ImmutableColumnKind` (a union type from `voltis/database`) — `"primary-key"`, `"generated"` or `"version"`; `isNewObject: boolean` — `true` for a new object holding a version, the one column a new object is refused for, and `false` for a loaded object whose column changed |
| Fires when | A commit finds a staged object whose primary-key, generated or version column was changed by hand since it was loaded, or whose key was emptied; or a new object — a row from `make()`, or an entity whose `toRow()` hands one back — holding a value in its table's version column, whatever the value, `null` included. Refused before any SQL is sent: an UPDATE's `WHERE` comes from the key recorded at load, so a changed key would otherwise write one row's values to another, and the unit of work keeps the version itself — a new row takes it from the column's default, and each commit moves it on. `columnName` is the property the object holds the column under. A staged removal is not refused: its DELETE — or, on a table with the `softDeletes` option, the UPDATE that retires the row — selects the row by the recorded key. |

```
The unit of work cannot write an entity of class 'Order' (table 'orders'): its
primary-key column 'id' changed since it was loaded. A key decides which row
an UPDATE lands on, so it never changes: create a new object with the new key
and remove the old one.
```

```
The unit of work cannot write a row of table 'posts': it is new, and holds a
value in its version column 'version'. A new row takes its version from the
column's default, and each commit moves it on, so the application never
writes it: leave it unset.
```

**Resolution:** leave keys, generated columns and the version as loaded, and a new object's version unset. To change a key, create a new object with the new key and remove the old one. How a version moves is on [ORM — Optimistic locking](./orm/optimistic-locking.md).

### `StaleEntityError`

| | |
|---|---|
| `code` | `"database-stale-entity"` |
| Fields | `reason: StaleEntityReason` (a union type from `voltis/database`) — `"update-affected-no-row"` or `"expected-version-mismatch"`; `tableName: string`; `entityName: string \| null`; `versionChecked: boolean` — whether the version was checked: required by the UPDATE beside the key, or compared by `expectVersion()`, which always checks it |
| Fires when | An UPDATE a commit planned affected no row (`update-affected-no-row`): the row was deleted after this request loaded it, or — on a table with the `versionColumn` option — someone saved it since, through a repository or a query-builder write, which moves the version on too — unless it sets the version itself, which writes that value instead, or runs under `withoutVersioning()`, which leaves the version as it is, so a save of an object loaded before it is not refused ([Writing — Timestamps and versions](./query-builder/writing.md#timestamps-and-versions)). None of the commit's writes stand and nothing is applied: a commit in its own transaction rolls back, a commit inside your transaction rolls back to its savepoint and your transaction carries on, and an UPDATE the commit ran on its own changed nothing. A retirement is the exception: a `remove()` on a table with the `softDeletes` option retires only a live row, so a row retired or deleted since the load is no failure, as a DELETE of a row already gone is none — the object is held as retired, with the values it was loaded with. Or `expectVersion()` found an object at another version than the one its caller saw (`expected-version-mismatch`): someone saved it after the caller saw it. That refusal comes at the call, before any SQL, so nothing was written. Neither message names a version. |

```
Updating an entity of class 'Order' (table 'orders') affected no row: the row
was deleted, or saved by someone else (its version moved on), after this
request loaded it. None of the commit's writes stand, and nothing was applied.
Load it again and reapply the change, or let the caller retry.
```

```
The caller expected another version of an entity of class 'Order' (table
'orders') than the one this request holds: someone saved it after the caller
saw it, so the change asked for was made against a state that no longer
stands. Nothing was written. Show the caller the row as it is now, or let
them retry.
```

**Resolution:** load the row again and reapply the change, or let the caller retry — under optimistic locking, this error is the lock doing its job. For `expected-version-mismatch`, show the caller the row as it is now, with its new `versionOf()`, so they can decide again. At the HTTP boundary the framework's default handler answers it with a generic `409 Conflict`, unlogged; a userland mapping of it runs first ([Exception handling — Database errors](../core-concepts/exception-handling.md#database-errors--404-and-409)). The version round trip, and a 409 in the application's own words, are on [ORM — Optimistic locking](./orm/optimistic-locking.md).

### `CommitSpansConnectionsError`

| | |
|---|---|
| `code` | `"database-commit-spans-connections"` |
| Fields | `reason: CommitSpansConnectionsReason` (a union type from `voltis/database`) — `"staged-writes"` or `"ambient-transaction"`; `connectionNames: readonly string[]` |
| Fires when | One commit would write through more than one connection: the staged writes belong to tables on different connections (`staged-writes` — a staged object with nothing changed has no write and does not count), or the commit ran inside a transaction — a `transactional()` or a `transaction()` callback — on another connection than the writes', with none open on the writes' own connection (`ambient-transaction`). A transaction open on the writes' connection, nested or further out, takes the commit instead: the commit flushes into a read-write one, and one opened with `readOnly: true` refuses it with [`CommitInReadOnlyTransactionError`](#commitinreadonlytransactionerror). Refused before any SQL is sent. |

```
commit() ran inside a transaction on connection 'analytics', but the staged
writes belong to connection 'primary': a commit inside a transaction writes
through that transaction. Open the transactional() on 'primary', or commit
outside it.
```

**Resolution:** one commit is one transaction on one connection. Stage and commit each connection's writes in turn, and open a `transactional()` on the connection the writes belong to.

### `CommitInReadOnlyTransactionError`

| | |
|---|---|
| `code` | `"database-commit-in-read-only-transaction"` |
| Fields | `connectionName: string` — the connection the transaction is open on, which the writes belong to; `side: ConnectionSide` — `"read"` or `"write"`, the side the transaction was opened on: `"read"` when the router sent it to the read side or `db().read` pinned it there, otherwise `"write"`, and a connection with no read side runs both on its one pool |
| Fires when | `commit()` has writes to make inside a read-only transaction open on the connection they belong to: one opened with `readOnly: true`, as every transaction on the read side is, or a `transactional()`, a `transaction()` or a `trx.savepoint(...)` scope inside one, which joins it. The server refuses a read-only transaction's writes to the application's tables, on the primary and on a replica alike, so the commit is refused before any SQL is sent, and its staged writes and waiting callbacks are left as they were. Only the transaction open on the writes' connection counts, nested or further out; a read-only transaction on another connection does not. A commit with nothing to write sends no SQL and is not refused, and one beside a `beginTransaction()` handle open on the connection is refused with [`ManualTransactionOpenError`](#manualtransactionopenerror) first. The mode is read from how the transaction was opened: a commit flushes into one that its own SQL made read-only (`SET TRANSACTION READ ONLY` through `unsafeRaw()`), and the server refuses the writes. |

```
commit() ran inside a read-only transaction on the read side of connection
'primary', where the server refuses writes to the application's tables, so the
commit sent nothing. Stage and commit the writes outside the read-only
transaction, or in a read-write transaction (not one opened through db().read).
```

**Resolution:** when the work means to write, open its transaction without `readOnly: true`, and not through `db().read`. When it needs the read-only snapshot, stage and commit the writes after the read-only transaction ends: a write staged inside it for its connection is dropped at its COMMIT, with a warning on the [`Database` channel](./monitoring.md#the-database-log-channel). See [ORM — The unit of work — Transaction shapes](./orm/unit-of-work.md#transaction-shapes).

### `ManualTransactionOpenError`

| | |
|---|---|
| `code` | `"database-manual-transaction-open"` |
| Fields | `connectionName: string` |
| Fires when | `commit()` has writes to make, or a table repository's `firstOrCreate()` or `updateOrCreate()` is called, while a `beginTransaction()` handle is open, not yet committed or rolled back, on the connection those writes belong to, in the frame running the call or any live parent frame (an in-process command counts its caller's handles). Refused before any SQL is sent, even when a callback transaction is also open on that connection. A handle on another connection or in an unrelated request does not trigger the refusal. |

```
An ORM write was requested while a beginTransaction() handle is open on
connection 'primary' in this request: the unit of work cannot tell whether
its writes belong inside that transaction. Settle the handle first, or
write through transactional(), which the unit of work joins.
```

**Resolution:** settle the handle first, or write through `transactional()`, which the unit of work joins.

### `WriteOrderCycleError`

| | |
|---|---|
| `code` | `"database-write-order-cycle"` |
| Fields | `tableNames: readonly string[]` — the tables in the cycle |
| Fires when | The foreign keys among the tables one commit inserts into — or among those it deletes from — form a cycle, so no table can be written first. A foreign key declared `deferrable initially deferred` is checked at COMMIT and orders nothing, so declaring one key in the cycle that way breaks it. A cycle among tables the commit only updates is never refused: an UPDATE changes no key, so it needs no order. |

```
commit() cannot order the writes for tables 'authors', 'books': their foreign
keys form a cycle, so no table can be written first. Declare one of those
foreign keys deferrable initially deferred, or split the writes over two
commit() calls inside one transactional().
```

**Resolution:** declare one of the foreign keys `deferrable initially deferred`, which moves its check to COMMIT, or split the writes over two `commit()` calls inside one `transactional()`.

### `CommitIntegrityError`

| | |
|---|---|
| `code` | `"database-commit-integrity"` |
| Fields | `tableName: string`, `rolledBack: boolean` — whether the commit's writes were rolled back: `false` when the commit ran a single statement on its own, whose writes stand, or may, so the commit's staged writes were cleared and its callbacks dropped |
| Fires when | The database's answer to a commit statement did not match the plan: rows returned by an INSERT that do not match the keys sent — compared in the form the database stores them, so a key sent spelled another way it reads, an uppercase uuid or an integer with leading zeros, matches — an UPDATE that affected more than one row, or a DELETE that affected more rows than it named; or, from an INSERT the commit ran on its own, a returned row that could not be decoded as the table declares its columns, the decode failure — [`UnrepresentableNumericValueError`](#unrepresentablenumericvalueerror), [`UnrepresentableTemporalValueError`](#unrepresentabletemporalvalueerror) or [`ColumnDecryptionError`](#columndecryptionerror) — being its `cause`. Nothing is applied to the objects in memory. A commit that ran in a transaction is rolled back — its own, or its savepoint inside yours — and its staged writes stay staged; there, a returned row that cannot be decoded propagates as its decode failure, rolled back the same way. A single statement run on its own cannot be rolled back, so the commit's staged writes are cleared and its `afterCommit` callbacks dropped, and a retried `commit()` writes nothing twice. An INSERT whose returned row could not be decoded has run, and its row stands, or may: a temporal cell the driver's type parser refuses hides any error the server sends after the rows, such as a deferred constraint failing at the statement's own COMMIT. Ordinary use reaches this error only through such an INSERT, returning a value its column's declaration cannot read — an `int8` beyond `Number.MAX_SAFE_INTEGER` read `asNumber()`, or a temporal value the datetime primitives cannot represent, such as an `infinity` default; otherwise it guards against a driver, a trigger or a rule changing the rows a statement targets. |

```
commit() was rolled back because the database's answer for table 'orders' did
not match the plan: expected 2 row(s) back from the INSERT, received 1. Nothing
was applied to the objects in memory, and the commit's staged writes stay
staged. Check for a trigger or rule that changes the rows these statements
target.
```

When the commit ran a single statement on its own:

```
commit() ran one statement on its own for table 'orders', and the database's
answer did not match the plan: expected the UPDATE to affect one row, it
affected 2. That statement has taken effect and cannot be rolled back: nothing
was applied to the objects in memory, and the commit's staged writes were
cleared and its afterCommit callbacks dropped, so a retried commit() writes
nothing twice. Check for a trigger or rule that changes the rows these
statements target.
```

When an INSERT the commit ran on its own returned a row that could not be decoded:

```
commit() ran one statement on its own for table 'orders', and the database's
answer did not match the plan: the INSERT returned a row that could not be
decoded as the table declares its columns (this error's cause says why). That
statement has taken effect and cannot be rolled back: nothing was applied to the
objects in memory, and the commit's staged writes were cleared and its
afterCommit callbacks dropped, so a retried commit() writes nothing twice. Check
for a trigger or rule that changes the rows these statements target.
```

**Resolution:** when `cause` is a decode failure, change the column's declaration, or what the table stores, so the row decodes — `asBigInt()`, or the undecoded string, for an `int8` beyond `Number.MAX_SAFE_INTEGER`, and `NULL` rather than an `infinity` default for an open temporal bound; no cast helps, since a commit's INSERT hands its row back as the table declares it. A cell that does not decrypt points at a trigger or a rule rewriting it. Otherwise, look for a trigger or rule that changes the rows the commit's statements target. The check exists so one row's values are never attached to another object. When the statement ran on its own, its writes stand, or may, so never stage the same objects again, which would write them a second time. Once the rows decode, read them again through the repository: a new object's row comes back as a new object built from what is stored, but a read hands back an object the request already holds as it is — an aggregate's owner whose new part the INSERT wrote, say, still holding that part — so call `clear()` before the read, and make any further change through the object it hands back.

### `RelationIntegrityError`

| | |
|---|---|
| `code` | `"database-relation-integrity"` |
| Fields | `relationName: string` — the relation's path from the repository's table, such as `comments.author`; `tableName: string` — the table holding the foreign key; `relatedTableName: string` |
| Fires when | Loading a `belongsTo()` relation found a row whose foreign key points at no row of the related table, live or retired: a key no related row holds in the database, or a NOT NULL key holding null. A related row is matched by what the database stores for it, and the relations nested under it ask with the keys it is stored under, so an unsaved edit to a key of a related row the request holds never trips it. The rows a load starts from — a read's own rows, or those handed to `load()` — are read as they hold them, so an unsaved edit to one's foreign key that names no row does. A key whose row is retired does not trip it: the relation loads `null` for that row, or the retired row through `relation.withTrashed()`. A narrowed relation (`relation.where(...)`) is not checked, since its row need not match. |

```
Loading the relation 'author' found a row of table 'posts' whose foreign key
points at no row of 'users', live or retired. A key the row holds must match a
row: put the missing row back or correct the key, or check the relation's
declared key.
```

**Resolution:** put the missing row back or correct the key, or check the relation's declared key. A foreign key constraint in the database keeps a dangling key from being stored; an unsaved edit that names no row, on a row a load starts from, is corrected in the edit. How a load reads its rows is on [ORM — Relations](./orm/relations.md).

### `UpsertRaceError`

| | |
|---|---|
| `code` | `"database-upsert-race"` |
| Fields | `operation: UpsertOperation` (a union type from `voltis/database`) — `"firstOrCreate()"` or `"updateOrCreate()"`, the upsert that raced; `tableName: string` |
| Fires when | An upsert settled on no row, twice. Each time its statement left the matching row alone — `firstOrCreate()` writes nothing to a row that exists, and `updateOrCreate()` leaves a row that already holds every value — and a concurrent transaction removed that row before the read that followed it found it. |

```
firstOrCreate() on table 'tags' settled on no row, after one retry: a
concurrent transaction kept removing the matching row between the upsert,
which left it alone, and the read that followed. Retry the operation.
```

**Resolution:** retry the operation; the race needs a row being inserted and removed again under it, twice.

### `StagedWritesPendingError`

| | |
|---|---|
| `code` | `"database-staged-writes-pending"` |
| Fields | `stagedWriteCount: number` |
| Fires when | `clear()` is called while writes are staged. `clear()` drops the identity map so a batch loop's objects can go between its commits, but the staged set holds each staged write's object until a commit writes it, so clearing then would let none of them go. |

```
clear() was refused: 3 staged writes have not been committed, and the staged
set holds the objects they belong to until a commit writes them, so clearing
would let none of them go. Call commit() or discard() first.
```

**Resolution:** call `commit()` or `discard()` before `clear()`.

---

## Table install errors

These fire from the commands that create a table for a framework module: `auth:install-tables`, `mail:install-table`, `queue:install-tables` and `session:install-table`.

### `NoCreationSchemaError`

| | |
|---|---|
| `code` | `"database-no-creation-schema"` |
| Fields | `tableName: string` |
| Fires when | The command would create the table, since its name reaches nothing on the connection's search path, but no schema on the search path exists, so a `create table` naming no schema has nowhere to create it: the path names nothing but `$user`, the schema named after the connection's role, and the database has no such schema. A path that names a schema which does not exist is refused with [`SearchPathSchemaMissingError`](#searchpathschemamissingerror) first. Nothing is changed. |

```
The table 'mail_history' cannot be created: no schema the connection's search
path names exists, so there is no schema to create it in. Nothing was changed.
Create the schema, or name one that exists in the connection's searchPath
setting in config/database.ts.
```

**Resolution:** create the schema the search path names first, or set the connection's `searchPath` to schemas that exist ([Configuration](./configuration.md)).

### `SearchPathSchemaMissingError`

| | |
|---|---|
| `code` | `"database-search-path-schema-missing"` |
| Fields | `tableName: string`, `schemaName: string` (the schema the search path names first), `creationSchema: string \| null` (where a `create table` naming no schema would create the table instead, or `null` when no schema on the path can be used) |
| Fires when | The first schema the connection's search path names, `$user` and `pg_temp` aside, is one the connection cannot use: no schema of that name exists, or the connection's role has no USAGE privilege on it. Postgres passes over such a schema without an error, so the table would be created in the next schema on the path, or nowhere. It fires whether or not the table is already installed, and nothing is changed. |

```
The table 'mail_history' was not installed: the connection's search path names
the schema 'app' first, but no schema 'app' exists that the connection can use,
so a 'create table' naming no schema would create it in 'public' instead.
Nothing was changed. Create the schema 'app' (or grant the connection's role
USAGE on it), or change the connection's searchPath setting in
config/database.ts to name the schema the table belongs in first.
```

When no later schema on the path can be used either, the middle of the message reads `and no later schema on the path can be used either, so there is no schema to create it in`.

**Resolution:** create the schema (`create schema app`), grant the role USAGE on it, or correct the connection's [`searchPath`](./connections.md#searchpath) so it names first the schema the table belongs in.

---

## Catching the whole family

The family base makes the catch-all pattern clean:

```typescript
// shared/Interface/Exceptions/DatabaseFailureHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import {
    ConnectionAcquireTimeoutError,
    ConnectionFailedError,
    ConnectionLostError,
    DatabaseError,
    InvalidCursorError,
    RecordNotFoundError,
    StaleEntityError,
} from 'voltis/database';

export class DatabaseFailureHandler extends HttpExceptionHandler
{
    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (
            error instanceof ConnectionFailedError
            || error instanceof ConnectionLostError
            || error instanceof ConnectionAcquireTimeoutError
        )
        {
            // Availability class — the database, not the request, is the
            // problem. Tell the client to come back.
            return context.response
                .json({ error: 'Service temporarily unavailable' }, HttpStatus.SERVICE_UNAVAILABLE)
                .setHeader('Retry-After', '5');
        }

        if (error instanceof InvalidCursorError)
        {
            // A pagination cursor the client sent is unusable — the
            // request, not the database, is the problem. Ask for the
            // first page again.
            return context.response.json({ error: error.message }, HttpStatus.BAD_REQUEST);
        }

        // RecordNotFoundError (with EntityNotFoundError) and
        // StaleEntityError fall through to the framework's generic 404
        // and 409. Everything else — a statement the server refused, a
        // timeout or a lost race that outlived its retries, a call-site
        // bug — falls through to the framework's 500 rather than being
        // dressed up.
        return null;
    }

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        // A bad cursor, a missing row and a conflicting save stay out of
        // the error log, as the framework's default keeps every 4xx out.
        if (
            error instanceof InvalidCursorError
            || error instanceof RecordNotFoundError
            || error instanceof StaleEntityError
        )
        {
            return ExceptionReport.suppress();
        }

        // Database failures stay loud, with the stable code and the
        // stack. Voltis adds no bound value to a message, though the
        // server's own text may quote one.
        return ExceptionReport.error('Database failure', {
            code: error instanceof DatabaseError ? error.code : null,
            error: String(error),
            stack: error instanceof Error ? error.stack : undefined,
        });
    }
}
```

registered on the kernel once:

```typescript
// Illustrative — inside the kernel definition in bootstrap/HttpKernel.ts; assumes the DatabaseFailureHandler above, DatabaseError from voltis/database and ExceptionHandlerMapping from voltis/http.
protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
    { exceptions: [DatabaseError], handler: DatabaseFailureHandler },
];
```

Prototype-chain dispatch means the one mapping receives every subclass — current and future — while more specific mappings, if you add them, win automatically. It receives `RecordNotFoundError` and `StaleEntityError` too, before the framework's default handler: returning `null` from `render()` leaves them the default's generic `404 Not Found` and `409 Conflict`, and what `report()` returns decides whether they are logged, since the default handler never reports an error a handler has reported.

The `InvalidCursorError` branch serves the options form of `paginate()`. The request form — `paginate(context.request, …)` — translates the refusal itself into the client-facing `InvalidCursorException` (a `400` with the code `invalid_cursor`), which the framework's default handler renders, so a route that hands the terminal its request needs no branch here; see [Pagination — Errors](../pagination/errors.md#invalidcursorexception).

---

## Codes at a glance

| Error | `code` |
|---|---|
| `DatabaseConfigMissingError` | `database-config-missing` |
| `DatabaseConfigInvalidError` | `database-config-invalid` |
| `DatabaseEnvInvalidError` | `database-env-invalid` |
| `DatabaseBootCheckFailedError` | `database-boot-check-failed` |
| `DatabaseNotConfiguredError` | `database-not-configured` |
| `UnknownConnectionError` | `database-unknown-connection` |
| `ConnectionFailedError` | `database-connection-failed` |
| `ConnectionLostError` | `database-connection-lost` |
| `ConnectionAcquireTimeoutError` | `database-acquire-timeout` |
| `PoolClosedError` | `database-pool-closed` |
| `DatabaseClosedError` | `database-closed` |
| `QueryExecutionError` | `database-query-failed` |
| `DeadlockDetectedError` | `database-deadlock-detected` |
| `SerializationFailureError` | `database-serialization-failure` |
| `StatementTimeoutError` | `database-statement-timeout` |
| `LockNotAvailableError` | `database-lock-not-available` |
| `UniqueViolationError` | `database-unique-violation` |
| `EmptyResultError` | `database-empty-result` |
| `RecordNotFoundError` | `database-record-not-found` |
| `AmbiguousColumnError` | `database-ambiguous-column` |
| `UnrepresentableTemporalValueError` | `database-temporal-unrepresentable` |
| `UnrepresentableNumericValueError` | `database-unrepresentable-numeric-value` |
| `ColumnDecryptionError` | `database-column-decryption-failed` |
| `SqlCompilationError` | `database-sql-compilation-failed` |
| `SchemaDefinitionError` | `database-schema-definition-invalid` |
| `QueryBuildError` | `database-query-build-invalid` |
| `UnrestrictedWriteError` | `database-unrestricted-write-refused` |
| `LockOutsideTransactionError` | `database-lock-outside-transaction` |
| `StreamIdleTimeoutError` | `database-stream-idle-timeout` |
| `InvalidCursorError` | `database-cursor-invalid` |
| `CursorDirectionError` | `database-cursor-direction` |
| `TransactionAbortedError` | `database-transaction-aborted` |
| `TransactionSettledError` | `database-transaction-settled` |
| `TransactionStreamOpenError` | `database-transaction-stream-open` |
| `SavepointScopeConflictError` | `database-savepoint-scope-conflict` |
| `TransactionOptionsInvalidError` | `database-transaction-options-invalid` |
| `AfterCommitHookError` | `database-after-commit-hook-failed` |
| `EntityNotFoundError` | `database-entity-not-found` |
| `RepositoryDefinitionError` | `database-repository-definition-invalid` |
| `UnitOfWorkUnavailableError` | `database-unit-of-work-unavailable` |
| `CrossRequestEntityError` | `database-cross-request-entity` |
| `RequestOwnedObjectError` | `database-request-owned-object` |
| `UntrackedRowError` | `database-untracked-row` |
| `RowNotPersistedError` | `database-row-not-persisted` |
| `UncopyableEntityError` | `database-uncopyable-entity` |
| `ImmutableColumnChangedError` | `database-immutable-column-changed` |
| `StaleEntityError` | `database-stale-entity` |
| `CommitSpansConnectionsError` | `database-commit-spans-connections` |
| `CommitInReadOnlyTransactionError` | `database-commit-in-read-only-transaction` |
| `ManualTransactionOpenError` | `database-manual-transaction-open` |
| `WriteOrderCycleError` | `database-write-order-cycle` |
| `CommitIntegrityError` | `database-commit-integrity` |
| `RelationIntegrityError` | `database-relation-integrity` |
| `UpsertRaceError` | `database-upsert-race` |
| `StagedWritesPendingError` | `database-staged-writes-pending` |
| `NoCreationSchemaError` | `database-no-creation-schema` |
| `SearchPathSchemaMissingError` | `database-search-path-schema-missing` |

The query-failure family's codes are also published as a closed union type, `DatabaseQueryFailureCode` (from `voltis/database`): `QueryExecutionError` declares its `code` as the union — a typed SQLSTATE subclass IS a `QueryExecutionError`, so the base's type admits the subclass literals — and each subclass narrows to its own literal, keeping `===` and `switch` narrowing intact for code typed against the codes. The union covers the subclasses beside the base: the class-40 retryable pair, the statement timeout, the unavailable lock and the unique violation.

The not-found pair follows the same pattern: `RecordNotFoundError` declares its `code` as `DatabaseRecordNotFoundCode`, which admits `EntityNotFoundError`'s literal beside its own, and the subclass narrows to `database-entity-not-found`.

---

## Related

- [Transactions](./transactions.md) — the aborted-state story behind `TransactionAbortedError`, settlement behind `TransactionSettledError`, and the retry policy the class-40 pair feeds.
- [Database rules](../validation/database-rules.md) — the `.unique()` validation rule whose race `UniqueViolationError` settles, and the rules' own `QueryBuildError` refusals.
- [Values and types](./values-and-types.md#the-value-domain) — the value domain `SqlCompilationError` and `QueryBuildError` hold your values and parameters to, and the lone-surrogate refusal every bind shares.
- [Running queries](./running-queries.md#parameters) — the compile-time rules behind `SqlCompilationError`, and the verbs behind `EmptyResultError` and `AmbiguousColumnError`.
- [Pooling](./pooling.md) — the acquire flow behind `ConnectionAcquireTimeoutError`, and the drain behind `PoolClosedError`.
- [Monitoring](./monitoring.md#the-boot-health-check) — the check behind `DatabaseBootCheckFailedError`.
- [Connections](./connections.md#redaction--targets-never-leak-credentials) — the redacted target form these messages carry.
- [Query builder](./query-builder/index.md) — the pages behind the builder's own error group, [Streaming](./query-builder/streaming.md) behind `StreamIdleTimeoutError`, and [Pagination](./query-builder/pagination.md) behind `InvalidCursorError` and `CursorDirectionError`.
- [Pagination — Errors](../pagination/errors.md) — the `PaginationError` family, and `InvalidCursorException`: the client-facing translation of the two cursor refusals above.
- [Exception handling](../core-concepts/exception-handling.md) — the dispatch system the catch-all example plugs into, and [the default 404 and 409](../core-concepts/exception-handling.md#database-errors--404-and-409) for `RecordNotFoundError` and `StaleEntityError`.
- [ORM — The unit of work](./orm/unit-of-work.md) — staging, the commit and its refusals before any SQL: the behaviour behind the unit-of-work and repository errors.
- [ORM — Where state lives](./orm/where-state-lives.md) — request-owned objects, `copyOf()` and freezing: the behaviour behind `RequestOwnedObjectError`, `UncopyableEntityError` and the freeze `TypeError`.
- [ORM — Table repositories](./orm/table-repositories.md) — finders, keys and not found, `duplicateOf()` and the declaration checks behind `EntityNotFoundError` and `RepositoryDefinitionError`.
- [ORM — Relations](./orm/relations.md) — declaring and loading relations: the behaviour behind `RelationIntegrityError` and the relation refusals of `RepositoryDefinitionError` and `QueryBuildError`.
- [ORM — Optimistic locking](./orm/optimistic-locking.md) — the `versionColumn` option, `versionOf()` and `expectVersion()`: the behaviour behind `StaleEntityError`.
- [Query builder — Soft deletes](./query-builder/soft-deletes.md) and [ORM — Soft deletes](./orm/soft-deletes.md) — the read filter, `withTrashed()` / `onlyTrashed()` and `restore()`, and the `QueryBuildError` refusals that guard them.
- [The domain model — Errors](../core-concepts/domain-model.md#errors) — `DomainModelError` and its subclasses, the domain layer's own family beside this one.
- [Mail — The mail history](../mail/mail-history.md) — `mail:install-table`, one of the commands the table install errors come from.
