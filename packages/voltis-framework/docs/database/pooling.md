# Pooling

Every connection side owns a **framework-managed pool** of physical connections: bounded by `max`, healed at the checkout boundary, swept by a background reaper, and drained gracefully at shutdown. You never manage a physical connection yourself — a verb acquires one, runs, and releases it in a `finally`, failure included. The deliberate long holds are still framework-managed: a `db().transaction(...)` span holds ONE connection from `BEGIN` to settlement and releases it before its hooks run, as does the transaction a unit-of-work `commit()` of two or more statements runs in; a `db().batch(...)` holds one for its statement list (which is what lets a temp-table script keep its session); a manual `beginTransaction()` handle holds one until you `commit()` / `rollback()` — a handle still open when its request settles is rolled back and released by the leak net, with a warning; and a query builder's [`stream()`](./query-builder/streaming.md) holds one from its first pull until the stream is exhausted or closed — the same leak net closes a stream its request abandoned, and the `streaming.idleTimeoutMs` watchdog is the only bound on one that keeps its connection with no request to settle.

The design stance throughout: **heal at the boundaries, never mid-flight**. A dead or expired connection is destroyed when it is *handed out* or *handed back* — an in-flight query is never interrupted by pool housekeeping.

---

## The pool model

- **One pool per side.** An unsplit entry has one pool; a split entry has one for each side, independently sized.
- **Nothing opens eagerly.** The first query on a side opens its first connection. `min` is a *maintained floor after first use*, not a boot-time warm-up — a configured-but-unused pool stays at zero sockets. See [Lazy construction](./connections.md#lazy-construction--configured-is-free-used-is-real).
- **Warm reuse is LIFO.** An acquire prefers the most-recently-released connection — the warmest one — leaving the cold tail to age out via the reaper.
- **Waiting is FIFO.** When the pool is at `max` and nothing is idle, callers queue in arrival order.
- **Pools belong to a process.** The server, each queue worker and each console command run opens pools of its own, so the connections a deployment holds add up across its processes; a queue worker's lease thread holds one more connection, outside any pool. The sums for a deployment with workers are on [Running in production](../queue/production.md).

---

## The settings

The per-pool settings are all optional — each omitted setting falls back to the framework default. The unit convention: operation **timeouts** are milliseconds (`…Ms`); connection **ages** are seconds (`…Seconds`).

| Setting | Default | Meaning |
|---|---|---|
| `min` | `0` | Connections kept open when idle — the floor the reaper maintains after first use. |
| `max` | `10` | Hard ceiling of physical connections (per side). |
| `acquireTimeoutMs` | `10_000` | The full ceiling on one acquire — one deadline minted at entry that the idle walk's validation pings, any connection opened on the caller's behalf, *and* the FIFO wait all spend from. |
| `idleTimeoutSeconds` | `60` | Idle beyond this → retired by the reaper, respecting `min`. |
| `maxLifetimeSeconds` | `1_800` | Retired at the next safe boundary after this age — never mid-query. |
| `validatePingAfterIdleSeconds` | `60` | An acquire pays a validation ping when the connection sat idle longer than this. |

Values layer per setting: the framework defaults, then the entry's `pool`, then the side's `pool` — so a side overriding only `max` keeps the entry's other numbers. The merged result is validated at boot, per side, on paths like `database.connections.primary.pool (read side).max` — see [Configuration](./configuration.md#what-gets-validated-at-boot).

One setting outside the `pool` block also bounds how long a connection is held: `streaming.idleTimeoutMs` closes a `stream()` whose consumer has not pulled within the window and returns its connection — off by default, because cutting off a slow consumer is an operator's decision. See [Streaming](./query-builder/streaming.md#what-a-stream-holds--read-this-before-you-ship-one).

---

## The acquire flow

Every acquire walks the same sequence, spending from **one deadline** minted at entry — `acquireTimeoutMs` bounds the whole walk, never each step separately:

1. **Heal the idle head.** A dead connection (the server closed it, the socket dropped) or one past `maxLifetimeSeconds` is destroyed on the spot, and the walk continues — this checkout-boundary healing is how the pool recovers from server restarts and failovers without a single query being interrupted.
2. **Hand out warm, verify cold.** A recently-used connection is handed out as-is — no per-acquire overhead. One idle longer than `validatePingAfterIdleSeconds` first pays a lightweight ping, **raced against the acquire's remaining window**: a ping that fails *or* cannot answer in time is a failed validation — the connection is destroyed, the failure is reported to maintenance logging, and the walk continues. The race matters because the very socket state the ping exists to catch (a NAT idle eviction, a peer reset, a laptop waking) is one where the probe would otherwise block on TCP retransmission for minutes — it can cost the caller at most the acquire window, never more.
3. **Create under `max`.** Nothing idle and room to grow → a fresh physical connection is opened (and a full [session establishment](./connections.md#session-establishment) runs). The creation races the caller's `acquireTimeoutMs` window — an unreachable host fails the acquire loud at the deadline, never at the operating system's connect timeout minutes later.
4. **Queue at `max`.** The caller waits FIFO for the next release. A waiter later served by a *replacement creation* (after an eviction freed capacity) keeps its original deadline — the creation races the remainder of the same window, never a fresh one.
5. **Fail loud at the deadline.** A caller still waiting after `acquireTimeoutMs` rejects with `ConnectionAcquireTimeoutError`, whose message embeds the live pool snapshot:

```
Acquiring a connection from the 'primary' (write) pool timed out after 10000ms —
10/10 connections in use, 0 creating, 3 callers waiting. Raise pool.max,
reduce query time, or check for connection leaks.
```

The waiting count includes the caller that just timed out — a sole waiter reads `1 callers waiting`, which is the honest picture of the moment the deadline passed. The `creating` count is the other tell: `0/10 connections in use, 1 creating` means the pool was not busy at all — a connection *establishment* stalled, so look at reachability, not capacity.

A connection that finishes opening *after* its caller gave up is not wasted: it serves the next queued waiter, else parks idle for the next acquire — and after a shutdown drain it is closed, never leaked. So `createdTotal` can tick shortly after a timeout, with the new connection appearing under `idle`.

---

## Release

Release is automatic (the verbs release in a `finally` — a *failing* query still returns its connection) and idempotent. On the way back in:

- A connection that died or passed its lifetime mid-use is **destroyed**, and when callers are waiting, a replacement creation starts immediately — attributed to the head waiter: its success resolves that waiter, and a creation *failure* rejects that waiter rather than vanishing into a log.
- A healthy connection goes straight to the head waiter, or back to idle.

A query failure alone does not cost the connection: an SQL error leaves the physical connection healthy and reusable — only *connection-class* failures (the server vanished mid-query) mark it dead, in which case release destroys it and the next acquire gets a fresh one. See [Errors](./errors.md) for the two failure classes.

---

## Session hygiene at release

Postgres session state — temp tables, session-level `SET`s, prepared statements, `LISTEN` registrations, session advisory locks, `SET ROLE` — survives statements, and on a pooled connection it would otherwise survive *release* and leak to the next borrower (the classic symptom: an intermittent `42P07 relation already exists` when two imports share a warm connection). The pool handles this itself, governed by `pool.resetSessionOnRelease`:

- **`"auto"` (the default)** — the framework tracks which connections were actually **dirtied** and resets only those, so clean traffic pays nothing. A connection is marked dirty by: a top-level session-state statement on any verb or tagged template — a non-`LOCAL` `SET`; every `CREATE TEMP`/`TEMPORARY …` spelling (`CREATE OR REPLACE TEMP VIEW …` and `pg_temp`-qualified creations included); `SELECT … INTO TEMP`/`TEMPORARY`/`pg_temp.…`; `PREPARE`; `LISTEN`; `DECLARE`; and the state-removing family (`RESET`, `DISCARD`, `DEALLOCATE`, `UNLISTEN`), because `RESET ALL` / `RESET search_path` / `DISCARD` revert the framework's own post-connect `searchPath` to the *server* default and only the reset's replay restores it — inside transactions included, since a committed transaction's temp table outlives it; every `unsafeRaw()` script; and every non-atomic `batch()`. At release, a dirty connection gets one reset round trip and comes back as freshly established; everything else returns warm untouched.
- **`"always"`** — reset every release: one round trip each, and the belt-and-braces answer to what no static tracking can see — session effects created *inside SQL function calls*, such as `select pg_advisory_lock(…)` or `set_config(name, value, false)`, and *quoted* spellings of the temp-schema qualification (`create table "pg_temp".t` — the scan reads unquoted words only). If your workload takes session advisory locks through plain selects, this mode (or explicit unlocking) is the honest choice.
- **`"off"`** — never reset; session state crossing borrowers becomes the application's own contract.

Typed code can name the modes via the `SessionResetMode` union exported from `voltis/database` (`SessionResetMode.Auto` / `.Always` / `.Off`), exactly like its sibling config unions (`BootCheckMode`, `SslMode`).

The reset itself is `DISCARD ALL` — which wipes every category above in one statement — followed by re-applying a configured `searchPath`, which `DISCARD ALL` would otherwise revert (settings from the connection's startup packet, like `applicationName` and the side's `statementTimeoutMs`, survive it natively). A reset that fails evicts the connection rather than ever returning it with state; transaction-scoped settings never need any of this — `SET LOCAL` and the [transaction options](./transactions.md#options) revert at settlement by themselves.

Two mechanical guarantees keep the reset from ever costing more than its round trip. It is **bounded**: the reset statements carry the connection's `connectTimeoutMs` as a client-side read deadline (the same defence the validation ping uses), so a socket that wedges at release surfaces as a failed reset — and an eviction — instead of a hung release. And the connection stays **owned and counted** for the whole round trip: it shows in `stats().checkingOut`, still counts against `pool.max` (a concurrent acquire queues rather than opening an extra socket), and a shutdown drain waits for it like any outstanding connection.

---

## The reaper

Each pool runs one background sweep on a 10-second interval, started at first use:

- **Idle retirement.** Connections idle beyond `idleTimeoutSeconds` are retired, oldest first, stopping at `min`.
- **Unconditional retirement.** Dead or lifetime-expired idle connections are retired regardless of `min` —
- **Backfill.** — and the pool is then refilled to `min`, so the floor holds with *healthy* connections.
- **Failures are reported, never swallowed.** A backfill creation failure or a close failure is logged as a warning on the `Database` channel; the sweep carries on and retries at the next tick.

The reaper's timer is **unref'd**: it never holds the process open. A one-shot console command that used the database still exits naturally the moment its work (and the [shutdown drain](#the-shutdown-drain)) is done.

---

## `stats()`

`db().stats()` (and `DB.stats()`) returns one live snapshot per side — `{ write, read }`, with `read: null` on an unsplit entry:

| Field | Kind | Meaning |
|---|---|---|
| `size` | gauge | Physical connections the pool currently owns — always exactly `idle + inUse + checkingOut`. |
| `idle` | gauge | Open and waiting for work. |
| `inUse` | gauge | Checked out to a running query — or held by an open `stream()` between pulls — right now. A stream's connection is counted here like any other; nothing in the snapshot attributes it to the stream. |
| `checkingOut` | gauge | Mid-boundary-check: claimed by an acquire whose validation ping is still running, or held by a release whose [session reset](#session-hygiene-at-release) is — a brief window, but still owned and counted against `max`. |
| `creating` | gauge | Connection establishments in flight. Not yet owned (no socket exists until the connect settles), but already claiming capacity against `max`. |
| `waiting` | gauge | Callers queued for a connection right now. |
| `acquiredTotal` | counter | Successful acquires handed to callers, over the pool's lifetime. |
| `createdTotal` | counter | Physical connections ever opened. |
| `evictedTotal` | counter | Connections destroyed by pool *policy* — death, a failed validation ping, idle or lifetime retirement. |

Reading them together tells the sizing story: `waiting > 0` with `size === max` means the ceiling is the constraint; a climbing `evictedTotal` with steady traffic points at server-side kills or an aggressive `maxLifetimeSeconds`. Shutdown closes are deliberate teardown, not evictions — a drain leaves `evictedTotal` untouched.

---

## The shutdown drain

When the application shuts down — a `SIGTERM` to a serving process, or a one-shot command finishing — the Database module's shutdown hook drains **every pool of every connection the app actually reached for**, all pools **concurrently**:

1. **Waiting callers are rejected** with `PoolClosedError` — shutdown does not serve a queue.
2. **Idle connections close immediately.**
3. **Outstanding connections get a grace window** — `shutdownDrainGraceMs`, default 5 seconds; ONE shared window for every pool and every connection collectively, so the total drain time is one window regardless of pool count — to finish and come home: connections running queries, any an acquire had claimed but not yet been handed, and any mid-way through a release-time session reset. The drain completes *early* the moment the last one settles.
4. **Survivors are force-closed** when the window expires — and counted, never hidden. An open `stream()` is a survivor like any other: its pending read fails with [`ConnectionLostError`](./errors.md#connectionlosterror) rather than hanging, and the stream is over.

The grace can never blow the overall shutdown ceiling, twice over: setting `shutdownDrainGraceMs` at or above `app.shutdown.timeoutMs` **fails the boot** (a grace the ceiling could never honour), and at drain time the effective window is **clamped to the budget actually remaining** — the HTTP drain and earlier hooks may have spent most of it — with a `Database`-channel warning naming both numbers when the clamp bites. The database drain is never the step the shutdown watchdog names.

After the drain, the database layer is terminal twice over: an acquire through an already-held connection object rejects with `PoolClosedError`, and requesting any connection — a name never used before shutdown included — rejects at the door with `DatabaseClosedError`, so late work cannot conjure a fresh, never-drained pool on the way down. The drain is idempotent, and pools that were never used cost nothing — no connection was ever opened to close.

The results surface in two places. The serve shutdown narrative gives the drain its own line:

```
✔ Database drained (3ms) — 1 pool(s)
```

— with honest suffixes when the close was not clean (`, 1 in-use connection(s) force-closed, 2 waiting caller(s) rejected`), and a per-pool warning on the `Database` log channel naming any pool that turned callers away. Programmatically, `DB.current().shutdownReport()` returns the same totals: `{ drainedPoolCount, forceClosedCount, rejectedWaiterCount, durationMs }`.

The drain runs inside the framework's ordered shutdown sequence — after the HTTP drain and your `onShutdown` callbacks, so app-level cleanup can still use the database on its way out. See [Graceful shutdown](../system/shutdown.md) for the whole sequence and its time budget.

---

## Related

- [Connections](./connections.md) — what each pooled connection is: session establishment and settings.
- [Configuration](./configuration.md) — where the settings live, and the post-merge boot validation.
- [Read/write splitting](./read-write-splitting.md) — why a side owns a pool, and per-side pool sizing.
- [Transactions](./transactions.md) — the deliberate long holds this page names: the transaction span, the batch list, and the manual handle with its leak net.
- [Monitoring](./monitoring.md) — `stats()` as a monitoring surface, and the maintenance warnings' log channel.
- [Streaming](./query-builder/streaming.md) — the long hold a stream is: one connection from the first pull to the close, the idle watchdog, and what the drain does to an open stream.
- [Graceful shutdown](../system/shutdown.md) — the sequence the drain runs inside.
- [Running in production](../queue/production.md) — how many connections a server and its queue workers hold together, against each server's `max_connections`.
