# Monitoring

The database never runs silently: reachability is checked and reported at boot, the serve startup box always says something about it, slow queries warn with redacted detail, and every operational event rides one reserved log channel. This page is the operator's view of the module.

---

## The boot health check

At boot — after the config has been [validated](./configuration.md#what-gets-validated-at-boot) — the module runs a liveness check against **every configured connection, one probe per side**. Each probe opens its own throwaway connection, runs one probe statement — `version()` for the banner, `server_version_num` for the version floor — records whether the link is encrypted and how long the round trip took, and closes — the probes never touch the pools.

Each probe runs under a budget: `bootCheckTimeoutMs` (default `3_000`); a probe that exceeds it counts as unreachable with `the boot check timed out after 3000ms` as its detail.

The `database.bootCheck` key — required, stated by every app — decides what a failure means:

| Mode | Sockets at boot | An unreachable connection… |
|---|---|---|
| `'off'` | none | isn't looked for — the box shows each connection as unchecked. |
| `'warn'` | one probe per side | is reported (box line + `warn` log) and **the boot continues**. |
| `'require'` | one probe per side | **aborts the boot** with `DatabaseBootCheckFailedError` naming the connection. |

Choosing for production: `'require'` is right when the app is useless without its database — refusing to boot keeps a broken instance out of the load balancer. `'warn'` is right when the app must come up and serve what it can. The template ships `'warn'`; the choice is deliberately yours.

Boundary notes:

- **Shape is not reachability.** A structurally wrong config fails the boot in *every* mode — `bootCheck` only governs whether an unreachable-but-well-configured database does.
- **Neither is the version floor.** Voltis requires PostgreSQL 18 or later. A probe that reaches a server below that floor — or one whose `server_version_num` cannot be read — reports it as `unsupported`, and the boot aborts with `DatabaseBootCheckFailedError` under `'warn'` and `'require'` alike: the floor is a compatibility contract, not an outage. Only `'off'` skips the probe that would find it.
- **The check is a report, not a gate on use.** Under `'warn'` and `'off'`, queries still attempt real connections when called — a database that was down at boot works the moment it comes back, no restart needed.

---

## The serve startup box

`voltis serve` renders the check's verdict into the startup box — **always at least one `Database` line**, so you never wonder whether the story was simply omitted:

```
Database   primary — PostgreSQL 18.6 — connected (3ms)
Database   primary — unreachable — continuing (bootCheck: warn): connect ECONNREFUSED 127.0.0.1:5432
Database   primary — PostgreSQL 17.6 — unsupported: the server is PostgreSQL 17.6 (server_version_num 170006) — Voltis requires PostgreSQL 18 or later
Database   primary — bootCheck off
Database   not configured
```

A split entry gets one line per side, labelled `primary (read)` / `primary (write)` — the side label only appears when an entry genuinely produced more than one probe. In production, a connected-but-plaintext link gains the ` (unencrypted)` suffix (below).

---

## The production plaintext warning

When `app.environment` is `production` and a connected link is **not** encrypted, the module flags it — in *every* boot-check mode:

- the box line gains the ` (unencrypted)` suffix, and
- a warning lands on the `Database` channel:

```
Database connection 'primary' (write) is UNENCRYPTED in production — configure 'ssl' on the connection (verify-full recommended).
```

The posture is visibility, never friction: an unencrypted production database is loudly visible on every boot, but the framework does not refuse to run — infrastructure where plaintext is legitimate (unix sockets, loopback, a private mesh that terminates TLS elsewhere) exists, and you know yours. See [TLS](./tls.md) for turning encryption on.

---

## Boot-check log lines

Beside the box (which only `serve` renders), the check logs on the `Database` channel:

```
Database connection 'primary' (write) connected — PostgreSQL 18.6 (3ms).                ← info
Database connection 'primary' (write) is unreachable: connect ECONNREFUSED 127.0.0.1:5432   ← warn
Database connection 'primary' (write) is UNSUPPORTED: the server is PostgreSQL 14.2 (server_version_num 140002) — Voltis requires PostgreSQL 18 or later   ← error
```

The levels are chosen for the console channel's defaults: one-shot commands floor console output at `warn`, so a **failure** still surfaces when you run `bun voltis db:probe`-style commands, while the success line stays out of your command output (it remains in the log files, and on the serve console).

---

## Slow-query logging

Off by default; enabled by one config value:

```typescript
// Illustrative — the logging block of config/database.ts
logging: { slowQueryMs: 500 },
```

Every query — verbs, tagged templates, query-builder statements, `unsafeRaw`, failures included — is timed around the driver call. A `stream()` is timed differently: from open to close, as a whole, under the same threshold (below). One that runs strictly longer than the threshold warns on the `Database` channel:

```
Slow query on 'primary' (write): 743ms (threshold 500ms).
```

with a context object carrying `connection`, `side`, `durationMs`, `sql` (the compiled statement text), and `parameterCount` — plus `inTransaction: true` when the statement ran inside a transaction, so a slow statement is attributable to its span at a glance. Statements inside a [`batch()`](./batch.md) are bound like any other and log identically. **Parameter values are never logged** — they carry PII, tokens, and passwords; the statement text plus the count is the redaction line the whole module holds. A slow `unsafeRaw` goes one step further: its `sql` context reads `[unsafeRaw statement — text withheld from logs]`, because on that one path the interpolated values *are* the text. See [Errors](./errors.md) for how the same line is drawn on error messages (and its one server-side caveat).

---

## Transaction signals

Everything a [transaction](./transactions.md) does is observable on the `Database` channel, at levels chosen so the routine stays quiet and the noteworthy surfaces.

**Slow transactions** — the span-level sibling of the slow-query warning, enabled by its own threshold:

```typescript
// Illustrative — the logging block of config/database.ts
logging: { slowQueryMs: 500, slowTransactionMs: 2_000 },
```

A transaction whose begin-to-settlement span exceeds the threshold warns:

```
Slow transaction on 'primary' (write): 2841ms (threshold 2000ms).
```

with `connection`, `side`, `durationMs`, `statementCount`, and `retryCount` — and **never any statement text**: a span-level signal identifies the pool-hogging transaction; the per-statement warning above is where text belongs. A long transaction holds its pooled connection and its locks for the whole span, so this is the "who is hogging the pool" signal. The span is measured **begin to settlement** and the line is emitted before the `afterCommit` / `afterRollback` hooks run — hooks execute after the connection is back in the pool, so a slow hook can never inflate the pool-holding window this warning reports.

**Lifecycle lines at debug** — for tracing a transaction's shape in development (file transports and `-vv` see them; the routine stays out of production noise): `BEGIN` (connection, side, isolation, read-only mode, attempt), savepoint entry, release and rollback (name, depth), settlement (outcome, statement count, span), and each retry (which typed error, the chosen backoff, the attempt numbers). A savepoint scope that rolls back says more at debug: how many `afterCommit` and `afterRollback` hooks it discarded, how many of the unit of work's in-memory undos it ran (`rollbackListenerCount`), the scopes still open inside it that roll back with it (`abandonedSavepoints`), a scope abandoned when the scope around it ended, and a scope that exits without recovery because the transaction is doomed beyond savepoint rollback.

**Warnings that report a problem being handled:**

- **A pinned statement overridden by a transaction** — the first explicit pin that disagrees with the active transaction's side warns (with the statement text and parameter count, so the call site is findable; a slow-path `unsafeRaw` has its text withheld here exactly as in the slow-query log), and later overrides in the same transaction log at debug so a loop cannot flood the channel. A pin that agrees with the transaction's side reports nothing.
- **A leaked manual handle** — a `beginTransaction()` handle still open when its request settles is rolled back, and the warning names the connection and how long the handle was open. A leak is a bug being reported.
- **Retry exhaustion and abandonment** — giving up after the configured attempts (connection, attempt count, time spent), or abandoning a retry because a different failure arrived.
- **The commit ambiguity** — a `COMMIT` interrupted by connection loss warns that the outcome is unknown; see [the transactions page](./transactions.md#commit-rollback-and-the-one-genuine-ambiguity) for why nothing retries or fires hooks there.
- **A savepoint scope that could not recover** — when `ROLLBACK TO SAVEPOINT`, or the `RELEASE SAVEPOINT` after it, fails, a warning names the savepoint and the statement that failed (`failedStatement`); the transaction stays aborted and the original error still propagates.
- **Work the unit of work dropped at a transaction's COMMIT** — writes staged, or callbacks queued, inside a transaction that no `commit()` inside it took; see [Unit-of-work signals](#unit-of-work-signals) below.

**Hook failures at error level** — under the default `"log"` policy, each failing `afterCommit` hook is logged at **error** with the connection, the hook's position in registration order, and the failure's own message; `afterRollback` hook failures log the same way. The transaction's own outcome is never changed by a hook's failure. The record's `error` field carries the hook's own error message, so keep values you would not log out of the errors your hooks throw. The unit of work's after-commit callbacks follow the same policy and log the same line; one run by a `commit()` that had nothing to write, outside any transaction, logs a form with no connection:

```
An afterCommit hook (position 1) on 'primary' failed — the commit stood; remaining hooks continue (afterCommitHookFailure: "log").
An afterCommit callback (position 1) failed after a commit() that had nothing to write; remaining callbacks continue (afterCommitHookFailure: "log").
```

**Failures undoing in-memory state, at error** — when a transaction or a savepoint scope rolls back, the unit of work undoes what it changed in memory inside it — what its commits applied, what its work staged — and, at the transaction's own rollback, lets go of the objects first loaded inside it; and when a transaction's COMMIT is sent it settles what was staged there. A step of either that throws is logged at error — "A rollback listener on 'primary' failed while undoing in-memory state …" or "A commit listener on 'primary' failed while settling in-memory state …" — with `connection`, `rolledBackScope` (`"the transaction"`, or `"savepoint '<name>'"` for a savepoint scope) and `error` for a rollback step, and `connection`, `outcome` (`"committed"`, or `"commit-lost"` when the connection was lost after the COMMIT was sent) and `error` for a commit step; the remaining steps still run, and the message warns that the objects that step covered may no longer match the database.

---

## Unit-of-work signals

The [unit of work](./orm/unit-of-work.md) — what the ORM's repositories load and stage, and what `commit()` writes — reports on the `Database` channel too. Its lines name connections, tables and counts — never a value.

**The request-end report** — when a request scope ends having completed (an HTTP request, a console command), the unit of work warns about work that was lost:

```
The unit of work ended with 1 staged write that was never committed, so nothing staged was written. Call commit() to write staged changes; to drop them on purpose, call discard() and then clear().
The unit of work ended with 1 after-commit callback still waiting, so it never ran: afterCommit() runs a callback after the next commit(), and no commit followed it. Call commit() after queuing a callback, or pass it as transactional()'s afterCommit option.
The unit of work ended with 1 tracked object changed but never staged, so the changes were not written. Stage each object whose changes should be written before committing.
```

- **Staged writes never committed** (`stagedWriteCount`, `stagedWritesByTable`) and **callbacks still waiting** (`waitingCallbackCount`) warn in every environment: a forgotten commit is lost work, and the log line is how it is found.
- **Objects changed but never staged** (`changedObjectCount`, `changedObjectsByTable`) warn outside production — when `app.environment` is anything but `"production"` — and in production only with [`database.orm.warnUnstagedChangesInProduction`](./configuration.md#the-config-file), since the check compares every tracked object at the end of every request.
- **A scope that failed reports nothing** — its work was abandoned on purpose. What counts as a failed scope, and what else the report leaves out, is on [The unit of work](./orm/unit-of-work.md).

**The tracking warning** — once per request scope, in every environment, production included, when the scope tracks more objects than `database.orm.trackedObjectWarningThreshold` (`10_000` by default; `null` turns it off), with `trackedObjectCount` and `threshold`:

```
The unit of work in this request scope tracks 10001 objects, more than its warning threshold of 10000, and holds every one until the scope ends. Walk a large read with chunk(), which releases each batch before the next, or call clear() between the batches of a loop that commits.
```

**Work dropped at a transaction's COMMIT** — a write staged inside a transaction, or a callback queued there, that no `commit()` inside it took is dropped when the transaction's COMMIT is sent, so a later commit can never write it outside the transaction it belongs to. Each warns in every environment, with `connection` and `droppedWriteCount` and `droppedWritesByTable`, or `droppedCallbackCount`; when the COMMIT's answer was lost with the connection, the line reads "ended with its COMMIT lost" in place of "committed". A transaction that rolls back drops such work silently:

```
The transaction on 'primary' committed with 1 staged write that no commit() inside it took, so it was never written and is dropped. Call commit() inside transactional() before its work returns.
The transaction on 'primary' committed with 1 after-commit callback queued inside it that no commit() inside it took, so it never ran and is dropped. Call commit() after queuing a callback, or pass it as transactional()'s afterCommit option.
```

Inside a transaction opened with `readOnly: true`, no `commit()` could have taken the writes — a commit with writes is refused there ([Transactions — Read-only transactions](./transactions.md#read-only-transactions-and-the-read-side)) — so the dropped writes' line names another remedy:

```
The transaction on 'primary' committed with 1 staged write that no commit() inside it took, so it was never written and is dropped. The transaction was read-only, and refuses a commit with writes: stage and commit the write after it ends, or in a read-write transaction.
```

**A commit that lost its connection** — when a `commit()` running in a transaction of its own loses its connection once every statement has run, and its COMMIT may have been sent, whether its writes stand is unknown. The unit of work then clears the commit's staged writes, tracks the objects whose INSERTs answered as stored, and drops the commit's callbacks and events, and warns, with `connection`, `stagedWriteCount`, `trackedInsertCount`, `droppedCallbackCount` and `droppedEventCount`:

```
commit() lost its connection on 'primary' after its writes were sent, so whether they stand is unknown. Its 3 staged write(s) are cleared, so a retried commit() writes nothing twice; 2 inserted object(s) are tracked as stored, so one that never landed fails with StaleEntityError on its next update; 1 afterCommit callback(s) and 1 event(s) were dropped.
```

A lone statement whose connection was lost gives the same line, tracking nothing it inserted.

**A rollback that undoes a write staged outside the transaction** — a `commit()` inside a transaction writes everything staged, whoever staged it, and a rollback does not stage it again, so a retried attempt succeeds without writing it ([The unit of work — What to watch](./orm/unit-of-work.md#what-to-watch)). The rollback warns, once per flush, with `connection`, `undoneWriteCount` and `undoneWritesByTable`:

```
A rollback on 'primary' undid 1 write staged outside the transaction, which a commit() inside it had taken. It is no longer staged, so a retried attempt does not write it, and nothing will until it is staged again. Stage writes inside transactional()'s work.
```

**Work that outlived its request** — a `commit()` still running when its request scope ended warns, with `connection`, `stagedWriteCount`, `droppedCallbackCount` and `droppedEventCount`, and is refused; one still waiting for its turn sent nothing, and is refused without the warning. Its writes are named as they stand: sent and standing, sent inside the transaction around it, or never sent. `transactional()` warns the same way, with `connection` and `transactionOutcome`. And a transaction that commits after the scope settling it has ended drops the hooks the unit of work queued in it, with `connection` and `droppedHookCount`:

```
commit() on 'primary' was still running when its request scope ended. Its 1 staged write(s) were sent and stand, but nothing was applied to the request's objects, and its 0 afterCommit callback(s) and 1 event(s) were dropped. Await commit() before the handler or command returns.
transactional() on 'primary' was still running when its request scope ended. Its transaction was rolled back, and nothing queued in it runs. Await transactional() before the handler or command returns.
A transaction on 'primary' committed after the request scope settling it had ended. Its writes stand, but the unit of work's 2 after-commit hook(s) queued in it, its afterCommit callbacks and events, were dropped. Await the transaction before the handler or command returns.
```

**A failed delivery of an event** — a listener failing once its commit has stood is a failing hook, logged under `afterCommitHookFailure: "log"` as [above](#transaction-signals), with the listener, the event and its failure in the record's `error` field ([Events after a commit](../events/events-after-a-commit.md#when-a-delivery-fails)).

**An earlier object an INSERT stops tracking** — when a commit inserts a row under a key the request had already loaded another object for, because that object's row left the database outside the unit of work, the older object stops being tracked, with `table`:

```
A commit inserted a row of table 'posts' under a key this request had already loaded another object for: the row that object was loaded from had left the database outside the unit of work. That object is no longer tracked.
```

---

## Statement annotations

With `annotations: { enabled: true }` in `config/database.ts`, every statement Voltis sends — the query verbs, tagged templates, the query builder, batches, transaction statements and the cursor a stream holds open — carries a trailing comment in the sqlcommenter form, so `pg_stat_activity.query`, the server log and `pg_stat_statements` name the app and the origin of each statement:

```sql
select "users"."id" as "c0" from "users" where "users"."id" = $1 /*application='Shop%20Backend',framework='voltis%3A<version>',request_id='req-7f3',route='users.show'*/
```

- **`application`** — the app's name, the same value the session's `application_name` carries, so the two agree on who the app is.
- **`framework`** — `voltis:<version>`, so a server log line names the exact framework build that issued the statement.
- **`route`** on the HTTP channel (the matched route's name; an unnamed route contributes nothing), **`command`** on the console channel, or **`job`** on the job channel (the job class's name).
- **`request_id`** — the logger's request id, whenever one is in scope.

Keys are sorted and values are URL-encoded and single-quoted with `'` escaped as `\'`, exactly as the specification says, so no value can close the comment early. Two more rules follow from the specification: a statement that **already contains a comment** (`--` or `/*` anywhere in its text) is never annotated — a trailing `--` would swallow the annotation, and a statement another layer annotated must not carry two — and an error's statement text carries the annotation, because the annotation is part of the statement. Values are names and ids, never data, and an attribute whose serialised value exceeds 256 characters is dropped whole — never truncated, because a cut correlation id looks valid and is not — with a debug line naming the attribute and never its value. The annotation is applied where the statement executes, so the builder's [`toSql()` and `toDebugSql()`](./query-builder/debugging.md) show the compiled statement without it. Off by default, and off is exactly off: the text on the wire is byte-for-byte what the compiler emitted.

---

## The `Database` log channel

`Database` is a reserved framework channel — everything operational rides it: boot-check outcomes, the production plaintext warning, slow queries and slow transactions, the transaction lifecycle and retry lines, leaked-handle and hook-failure reports, the [unit of work's](#unit-of-work-signals) request-end report, tracking warning, dropped work, lost commits and objects an INSERT stopped tracking, pool-maintenance failures (a reaper backfill that could not create, a validation ping that found a corpse), and shutdown-drain stragglers. Streams ride it too, because a stream holds a pooled connection between pulls and must never be invisible to the "who is holding the pool?" question: a **debug** line when a stream opens and another when it closes (batches, rows and the span it was open — never the statement text), a **warn** when a stream's open-to-close span exceeds `logging.slowQueryMs` (text and parameter count, under the same redaction rules as a slow query), a **warn** when the idle watchdog closes a stream that went `streaming.idleTimeoutMs` without a pull, and a **warn** when a stream — or a manual transaction — was still open as its request settled and the framework closed it for you. The stream lines, as they read:

```
Slow stream on 'primary': 12043ms open (threshold 500ms).
A stream on 'primary' went 30000ms without a pull — its cursor is closed and its connection released; the next pull fails with StreamIdleTimeoutError.
A stream on 'primary' was still open when its request settled — closing its cursor and returning the connection to the pool. It had been open for 812ms; finish every stream, break out of it, or close() it before the request ends.
A stream on 'primary' opened after its request had settled — no leak net will close it. Finish or close() the stream yourself, or set 'streaming.idleTimeoutMs' so an abandoned one is reclaimed.
A stream on 'primary' was still open when the transaction reached its own commit or rollback — its cursor is closed and the stream ends there.
```

A cleanup that itself fails — closing a leaked stream, releasing an idle stream's connection, closing a transaction's open stream at settlement — warns once more and names the consequence (the connection is evicted, and its pool heals independently). One more line belongs to shutdown: when the database drain's grace window is clamped to what remains of `app.shutdown.timeoutMs`, a warn names both numbers. Filter or route it like any channel — see [Logging](../logging/index.md). Being reserved, a userland app cannot register its own channel under the same name.

---

## Reading the reports in code

The manager keeps what the operator surfaces render, for health endpoints and diagnostics of your own:

```typescript
import { DB } from 'voltis/database';

const bootCheck = DB.current().bootCheckReport();
// → { kind: 'checked', outcomes: [{ connectionName, side, status,
//      serverVersion, isEncrypted, durationMs, failureDetail }, …] }
//   | { kind: 'check-off', connectionNames: [...] }
//   | { kind: 'not-configured' }
//   | null (before boot completes)

const pools = DB.stats();                      // live pool gauges and counters
const drain = DB.current().shutdownReport();   // totals once a shutdown has run
```

`stats()` is the steady-state monitoring surface — see [Pooling — `stats()`](./pooling.md#stats) for the field-by-field reading guide.

---

## Related

- [Configuration](./configuration.md) — the `bootCheck` / `bootCheckTimeoutMs` keys, both logging thresholds, the `transactions` and `orm` settings, and shape validation vs reachability.
- [Transactions](./transactions.md) — the machinery behind every signal in the transaction section: settlement, retry, hooks, and the leak net.
- [TLS](./tls.md) — answering the `(unencrypted)` suffix: modes, certificates, and the production posture.
- [Pooling](./pooling.md) — `stats()` in depth, maintenance warnings, and the shutdown drain's narrative line.
- [Streaming](./query-builder/streaming.md) — what a stream holds between pulls, the idle watchdog, the leak net, and every stream line on this channel in context.
- [Errors](./errors.md) — `DatabaseBootCheckFailedError` and the family-wide redaction guarantees.
- [Logging](../logging/index.md) — channels, transports, and where the `Database` channel's lines land.
- [The unit of work](./orm/unit-of-work.md) — what the request-end report covers, when a scope counts as failed, and how to abandon work on purpose.
- [Working at scale](./orm/working-at-scale.md) — what to do when the tracking warning fires: `chunk()`, `clear()` and read models.
