# Transactions

A transaction runs your callback on **one pooled connection** for its whole span: `BEGIN` when the callback starts, `COMMIT` when it returns (the return value passes through), `ROLLBACK` when it throws (the error propagates unchanged). Everything else — joining ambiently, savepoints, retry, hooks, the settlement guarantees — builds on that one shape.

```typescript
// Illustrative — assumes a customerId and a total in hand
import { db } from 'voltis/database';

const orderId = await db().transaction(async (trx) => {
    const [order] = await trx.insertReturning<{ id: number }>(
        'insert into orders (customer_id, total) values (:customerId, :total)',
        { customerId, total }
    );

    await trx.insert(
        'insert into order_events (order_id, kind) values (:orderId, :kind)',
        { orderId: order.id, kind: 'placed' }
    );

    return order.id;
});
```

The handle (`trx`) is the connection's full query surface — the verbs, `sql` tagged templates, `identifier()`, and the [query builder's](./query-builder/index.md) entry points (`trx.from(users)`, `trx.insert(users)`, `trx.with(...)`, `trx.merge(...)`, `trx.truncate(...)`) — plus the transaction-only members: `savepoint()`, `afterCommit()` / `afterRollback()`, and `batch()`. It deliberately has **no** `commit` or `rollback`: on the callback path the framework owns settlement, and an early exit is spelt `return` or `throw`. The [manual escape hatch](#manual-transactions--the-escape-hatch) exists for the rare flow a callback cannot express.

`DB.transaction(...)` is the static spelling of the same call, and both work identically on a named connection: `db('analytics').transaction(...)`.

---

## Ambient participation — everything inside joins

Code inside the callback's async graph that uses `db()`, `DB.*`, or a constructor-injected `DatabaseConnection` runs **on the transaction's connection automatically** — no handle threading through repositories or services. A query builder joins the same way, at its terminal: `db().from(users).get()` inside the callback runs on the transaction, and `trx.from(users)` is the explicit spelling of the same thing:

```typescript
import { db } from 'voltis/database';

// Illustrative — assumes an accounts ledger service written over db()/DB.
await db().transaction(async () => {
    await accountsLedger.debit(fromAccount, amount);   // joins ambiently
    await accountsLedger.credit(toAccount, amount);    // same physical transaction
});
```

The scope is the **callback's async subtree**, not the request — so `Promise.all([db().transaction(…), db().select(…)])` never leaks the transaction into the concurrent sibling. What joins, and what doesn't:

- **A service or hand-written repository using any of the three access surfaces joins.** The handle is optional inside the callback; use whichever reads better.
- **The ORM's repositories join for what they run at once, and write staged work only through a commit.** See [The unit of work](./orm/unit-of-work.md) and [The application layer](../core-concepts/application-layer.md) for the full story.
  - **Reads and upserts join.** A [table repository's](./orm/table-repositories.md) or an [aggregate repository's](./orm/aggregate-repositories.md) reads, and a table repository's upserts, run on the table's connection and join a transaction open on it like any `db()` call.
  - **Staged writes reach it only through a commit inside.** Staging runs no SQL. A `commit()` made inside the callback, with its writes on the transaction's connection, writes into a read-write transaction in a savepoint scope of its own (see [one scope at a time](#one-scope-at-a-time)), so its rows stand or fall with the transaction's COMMIT. Inside a read-only transaction such a commit is refused before any SQL ([read-only transactions](#read-only-transactions-and-the-read-side)).
  - **What no commit took is dropped.** A write staged inside the transaction for its connection, which no commit inside took, is dropped when the COMMIT is sent, with a warning on the `Database` channel, and dropped silently when the transaction rolls back.
  - **Another connection's staging stands apart.** A write staged for another connection is not part of the transaction. A `commit()` inside the transaction takes every staged write, so it is refused with [`CommitSpansConnectionsError`](./errors.md#commitspansconnectionserror) while such a write is staged: commit it after the transaction returns, or inside a transaction on its own connection.
  - **`transactional()` opens, `commit()` writes.** In application code, `transactional()` opens the transaction, and a `commit()` inside its work writes into it — or, in one opened with `readOnly: true`, is refused when it has writes to make; `transactional()` itself commits nothing.
- **`Application.callCommand(...)` from inside a transaction joins it** — the command runs in the caller's async graph, so its database work is part of the caller's transaction. Its staging stays its own: the command's unit of work holds what it stages, and only the command's own `commit()` writes it. A command that declares `runsInRequestScope = false` has no unit of work: it still joins the transaction, but its staging verbs are refused with [`UnitOfWorkUnavailableError`](./errors.md#unitofworkunavailableerror) (`no-scope`), and its `commit()` does nothing. See [Where state lives](./orm/where-state-lives.md).
- **A different connection name does not join.** `db('analytics').insert(…)` inside a `primary` transaction is ordinary pooled work (or its own independent transaction) — there are no pretend distributed semantics. A unit-of-work `commit()` whose writes belong to a connection with no transaction open on it, made inside a transaction on another connection, is refused before any SQL with [`CommitSpansConnectionsError`](./errors.md#commitspansconnectionserror): open the transaction on the writes' connection, or commit outside it.
- **Manual handles are not ambient** — `beginTransaction()` wraps no callback, so there is no subtree to scope; its statements participate only through the handle.

**Consume lazy queries inside the callback.** A tagged-template handle is lazy, but it **binds to the transaction it was written in**: a `PendingQuery` created inside the transaction — `trx.sql` and `db().sql` alike — and consumed after it settles throws [`TransactionSettledError`](./errors.md#transactionsettlederror) rather than silently running outside the span it was written in. A handle created *outside* any transaction keeps the consumption-time rule and joins whatever is ambient when it is consumed.

---

## Options

```typescript
import { IsolationLevel, db } from 'voltis/database';

await db().transaction(async (trx) => { /* … */ }, {
    isolation: IsolationLevel.Serializable,  // real SSI
    retries: 3,                              // re-run on deadlock / serialisation failure
    statementTimeoutMs: 5_000,               // transaction-scoped; reverts at settlement
    lockTimeoutMs: 2_000,                    // never wait on a lock beyond this
});
```

Every option is validated loudly before a socket is touched — a bad value, an impossible combination, or an option in the wrong place throws [`TransactionOptionsInvalidError`](./errors.md#transactionoptionsinvaliderror) with a message that teaches the fix. With no options at all, the transaction begins as a single bare `BEGIN` and the session defaults apply.

| Option | What it does |
|---|---|
| `isolation` | `BEGIN ISOLATION LEVEL …` from the honest Postgres set: `IsolationLevel.ReadCommitted`, `RepeatableRead`, `Serializable`. `READ UNCOMMITTED` is deliberately absent — Postgres accepts the phrase but silently runs READ COMMITTED, and an option that lies about its semantics has no place here. |
| `readOnly` | `BEGIN READ ONLY`, **server-enforced**: a statement inside that writes — to any table but a temporary one — fails with the server's own `25006`, never a client-side guess. A unit-of-work `commit()` with writes to make inside one is refused before any SQL instead, since the unit of work knows its commit would write. See [read-only transactions](#read-only-transactions-and-the-read-side). |
| `deferrable` | Legal only with `isolation: IsolationLevel.Serializable` and `readOnly: true` — the one combination Postgres gives it meaning. See [read-only transactions](#read-only-transactions-and-the-read-side). |
| `retries` | Automatic re-runs on deadlock / serialisation failure. See [automatic retry](#automatic-retry). |
| `statementTimeoutMs` / `lockTimeoutMs` / `idleInTransactionTimeoutMs` | Transaction-scoped server settings, applied with `SET LOCAL` semantics: they override any session value for this transaction only and **revert at settlement**, so a pooled session is returned exactly as it was borrowed. Integers in `0 … 2_147_483_647` (the engine's timeout settings are 32-bit); per-call `0` keeps its Postgres meaning — that setting disabled for this transaction. `statementTimeoutMs: 0` is how a legitimately slow `stream()` consumer lifts the one guard that would otherwise end its cursor ([Streaming](./query-builder/streaming.md)); `lockTimeoutMs` is what bounds a locking read's wait ([Locking reads](./query-builder/locking.md#timeouts)). |
| `afterCommitHookFailure` | Per-call override of the hook-failure policy. See [hooks](#hooks--aftercommit-and-afterrollback). |

The app-wide defaults behind `retries`, `idleInTransactionTimeoutMs`, and `afterCommitHookFailure` live in [`database.transactions`](./configuration.md); every per-call option overrides its setting.

---

## Automatic retry

Postgres's optimistic machinery *expects* re-runs: deadlock detection picks a victim, and serialisable isolation reports conflicts as failures the loser should retry against a fresh snapshot. The `retries` option makes that a one-line correctness story:

```typescript
// Illustrative — assumes a sku in hand
import { IsolationLevel, db } from 'voltis/database';

await db().transaction(async (trx) => {
    const stock = await trx.scalar<string>('select quantity from stock where sku = :sku', { sku });

    if (Number(stock) > 0)
    {
        await trx.update('update stock set quantity = quantity - 1 where sku = :sku', { sku });
    }
}, { isolation: IsolationLevel.Serializable, retries: 3 });
```

The behaviour, precisely:

- **What retries:** [`DeadlockDetectedError`](./errors.md#deadlockdetectederror) and [`SerializationFailureError`](./errors.md#serializationfailureerror) only — matched by class, never by message text. `40003 statement_completion_unknown` means *maybe committed* and is never retried.
- **What re-runs:** the **entire callback**, as a fresh attempt — new connection, new `BEGIN`, new ambient scope, new handle. A query builder built inside the callback is simply built again — builders are values, and nothing about one is bound to the attempt that created it. The ORM's objects are not values: the failed attempt's rollback lets go of every object the attempt first loaded through the transaction, so a repository read inside the next attempt builds a fresh object from the row as the database then holds it, while an object the request already held when the attempt began is handed back as it is, with whatever the failed attempt changed on it ([The unit of work — What to watch](./orm/unit-of-work.md#what-to-watch)). Between attempts the framework sleeps a full-jitter exponential backoff: attempt N waits `random(0, min(cap, base × 2^(N−1)))` ms — base 50ms, capped at 1 second.
- **Commit-time failures count.** Serialisable isolation can report a conflict as late as `COMMIT` — that is a clean, retryable failure like any other.
- **Exhaustion rethrows the final error unchanged** — no wrapper class, so `instanceof DeadlockDetectedError` works identically whether retry was on or off — and logs one warning naming the connection, the attempt count, and the time spent.
- **Retry policy belongs to the transaction owner.** Only the outermost transaction retries — a class-40 failure taints the whole physical transaction, so no inner scope could honour the option. An explicit `retries` on a nested `transaction()` call (any value, `0` included) throws the teaching error; the `database.transactions.defaultRetries` setting is consulted only at the outermost scope, so services that compose into callers' transactions inherit the right policy automatically. A unit-of-work `commit()` that sends two or more statements outside any transaction runs them in a transaction of its own, which `defaultRetries` governs like any other outermost transaction; a retried attempt re-sends the same writes, in the same order.

**Why `defaultRetries` ships as `0`:** a retried callback runs twice. That is only safe once side effects live in [`afterCommit` hooks](#hooks--aftercommit-and-afterrollback) — a failed attempt discards its hook queue, so hooks never fire for work that was rolled back. Move side effects into hooks, then opt in.

### Deadlocks — how the victim is chosen

Postgres does not look for a deadlock the moment a lock wait begins. A waiting session checks for a cycle once its wait has lasted the server's `deadlock_timeout` (one second by default), and when the check finds one, Postgres aborts one transaction in the cycle so the others can go on. That transaction fails with SQLSTATE `40P01`, which arrives here as [`DeadlockDetectedError`](./errors.md#deadlockdetectederror) — a class-40 failure, so `retries` (or `defaultRetries`, at the outermost scope) re-runs it against a fresh snapshot, and with retry off it reaches your code unchanged.

Which transaction is aborted depends on timing, and Postgres's own documentation says not to rely on it. A path you would rather not see lose can run with a higher `deadlock_timeout`, so that its sessions check later than a rival waiting at the default, which tilts the choice towards the rival; it guarantees nothing, and it also delays every real deadlock report on those sessions by as long. The setting is an operator's: only a superuser, or a role granted `SET` on it, may change it, so it is set per role (`ALTER ROLE … SET deadlock_timeout = …`) or in the server's configuration. Voltis has no option for it and sends no `SET` for it, so to give one path its own value, give that path a [connection entry](./configuration.md) whose login role carries it, and run the path on that connection. The surer fix is the one under every deadlock: take locks in one consistent order.

---

## Savepoints — partial failure without losing the transaction

Postgres is strict: after **any** error inside a transaction, every further statement fails until rollback. A savepoint scope is the sanctioned way to attempt something fallible and carry on:

```typescript
// Illustrative — assumes an order id in hand
import { db } from 'voltis/database';

await db().transaction(async (trx) => {
    await trx.insert('insert into orders (id) values (:id)', { id });

    try
    {
        await trx.savepoint(async () => {
            await trx.insert('insert into loyalty_awards (order_id) values (:id)', { id });
        });
    }
    catch (awardFailure)
    {
        // The savepoint rolled back — the award is gone, the ORDER is
        // untouched, and the transaction carries on healthy.
    }

    await trx.insert('insert into order_events (order_id) values (:id)', { id });
});
```

- **`trx.savepoint(work)`** enters a savepoint, runs `work`, and releases on success; on a throw it rolls back **to the savepoint** — Postgres's own recovery — and rethrows. The return value passes through; scopes nest naturally. The signature takes **no options at all**: a savepoint cannot retry or change isolation, so what cannot be honoured cannot be asked for.
- **A nested `transaction()` composes as a savepoint automatically.** A service that wraps its own work in `db().transaction(...)` keeps its all-or-nothing promise whether it runs standalone or inside a caller's transaction — the nested callback receives the same handle, and the scope is a savepoint, never a second `BEGIN`. A savepoint you *mean* is still spelt `trx.savepoint(...)`.
- **Nested options must agree.** A nested `transaction()` cannot change the physical transaction it joins: `isolation`, `readOnly`, `deferrable`, the timeouts, and the hook-failure mode must be absent or equal to the transaction's resolved values — a mismatch throws, naming the option and both values.
- **Swallowing a failure inside a scope still exits aborted.** If `work` catches its own statement failure and returns anyway, the scope's state was rolled back with the savepoint — so `savepoint()` throws [`TransactionAbortedError`](./errors.md#transactionabortederror) rather than hand back a value built on work that no longer exists. When the swallowed failure was itself a retryable class-40 error, the scope throws the **cause itself** instead of the wrapper — so a swallowed deadlock still reaches the [`retries`](#automatic-retry) rule exactly like an unswallowed one. Let the failure propagate to the scope boundary; that is what the boundary is for.
- **Deadlocks and serialisation failures pierce every scope.** They taint the whole physical transaction — savepoint recovery cannot clear them — so they propagate to the outermost caller, where `retries` can re-run the unit.
- **A duplicate insert is recovered like any other failure.** A [`UniqueViolationError`](./errors.md#uniqueviolationerror) inside the scope rolls back to the savepoint; catch it around the `savepoint()` call, matched by its `constraintName`, and the transaction carries on.

### One scope at a time

A transaction is one connection with **one savepoint stack**, ordered by statement, so it cannot hold two scopes side by side. While a scope is open, only work started inside it may use the transaction:

- **Work from outside an open scope is refused** with [`SavepointScopeConflictError`](./errors.md#savepointscopeconflicterror) before anything is sent — a statement, a stream's first pull, or another scope, from a sibling under `Promise.all` or from the code that opened the scope without awaiting it. Let through, a sibling's statement would run inside that savepoint and be undone with it although its caller was told it succeeded, and releasing one sibling's savepoint destroys every savepoint opened after it — so two nested `transaction()` calls under `Promise.all` would lose the whole transaction even when neither fails.
- **Await each scope before starting the next.** Per-item savepoints run in a loop, never all at once; plain statements under `Promise.all` stay [legal](#one-connection-serialised-statements) while no scope is open.
- **A scope may not finish while a scope it started is still open.** Releasing it would destroy the inner savepoint under work still running, so it rolls back instead, the inner scope with it, and both report the conflict.
- **The transaction may not commit while a scope is open.** `COMMIT` would keep the scope's unfinished work, so the transaction rolls back and `transaction()` rejects with the conflict; a [manual](#manual-transactions--the-escape-hatch) `commit()` is refused and the transaction stays open, so `commit()` or `rollback()` can follow once the scope is done.
- **A failed scope's unfinished work is refused.** Work a scope started and did not await — a statement, a stream, a new scope, a hook, or a change it makes to the [unit of work](./orm/unit-of-work.md) inside the transaction (staging or `unstage()` of an object on the transaction's connection, a `discard()` that drops such work or a queued callback, `afterCommit()`) — is refused with [`SavepointScopeConflictError`](./errors.md#savepointscopeconflicterror) (conflict `scope-ended`) once that scope has rolled back or been abandoned, so it cannot land in the transaction after the rollback undid the rest; after a scope releases, such work carries on in the scope it returned to. This holds while the transaction is open. Once the whole transaction has begun to settle, such work, from whichever scope, meets the rules for [work that outlives the transaction](#concurrency-corners) instead: an ambient `db()` call it makes runs outside the transaction, and a change it makes to the unit of work that would belong to the transaction is refused with [`TransactionSettledError`](./errors.md#transactionsettlederror). So await everything a scope starts.
- **The unit of work's flush makes work wait instead.** A unit-of-work `commit()` inside a read-write transaction open on its writes' connection writes in a savepoint scope of its own. Work from outside that scope — a sibling's statement under `Promise.all`, a stream's first pull, another scope — waits until the flush has released or rolled back, rather than being refused, and then meets the rules on this list as they stand at that moment. The flush runs only its own statements and never waits on anything outside it, so the wait always ends. Scopes you open yourself keep the refusal. Inside a read-only transaction a commit with writes opens no savepoint: it is refused before any SQL ([read-only transactions](#read-only-transactions-and-the-read-side)).

```typescript
import { db } from 'voltis/database';

// Illustrative — assumes `items` and their `id`s
await db().transaction(async (trx) => {
    const failedItemIds: number[] = [];

    for (const item of items)
    {
        try
        {
            await trx.savepoint(async () => {
                await trx.insert('insert into loyalty_awards (item_id) values (:id)', { id: item.id });
            });
        }
        catch
        {
            // This item's award rolled back; the others carry on.
            failedItemIds.push(item.id);
        }
    }

    // Promise.all(items.map((item) => trx.savepoint(...))) would be
    // refused: the second scope would open inside the first's savepoint.
});
```

---

## Aborted-state honesty

The classic mistake is catching a statement failure and carrying on:

```typescript
// Illustrative — assumes an email in hand
import { db } from 'voltis/database';

await db().transaction(async (trx) => {
    try
    {
        await trx.insert('insert into users (email) values (:email)', { email });
    }
    catch
    {
        // "log it and carry on" — but the transaction is now aborted
    }

    await trx.select('select 1');   // throws TransactionAbortedError
});
```

Postgres has already aborted the transaction; every further statement would fail with the server's raw `25P02`. The managed path surfaces that state honestly instead: the next use of the handle throws [`TransactionAbortedError`](./errors.md#transactionabortederror) **carrying the original failure as `cause`** — so the error you see explains what actually went wrong, and its message teaches both remedies (let the callback throw, or structure the fallible step as a `savepoint()` scope). The raw `25P02` never reaches your code through the managed path.

**Swallowing the failure and returning changes nothing.** If the callback catches a statement failure and returns without touching the handle again, the framework still refuses to commit: Postgres answers `COMMIT` inside an aborted transaction with a *silent rollback and no error*, so an unguarded commit would report success — and fire `afterCommit` hooks — for work the server discarded. Instead the transaction settles as rolled back, the `afterRollback` hooks run, and `transaction()` rejects with `TransactionAbortedError` carrying the swallowed failure as `cause`. When the swallowed failure was itself a retryable class-40 error, the cause is what surfaces — so a swallowed deadlock retries (or exhausts) exactly like an unswallowed one.

**The refusal holds under concurrency too.** A statement fired without `await` — the losing arm of a `Promise.race`, for example — can still be queued when the callback returns, and its failure then aborts the transaction *while COMMIT is already waiting in the [execution queue](#one-connection-serialised-statements)*. The terminal statement re-checks the aborted state at its own turn: `ROLLBACK` goes in COMMIT's place, the span reports rolled back, and the same rules as above apply — hooks follow the honest outcome, and a retryable cause retries.

A connection-class failure (socket death, a terminated backend) aborts beyond every recovery: there is no session left to roll back, the framework skips the pointless `ROLLBACK`, and the pool evicts and replaces the dead connection. That skip is reserved for **this transaction's own** session being gone — a `ConnectionLostError` from a *different* connection merely passing through the callback leaves this session healthy, and it still gets a real `ROLLBACK` before its connection returns to the pool.

---

## Hooks — `afterCommit` and `afterRollback`

Side effects that must only happen once the transaction is real — an email sent at once, cache invalidation, event publishing — belong in hooks. A job and a queued mail need none: queued inside a transaction, each already stands or falls with it ([Queueing](../queue/queueing.md), [Mail and transactions](../mail/mail-and-transactions.md)).

A mail's `send()` called inside a transaction is refused with `MailInTransactionError`, since the mail would go out whatever the transaction did next. Queue the mail with `queue()` there, or send it from an `afterCommit` hook, as below:

```typescript
// Illustrative — assumes an order id and its customer's address in hand, an
// OrderConfirmationMail of your own, and metrics of your own
import { db } from 'voltis/database';
import { Mail } from 'voltis/mail';

await db().transaction(async (trx) => {
    await trx.insert('insert into orders (id) values (:id)', { id });

    trx.afterCommit(async () => {
        await Mail.to(customerEmail).send(OrderConfirmationMail, { orderId: id });
    });

    trx.afterRollback(() => {
        metrics.increment('orders.rolled_back');
    });
});
```

- Hooks belong to the **physical transaction**: registered from any nested scope, they ride the outermost commit — a savepoint release is not durability. A savepoint scope's rollback fires nothing; the caller that caught the inner error already knows.
- **Hooks follow the work.** A hook belongs to the scope whose code registered it, so a hook registered *inside* a savepoint scope that rolls back is discarded with the scope — `afterCommit` and `afterRollback` alike, released inner scopes included — because its work no longer exists. Registering a hook from outside an open scope is allowed, unlike a statement there, and the hook belongs to the scope the registering code runs in. The one exception is a scope pierced by a doom the savepoint cannot recover (a class-40 failure, a lost connection): there the *whole transaction* rolls back as one unit, so every surviving `afterRollback` hook fires at the terminal rollback, scope-registered ones included.
- They run **after the connection is back in the pool** (a slow hook must never hold a pooled connection), sequentially, in registration order, awaited — async hooks are first-class. The settle log line is emitted before the hooks run, so the span it reports measures the transaction, never the hooks.
- **Retry-aware by construction:** each attempt collects its own queue, and a failed attempt's queue is discarded with its rollback. Only the surviving attempt's hooks run — which is exactly why side effects in hooks make `retries` safe. The scope discard above is the same rule at savepoint granularity.
- `afterRollback` hooks run even when the `ROLLBACK` statement itself fails on the wire (the connection is evicted; the server rolls the transaction back with the dying session) — the transaction ends rolled back either way, so compensation hooks keep their claim to run.

What a failing `afterCommit` hook does is the `afterCommitHookFailure` policy — a [config setting](./configuration.md) with a per-call override:

- **`"log"` (the default):** each failing hook is logged at error level on the `Database` channel, the remaining hooks still run, and `transaction()` resolves normally — the commit stood, and one broken follow-up neither hides the others nor un-happens the transaction. The honest caveat: under this mode a resolved `transaction()` proves the COMMIT, not the follow-ups.
- **`"throw"`:** the queue stops at the first failing hook and surfaces [`AfterCommitHookError`](./errors.md#aftercommithookerror) with the hook's failure as `cause` — for apps that must gate on hook success. The commit still stood; the error says so.

An `afterRollback` hook that throws is always logged and never masks the transaction's own error — a throw mode there would bury the failure that actually rolled the transaction back, so none exists.

The same policy governs the [unit of work's](./orm/unit-of-work.md) after-commit callbacks. A callback queued with `afterCommit()` waits for the next `commit()`. Outside any transaction, that commit runs its callbacks once its writes stand, under `database.transactions.afterCommitHookFailure`; inside a transaction, it hands them to the transaction as `afterCommit` hooks, so they run after its COMMIT and follow its mode, the per-call option included. `transactional()`'s `afterCommit` option is queued the same way, as an `afterCommit` hook of the transaction its work runs in, so it runs once, after the outermost COMMIT. So are a commit's domain events and the events declared on a commit or on `transactional()`: each delivery is a hook, and a listener's failure is a failing hook ([Events after a commit](../events/events-after-a-commit.md#when-a-delivery-fails)). `db().transaction()` takes no `events` option, since this layer knows nothing of events; dispatch from its `afterCommit()` hook instead.

---

## One connection, serialised statements

Everything inside a transaction runs on one physical connection, and the Postgres wire protocol runs one statement at a time per session. The handle owns an internal execution queue: statements — ambient and explicit alike — run strictly one at a time, in arrival order. `Promise.all` over statements inside a callback is therefore *legal but serialised*: correct results, no corruption, and none of the parallelism `Promise.all` usually implies — one session simply cannot run two statements at once. Savepoint scopes are the exception: while one is open it owns the transaction, so `Promise.all` over scopes, or a statement beside an open one, is refused — or, beside the unit of work's flush, waits for it — see [one scope at a time](#one-scope-at-a-time). The queue is also what makes the aborted-state guards race-free: a statement queued behind a failing one observes the abort and throws the typed error instead of hitting the server's `25P02`.

### One cursor per transaction

A `stream()` opened on the transaction holds a server-side cursor on that one connection, and while it is open the session runs nothing else: any other statement — a verb, a tagged handle, a second `stream()` at its first pull — throws [`TransactionStreamOpenError`](./errors.md#transactionstreamopenerror) rather than interleave with the cursor. Finish the stream, or `close()` it, before the next statement. Settlement does not wait for you: `COMMIT`, `ROLLBACK` and a savepoint's own control statements close a still-open stream's cursor first and drop the rows it had already fetched, so its next pull throws `TransactionSettledError` (or `TransactionAbortedError`) instead of draining a buffer in silence — with a warning on the `Database` channel naming the boundary that ended it. See [Streaming — streams inside a transaction](./query-builder/streaming.md#streams-inside-a-transaction).

---

## Read-only transactions and the read side

- `readOnly: true` issues `BEGIN READ ONLY`, and the **server** enforces it: a write inside — to any table but a temporary one — fails with `25006`, a locking read (`lockForUpdate()` and its siblings) included, since a row lock is a write to the server. A locking read *outside* any transaction is refused before it runs, with [`LockOutsideTransactionError`](./errors.md#lockoutsidetransactionerror); see [Locking reads](./query-builder/locking.md#a-lock-needs-a-transaction).
- **A unit-of-work `commit()` with writes is refused inside one**, before any SQL, with [`CommitInReadOnlyTransactionError`](./errors.md#commitinreadonlytransactionerror), naming the connection and the side the transaction was opened on — anywhere inside it, a `savepoint()` scope included, and in a `transactional()` or `transaction()` nested inside it, which joins it. It is the transaction open on the writes' connection that decides, wherever it sits, never a read-only one on another connection. See [The unit of work — Transaction shapes](./orm/unit-of-work.md#transaction-shapes).
- **The refused commit's work stays as it was.** Its staged writes and waiting callbacks are left in place; a write staged inside the read-only transaction is then dropped at its COMMIT, with a warning ([Monitoring — Unit-of-work signals](./monitoring.md#unit-of-work-signals)), so stage and commit the writes after it ends, or in a read-write transaction. A commit with nothing to write sends no SQL and is not refused, and one beside an open `beginTransaction()` handle on the connection meets [that refusal](#manual-transactions--the-escape-hatch) first. Only `readOnly: true` counts: a transaction its own SQL makes read-only (`SET TRANSACTION READ ONLY` through `unsafeRaw()`) is written into, and the server refuses the writes.
- On an unpinned connection a read-only transaction is read-natured and routes accordingly — including sticky pulling it to the write side after the request has written, which is correct: the snapshot then includes the request's own writes.
- The replica reporting shape is the pin plus the mode, and requiring both is deliberate — a write-mode transaction on a replica is a lie the validation rejects before any socket:

```typescript
import { db } from 'voltis/database';

const totals = await db().read.transaction(async (trx) => {
    return await trx.select('select day, sum(total) from orders group by day');
}, { readOnly: true });
```

- `deferrable: true` (serialisable + read-only, on the primary) is the long-report setting: the transaction waits for a snapshot guaranteed free of serialisation conflicts, then runs with zero `40001` risk and zero SSI bookkeeping cost — the sanctioned way to run a heavy analytical read inside serialisable traffic.
- One caveat with a read/write split: hot-standby replicas cannot run SERIALIZABLE — `isolation: IsolationLevel.Serializable` on the read side fails at `BEGIN` with the server's own error. Topology is the server's truth, not the validator's.

**Inside a transaction, the transaction outranks a pin.** An explicit `db().read.select(…)` in the callback joins the transaction rather than escaping to a replica — a replica read mid-transaction would silently return data that ignores the transaction's own uncommitted writes. The override is announced (a warn-once report on the `Database` channel; a pin that agrees with the transaction's side reports nothing), and a genuine mid-transaction replica read stays expressible with a second connection entry pointing at the replica. See [read/write splitting](./read-write-splitting.md#how-queries-route).

---

## Commit, rollback, and the one genuine ambiguity

- `COMMIT` succeeding settles the transaction; the callback's return value resolves `transaction()`.
- `COMMIT` failing with a deadlock or serialisation failure means the server already rolled back — a clean, [retryable](#automatic-retry) failure.
- `COMMIT` interrupted by **connection loss** — sent, with its answer lost — is the one genuinely ambiguous outcome: the commit may or may not have become durable — the acknowledgement is what was lost. This is never retried (retrying could apply the work twice), surfaces as [`ConnectionLostError`](./errors.md#connectionlosterror), runs **neither** hook queue (durability unproven in both directions), and logs a warning stating that the outcome is unknown.
- A connection already gone **before** `COMMIT` is sent — a terminated backend, an [`idleInTransactionTimeoutMs`](#options) expiry — leaves nothing ambiguous: there is no server session left to commit, so `COMMIT` is never sent, the transaction settles rolled back, the `afterRollback` hooks run, and the same `ConnectionLostError` surfaces.
- A `ROLLBACK` that itself fails is logged and **never masks the callback's error** — the failure that caused the rollback is the one you see.
- **A connection never returns to the pool dirty.** Any failed terminal statement marks the connection dead before release, so a possibly-still-in-transaction session (holding locks, with un-reverted transaction-scoped settings) is evicted and replaced rather than handed to the next caller.

---

## Manual transactions — the escape hatch

`beginTransaction()` returns a handle whose settlement is yours:

```typescript
// Illustrative — assumes an order id in hand
import { db } from 'voltis/database';

const trx = await db().beginTransaction();

try
{
    await trx.insert('insert into orders (id) values (:id)', { id });
    await trx.commit();
}
catch (error)
{
    if (trx.isSettled === false)
    {
        await trx.rollback();
    }

    throw error;
}
```

Reach for this **only when the callback shape genuinely cannot express the flow** — settlement decided across method boundaries, or interleaved with non-database awaits the callback cannot wrap. If that happens somewhere ordinary, it is probably an API gap worth reporting. The rules:

- The handle is the callback handle's full surface — verbs, templates, `savepoint()`, `batch()`, hooks — plus `commit()`, `rollback()`, and an `isSettled` read.
- **Settlement is exactly-once.** A second `commit()` or `rollback()` throws [`TransactionSettledError`](./errors.md#transactionsettlederror) naming how the handle settled — and a spent handle always reports *that* it settled, even when the transaction had aborted first: settled outranks aborted.
- `commit()` on an **aborted** transaction is refused with `TransactionAbortedError` — the server would roll it back anyway, and a commit that silently rolls back would lie. The refusal does not settle the handle: `rollback()` is still valid — and the right call — after a failure. Every path through your code belongs in `try` / `finally`. One concurrency nuance: when the aborting statement was still *queued* at the moment `commit()` was called (fired without `await`), the refusal happens inside the execution queue — `ROLLBACK` goes in COMMIT's place, so the handle **is** settled, and a later `rollback()` reports the outcome via `TransactionSettledError` instead of settling again.
- `beginTransaction()` while a transaction is already active on the same connection is refused — the callback API owns composition (a nested `transaction()` becomes a savepoint scope), and a manual handle whose `commit()` secretly meant "release a savepoint" would give the verb two meanings.
- **A unit-of-work `commit()` is refused beside an open handle.** While a `beginTransaction()` handle is open on a connection in the frame running the commit, or in a frame it was opened inside (a command called in-process counts its caller's handles), a `commit()` with writes for that connection is refused before any SQL with [`ManualTransactionOpenError`](./errors.md#manualtransactionopenerror): a manual handle is not ambient, so the commit's writes would not be part of its transaction. The handle is checked before the transaction the commit runs in, so a commit beside one, inside a read-only transaction on that connection, meets this refusal rather than [the read-only one](#read-only-transactions-and-the-read-side). Settle the handle first, or open the work with `transaction()` or `transactional()` instead.
- **A repository upsert is refused beside an open handle.** A table repository's `firstOrCreate()` and `updateOrCreate()` throw [`ManualTransactionOpenError`](./errors.md#manualtransactionopenerror) before any SQL while a `beginTransaction()` handle is open on the table's connection in the current frame or any live parent frame. The refusal applies even when a callback transaction is also open on that connection. Settle the handle first, or run the upsert inside `this.transactional()` or a `db().transaction()` callback ([ORM — Upserts](./orm/upserts.md#where-the-write-runs)).
- `ManualTransactionOptions` is every transaction option except `retries` — there is no callback to re-run, so the type cannot express the lie.

### The leak net

The callback API cannot leak — settlement is built in. An abandoned manual handle is the real hazard: it holds a pooled connection in an open transaction, with its locks, indefinitely. The nets, layered:

- **Inside a request, a console command run or an attempt at a job**, every open manual handle is registered with the request. If the request settles with the handle still open, the framework **rolls it back, returns the connection to the pool, and logs a warning** naming the connection and how long the handle was open — a leak is a bug being reported, not a convenience being provided. This covers buffered HTTP responses (settlement at handler return), streamed responses (settlement when the stream ends), and console commands (settlement when the command's run ends). Work run through `container.runInScope()` has the same net, which sweeps its open handles when the work returns or throws.
- **Outside any request scope** — `serve`'s own bootstrap, boot hooks, a command that declares `runsInRequestScope = false` (even one called in-process from a request), out-of-band work without a frame — there is no settlement moment to hook. The deep net is the server's own: set `database.transactions.idleInTransactionTimeoutMs` and Postgres terminates a session idle inside a transaction that long; the framework classifies the termination as connection loss and the pool heals. It ships off (`null`) — terminating sessions is an operator's decision, never sprung on workloads with legitimately long transactions.

---

## Transactions and the request lifecycle

- **HTTP handlers, jobs, and console commands that run in a request scope**: transactions work identically on every channel — same ambient scoping, same sticky integration, same leak net at their respective settlement moments. A command declaring `runsInRequestScope = false` is frameless work, below.
- **Streamed responses**: a handler that returns a streamed response has already returned — its transaction settled before the producer's lazy start runs. A streaming producer that wants a transaction **opens its own inside the producer**; ambient scoping is graph-local, so that works exactly like anywhere else.
- **Frameless work** (the `serve` command's own code, boot hooks): transactions work — ambient scoping needs no request frame. Sticky and the leak net are request-scoped conveniences and quietly do nothing there. The unit of work needs a request scope: frameless, staging is refused with [`UnitOfWorkUnavailableError`](./errors.md#unitofworkunavailableerror) (`no-scope`), and `commit()` returns without writing anything. See [The unit of work](./orm/unit-of-work.md).
- **Shutdown**: an in-flight transaction holds an in-use pooled connection, so the graceful drain gives it the configured grace window; past that, the force-close ends it as a connection loss and the server rolls back — atomicity is the mechanism's own guarantee. After database shutdown, `transaction()` fails at the door exactly as queries do.

### Concurrency corners

- `Promise.all` of two **top-level** `transaction()` calls is two independent transactions on two connections — legal, and the classic self-deadlock shape when both lock the same rows in opposite order. The server detects the cycle, one side loses as a typed `DeadlockDetectedError`, and `retries` is the remedy. Unit-of-work commits inside them keep it so: a commit in one never waits for a commit in the other ([The unit of work — `commit()`](./orm/unit-of-work.md#commit)).
- `Promise.all` of nested scopes **inside one transaction** — per-item `savepoint()` calls, or nested `transaction()` calls — is refused instead: one savepoint stack cannot hold them side by side. See [one scope at a time](#one-scope-at-a-time).
- A transaction holds pool capacity for its whole span. Heavy transactional concurrency under a small `pool.max` is an acquire-queue question — the pool's own [timeout diagnostics](./pooling.md) name it when it bites.
- A `stream()` created inside a transaction but first pulled after the transaction settled runs pooled, outside it, and outside the request's leak net if the request has settled too — the `Database` channel warns that no leak net will close it. Consume streams inside the callback that created them; see [Streaming](./query-builder/streaming.md#nothing-happens-until-the-first-pull).
- Work the callback, or a scope inside it, started and did not await keeps running once the transaction has begun to settle — after a COMMIT and after a ROLLBACK alike, and a failed attempt's leftover work while the next attempt runs. An ambient `db()` call it makes runs pooled, outside the transaction, as such a stream does, while a change it makes to the unit of work that would belong to the transaction — a staging, an `unstage()`, a `discard()`, an `afterCommit()` or a `commit()` — is refused before anything changes, with [`TransactionSettledError`](./errors.md#transactionsettlederror) (`work: "unit-of-work change"`), naming the connection and how the transaction settled; the rows of a repository read or an upsert it started are refused the same way (`work: "tracked read"`) when they come back after that point, since the statement ran inside the transaction. A job it queues is refused too (`work: "queue push"`), since it came too late to stand or fall with the transaction, and so is work a framework module holds for the COMMIT, such as the event for a user `Auth.createUser()` inserted (`work: "after-commit work"`). Which calls count, and what stands apart, is on [The unit of work — Work a settled transaction left running](./orm/unit-of-work.md#work-a-settled-transaction-left-running); work that opens a transaction of its own stages into that one. Await everything the callback starts.

---

## Configuration and observability

The app-wide defaults live in [`config/database.ts`](./configuration.md): `database.transactions` (`defaultRetries`, `idleInTransactionTimeoutMs`, `afterCommitHookFailure`) and `database.logging.slowTransactionMs`. Every transaction emits debug-level lifecycle lines on the `Database` channel, slow transactions warn with their span and counts (never statement text), and the pin-override, leak, and hook-failure reports are documented with the other signals in [Monitoring](./monitoring.md), beside the unit of work's warnings when a transaction commits with staged writes or callbacks no commit inside it took.

---

## Related

- [Batch statements](./batch.md) — a statement list with the same atomicity story; an atomic batch IS a transaction, and `trx.batch()` is a savepoint-scoped list.
- [Running queries](./running-queries.md) — the verb surface the handle mirrors, and the parameter rules every statement follows.
- [Read/write splitting](./read-write-splitting.md) — the routing priority a transaction sits on top of, and sticky read-your-writes.
- [Errors](./errors.md) — the transaction error group, the retryable class-40 pair, and the catch-all handler pattern.
- [Configuration](./configuration.md) — the `database.transactions` settings and their boot validation.
- [Monitoring](./monitoring.md) — the transaction lifecycle log lines, the slow-transaction warning, and the redaction rules they follow.
- [Pooling](./pooling.md) — the pool the transaction borrows from, and the shutdown drain that bounds it.
- [Locking reads](./query-builder/locking.md) — `lockForUpdate()` and its siblings: why a lock needs a transaction, the wait options, and the timeouts that bound it.
- [Streaming](./query-builder/streaming.md) — one cursor per transaction, what settlement does to an open stream, and what a suspended cursor holds.
- [The unit of work](./orm/unit-of-work.md) — how a `commit()` writes into a transaction as a flush, what a transaction does with work staged inside it, and the commit's own transaction shapes.
- [The application layer](../core-concepts/application-layer.md) — `transactional()` and the other commit methods on the bases that run application work.
- [Events after a commit](../events/events-after-a-commit.md) — events delivered as hooks of a transaction's COMMIT.
- [Queueing](../queue/queueing.md) — a job queued inside a transaction: when it joins the transaction, when it waits for the COMMIT, and the refusals.
- [Mail and transactions](../mail/mail-and-transactions.md) — why a `send()` inside a transaction is refused, and a queued mail's place in one.
