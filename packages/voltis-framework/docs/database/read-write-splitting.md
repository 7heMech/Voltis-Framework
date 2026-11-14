# Read/write splitting

A connection entry can split into a **read side** and a **write side** — reads fan out to replicas, writes stay on the primary — without a single call site changing. The verbs declare their nature, the query builder derives it from the statement it compiled, the router does the rest, and **sticky read-your-writes** makes the split safe by default: within one request, your own writes are never hidden from you by replication lag.

An entry with no declared sides runs everything on one pool. The split is opt-in per entry, in config alone.

---

## Declaring sides

```typescript
// Illustrative — config/database.ts fragment
connections: {
    primary: {
        driver: 'postgres',
        database: env<string>('DB_DATABASE', 'app'),
        username: env<string>('DB_USERNAME', 'app'),
        password: env<string | null>('DB_PASSWORD', null),

        read: {
            hosts: ['replica-1.internal', 'replica-2.internal'],
            applicationName: 'shop-api (read)',
        },
        write: {
            host: 'primary.internal',
            applicationName: 'shop-api (write)',
        },
    },
},
```

The entry itself is a *recipe*, not an address — and declaring sides makes the framework compute **two complete sets of connection details** from it, by layering each side's overrides on top of the base, field for field. The example above resolves to:

```
read side  → { hosts: replica-1 / replica-2, port: 5432, database: 'app',
               username: 'app', password: …, applicationName: 'shop-api (read)' }
write side → { host: 'primary.internal',     port: 5432, database: 'app',
               username: 'app', password: …, applicationName: 'shop-api (write)' }
```

The base holds what the sides **share**; each side block holds what **differs**. In a streaming-replica setup that shared base is the natural fit — a replica is a byte-for-byte copy of the primary, so database name, roles, and passwords usually match, and only the address changes. Each side gets **its own pool** of the same shape, so `read: { pool: { max: 20 } }` sizes the replica pool independently. Declaring an empty side is rejected at boot: an empty side declares nothing.

### Per-side credentials and TLS

Because the merge covers **every** connection field, a side can override far more than the host — credentials, TLS material, ports, session settings:

```typescript
// Illustrative — sides with their own passwords and certificate authorities
primary: {
    driver: 'postgres',
    database: env<string>('DB_DATABASE', 'app'),
    username: env<string>('DB_USERNAME', 'app'),

    read: {
        hosts: ['replica-1.internal', 'replica-2.internal'],
        password: env<string | null>('DB_READ_PASSWORD', null),
        ssl: { mode: 'verify-full', ca: { path: '/etc/ssl/replica-ca.pem' } },
    },
    write: {
        host: 'primary.internal',
        password: env<string | null>('DB_WRITE_PASSWORD', null),
        ssl: { mode: 'verify-full', ca: { path: '/etc/ssl/primary-ca.pem' } },
    },
},
```

Each side's pool authenticates and encrypts with its own resolved set — the write pool with the write password and primary CA, the read pool with the read password and replica CA. Mutual-TLS client certificates go in the same place (`cert:` + `key:` inside the side's `ssl`).

One granularity rule to know: the merge is field-for-field over the *side* fields, and `ssl` is a single field — so a side's `ssl` block **replaces** the base's whole block rather than deep-merging into it. If you set `ssl` on a side, state that side's full TLS story there. The boot validator checks each side's block independently, failing loud on its own key path (`…read.ssl`). See [TLS](./tls.md) for the modes and certificate forms.

