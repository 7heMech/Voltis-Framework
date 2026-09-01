# Errors

Every failure the Database module can produce extends one family base, **`DatabaseError`** — so a single `{ exceptions: [DatabaseError], handler: ... }` mapping on your `HttpKernel` covers every database failure mode, and `instanceof DatabaseError` is a reliable catch-all in your own code.

The family extends `Error` directly — not `DomainException` or `AppException` — because these are *mechanism* failures (a connection refused, a statement rejected, a pool exhausted), not business-rule violations. They dispatch through the exception system identically; the base only states what kind of failure they are.

Two guarantees hold across the entire family:

- **Voltis never adds parameter values** to any message or log — statement text and parameter *count* only. Values carry PII, tokens, and passwords. One honest caveat: the **server's own message** is embedded verbatim in [`QueryExecutionError`](#queryexecutionerror), and for input-syntax errors (`22P02` invalid input syntax, `22003` out of range, …) Postgres quotes the offending literal in that message — which, with bound parameters, is the parameter value. Handling that must stay value-free branches on `sqlState`, never on message text.
- **Connection targets appear redacted** — `postgres://app_user:***@db.internal:5432/app_production` — whatever the failure.

---

## The family base — `DatabaseError`

| | |
|---|---|
| Extends | `Error` |
| `code` | abstract — every concrete class carries its own stable kebab-case literal |
| `cause` | every constructor accepts `{ cause }`; connection and query errors carry the original driver error there |

The `code` literals are stable API — branch on them (or on `instanceof`) rather than on message text, which is written for humans. The original driver error on `cause` is for programmatic inspection; the framework's own logging reads the redacted fields, never `cause` internals.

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
'default: null' for an app with no database). Copy the template at
'packages/create-voltis/template/config/database.ts' into your app's 'config/'
directory and reboot.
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
| Fields | `connectionName: string` |
| Fires when | `bootCheck: 'require'` and a configured connection was unreachable at boot. |

```
The boot-time database check failed for connection 'primary': connect
ECONNREFUSED 127.0.0.1:5432. 'database.bootCheck' is "require", so the boot
aborts while this connection is unreachable — fix the target, or relax
bootCheck to "warn" if the app must boot without it.
```

