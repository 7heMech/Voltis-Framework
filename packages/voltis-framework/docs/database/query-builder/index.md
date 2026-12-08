# Query builder

The query builder is the typed way to write a statement: declare a table once with `table()`, and every query over it is checked before it runs — each column carries the operators of its type, each row arrives in the shape the declaration promises, and each value travels as a bound parameter. It compiles to the same `CompiledStatement` the [query verbs](../running-queries.md) and the [`sql` tag](../tagged-templates.md) run, routes by the same rules, and reports through the same errors, so it mixes freely with direct SQL in one codebase.

It is built for PostgreSQL 18 or later — the floor the module boots against ([Monitoring — the boot health check](../monitoring.md#the-boot-health-check)) — and it emits statements only: no DDL. The basic migrations the MVP ships are plain SQL files ([Migrations](../migrations.md)), and full migrations are a later phase that builds on these pages. The [ORM](../orm/index.md)'s repositories are built on the builder and ship beside it: every read, write and upsert a repository or a commit sends is a builder statement over the same declarations, and a repository's `query()` filters and orders with the same column expressions, over the repository's own table ([Table repositories](../orm/table-repositories.md)). The `table()` declarations every query is typed over have a section of their own, [Schema](../schema/index.md): a declaration records the keys, constraints, indexes and generated columns a table carries, and [`schema:validate`](../schema/validating-schemas.md) checks the declarations against each other.

---

## The shape of a query

- **A query is a value.** A method never mutates its receiver: every clause returns a new builder (`tap()` and an inapplicable `when()` hand back the same one), so a half-built query can be held, branched and reused; running a builder twice runs it twice.
- **Nothing runs until a terminal.** `get()`, `first()`, `count()`, `execute()`, `paginate()` and the rest run the statement when called; `stream()` and the async-iterable form of `chunk()` hand back lazily and run it at the first pull. A builder is never thenable, so an unawaited chain executes nothing.
- **Operators live on the column, combinators on the expression.** `users.plan.eq('pro')` is a condition; `and()`, `or()`, `not()` combine conditions; chained `where()` calls conjoin.
- **Every value is a bind.** A value you pass never enters the SQL text; a `$n` placeholder does.
- **The projection is always explicit.** With nothing selected the builder names every declared column — it never emits `select *`.
- **The shape guards are made again at runtime.** What the types refuse about a query's shape — a duplicate output key, `as()` on a nested shape, `single()` over more than one column, an unresolved reference, an encrypted column where ciphertext cannot compare, a lock option pair, every option domain — is refused with `QueryBuildError` for a JavaScript caller too, at the call or when the statement compiles. The types alone check what a value or expression *is*: a wrong-typed comparand, a non-boolean `where()` or mismatched set-operation sides reach the server as written.

---

## Where a query runs

The entry points sit on every access surface — `db()`, a named connection, the `DB` facade, the pinned `db().read` / `db().write` views, and a transaction handle:

| Entry point | Opens |
|---|---|
| `from(source)` | A select — [Reading](./reading.md) |
| `with(...named)` | A statement headed by common table expressions — [Composing queries](./composing-queries.md#common-table-expressions) |
| `insert(table)` / `update(table)` / `delete(table)` | A typed write — [Writing](./writing.md). Given SQL text instead of a table, the same verbs run that text ([Running queries](../running-queries.md#writes)) |
| `merge(table)` | A merge — [Upserts and merge](./upserts-and-merge.md#merge) |
| `truncate(table, options?)` | A truncate — [Writing](./writing.md#truncate) |

Inside a `transaction()` callback a builder joins the transaction at its terminal, exactly as the verbs do; `trx.from(users)` is the explicit spelling. The schema helpers (`table()`, `text()`, …) and the expression helpers (`count()`, `coalesce()`, …) are all imported from `voltis/database`.

---

## A quick tour

Declare the tables once, one file per table ([Schema](../schema/index.md) covers declarations in full):

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable.ts
import { foreignId, idPrimaryKey, now, table, text, timestamptz } from 'voltis/database';
import type { ReferencedColumn } from 'voltis/database';

export const teams = table('teams', {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => teams.id).nullable(),
    createdAt: timestamptz().default(now()),
});
```

```typescript
// modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts
import { enumType, foreignId, idPrimaryKey, jsonb, now, table, text, timestamptz } from 'voltis/database';
import { teams } from '@modules/Accounts/Infrastructure/Persistence/Schema/TeamsTable';

type UserSettings = {
    theme: 'light' | 'dark';
    newsletter: boolean;
};

export const planType = enumType('plan', ['free', 'pro']);

export const users = table('users', {
    id: idPrimaryKey(),
    email: text().unique(),
    name: text().nullable(),
    plan: planType.default('free'),
    teamId: foreignId(() => teams.id).nullable(),
    settings: jsonb<UserSettings>().nullable(),
    createdAt: timestamptz().default(now()),
});
```

Then read, write, page, stream and inspect:

```typescript
// Illustrative — assumes the users and teams tables declared above
import { count, db } from 'voltis/database';

// Read — a flat row per user, typed from the declaration
const pros = await db().from(users)
    .where(users.plan.eq('pro'))
    .orderBy(users.createdAt.desc())
    .limit(20)
    .get();
// → readonly { id: number; email: string; name: string | null; plan: 'free' | 'pro'; … }[]

// Join and aggregate — the row is the select list
const sizes = await db().from(teams)
    .innerJoin(users, users.teamId.eq(teams.id))
    .select(teams.name, count().as('members'))
    .groupBy(teams.name)
    .get();
// → readonly { name: string; members: number }[]

// Write — and read the new row's key back in the same round trip
const id = await db().insert(users).values({ email: 'ada@example.com' }).returning(users.id).value();
// → number

await db().update(users).set({ plan: 'pro' }).where(users.id.eq(id)).execute();
// → 1 — the affected row count

// Page — a keyset walk with protected cursors
const page = await db().from(users).orderBy(users.createdAt.desc()).paginate({ size: 20 });
// … or paginate(context.request, { defaultSize: 20 }) at the HTTP boundary — the page comes back with its links
// → a Page: items, size, count, hasNext, hasPrevious, nextCursor, previousCursor — serialising to { data, meta }

// Stream — one row at a time over a server-side cursor
for await (const user of db().from(users).stream())
{
    void user;
}

// Inspect — the statement any builder would send
const compiled = db().from(users).where(users.plan.eq('pro')).toSql();
// → { text: 'select … from "users" where "users"."plan" = $1::"plan"', parameters: ['pro'] }
```

---

## How it stands on the foundation

- **Routing.** A statement's nature is derived from what the builder compiled, never sniffed from its text: a select is a read, a write is a write, and a select whose `with()` carries a write is a write. A row lock is not a nature — a locking select is refused outside a transaction and inside one runs on the transaction's connection. Sticky read-your-writes applies as it does to the verbs. See [Read/write splitting](../read-write-splitting.md#how-queries-route).
- **Observability.** Every builder statement is timed by the slow-query threshold, carries [statement annotations](../monitoring.md#statement-annotations) when they are on, and logs statement text with a parameter *count*, never values — the module's one redaction line.
- **Errors.** Every refusal the builder makes and every failure it reports is a member of the [`DatabaseError` family](../errors.md#query-builder-errors): a declaration bug is `SchemaDefinitionError`, a query the builder cannot honour is `QueryBuildError`, and the server's own failures arrive as `QueryExecutionError` and its typed subclasses.
- **Execution.** A statement leaves the process in one place: an encrypted column's bind is replaced by its token there, the annotation is appended there, and the same driver runs it as runs the verbs.

---

## Requirements and what it is not

- **The declaration is trusted, never verified.** Nothing compares a `table()` declaration with the database's catalogue — a wrong declaration surfaces as a server error, a failed decode, or not at all ([Schema — requirements](../schema/index.md#requirements-and-what-it-is-not)). A vector's dimension count is checked on the way out and on the way back in.
- **Extensions must exist.** `vector(n)` needs pgvector and `citext()` needs `citext` installed in the database; the builder emits no `create extension` ([Schema — requirements](../schema/index.md#requirements-and-what-it-is-not)).
- **Encrypted columns and protected cursors use the app's `APP_KEY`** through the Encryption module — a rotation without the previous key listed breaks both ([Encrypted columns](./encrypted-columns.md#key-rotation), [Pagination](./pagination.md#cursors)).
- **It is not an ORM, a migration tool or a schema introspector.** A `table()` declaration describes a table that must already exist — [keeping the database in step with it](../schema/declaring-tables.md#the-database-must-match-the-declaration) is yours to do. The [ORM](../orm/index.md) is built on the builder rather than inside it, and ships beside it; [migrations](../schema/index.md#coming-later), introspection and other dialects are later phases that build on these pages.

---

## Further reading

The example app's `DatabaseDemo` module (`apps/example-app/modules/DatabaseDemo/`) runs the builder end to end against a real server: the `db:query-demo` console command and the `/database/query-builder/*` routes declare their own tables, then read, write, upsert, stream, page and inspect through the same calls these pages show.

---

## Documentation

**Declaring**

- [Schema](../schema/index.md) — the `table()` declarations every query is typed over, in a section of their own: declaring tables, column types, keys and relations, constraints and indexes, generated and identity columns, schema files and `create:table`, and `schema:validate`.

**Reading**

- [Reading](./reading.md) — `from()`, what comes back, joins and nullability, filtering, grouping, distinct, ordering, limits, the terminals and where a read runs.
- [Composing queries](./composing-queries.md) — conditional clauses, reusable scopes, subqueries as values, named queries, set operations, CTEs, `recursive()` and data-modifying CTEs.

**Expressing**

- [Expressions](./expressions.md) — the model, the operators every column has, null semantics, combinators, output keys, never-null, fallbacks and conditionals, casting, server-side values and the `sql` fragment.
- [Operators by family](./operators.md) — the numeric, text, enum, boolean, temporal, array and binary operator tables, and why a derived value keeps its family.
- [JSON columns](./json.md) — `jsonb` and `json`, leaves and paths, document operators, rewrites, shapes and the prototype-safe read.
- [Full-text search and vectors](./full-text-and-vectors.md) — `tsvector` and its configuration, `matches()` and the query parsers, ranking; `vector(n)`, distances and nearest neighbours.
- [Aggregates and window functions](./aggregates-and-windows.md) — every aggregate with its decode, `filter()` / `distinct()`, `over()`, named windows, the window functions and frames.

**Writing**

- [Writing](./writing.md) — `insert`, `update`, `delete`, `returning()`, the unrestricted-write guard, conditional clauses on writes, `truncate` and where a write runs.
- [Upserts and merge](./upserts-and-merge.md) — `onConflict` arms, `excluded()`, `doUpdateFromExcluded()`, `merge` and its arms, `mergeAction()`, and why an upsert is `on conflict`.

**Concurrency and scale**

- [Locking reads](./locking.md) — the four strengths, `LockOptions`, why a lock needs a transaction, terminals under a lock, nested locks, timeouts and what cannot lock.
- [Streaming](./streaming.md) — `stream()`, what a suspended cursor holds and why the idle watchdog exists, no mid-read cancellation, failures, streams inside a transaction and observability.
- [Chunking](./chunking.md) — `chunk()` in both forms, what every keyset walk requires, boundaries, walking a custom key, the guarantees and connection use.
- [Pagination](./pagination.md) — `paginate()` and the `Page` invariant, ordering into a keyset, protected cursors and `scope`, handling a bad cursor, and `paginateByOffset()` — and the request forms of both, whose contract is the [Pagination module's](../../pagination/index.md).

**Cross-cutting**

- [Soft deletes](./soft-deletes.md) — the `softDeletes` option's read filter: which reads it applies to, joins, subqueries and set operations, `withTrashed()` and `onlyTrashed()` with their refusals, why a write's own table runs as written, MERGE, raw SQL and tagged templates, and cursors.
- [Encrypted columns](./encrypted-columns.md) — `.encrypted()`, what is refused and why, the purpose contract and the `Lockbox` interop, column-bound not row-bound, the rename hazard, key rotation, failures and inspection.
- [Inspecting and explaining](./debugging.md) — `toSql()`, `toDebugSql()`, `dump()` / `dumpDebugSql()`, `explain()`, where inspection lives, option validation and what inspection never shows.
