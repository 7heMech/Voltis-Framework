# Inspecting and explaining

Every statement the builder produces can be read before — or instead of — running it. `toSql()` hands back the compiled statement — the text and bound parameters the execution boundary starts from; `toDebugSql()` renders the values inline for a human to read; `dump()` and `dumpDebugSql()` write either form to stderr (or a sink of your choosing) and hand the builder back so they sit in a chain; and `explain()` asks Postgres for the plan. None of these is a terminal — the builder is unchanged and still lazy after any of them; only `explain()` under `analyze` / `analyzeAndWrite` runs the statement. This page covers each surface, where they live, how per-call options are validated, and the two things inspection deliberately never shows.

The examples assume the `users` and `teams` tables from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

| Surface | Returns | Executes? | Safe to log? |
|---|---|---|---|
| `toSql()` | `CompiledStatement` — `text` + `parameters` | no | yes — every value is bound, never in the text |
| `toDebugSql()` | a `string` with the values inlined | no | no — it carries the values, for human eyes |
| `dump(sink?)` | the builder (chains); writes text + a parameter count | no | yes — no value is written |
| `dumpDebugSql(sink?)` | the builder (chains); writes the rendered form | no | no — it carries the values |
| `explain(options?)` | `Promise<ExplainPlan>` | only under `analyze` / `analyzeAndWrite` | no — the server plans the statement with its bound values known, so `filter`, `indexCond`, `hashCond` (and `extra` under `verbose`) render them as literals; treat a plan like `toDebugSql()` |

---

## toSql()

`toSql()` compiles the statement and returns a `CompiledStatement` — the same intermediate form the framework itself executes:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import type { CompiledStatement } from 'voltis/database';

const compiled: CompiledStatement = db()
    .from(users)
    .select(users.id, users.email)
    .where(users.plan.eq('pro'))
    .limit(10)
    .toSql();

// compiled.text       → select "users"."id" as "c0", "users"."email" as "c1"
//                       from "users" where "users"."plan" = $1::"plan" limit $2
// compiled.parameters → ['pro', 10]
```

- **`text`** carries `$n` placeholders — **never a value**. Binding is the only route a value takes to the server, so the text is always safe to log.
- Output items are aliased positionally — `"c0"`, `"c1"`, … — not by their output key; the row assembler maps those back to the keys you asked for.
- **`parameters`** is the ordered array of bound values, one per placeholder.
- The object and its `parameters` array are **fresh on every call**; the bound values themselves (an `in()` list, a byte array, a document) are the builder's own references, guarded by their `readonly` typing — do not mutate them.

A compiled statement may also carry `encryptedParameters` — one entry per bind heading for an encrypted column, marking the position the execution boundary replaces with ciphertext. See [Encrypted columns — Inspection shows plaintext](./encrypted-columns.md#inspection-shows-plaintext).

Inspection **compiles** the statement, so any refusal that fires at compile time fires from `toSql()` too. A **lock is not one of them**: a locking select compiles cleanly here and is refused only when it would run — by the connection, outside a transaction, or by `stream()` itself, which never streams a lock (see [What inspection never shows](#what-inspection-never-shows) and [Locking reads](./locking.md#a-lock-needs-a-transaction)). But a statement that **cannot compile** does throw from inspection exactly as from a terminal — an insert with no `values()`, a merge with no arm, an `update` with no `set()`, a `distinctOn(...)` that does not lead the ordering, a statement binding more than the 65,535 parameters one statement can carry ([Writing — insert](./writing.md#insert)). The grammar's message is shorter than the terminal's own guard message:

```
The query cannot be built: an insert needs at least one column
```

against the `execute()` guard's `an insert needs values(...) or columns(...).from(select) before it can run`.

---

## toDebugSql()

`toDebugSql()` returns a **string** with the values rendered inline as SQL literals — readable, pasteable into `psql`, and meant for a developer's eyes. It is **never executed and never logged by the framework**:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const rendered = db()
    .from(users)
    .where(users.email.eq("o'hara@example.com"))
    .toDebugSql();

// → select … from "users" where "users"."email" = 'o''hara@example.com'
```

