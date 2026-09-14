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

A sibling boot warning holds the same visibility line from the other direction: when a configured ssl mode **promises certificate verification** on a runtime that cannot enforce it (the [Bun-on-Linux limitation](./tls.md#known-runtime-limitation--bun-on-linux)), boot warns on the `Database` channel naming every affected connection side — encrypted, but behaving as `require` until the runtime is fixed.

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
// config/database.ts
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
// config/database.ts
logging: { slowQueryMs: 500, slowTransactionMs: 2_000 },
```

A transaction whose begin-to-settlement span exceeds the threshold warns:

```
Slow transaction on 'primary' (write): 2841ms (threshold 2000ms).
```

with `connection`, `side`, `durationMs`, `statementCount`, and `retryCount` — and **never any statement text**: a span-level signal identifies the pool-hogging transaction; the per-statement warning above is where text belongs. A long transaction holds its pooled connection and its locks for the whole span, so this is the "who is hogging the pool" signal. The span is measured **begin to settlement** and the line is emitted before the `afterCommit` / `afterRollback` hooks run — hooks execute after the connection is back in the pool, so a slow hook can never inflate the pool-holding window this warning reports.

**Lifecycle lines at debug** — for tracing a transaction's shape in development (file transports and `-vv` see them; the routine stays out of production noise): `BEGIN` (connection, side, isolation, read-only mode, attempt), savepoint entry and release (name, depth), settlement (outcome, statement count, span), and each retry (which typed error, the chosen backoff, the attempt numbers).

**Warnings that report a problem being handled:**

- **A pinned statement overridden by a transaction** — the first explicit pin that disagrees with the active transaction's side warns (with the statement text and parameter count, so the call site is findable; a slow-path `unsafeRaw` has its text withheld here exactly as in the slow-query log), and later overrides in the same transaction log at debug so a loop cannot flood the channel. A pin that agrees with the transaction's side reports nothing.
- **A leaked manual handle** — a `beginTransaction()` handle still open when its request settles is rolled back, and the warning names the connection and how long the handle was open. A leak is a bug being reported.
- **Retry exhaustion and abandonment** — giving up after the configured attempts (connection, attempt count, time spent), or abandoning a retry because a different failure arrived.
- **The commit ambiguity** — a `COMMIT` interrupted by connection loss warns that the outcome is unknown; see [the transactions page](./transactions.md#commit-rollback-and-the-one-genuine-ambiguity) for why nothing retries or fires hooks there.

**Hook failures at error level** — under the default `"log"` policy, each failing `afterCommit` hook is logged at **error** with the connection, the hook's position in registration order, and the failure; `afterRollback` hook failures log the same way. The transaction's own outcome is never changed by a hook's failure.

---

## Statement annotations

With `annotations: { enabled: true }` in `config/database.ts`, every statement Voltis sends — the query verbs, tagged templates, the query builder, batches, transaction statements and the cursor a stream holds open — carries a trailing comment in the sqlcommenter form, so `pg_stat_activity.query`, the server log and `pg_stat_statements` name the app and the origin of each statement:

```sql
select "users"."id" as "c0" from "users" where "users"."id" = $1 /*application='Shop%20Backend',framework='voltis%3A<version>',request_id='req-7f3',route='users.show'*/
```

- **`application`** — the app's name, the same value the session's `application_name` carries, so the two agree on who the app is.
- **`framework`** — `voltis:<version>`, so a server log line names the exact framework build that issued the statement.
- **`route`** on the HTTP channel (the matched route's name; an unnamed route contributes nothing) or **`command`** on the console channel.
- **`request_id`** — the logger's request id, whenever one is in scope.

Keys are sorted and values are URL-encoded and single-quoted with `'` escaped as `\'`, exactly as the specification says, so no value can close the comment early. Two more rules follow from the specification: a statement that **already contains a comment** (`--` or `/*` anywhere in its text) is never annotated — a trailing `--` would swallow the annotation, and a statement another layer annotated must not carry two — and an error's statement text carries the annotation, because the annotation is part of the statement. Values are names and ids, never data, and an attribute whose serialised value exceeds 256 characters is dropped whole — never truncated, because a cut correlation id looks valid and is not — with a debug line naming the attribute and never its value. The annotation is applied where the statement executes, so the builder's [`toSql()` and `toDebugSql()`](./query-builder/debugging.md) show the compiled statement without it. Off by default, and off is exactly off: the text on the wire is byte-for-byte what the compiler emitted.

---

## The `Database` log channel

`Database` is a reserved framework channel — everything operational rides it: boot-check outcomes, the production plaintext warning, slow queries and slow transactions, the transaction lifecycle and retry lines, leaked-handle and hook-failure reports, pool-maintenance failures (a reaper backfill that could not create, a validation ping that found a corpse), and shutdown-drain stragglers. Streams ride it too, because a stream holds a pooled connection between pulls and must never be invisible to the "who is holding the pool?" question: a **debug** line when a stream opens and another when it closes (batches, rows and the span it was open — never the statement text), a **warn** when a stream's open-to-close span exceeds `logging.slowQueryMs` (text and parameter count, under the same redaction rules as a slow query), a **warn** when the idle watchdog closes a stream that went `streaming.idleTimeoutMs` without a pull, and a **warn** when a stream — or a manual transaction — was still open as its request settled and the framework closed it for you. The stream lines, as they read:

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

- [Configuration](./configuration.md) — the `bootCheck` / `bootCheckTimeoutMs` keys, both logging thresholds, the `transactions` settings, and shape validation vs reachability.
- [Transactions](./transactions.md) — the machinery behind every signal in the transaction section: settlement, retry, hooks, and the leak net.
- [TLS](./tls.md) — answering the `(unencrypted)` suffix: modes, certificates, and the production posture.
- [Pooling](./pooling.md) — `stats()` in depth, maintenance warnings, and the shutdown drain's narrative line.
- [Streaming](./query-builder/streaming.md) — what a stream holds between pulls, the idle watchdog, the leak net, and every stream line on this channel in context.
- [Errors](./errors.md) — `DatabaseBootCheckFailedError` and the family-wide redaction guarantees.
- [Logging](../logging/index.md) — channels, transports, and where the `Database` channel's lines land.
