# Monitoring

The database never runs silently: reachability is checked and reported at boot, the serve startup box always says something about it, slow queries warn with redacted detail, and every operational event rides one reserved log channel. This page is the operator's view of the module.

---

## The boot health check

At boot — after the config has been [validated](./configuration.md#what-gets-validated-at-boot) — the module runs a liveness check against **every configured connection, one probe per side**. Each probe opens its own throwaway connection, runs `select version()`, records whether the link is encrypted and how long the round trip took, and closes — the probes never touch the pools.

Each probe runs under a budget: `bootCheckTimeoutMs` (default `3_000`); a probe that exceeds it counts as unreachable with `the boot check timed out after 3000ms` as its detail.

The `database.bootCheck` key — required, stated by every app — decides what a failure means:

| Mode | Sockets at boot | An unreachable connection… |
|---|---|---|
| `'off'` | none | isn't looked for — the box shows each connection as unchecked. |
| `'warn'` | one probe per side | is reported (box line + `warn` log) and **the boot continues**. |
| `'require'` | one probe per side | **aborts the boot** with `DatabaseBootCheckFailedError` naming the connection. |

Choosing for production: `'require'` is right when the app is useless without its database — refusing to boot keeps a broken instance out of the load balancer. `'warn'` is right when the app must come up and serve what it can. The template ships `'warn'`; the choice is deliberately yours.

Two boundary notes:

- **Shape is not reachability.** A structurally wrong config fails the boot in *every* mode — `bootCheck` only governs whether an unreachable-but-well-configured database does.
- **The check is a report, not a gate on use.** Under `'warn'` and `'off'`, queries still attempt real connections when called — a database that was down at boot works the moment it comes back, no restart needed.

---

## The serve startup box

`voltis serve` renders the check's verdict into the startup box — **always at least one `Database` line**, so you never wonder whether the story was simply omitted:

```
Database   primary — PostgreSQL 18.6 — connected (3ms)
Database   primary — unreachable — continuing (bootCheck: warn): connect ECONNREFUSED 127.0.0.1:5432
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
```

The levels are chosen for the console channel's defaults: one-shot commands floor console output at `warn`, so a **failure** still surfaces when you run `bun voltis db:probe`-style commands, while the success line stays out of your command output (it remains in the log files, and on the serve console).

---

## Slow-query logging

Off by default; enabled by one config value:

```typescript
// config/database.ts
logging: { slowQueryMs: 500 },
```

Every query — verbs, tagged templates, `unsafeRaw`, failures included — is timed around the driver call. One that runs strictly longer than the threshold warns on the `Database` channel:

```
Slow query on 'primary' (write): 743ms (threshold 500ms).
```

with a context object carrying `connection`, `side`, `durationMs`, `sql` (the compiled statement text), and `parameterCount`. **Parameter values are never logged** — they carry PII, tokens, and passwords; the statement text plus the count is the redaction line the whole module holds. A slow `unsafeRaw` goes one step further: its `sql` context reads `[unsafeRaw statement — text withheld from logs]`, because on that one path the interpolated values *are* the text. See [Errors](./errors.md) for how the same line is drawn on error messages (and its one server-side caveat).

---

## The `Database` log channel

`Database` is a reserved framework channel — everything operational rides it: boot-check outcomes, the production plaintext warning, slow queries, pool-maintenance failures (a reaper backfill that could not create, a validation ping that found a corpse), and shutdown-drain stragglers. Filter or route it like any channel — see [Logging](../logging/index.md). Being reserved, a userland app cannot register its own channel under the same name.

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

- [Configuration](./configuration.md) — the `bootCheck` / `bootCheckTimeoutMs` / `logging.slowQueryMs` keys, and shape validation vs reachability.
- [TLS](./tls.md) — answering the `(unencrypted)` suffix: modes, certificates, and the production posture.
- [Pooling](./pooling.md) — `stats()` in depth, maintenance warnings, and the shutdown drain's narrative line.
- [Errors](./errors.md) — `DatabaseBootCheckFailedError` and the family-wide redaction guarantees.
- [Logging](../logging/index.md) — channels, transports, and where the `Database` channel's lines land.