A document, an array and a null each render in their own literal form:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
db()
    .from(users)
    .where(users.settings.eq({ theme: 'dark', newsletter: true }))
    .where(users.id.in([1, 2, 3]))
    .where(users.name.isNull())
    .toDebugSql();

// → … where "users"."settings" = '{"theme":"dark","newsletter":true}'::jsonb
//     and "users"."id" = any(array[1, 2, 3]) and "users"."name" is null
```

The rendering rules, value by value:

- **Strings** are single-quoted with `'` doubled; **numbers** and **bigints** as digits (a non-finite number quoted with a `::float8` cast — `'NaN'::float8`, `'Infinity'::float8`); **booleans** and **null** as the keywords `true` / `false` / `null`.
- The **datetime primitives** render as quoted ISO text at millisecond precision with their cast — `'2026-09-11T09:30:00.000Z'::timestamptz`, `'…'::timestamp`, `'2026-09-11'::date`, `'09:30:00.000'::time`.
- **Byte arrays** render as hex `'\x…'::bytea`; **arrays** as `array[…]` (an empty one as `'{}'`); **documents** as a quoted `::jsonb` literal.
- A `$n` that falls inside a string, an identifier, a comment or a dollar-quote is left untouched — the renderer reuses the compiler's own scan, so there is no second interpretation of the text.