And one guard rail: because a `url` [wins whole](./configuration.md#connection-targets--url-or-discrete-fields) for the identity fields, a side identity override (`host`, `port`, `database`, `username`, `password`) declared on a side whose merged view still resolves from a url would be silently discarded — so the boot **rejects** that combination instead, naming the field. An entry using `DB_URL` fans a side out to its own targets by clearing the url for that side first: `read: { url: null, host: 'replica.internal', password: ... }`. Non-identity overrides (`ssl`, `applicationName`, `searchPath`, `statementTimeoutMs`, `pool`) never conflict — they stay meaningful beside a url.

The dividing line stays the one from [Connections](./connections.md): sides are for **one database wearing two addresses** (a primary and its replicas). A genuinely separate database — different data, its own identity — is its own named entry in `connections`, however similar its credentials.

### Replica fan-out — `read.hosts`

The read side additionally accepts `hosts`: a list of replica addresses, one picked **at random per new physical connection**. The strings are literal hostnames or IP addresses — not references to other config entries. A pooled connection keeps the replica it opened against for its whole life — the balancing happens as the pool creates and replaces connections, not per query. `hosts` replaces the read side's `host` and cannot combine with a `url` **anywhere on the merged read side** — a base-level `url` (the `DB_URL` pattern) counts, because a url wins target resolution outright and the replicas would never be contacted. Both combinations are rejected at boot. An entry that resolves writes from a `url` can still fan reads out by clearing it for the read side:

```typescript
// Illustrative — writes resolve from DB_URL; reads clear the url and fan out.
url: env<string | null>('DB_URL', null),
read: {
    url: null,
    hosts: ['replica-1.internal', 'replica-2.internal'],
},
```

---

## How queries route

Every operation resolves to a side by the first rule that applies:

1. **An active transaction claims everything** — inside a `db().transaction(...)` callback, every statement on this connection runs on the transaction's one connection, an **explicit pin included**: a pinned read escaping to a replica mid-transaction would return data that ignores the transaction's own uncommitted writes, so it joins the transaction instead. The override is announced — the first overridden pin in a transaction logs a warning on the `Database` channel (later ones at debug). A genuine mid-transaction replica read stays expressible with a second connection entry pointing at the replica.
2. **An explicit pin wins** — `db().read.…` and `db().write.…` override everything below. One combination is refused rather than routed: a transaction-opening call on the read-pinned view — `db().read.transaction(...)`, `db().read.beginTransaction()`, or a default (atomic) `db().read.batch(...)` — must declare `readOnly: true`, because a write-mode transaction on the read side is a lie the server would reject one statement at a time.
3. **Write-natured operations go to the write side:**
    - `insert` / `update` / `delete`, the `…Returning` verbs, `statement()`, `batch()` and `unsafeRaw()` — the verbs declare their nature by name.
    - **Every tagged-template statement** — templates are never parsed to guess intent.
    - From the query builder, every write statement — `insert` / `update` / `delete` / `merge` / `truncate` over a declared table, their `returning()` forms included ([Writing](./query-builder/writing.md)) — plus **a select whose `with` clause carries a data-modifying query** ([Composing queries](./query-builder/composing-queries.md#data-modifying-ctes)): the write runs wherever the select runs, so it is write-natured like the `…Returning` verbs. A builder's nature is derived from the statement it compiled, never sniffed from its SQL text.
    - A locking select — `lockForUpdate()` and its siblings — is not a nature: it is refused outside a transaction and inside one runs on the transaction's own connection, so a replica is never asked to grant a row lock ([Locking reads](./query-builder/locking.md)).
    - A transaction's `BEGIN` routes by its mode — write-natured unless `readOnly: true` — and flags sticky when it lands on the write side, like any write.
4. **Sticky read-your-writes** — a read-natured operation, inside a request that has already run a **write-natured** operation on this connection (the same write-natured set as above — tagged templates included), goes to the **write** side. So does every read-natured operation in a [job](#sticky-read-your-writes), from its start.
5. **Otherwise, reads go to the read side.**

With no read side declared, there is nothing to route between — everything runs on the entry's single pool, and every rule above is a no-op.

### Repositories and commits

The ORM routes through the same rules, on the connection its table is declared on:

- **A table repository's reads are read-natured.** Unpinned, they go to the read side unless a transaction claims them or sticky sends them to the write side; `this.posts.read` and `this.posts.write` pin a repository the way `db().read` pins a connection.
- **An aggregate repository reads from the write side by default**, since it loads aggregates to change them; `.read` pins it to the read side when lag is acceptable.
- **A `commit()` is write-natured.** Outside a transaction, its statements run on the write side and flag sticky, like any builder write; inside a read-write one, they run in that transaction, as every statement does. Inside a read-only one — as every transaction on the read side is — a commit with writes is refused before any SQL with [`CommitInReadOnlyTransactionError`](./errors.md#commitinreadonlytransactionerror), so no commit's writes are sent to a replica ([Transactions — Read-only transactions](./transactions.md#read-only-transactions-and-the-read-side)).

See [Table repositories](./orm/table-repositories.md) and [Aggregate repositories](./orm/aggregate-repositories.md).

---

## Pinned views — `read` and `write`

`db().read` and `db().write` are the **full query surface**, pinned to one side:

```typescript
// Illustrative — assumes an order id in hand
import { db } from 'voltis/database';

// A report that tolerates replica lag — read exactly what the replica has:
const totals = await db().read.select('select day, sum(amount) from orders group by day');

// A read-your-write check that must see the primary:
const fresh = await db().write.selectOne('select * from orders where id = :id', { id });
```

The views are memoised (`db().read === db().read`) and share everything with their parent — the same pools, the same sticky state — differing only in the pin. They cost nothing to reach, so pinning per call site is the intended style. The query builder's entry points live on the views too — `db().write.from(users)` reads the primary, `db().read.from(users)` a replica — a builder made from a pinned view runs on that side when its terminal executes. A `stream()` resolves its side at its **first pull**, not when the stream is created ([Streaming](./query-builder/streaming.md#nothing-happens-until-the-first-pull)).

On an entry with **no read side**, `db().read` still works and runs on the single pool — a pin states *intent*, and an unsplit entry satisfies it with the one pool it has. Code written with pins is therefore portable between split and unsplit configs.

The [database validation rules](../validation/database-rules.md#where-the-check-runs) pin the same way: `.unique()` and `.exists()` run their check on the write side, because a lagging replica could answer from stale rows. It could pass a value the primary already holds, or miss a row just written. Inside a transaction the check joins it like any statement. The check is a read, so it never flags sticky.

---

## Tagged templates route write

This is the one deliberate asymmetry, and this page is its canonical statement: a tagged statement routes to the **write side regardless of its text** — `` db().sql`select 1` `` included, with zero interpolations. The verbs' names declare their nature; a template's text is never parsed to guess one, because a wrong guess would silently read stale data (or worse, send a write to a replica). Reading from the replica is the explicit, three-character pin:

```typescript
const rows = await db().read.sql`select * from daily_totals where day > ${since}`;
```

A handle's side is resolved when it first **executes** — at consumption, under whatever pin and sticky state apply there — not when the handle is created.

The write routing carries a second consequence: **executing an unpinned tagged template also flags sticky read-your-writes**. The router cannot know the template only read, so it records the request as having written — exactly as for a write verb — and on a split entry a single `` db().sql`select …` `` therefore moves every later plain read in that request onto the primary. The `db().read.sql` pin avoids both effects at once: the statement runs on the replica *and* nothing is flagged.

---

## Sticky read-your-writes

Replication lag is real: commit an order on the primary, redirect, and the follow-up read may hit a replica that hasn't seen the order yet. Sticky closes exactly this gap, and it is **on by default** (`sticky: true`):

- **Scope: one request.** The flag lives in the ambient request scope — one HTTP request, one console command run, or one attempt at a job. It is not a process-wide mode and never leaks between concurrent requests.
- **A command called in-process shares its caller's flags.** `Application.callCommand(...)` runs the command as part of its caller's request, so the command's reads see the writes its caller made, and the command's writes send the caller's later reads to the write side. Work run through `container.runInScope()` is a request of its own, with flags of its own. A command that declares `runsInRequestScope = false` runs outside any request scope instead, where sticky does nothing. See [Where state lives](./orm/where-state-lives.md).
- **A job reads from the write side from its start.** A job is usually queued because of a write, which a replica may not have caught up with, so each attempt counts as sticky on every connection, before it has written anything. A `read` pin still reads the replica, and `sticky: false` opts out. A command a job calls in-process belongs to the job's request, so it reads the same way ([Where jobs run](../queue/where-jobs-run.md)).
- **Recorded on the write *attempt*.** The flag is set as the write routes, before it executes — so even a write that then *fails* flags the request, which is the safe direction: the transaction may have made progress, and your next read should look at the primary.
- **"Write" means the routing rules' write-natured set — tagged templates included.** An unpinned `` sql`select …` `` flags the request even though its text only read, because [templates are never parsed](#tagged-templates-route-write); `db().read.sql` is the opt-out that neither leaves the replica nor flags.
- **A fresh request starts clean.** The next request routes its reads to the replicas again.
- **Frameless code is a no-op.** Outside any request or command frame (a standalone script, boot-time code), there is no request to scope the flag to — reads simply follow the rules above.
- **Pins beat sticky, both ways.** `db().read.…` after a write still reads the replica — the pin is you saying "lag is fine here". And a write you pin to the read side does not flag stickiness.
- **Per connection name.** A write on `db('analytics')` makes *analytics* reads sticky; the default connection's routing is untouched.

```typescript
// Inside one HTTP request:
await db().insert('insert into orders (…) values (…)', values);   // writes — and flags

const order = await db().selectOne('select * from orders where id = :id', { id });
// → routed to the WRITE side: your own write is visible, lag cannot hide it

const catalogue = await db().read.select('select * from products');
// → the pin overrides sticky: this read tolerates lag by declaration
```

Opting out (`sticky: false` on the entry) returns read routing to the transaction rule, the pin rule and the read default alone — for workloads where every read tolerates lag and the write pool must stay minimal.

---

## Observing the split

Give each side its own `applicationName` (as in the example above) and the server itself will tell you which pool ran what — `pg_stat_activity` and `pg_stat_statements` become per-side views for free. See [Session settings](./connections.md#session-settings).

In-process, `db().stats()` reports the two pools separately — `{ write, read }`, with `read: null` on an unsplit entry. See [Pooling](./pooling.md#stats).

---

## Related

- [Transactions](./transactions.md) — the owner of the routing priority's top rung: why an active transaction claims every statement, pins included.
- [Configuration](./configuration.md) — where sides are declared, and the boot validation that keeps them honest.
- [Connections](./connections.md) — what a side's pool actually opens, and the per-side session settings.
- [Pooling](./pooling.md) — each side's pool: sizing, healing, and the drain.
- [Tagged templates](./tagged-templates.md) — the `sql` tag whose write-routing this page explains.
- [Running queries](./running-queries.md) — the verbs whose names declare the write-or-read nature the routing rules act on.
- [Database rules](../validation/database-rules.md) — the validation checks that read the write side, and join a transaction's session like any query.
- [Query builder](./query-builder/index.md) — the builders whose nature is derived from the statement they compile, and the locking reads that need a transaction.
- [Table repositories](./orm/table-repositories.md) — the `.read` / `.write` views on a repository, and where its reads route.
- [Where jobs run](../queue/where-jobs-run.md) — the request scope each attempt at a job runs in, which reads from the write side from its start.