**Resolution:** the database, not the config, is the problem — restore reachability, or choose `'warn'` if this app should boot degraded. See [Monitoring — the boot health check](./monitoring.md#the-boot-health-check).

---

## Connection-selection errors

These fire at the point of *use*, when code reaches for a connection the config doesn't provide.

### `DatabaseNotConfiguredError`

| | |
|---|---|
| `code` | `"database-not-configured"` |
| Fields | — |
| Fires when | `database.default` is `null` and something used the default surface — `db()`, a `DB.*` verb, or resolving `DatabaseConnection` from the container. |

```
No database is configured: 'database.default' is null. Point 'database.default'
at one of the entries in 'database.connections' (config/database.ts) before
using db(), DB, or an injected DatabaseConnection.
```

**Resolution:** either the app genuinely has no default database (make the caller use a named connection), or `default` should name one of your entries.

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
postgres://app_user:***@db.internal:5432/app_production — connection refused.
```

**Resolution:** the detail names the step that failed; the target (redacted) names where. Check reachability, credentials, and TLS material in that order.

### `ConnectionLostError`

| | |
|---|---|
| `code` | `"database-connection-lost"` |
| Fields | `targetDescription: string` |
| Fires when | An **established** connection died — the backend was terminated, the server restarted, the network dropped — including mid-query. |

```
The database connection to postgres://app_user:***@db.internal:5432/app_production
was lost — the backend vanished mid-query.
```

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
Database query failed (SQLSTATE 23505): duplicate key value violates unique
constraint "users_email_key" — statement: insert into users (email) values ($1)
— parameters: 1 (values withheld by Voltis).
```

**Resolution:** `sqlState` is the branch point — Postgres SQLSTATE codes are stable and documented (`23505` unique violation, `57014` statement-timeout cancellation, …); the server's message plus the statement text localise the fault. The raw driver error rides `cause`. The suffix states Voltis's own conduct: no bound value is ever appended — but the server's message before it may quote one for input-syntax errors, per the [family caveat](#errors) above.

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

### `EmptyResultError`

| | |
|---|---|
| `code` | `"database-empty-result"` |
| Fields | `sql: string` |
| Fires when | `scalar()` (or a tagged handle's `value()`) promised a single value and the query produced no rows — or a row with no columns. |

```
The query was expected to produce at least one row but produced none —
statement: select balance from accounts where id = $1. Use selectOne()
(Row | null) for reads that may legitimately match nothing.
```

**Resolution:** the message states it — a read that may match nothing belongs on `selectOne()`; `scalar()` is for values that must exist.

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
| Fires when | a temporal column value has no representation in the framework's datetime primitives — Postgres's `infinity` / `-infinity` specials, BC dates (the representable domain starts at year 1), or `time`'s legal `24:00:00`. Failing loud is the point: silently bending the value into a nearby representable one is exactly the corruption the [pinned type map](./values-and-types.md#the-postgres-type-map) exists to prevent. The query rejects; the connection survives. |

```
A Postgres 'date' value cannot be represented by the framework's datetime
primitives: received 'infinity'. The representable domain starts at year 1
and excludes the 'infinity' specials. Cast the column (for example ::text)
to read the raw form, or constrain the stored data to the representable
domain.
```

**Resolution:** cast the column to its raw text form (`::text`) where the special values are meaningful to you, or constrain the stored data. `infinity` bounds are often better expressed as `NULL` with an explicit meaning.

### `SqlCompilationError`

| | |
|---|---|
| `code` | `"database-sql-compilation-failed"` |
| Fields | `parameterName: string \| null` |
| Fires when | A statement failed **client-side, before anything reached the server** — an unmatched or unused `:name`, an `undefined` value or interpolation, `$n` mixed into named mode, an invalid `identifier()`. |

```
Named parameter :tenantId has no matching key in the parameters object.
Keys provided: tenantid, status.
```

**Resolution:** always a call-site bug, and the message names the offending parameter or construct — key *names* only, never values. See [the parameter rules](./running-queries.md#parameters).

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
| Fields | `connectionName: string`, `settledOutcome: "committed" \| "rolled back"` |
| Fires when | Work reaches a handle after its transaction settled — a lazy tagged query consumed after the callback returned, a statement on a spent handle, or a second `commit()` / `rollback()` on a manual handle. |

```
The transaction on connection 'primary' has already settled — it committed.
A transaction handle is single-use: its connection returned to the pool at
settlement, so work reaching the handle now never touches the database. Open
a new transaction for further statements.
```

**Resolution:** consume lazy queries inside the callback, and settle a manual handle exactly once (`try` / `finally`). `settledOutcome` says how the handle ended.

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
| Fields | `connectionName: string`, `hookPosition: number` (1-based, registration order) |
| Fires when | An `afterCommit` hook fails under the opt-in `afterCommitHookFailure: "throw"` policy. Under the default `"log"` policy this class is never thrown — failing hooks are logged at error level and the queue continues. |

```
An afterCommit hook (position 2) on connection 'primary' failed — the
transaction had already COMMITTED, so the database changes are durable and
only the hook's side effects are in doubt (failure attached as cause). Hooks
after it were not run. Thrown because 'afterCommitHookFailure' is "throw";
the default "log" mode reports hook failures at error level instead.
```

**Resolution:** the commit STOOD — treat this as a follow-up failure, not a transaction failure. The hook's own error rides `cause`; hooks after the failing one did not run under `"throw"`.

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

        // QueryExecutionError, SqlCompilationError, EmptyResultError and
        // AmbiguousColumnError are code bugs by the time they escape a
        // handler — fall through to the framework's 500 default rather
        // than dressing them up.
        return null;
    }

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        // Database failures stay loud — the redacted message is safe to log.
        return ExceptionReport.error(`Database failure: ${String(error)}`);
    }
}
```

registered on the kernel once:

```typescript
// bootstrap/HttpKernel.ts — inside the kernel definition
// Illustrative — assumes the DatabaseFailureHandler above.
exceptionHandlers = [
    { exceptions: [DatabaseError], handler: DatabaseFailureHandler },
];
```

Prototype-chain dispatch means the one mapping receives every subclass — current and future — while more specific mappings, if you add them, win automatically.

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
| `EmptyResultError` | `database-empty-result` |
| `AmbiguousColumnError` | `database-ambiguous-column` |
| `UnrepresentableTemporalValueError` | `database-temporal-unrepresentable` |
| `SqlCompilationError` | `database-sql-compilation-failed` |
| `TransactionAbortedError` | `database-transaction-aborted` |
| `TransactionSettledError` | `database-transaction-settled` |
| `TransactionOptionsInvalidError` | `database-transaction-options-invalid` |
| `AfterCommitHookError` | `database-after-commit-hook-failed` |

The query-failure family's codes are also published as a closed union type, `DatabaseQueryFailureCode` (from `voltis/database`): `QueryExecutionError` declares its `code` as the union — a class-40 subclass IS a `QueryExecutionError`, so the base's type admits the subclass literals — and each subclass narrows to its own literal, keeping `===` and `switch` narrowing intact for code typed against the codes.

---

## Related

- [Transactions](./transactions.md) — the aborted-state story behind `TransactionAbortedError`, settlement behind `TransactionSettledError`, and the retry policy the class-40 pair feeds.
- [Running queries](./running-queries.md#parameters) — the compile-time rules behind `SqlCompilationError`, and the verbs behind `EmptyResultError` and `AmbiguousColumnError`.
- [Pooling](./pooling.md) — the acquire flow behind `ConnectionAcquireTimeoutError`, and the drain behind `PoolClosedError`.
- [Monitoring](./monitoring.md#the-boot-health-check) — the check behind `DatabaseBootCheckFailedError`.
- [Connections](./connections.md#redaction--targets-never-leak-credentials) — the redacted target form these messages carry.
- [Exception handling](../core-concepts/exception-handling.md) — the dispatch system the catch-all example plugs into.