Because the renderer matches each placeholder to a parameter, a hand-written `$n` in an [`sql` fragment](./expressions.md#the-sql-fragment) that the statement has no parameter for is refused:

```
The query cannot be built: the statement names placeholder $1 but carries 0 parameter(s)
```

Write a bind as `${value}`, never as a literal `$n`.

---

## dump() and dumpDebugSql()

Both write a statement somewhere and return the builder unchanged, so they slot into a chain without altering the query:

- **`dump(sink?)`** writes the placeholder `text` followed by a **parameter count** — the form the module's own logs carry. No value ever appears, so a `dump()` left behind in a handler leaks nothing the slow-query log would not.
- **`dumpDebugSql(sink?)`** writes the rendered form from `toDebugSql()` — values inlined. It is the deliberate, greppable spelling for when you want to see the values.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

const pros = await db()
    .from(users)
    .where(users.plan.eq('pro'))
    .dump()          // writes to stderr, returns the builder
    .get();

// stderr:
// select … from "users" where "users"."plan" = $1::"plan"
// -- parameters: 1
```

With **no argument** both write to `process.stderr` through the framework's control-character sanitiser, because rendered SQL embeds values that in a real app came from outside the process — an escape sequence in a bound value can never reach the terminal.

Given a **sink**, the sink receives the raw string and **owns its own echo** — the sanitiser is not applied for you. Inside a console command the idiom is to sanitise at the render site:

```typescript
// Illustrative — inside a console command, `this.io` is the ConsoleIo
this.io.comment('The query, as dumpDebugSql renders it:');

await db()
    .from(users)
    .innerJoin(teams, teams.id.eq(users.teamId))
    .select(users.email, teams.name.as('team'))
    .dumpDebugSql((sql) => this.io.line(this.io.sanitise(sql)))
    .get();
```

See [Console output — Echoing untrusted input](../../console/output.md#echoing-untrusted-input) for why every echo of text the command did not author goes through `io.sanitise()`.

---

## explain()

`explain(options?)` runs `EXPLAIN (FORMAT JSON …)` over the statement and parses the result into an `ExplainPlan`. **Plans are free everywhere** — a plain `explain()` executes nothing:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import type { ExplainPlan } from 'voltis/database';

const plan: ExplainPlan = await db()
    .from(users)
    .where(users.plan.eq('pro'))
    .explain();

// plan.plan.nodeType   → 'Seq Scan'   (the root PlanNode)
// plan.planningTimeMs  → null          (no analyze, no timings)
// plan.executionTimeMs → null
```

An `ExplainPlan` holds the root `plan` (a `PlanNode`), `planningTimeMs` and `executionTimeMs` (both `null` without `analyze`), `triggers`, and `extra` — every other top-level key the server emitted, camel-cased. A `PlanNode` lifts the documented Postgres keys into typed fields — `nodeType` (the one always-present string), `relationName`, `indexName`, `joinType`, the cost and row estimates, and the `actual*` timings `analyze` fills in (absent ones `null`) — recurses child nodes under `plans`, and preserves **every other key the server emitted under `extra`**, so a newer server's plan keys are never dropped. A plan is not value-free: the server plans the statement with its bound values known, so the lifted `filter`, `indexCond` and `hashCond` strings (and `extra` under `verbose`) show them as literals — log a plan as you would `toDebugSql()`, never as you would `toSql()`.

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';
import type { PlanNode } from 'voltis/database';

const { plan } = await db().from(users).where(users.plan.eq('pro')).explain();

function describe(node: PlanNode): string
{
    const children = node.plans.map(describe).join(', ');

    return children === '' ? node.nodeType : `${node.nodeType} → [${children}]`;
}

const shape = describe(plan);
// shape → 'Seq Scan', or e.g. 'Hash Join → [Seq Scan, Hash → [Seq Scan]]'
// plan.totalCost, plan.planRows → the estimates; the actual* fields fill in under analyze
// plan.extra → any key this version does not lift, camel-cased
```

### Executing for real timings is an explicit opt-in

Actual timings need the statement to run, and the option says which kind of statement may:

- **`analyze`** — a **read's** option. It executes the read and reports actual times and row counts.
- **`analyzeAndWrite`** — a **write's** option. The write **is performed, for real**. Pair it with a transaction you roll back when the plan is all you want:

```typescript
// Illustrative — assumes the users and teams tables from Declaring tables
import { db } from 'voltis/database';

await db().transaction(async (trx) =>
{
    const plan = await trx
        .update(users)
        .set({ plan: 'pro' })
        .where(users.id.eq(7))
        .explain({ analyzeAndWrite: true });   // the update runs…
    // plan.executionTimeMs → a real timing, because the statement executed

    throw new Error('roll back — the plan was all we wanted');   // …and is undone
});
```

`buffers` and `verbose` ride either form. The refusals, each a [`QueryBuildError`](../errors.md#querybuilderror):

- **`analyze` and `analyzeAndWrite` never combine** — `explain() takes analyze or analyzeAndWrite, never both — analyze is a read's option, analyzeAndWrite a write's`.
- **`analyze` on a write** (an insert / update / delete / merge, or a **select whose `with` carries a write** — the nature is derived from the whole statement) — `explain({ analyze: true }) would perform this write behind a debugging verb — opt in with explain({ analyzeAndWrite: true }), inside a transaction you roll back when the plan is all you want`.
- **`analyzeAndWrite` on a read** — `explain({ analyzeAndWrite: true }) is a write's option — a read performs no write; ask for analyze`.
- **`explain()` on `truncate`** — `a truncate cannot be explained — Postgres plans no TRUNCATE`.

When `analyzeAndWrite` does run a write, the statement's own guards run first: a where-less `update` or `delete` still raises [`UnrestrictedWriteError`](../errors.md#unrestrictedwriteerror), and a locking read analysed outside a transaction is refused exactly as its `get()` would be — a plain `explain()` over that same locking read takes no lock (see [Locking reads](./locking.md#terminals-under-a-lock)).

---

## Where inspection lives

`toSql()`, `toDebugSql()`, `dump()`, `dumpDebugSql()` and `explain()` are shared by **every statement** — a select, an insert, an update, a delete, a merge, a `returning()` query, and `truncate` (whose `explain()` is the one refusal). They are **not** on the intermediate steps, which are not yet statements: a `with(...)` chain before its `from` / `insert`, `merge(target)` before its `using(...)` (and a `when…` arm before its action), an `onConflict(...)` arm before its action, or `columns(...)` before `.from(select)`. Reach a statement first, then inspect it — and note a `merge(target).using(...)` with no arm yet *is* a statement, so inspecting it raises the incomplete-statement refusal above rather than a missing method.

A **tagged-template handle** is the one exception to the method names: it carries `toStatement()` instead, returning the same `{ text, parameters }` shape without a builder to chain. See [Tagged templates — Inspecting without executing](../tagged-templates.md#inspecting-without-executing--tostatement).

---

## Per-call options are validated

Every numeric, textual and cursor option a builder method accepts — a limit, an offset, a batch, chunk or page size, a stream's idle window, a page cursor, a scope, a boundary, a `when()` / `unless()` condition — is checked against its honest domain **at the call**, refusing with a [`QueryBuildError`](../errors.md#querybuilderror) that names the option and what it received; the `truncate`, `explain` and `lockFor*` flag bags rely on their TypeScript types alone:

```
The query cannot be built: limit takes a non-negative safe integer — received 1.5
The query cannot be built: size takes a positive safe integer — received 0
```

- **Integer options are safe integers**, never merely whole numbers — a value past 2^53 has already lost integer precision, and past 1e21 would reach the wire in exponential notation, so `Number.isSafeInteger` is the floor.
- **A client-side timer window** (a stream's idle watchdog) is additionally capped at `2147483647`, because it is a JavaScript timer and a longer delay would fire at once: `idleTimeoutMs takes at most 2147483647 — the window is a JavaScript timer and a longer delay would fire at once (received …)`.

Each option's own domain is documented where the option lives — [limits](./reading.md#limits), [chunk sizes and boundaries](./chunking.md#chunk), [stream windows](./streaming.md#stream), [page sizes, cursors and scope](./pagination.md#keyset-pagination). The shared rule is the one above: refused at the call, naming what was wrong.

---

## What inspection never shows

Two things are deliberately absent from everything above.

**Statement annotations.** The sqlcommenter comment that names the app, the framework version, the route or command and the request id is applied where a statement **executes**, never when it compiles. `toSql()` and `toDebugSql()` show the compiled statement without it. It does travel with a **failure**, though: a `QueryExecutionError`'s `sql` field carries the annotated text the server saw. See [Monitoring — Statement annotations](../monitoring.md#statement-annotations).

**Encrypted-column ciphertext.** Encryption happens at the execution boundary, after compilation, so a compiled statement is inspectable **as written**: `toSql()` shows the **plaintext** still at its bind position, and `toDebugSql()` / `dumpDebugSql()` render that plaintext inline. The ciphertext a driver sees never appears in any inspection form. A dumped or rendered statement that touches an encrypted column therefore carries the secret the database will never hold — treat it as sensitive. See [Encrypted columns — Inspection shows plaintext](./encrypted-columns.md#inspection-shows-plaintext).

---

## Related

- [Reading — Terminals](./reading.md#terminals) — the terminals inspection sits beside, and where a read runs.
- [Writing — truncate](./writing.md#truncate) — `execute()` resolves to nothing and `explain()` is refused on a truncate.
- [Encrypted columns — Inspection shows plaintext](./encrypted-columns.md#inspection-shows-plaintext) — why `toSql()` and `toDebugSql()` show the plaintext bind, and `encryptedParameters`.
- [Tagged templates — Inspecting without executing](../tagged-templates.md#inspecting-without-executing--tostatement) — `toStatement()`, the template handle's counterpart to `toSql()`.
- [Monitoring — Statement annotations](../monitoring.md#statement-annotations) — the comment `toSql()` never carries, and the error that does.
- [Console output — Echoing untrusted input](../../console/output.md#echoing-untrusted-input) — why a `dump()` sink sanitises rendered SQL before it reaches the terminal.
