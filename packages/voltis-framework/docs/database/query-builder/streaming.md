# Streaming

`stream()` turns a select into a **server-side cursor**: rows arrive a batch at a time and are handed out one at a time, so a result set larger than memory becomes a `for await` loop instead of an array. It is the right tool for reading a whole table, exporting a report, or feeding a pipeline — anywhere the row count is large and you process each row as it arrives.

It is also the builder's sharpest edge. A stream holds a real connection open for as long as you iterate, and a suspended cursor is a live thing on the server with consequences an array result never has. Read [What a stream holds](#what-a-stream-holds--read-this-before-you-ship-one) before you ship one — it is the most important section on this page.

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

---

## `stream()`

`stream(options?)` is a terminal on any select. It returns a `ResultStream` you iterate — the row type is exactly what [`get()` returns](./reading.md#what-comes-back), assembled one at a time instead of collected into an array:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

async function exportProUsers(sink: { write(line: string): Promise<void> }): Promise<number>
{
    let written = 0;

    for await (const user of db().from(users).where(users.plan.eq('pro')).orderBy(users.id.asc()).stream())
    {
        await sink.write(`${user.id},${user.email}`);
        written += 1;
    }

    return written;       // the connection is released the moment the loop ends
}
```

Because the rows never all live in memory at once, the memory cost of streaming a million-row table is one batch, not a million rows — the trade is that one connection stays held for the length of the loop.

The rows are the ones `get()` would return: on a table declared with the `softDeletes` option, live rows only, unless the query says `withTrashed()` or `onlyTrashed()` ([Soft deletes](./soft-deletes.md)).

`stream()` is a terminal on every select, so it reads the same from any access surface — `db().from(...)`, a named connection's `db('analytics').from(...)`, a pinned `db().read.from(...)`, or `trx.from(...)` inside a transaction. Where the connection comes from differs ([Where a read runs](./reading.md#where-a-read-runs)); the stream itself behaves identically.

`StreamOptions` takes these options, each validated at the call:

| Option | Type | Meaning |
|---|---|---|
| `batchSize` | `number` | Rows per server round trip — a positive safe integer. Omitted, 500. |
| `idleTimeoutMs` | `number \| null` | The idle-watchdog window in milliseconds, a positive safe integer up to `2147483647`, or `null` for off. Omitted, the `streaming.idleTimeoutMs` setting applies. |

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
for await (const row of db().from(users).stream({ batchSize: 1_000, idleTimeoutMs: 30_000 }))
{
    void row;
}
```

`batchSize` trades round trips against memory: a larger value means fewer server round trips but more rows buffered at once, a smaller value the reverse. The default of 500 is chosen so a wide scan is not one round trip per handful of rows, yet one batch is never a surprising amount of memory — tune it down for very wide rows, up for a tight scan over narrow ones.

`idleTimeoutMs: null` turns the idle watchdog off for one stream even when the app configures a window — the opt-out for a consumer that legitimately pauses between pulls:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
for await (const row of db().from(users).stream({ idleTimeoutMs: null }))
{
    void row;            // no watchdog on this stream, whatever streaming.idleTimeoutMs is set to
}
```

The `ResultStream` is a standard async iterator, with a small surface a consumer uses directly:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
const stream = db().from(users).where(users.plan.eq('pro')).stream();

const first = await stream.next();          // pull one row — opens the cursor on this first call

if (first.done === false)
{
    const user = first.value;               // the row; iteration reports `done` once the set is exhausted
    const held: string = stream.connectionName;   // → the connection this stream holds
    const open: boolean = stream.isOpen;           // → true until the connection is released
}

await stream.close();                        // release the connection; idempotent
```

- **`for await`** is the ordinary way to read it; **`break`** (or a `throw` in the loop body) ends the stream and returns its connection — you do not have to call `close()` as well.
- **`next()`** pulls one row; pulls are serialised, so overlapping `next()` calls resolve in order over the one cursor.
- **`close()`** ends the stream and releases its connection; calling it twice changes nothing.
- **`isOpen`** is `true` from the first pull until the connection is released; **`connectionName`** names the connection the stream draws on.
- A stream **iterates once** — it is not a reusable query. Run the builder again for a second pass.

`stream()` **compiles the statement synchronously, inside the call.** Every refusal a compile can raise therefore fires at `stream()`, not at the first pull: the option refusals above, every grammar refusal, and the lock refusal below. A bad `batchSize` or `idleTimeoutMs` is a [`QueryBuildError`](../errors.md#querybuilderror):

```
The query cannot be built: batchSize takes a positive safe integer — received 0
The query cannot be built: idleTimeoutMs takes at most 2147483647 — the window is a JavaScript timer and a longer delay would fire at once (received 5000000000)
```

A **locking** select cannot be streamed — the lock would be held for the whole iteration — and `stream()` refuses it at the call:

```
The query cannot be built: a locking select cannot be streamed — the lock would be held for as long as the consumer iterates, and a locking statement is refused outside a transaction anyway; read the rows with get() inside the transaction
```

See [Locking reads — what cannot lock](./locking.md#what-cannot-lock) for the full reasoning.

---

## Nothing happens until the first pull

Creating a stream acquires no connection and opens no cursor. Everything physical waits for the first pull:

- **Outside a transaction**, the pooled connection **and the routing side** are both resolved at the first pull, not at `stream()`. A write issued between `stream()` and that first pull moves the stream to the write side under sticky read-your-writes — the deferred decision is deliberate, so a stream opened before the invocation wrote still reads the invocation's own writes.
- **Inside a transaction**, the session is captured at `stream()`. The stream belongs to that transaction however late it is consumed — a pull after the transaction settled fails loud rather than quietly running pooled (see [Streams inside a transaction](#streams-inside-a-transaction)).

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
const stream = db().from(users).stream();                    // compiled — but no connection yet

await db().insert(users).values({ email: 'ada@example.com' }).execute();

for await (const row of stream)                              // first pull acquires: the write side now
{
    void row;
}
```

The capture-at-`stream()` rule is what makes a transaction stream safe: a stream created inside a `transaction()` callback is bound to that transaction's session at `stream()`, so it runs on the transaction's own connection however late within the callback you begin iterating — and a pull after the transaction has settled fails loud rather than quietly running on a pooled connection the transaction already returned.

So `stream()` does two things up front — it **compiles** and it **validates** — and defers exactly two — **acquiring the connection** and **choosing the side**. A statement the server will refuse (a missing table, say) is not known until the first pull reaches it.

---

## What a stream holds — read this before you ship one

> **A suspended cursor is a live portal on the server, inside the statement's own transaction — not a detached snapshot.** Between one pull and the next it holds real resources, and an abandoned stream does not clean itself up.

Even a stream opened outside any `transaction()` runs inside a transaction on the server — Postgres wraps the cursor in an implicit one for as long as the portal lives. That is why the points below hold whether or not you opened a transaction yourself.

While a stream is suspended between pulls, its cursor:

- **Holds an `AccessShareLock` on every table it reads.** DDL that needs an exclusive lock — `drop table`, `alter table` — **blocks** behind the cursor until the stream finishes or closes. A deployment that runs a migration while a request somewhere is mid-stream over the same table will stall on exactly this lock.
- **Holds its implicit transaction open** until the stream ends. Nothing the cursor is reading can be vacuumed away, and the snapshot stays pinned for the life of the iteration.
- **Looks `active` to the server, not idle.** A suspended portal still counts as a running statement — `pg_stat_activity.state` reads `active` — so `idle_in_transaction_session_timeout` and `idle_session_timeout` **never fire on it**. The very timeouts an operator reaches for to reclaim abandoned work do not catch a stream: from the server's side it is not idle, it is a statement that has not finished.

That last point is the trap. A consumer that opens a stream, processes two rows, and then awaits something slow — a third-party API, a lock, a human — leaves a connection pinned and a lock held, and no server-side timeout will reclaim it. The framework covers the places a stream can leak, differently for each:

- **The idle watchdog** (`streaming.idleTimeoutMs`) closes a stream that went its whole window with no pull, releases the connection, and makes the next pull fail with [`StreamIdleTimeoutError`](../errors.md#streamidletimeouterror). It is **off by default** — `null` — because cutting off a consumer that legitimately pauses is an operator's decision, not a default the framework should impose:

```typescript
// Illustrative — the streaming block inside config/database.ts
streaming: {
    idleTimeoutMs: null,            // e.g. 30_000 — off unless set
},
```

  Turn it on when your streams should never legitimately pause — most request-path streams — and a per-call `stream({ idleTimeoutMs })` tunes or disables it for one query. An app that streams to slow, legitimately-pausing consumers leaves it off and relies on finishing or closing every stream instead.

- **Inside an HTTP request or a console command**, a leak net closes any still-open stream when the invocation settles, returns its connection to the pool, and names the leak in a warning — so a handler that forgets to finish a stream does not strand a connection for the life of the process. It is a backstop, not a licence to skip `close()`: the connection is held until the request ends, and the warning is there so you fix the leak.
- **Frameless work** — a script, or a stream pulled for the first time *after* its request already settled — has no leak net. Its only server-side guard is `statement_timeout` (the session setting, or a transaction's own), and a stream opened after its request settled earns a distinct warning because nothing will close it for you. A transaction's `statementTimeoutMs: 0` lifts even the statement timeout, which is exactly how a legitimately slow consumer keeps a cursor alive as long as it needs — see [Transaction options](../transactions.md#options).

The takeaway: **always end every stream** — read it to exhaustion, `break` out of it, or `close()` it. Inside a request the net is your backstop; outside one — a script, a scheduled job — nothing is, unless you set the watchdog, so end it yourself. A `try` / `finally` makes that unconditional:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
const stream = db().from(users).stream();

try
{
    for await (const row of stream)
    {
        void row;
    }
}
finally
{
    await stream.close();       // idempotent if the loop already ended it; decisive if the body threw
}
```

---

## There is no mid-read cancellation

`close()` is the cancel, and it is **queued behind a pull in flight** — it never interrupts a read already on the wire. A `close()` that lands while a pull is mid-flight resolves once that pull completes (or once the pull hits `statement_timeout` and fails). This is what makes `break`, the idle watchdog, and the request leak net all safe: a release never overtakes a read and hands the next caller a connection with a live portal still on its socket.

So to stop a stream early you end it and let the current pull finish:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
for await (const row of db().from(users).stream())
{
    if (await shouldStop(row))
    {
        break;                       // ends the stream; the connection goes back
    }
}
```

There is no way to abort a read that is already running — the server is producing that batch, and the stream waits for it before the close takes effect. A `close()` you `await` therefore resolves only once the in-flight pull has landed: if a read is genuinely stuck with no statement timeout to cut it off, the close waits with it.

The one thing that *can* end a pull from outside your code is the server. With a `statement_timeout` in force — the connection's session setting, or a transaction's own `statementTimeoutMs` — the server cancels the portal once a pull, or a pause between pulls, runs past the window, and the next pull fails with [`StatementTimeoutError`](../errors.md#statementtimeouterror). That is the hard ceiling on how long a stream can hold its connection. A transaction's `statementTimeoutMs: 0` lifts it for a consumer that genuinely needs to pause longer; with no statement timeout at all, a suspended portal is not a running statement and the server leaves it untouched — which is exactly why the idle watchdog, not the server, is what reclaims an abandoned one.

---

## Failures

A stream can end badly in a few distinct ways, and what happens to its connection differs by case. The invariant under all of them: **a stream never quietly costs a connection** — whatever ends it, the connection is returned to the pool or accounted for as evicted.

- **A mid-stream decode failure** — a cell the client cannot represent, such as a temporal `infinity` — fails the stream loud and **costs the connection**: the cell is refused while the driver is reading the row off the socket, and the cursor cannot carry on from there, so the framework ends the connection with that error, the connection is evicted, and the pool heals with a fresh one. The same row read through `first()` is an ordinary query failure the connection *survives*, because no cursor was involved — the difference is the cursor, not the data.
- **A declared-decode refusal mid-stream** — an `asNumber()` cell past the safe range, an encrypted cell that will not decrypt — fails the stream with [`UnrepresentableNumericValueError`](../errors.md#unrepresentablenumericvalueerror) or [`ColumnDecryptionError`](../errors.md#columndecryptionerror) on the pull that meets it. The driver handed the batch back intact, so the cursor is closed and the connection is probed exactly as for a query-class failure below — a healthy connection returns to the pool.
- **A query-class failure mid-stream** — a division by zero part way through the set, say — surfaces as a [`QueryExecutionError`](../errors.md#queryexecutionerror) on the pull that meets it. The failure's class says nothing about the connection's health, so the framework closes the cursor and **probes the connection with the driver's ping** before handing it back; a healthy connection returns to the pool, a broken one is evicted.
- **A lost connection** — a server-side termination, a network drop, or a pool drain at shutdown — fails the pull with [`ConnectionLostError`](../errors.md#connectionlosterror) rather than hanging or telling the consumer the rows ran out. A pull already waiting on the socket when the connection goes carries the server's or the driver's own message after the dash — the driver's `Connection terminated` when a drain force-closes the connection under it. A pull made once the loss is known carries one of these, the first after a deliberate close such as the drain's, the second once the driver has reported the connection dead:

```
The database connection to <target> was lost — the connection was closed and is not queryable.
The database connection to <target> was lost — the connection has died and is not queryable.
```

- **An exhausted pool** fails the **first pull** with [`ConnectionAcquireTimeoutError`](../errors.md#connectionacquiretimeouterror) — a stream holds a connection for its whole lifetime, so with a small pool an un-closed stream can starve the next acquire until it is freed. See [Pooling](../pooling.md#the-acquire-flow).
- **A locking select** cannot stream at all — refused at `stream()`, above.

The decode-failure case is the one to internalise, because the difference is the cursor, not the data — the very same row is survivable one way and fatal the other:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
// A cell the client cannot decode (a temporal `infinity`, say):
await db().from(users).select(users.createdAt).first();         // fails, but the connection survives

for await (const row of db().from(users).select(users.createdAt).stream())   // the same cell EVICTS the connection
{
    void row;
}
```

Every one of these surfaces on a pull, so an ordinary `try` / `catch` around the loop catches them, and the class tells you what happened:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { ConnectionLostError, QueryExecutionError, db } from 'voltis/database';

try
{
    for await (const row of db().from(users).stream())
    {
        void row;
    }
}
catch (streamFailure)
{
    if (streamFailure instanceof ConnectionLostError)
    {
        // the connection went away mid-read — the rows did NOT run out
    }
    else if (streamFailure instanceof QueryExecutionError)
    {
        // the server refused a row; the connection was probed and is back in the pool
    }

    throw streamFailure;
}
```

`done` never lies: a stream whose connection was lost fails its pending read, it does not report the set exhausted. The pool's own counters are the proof of the invariant — a decode failure or a lost connection shows up as a climb in `evictedTotal`, while a query-class failure the connection survived does not; [`stats()`](../pooling.md#stats) is where you read it.

---

## Streams inside a transaction

A transaction is one connection running one statement at a time, and a stream opened on the transaction holds a **server-side cursor on that one connection**. While the cursor is open, the session runs nothing else:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
await db().transaction(async (trx) =>
{
    for await (const row of trx.from(users).stream())
    {
        void row;
    }

    // The stream is finished, so the slot is free — ordinary statements run again.
    await trx.from(teams).get();
});
```

**One open cursor per transaction.** While a stream holds the slot, any other statement on the transaction — a verb, a tagged-template handle, a raw statement, or a second `stream()` at its first pull — is refused with [`TransactionStreamOpenError`](../errors.md#transactionstreamopenerror), because a statement queued behind the cursor would wait for it while a consumer awaiting that statement would never pull again — a self-deadlock turned into an error:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
await db().transaction(async (trx) =>
{
    const stream = trx.from(users).stream();

    await stream.next();              // the first pull claims the session's one stream slot

    await trx.from(teams).get();      // throws TransactionStreamOpenError — the slot is held

    await stream.close();
});
```

```
The transaction on connection 'primary' has a stream open. A stream holds the session's statement queue until it is consumed or closed, so a statement issued now would wait behind it — and a consumer awaiting that statement would deadlock itself. Consume or break out of the stream first, or stream outside the transaction and write inside it.
```

A stream that is created but never pulled claims nothing — the slot is taken at the first pull, so the transaction runs on undisturbed until you iterate.

**Settlement does not wait for you.** `commit`, `rollback` and a savepoint's own control statements close a still-open stream's cursor first and **drop the rows it had already fetched** — so its next pull throws `TransactionSettledError` (or `TransactionAbortedError` on an aborted transaction) rather than drain a stale buffer in silence, and the boundary that ended it is named in a warning on the `Database` channel:

```
A stream on 'primary' was still open when the transaction reached its own commit or rollback — its cursor is closed and the stream ends there.
```

The shape the refusal recommends is the clean one: **stream outside the transaction, write inside it.** A stream created outside a transaction keeps its own pooled connection even when it is pulled inside one — it never claims the transaction's slot — so the reads flow from the cursor's own connection while each write runs in its own short transaction:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
// The stream is created outside any transaction, so it holds its own connection.
for await (const user of db().from(users).where(users.plan.eq('free')).stream())
{
    await db().transaction(async (trx) =>
    {
        await trx.update(users).set({ plan: 'pro' }).where(users.id.eq(user.id)).execute();
    });
}
```

---

## Observability

Streams ride the `Database` log channel like everything else that holds the pool, so a stream is never invisible to the "who is holding a connection?" question. A **debug** line marks each open and close (the close carries batch, row and duration counts, never the statement text):

```
Stream opened on 'primary'.
Stream closed on 'primary' (exhausted) — 14 batch(es), 6821 row(s), 243ms.
```

The parenthesised word on the close line is how the stream ended: `exhausted` (read to the end), `returned` (you broke out or called `close()`), `failed` (a read threw), or `idle-timed-out` (the watchdog). It is the quickest way to tell a stream someone finished from one the framework had to reclaim.

A **warn** fires when a stream's open-to-close span exceeds `logging.slowQueryMs`. A stream is timed as a whole — from open to close, not per pull — so the threshold measures how long the connection was held, and it shares the one slow-query setting. The warn carries the statement text and the parameter **count**, never the parameter values — the same redaction line the whole module holds:

```
Slow stream on 'primary': 12043ms open (threshold 500ms).
```

A **warn** fires when the idle watchdog reclaims an abandoned stream, and another when the request leak net closes one at settlement, and another when a stream is first pulled *after* its request already settled (the one frameless case the net cannot reach):

```
A stream on 'primary' went 30000ms without a pull — its cursor is closed and its connection released; the next pull fails with StreamIdleTimeoutError.
A stream on 'primary' was still open when its request settled — closing its cursor and returning the connection to the pool. It had been open for 812ms; finish every stream, break out of it, or close() it before the request ends.
A stream on 'primary' opened after its request had settled — no leak net will close it. Finish or close() the stream yourself, or set 'streaming.idleTimeoutMs' so an abandoned one is reclaimed.
```

When the watchdog does close an abandoned stream, the next pull receives [`StreamIdleTimeoutError`](../errors.md#streamidletimeouterror):

```
The stream was closed by the idle watchdog after 30000ms with no pull, and its connection released — statement: select "users"."id" as "c0" from "users" — parameters: 0 (values withheld by Voltis). A consumer that legitimately pauses this long should raise idleTimeoutMs, or use chunk() to hold nothing between batches.
```

A cleanup that itself fails — closing a leaked stream, releasing an idle stream's connection — warns once more and names the consequence: the connection is evicted and its pool heals independently, so a broken teardown never strands the rest.

The open and close lines log at **debug**; the slow, idle and leaked-stream lines at **warn** — so in production, where debug is usually off, a healthy stream is silent and only a misbehaving one speaks up. Between them these lines answer the operator's questions without a debugger: the open/close pair attributes a held connection to a stream and shows how long it was held; the slow and idle warns surface a consumer that is holding too long or has stopped pulling; the leak warns name a handler that forgot to finish one. With statement annotations enabled, the cursor's own statement carries the annotation like any other — so `pg_stat_activity` names the app and origin of the very statement holding the portal open. See [The `Database` log channel](../monitoring.md#the-database-log-channel) for the whole channel and [Statement annotations](../monitoring.md#statement-annotations) for the annotation form.

---

## Choosing between `stream()` and `chunk()`

Both read a large result without loading it all at once. The difference is what each holds between rows:

| | `stream()` | [`chunk()`](./chunking.md#chunk) |
|---|---|---|
| Connection | **one connection held** for the whole iteration | **nothing held** between batches — one query per batch |
| Mechanism | a server-side cursor | keyset batches, ordered by the primary key |
| Ordering | the query's own ordering, as written | the key order the walk requires |
| Slow per-row work | holds the connection while you work | the right choice — holds no connection while you work |
| Cost of a long run | a pinned connection and snapshot | a statement per batch; rows can shift under a long walk |
| Failure cost | a driver-level decode failure evicts the connection; other failures are probed | an ordinary query failure the connection survives |

Reach for `stream()` when you want the cursor's single consistent snapshot and the work per row is quick — and for a query whose `with()` writes, which `chunk()` refuses, since its every batch would run the write again while a stream runs it once. Reach for `chunk()` when the per-row work is slow, or when the walk may run long enough that holding a connection the whole time is a liability — it holds nothing between batches, which is exactly what a `StreamIdleTimeoutError` tells a paused consumer to do.

A repository query has `chunk()` but no `stream()`; a stream over a repository is *Not yet implemented*, and a large read-only list goes through the builder's `stream()` over the table ([ORM — Working at scale](../orm/working-at-scale.md)).

When the result comfortably fits in memory, neither is needed: [`get()`](./reading.md#terminals) buffers it in one round trip and holds no connection afterwards. Stream or chunk only once the row count is large enough that holding it all at once is the wrong trade.

---

## Related

- [Chunking](./chunking.md) — the connection-free alternative: keyset batches that hold nothing between them.
- [Transactions — one connection, serialised statements](../transactions.md#one-connection-serialised-statements) — why a transaction runs one statement at a time, and the one-cursor rule a stream lives under.
- [Pooling](../pooling.md) — what a held connection costs, and the shutdown drain that fails an open stream's read.
- [Configuration](../configuration.md) — the `streaming.idleTimeoutMs` watchdog setting and how to turn it on.
- [Monitoring — the `Database` log channel](../monitoring.md#the-database-log-channel) — the open, close, slow and leaked-stream lines in full.
- [Errors — `StreamIdleTimeoutError`](../errors.md#streamidletimeouterror) — what the next pull receives after the watchdog closes a stream.
