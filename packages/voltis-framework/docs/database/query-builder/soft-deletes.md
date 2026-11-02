# Soft deletes

A table declared with the `softDeletes` option has its **retired** rows — those whose soft-delete column holds a time — hidden from every query-builder read. The builder adds the filter itself, `"posts"."deleted_at" is null` for each such table a statement reads, so `db().from(posts).get()` returns live posts without the query saying so. `withTrashed()` reads retired rows too, and `onlyTrashed()` reads only them.

The filter is for reads. A write's own table runs as written — an `update()` or `delete()` matches its WHERE with retired rows included, and `delete()` is a real DELETE — and raw SQL is never filtered. Repositories read through the same filter, and add `remove()`, `restore()` and `hardDelete()` on top: [ORM — Soft deletes](../orm/soft-deletes.md).

---

## The option

The option is declared on the table, once. The Blog's `posts` table, from the ORM pages, carries it:

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts
import { foreignId, idPrimaryKey, integer, softDeletes, table, text, timestamps } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const posts = table('posts', {
    id: idPrimaryKey(),
    authorId: foreignId(() => users.id),
    title: text(),
    slug: text().unique(),
    body: text(),
    version: integer().default(1),
    ...timestamps(),
    ...softDeletes(),
}, { timestamps: true, softDeletes: true, versionColumn: true });
```

`softDeletes: true` means the `deletedAt` column `...softDeletes()` declares; a string names a nullable `timestamptz` column declared another way ([Declaring tables](../schema/declaring-tables.md#declaring-a-table)). A live row holds `NULL` in it. A table without the option is never filtered.

---

## Which reads are filtered

Every read of a select over a soft-delete table is filtered: `get()`, `first()`, `firstOrFail()`, `value()`, `pluck()`, `count()`, `exists()` and `notExists()`, `stream()`, `paginate()`, `paginateByOffset()` and its total, and `chunk()`. Inspection shows the statement as it runs, predicate included — `toSql()`, `toDebugSql()`, `dump()`, `dumpDebugSql()` and `explain()` ([Inspecting and explaining](./debugging.md)):

```typescript
// Illustrative — assumes the posts table above
import { db } from 'voltis/database';

const live = await db().from(posts).select(posts.id, posts.title).get();
// → select "posts"."id" as "c0", "posts"."title" as "c1" from "posts" where "posts"."deleted_at" is null

const total = await db().from(posts).where(posts.authorId.eq(7)).count();
// → the author's live posts
```

The predicate is added **when the statement is built** — when it is first read out, by a terminal, `toSql()`, a subquery or a splice — never as a clause baked into the builder. So `withTrashed()` and `onlyTrashed()` may sit anywhere in the chain, and the clauses chained after an opt-out keep it.

---

## Joins

Each soft-delete source the statement reads is filtered, joined ones included, and the predicates are placed so that a join keeps its meaning:

- **Every soft-delete source gets its predicate in WHERE.**
- **A joined source also gets it in its join's ON**, so a retired row never matches. A cross join has no ON, and its source is filtered in WHERE only.
- **A right or full join's ON also carries the predicates of the sources it fills with nulls.**

A null-extended row holds `NULL` in its soft-delete column, so the WHERE copies keep it. The result is the join you would write by hand over live rows only — a left join from `users` to their posts still returns a user whose posts are all retired, with nulls in the post columns:

```typescript
// Illustrative — assumes the users table from Declaring tables and the posts table above
import { count, db } from 'voltis/database';

const authors = await db().from(users)
    .leftJoin(posts, posts.authorId.eq(users.id))
    .groupBy(users.id)
    .select(users.email, count(posts.id).as('livePosts'))
    .get();
```

```sql
select "users"."email" as "c0", count("posts"."id") as "c1" from "users" left join "posts" on "posts"."author_id" = "users"."id" and "posts"."deleted_at" is null where "posts"."deleted_at" is null group by "users"."id"
```

In the same way, a right join returns each live row of the table it joins, with nulls for an earlier source whose matching row is retired, and a full join hides retired rows on both sides.

---

## Subqueries, named queries and set operations

A builder handed to another statement is filtered by its own rules when it is handed over: a subquery (`single()`, `exists()`, an `in()` list), a named query (`as()`), a CTE body, a `recursive()` member, the SELECT of an INSERT … SELECT, and each side of a set operation. The outer statement's `withTrashed()` and `onlyTrashed()` never reach into them — an opt-out goes on the builder that reads the table:

```typescript
// Illustrative — assumes the users table from Declaring tables and the posts table above
import { db, exists } from 'voltis/database';

const writers = await db().from(users)
    .where(exists(db().from(posts).where(posts.authorId.eq(users.id))))
    .select(users.id)
    .get();
// → … where exists (select … from "posts" where "posts"."author_id" = "users"."id" and "posts"."deleted_at" is null)

const everyId = await db().from(posts).select(posts.id)
    .union(db().from(posts).withTrashed().select(posts.id))
    .get();
// → (select … where "posts"."deleted_at" is null) union (select "posts"."id" as "c0" from "posts")
```

A set operation takes only ordering, limit and offset, so `withTrashed()` or `onlyTrashed()` on the compound itself is refused at the call with [`QueryBuildError`](../errors.md#querybuilderror): `withTrashed() applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining`. A statement that reads `posts` only through a named query does not read it as a soft-delete source, so naming `posts` in the outer statement's opt-out is refused, as a table the statement does not read ([`withTrashed()` and `onlyTrashed()`](#withtrashed-and-onlytrashed)).

Every `QueryBuildError` message begins `The query cannot be built: `; the refusals quoted inline on this page give the text that follows it.

---

## `withTrashed()` and `onlyTrashed()`

Each takes the tables it applies to, or none:

| Call | Reads |
|---|---|
| `withTrashed()` | every row of every soft-delete source — a no-op when no source has the option |
| `withTrashed(posts)` | every row of the tables named, the others still filtered |
| `onlyTrashed()` | only the retired rows of every soft-delete source |
| `onlyTrashed(posts)` | only the retired rows of the tables named, the others still filtered |

```typescript
// Illustrative — assumes the posts table above
import { db } from 'voltis/database';

const binned = await db().from(posts).onlyTrashed()
    .select(posts.id, posts.title)
    .orderBy(posts.deletedAt.desc())
    .get();
// → select "posts"."id" as "c0", "posts"."title" as "c1" from "posts" where "posts"."deleted_at" is not null order by "posts"."deleted_at" desc

const everything = await db().from(posts).withTrashed().select(posts.id).get();
// → select "posts"."id" as "c0" from "posts"
```

How the calls combine and what they refuse, each with `QueryBuildError` before any SQL:

- **A named table is a table reference, or an `alias()` of one** named by its alias, so one alias of a table can read retired rows while another does not.
- **A named table must declare the option.** This is not a compile error — any table reference type-checks — and is refused at the call: `withTrashed() names 'users', whose table() declares no softDeletes option`.
- **A named table must be one the statement reads as a soft-delete source** by the time the statement is built, or the call is refused then: `withTrashed() names 'posts', which this statement does not read as a soft-delete source`. A table joined after the call counts; one read only inside a subquery or a named query does not.
- **`onlyTrashed()` naming no table needs a soft-delete source.** A select that reads none in its own FROM and joins is refused when it is built, rather than reading every row: `onlyTrashed() works on retired rows, and this statement reads no table that declares the softDeletes option, so none of its rows is ever retired; a subquery, a named query or a CTE body takes onlyTrashed() on its own builder`. `withTrashed()` naming no table stays a no-op there.
- **The last call naming a source wins for it, and a call naming no table replaces every earlier one.** `withTrashed().onlyTrashed()` reads only retired rows; `onlyTrashed().withTrashed(posts)` reads only the retired rows of every source but `posts`, which it reads in full.

### Under a join that fills with nulls

`onlyTrashed()` on a source a join can fill with nulls — a left join's joined table, the tables before a right join, and every table up to and including a full join's — keeps the null-extended rows: its WHERE copy keeps a row whose primary key is `NULL` as well as a retired one, telling a null-extended row from a retired row by the table's primary key. A left join from `users` to their retired posts therefore also returns the users who have none:

```typescript
// Illustrative — assumes the users table from Declaring tables and the posts table above
import { db } from 'voltis/database';

const binByAuthor = await db().from(users)
    .leftJoin(posts, posts.authorId.eq(users.id))
    .onlyTrashed(posts)
    .select(users.email, posts.title)
    .get();
```

```sql
select "users"."email" as "c0", "posts"."title" as "c1" from "users" left join "posts" on "posts"."author_id" = "users"."id" and "posts"."deleted_at" is not null where "posts"."id" is null or "posts"."deleted_at" is not null
```

Such a source with no primary key cannot be told apart that way — a `post_archive` table declared without one, say — so it is refused when the statement is built: `onlyTrashed() cannot filter 'post_archive' here — a join can fill it with nulls, and telling a null-extended row from a retired one needs the table's primary key, which it does not declare`.

### Where the calls exist

On a select, an update, a delete, and a merge after `using()`. An insert, a `returning()` query, a truncate and a merge before `using()` have none; an insert's select takes its own.

---

## Writes run as written

The table a write changes is never filtered:

- **`update()` and `delete()` match their WHERE with retired rows included**, and `delete()` stays a real DELETE.
- **`insert()`, an upsert, a merge's target and `truncate()`** are never filtered either.

So retiring and restoring by hand are ordinary updates, stamped and versioned as any update is ([Writing — Timestamps and versions](./writing.md#timestamps-and-versions)), and purging is an ordinary DELETE:

```typescript
// Illustrative — assumes the posts table above
import { db, now } from 'voltis/database';

await db().update(posts).set({ deletedAt: now() }).where(posts.authorId.eq(7)).where(posts.deletedAt.isNull()).execute();
// → update "posts" set "deleted_at" = now(), "updated_at" = $1, "version" = "posts"."version" + $2 where "posts"."author_id" = $3 and "posts"."deleted_at" is null

await db().update(posts).set({ deletedAt: null }).where(posts.id.eq(1)).execute();
// → update "posts" set "deleted_at" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4

await db().delete(posts).where(posts.deletedAt.isNotNull()).execute();
// → delete from "posts" where "posts"."deleted_at" is not null
```

`now()` is the database server's time, while the update time is the framework clock's, bound as a value; `set({ deletedAt: Clock.now() })`, with `Clock` from `voltis/datetime`, takes the retirement time from the framework clock too, as a repository's `remove()` does.

A builder write leaves the objects a request already holds as they were loaded:

- **On a versioned table**, unless the write said `withoutVersioning()`, a later repository save that writes something to an object whose row the write changed fails as stale; a restore of an object held as retired always writes something, since it clears the soft-delete column. A removal and a `hardDelete()` are not checked ([ORM — Optimistic locking](../orm/optimistic-locking.md)).
- **An object whose row the write retired stays marked live** in the request that holds it: a repository's plain `find()` still answers it from the identity map, and a later `remove()` of it matches no live row and writes nothing ([ORM — Soft deletes](../orm/soft-deletes.md#removing-a-row--remove)).

### What a write reads

An `update()`'s `from()` sources and a `delete()`'s `using()` sources are read, so they are filtered, in WHERE, and their `withTrashed()` and `onlyTrashed()` act on those sources only. `withTrashed()` there can widen which target rows the join matches:

```typescript
// Illustrative — assumes the users table from Declaring tables and the posts table above
import { db } from 'voltis/database';

await db().update(users).from(posts).set({ plan: 'pro' }).where(posts.authorId.eq(users.id)).execute();
// → update "users" set "plan" = $1::"plan" from "posts" where "posts"."author_id" = "users"."id" and "posts"."deleted_at" is null
```

- **Naming the write's own table is refused** as a table the statement does not read: `db().update(posts).withTrashed(posts)` fails when it is built with `withTrashed() names 'posts', which this statement does not read as a soft-delete source`.
- **`onlyTrashed()` naming no table, on a write whose `from()` or `using()` reads no soft-delete table, is refused** when it is built, since the table it writes is never filtered: `onlyTrashed() works on the retired rows of the tables an update reads in from(), and this one reads none that declares the softDeletes option; the table it updates is never filtered, so match that table's retired rows in where()`. A DELETE's message names `using()` and the table it deletes from. To write only a table's retired rows, say so in `where()`: `where(posts.deletedAt.isNotNull())`.
- **The unrestricted-write guard judges your own `where()`.** The predicate added for a joined source never makes an update or delete without `where()` count as restricted, so it is still refused with `UnrestrictedWriteError` ([Writing — The unrestricted-write guard](./writing.md#the-unrestricted-write-guard)).

### Upserts

An upsert's target is never filtered, and a unique constraint covers retired rows too, so an upsert whose conflict key matches a retired row takes its conflict arm on that row: an update arm updates it, and it stays retired unless the arm clears its soft-delete column ([Upserts and merge](./upserts-and-merge.md)).

---

## MERGE

A MERGE reads its source through its ON, and a filter there would turn a retired source row into NOT MATCHED and fire the insert arms. So a merge whose source is a soft-delete table is refused unless it says `withTrashed()`. The refusal fires when the statement is built — at `execute()`, `returning()`, `toSql()`, `dump()` and `explain()` — before any SQL:

```
The query cannot be built: merge() cannot read the soft-delete table 'posts' as its source — a filter in a MERGE's ON would turn a retired source row into NOT MATCHED and fire the insert arms; merge from a filtered named query (from(table).as(name)), or call withTrashed() to merge every row, retired ones included
```

The other way in is a named query, which its own builder filters. Keeping a search index in step with the live posts:

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/PostSearchIndexTable.ts
import { foreignId, table, text } from 'voltis/database';
import { posts } from './PostsTable';

export const postSearchIndex = table('post_search_index', {
    postId: foreignId(() => posts.id).primaryKey(),
    title: text(),
});
```

```typescript
// Illustrative — assumes the posts table and the postSearchIndex table above
import { db } from 'voltis/database';

const livePosts = db().from(posts).select(posts.id, posts.title).as('live_posts');

await db().merge(postSearchIndex)
    .using(livePosts, postSearchIndex.postId.eq(livePosts.id))
    .whenMatched().thenUpdate({ title: livePosts.title })
    .whenNotMatched().thenInsert({ postId: livePosts.id, title: livePosts.title })
    .whenNotMatchedBySource().thenDelete()
    .execute();
// → merge into "post_search_index" using (select … from "posts" where "posts"."deleted_at" is null) as "live_posts" on …
```

A retired post is not in `live_posts`, so its index row is NOT MATCHED BY SOURCE and deleted.

- **`withTrashed()` merges every source row**, retired ones included. Naming a table, it must name the source, or it is refused when built as a table the statement does not read. It holds through the arms chained after it.
- **`onlyTrashed()` on a merge is refused at the call**, and typed `never`: `onlyTrashed() cannot apply to a merge — the filter would sit in the MERGE's ON and turn every live source row into NOT MATCHED; merge from a named query that selects the retired rows (from(table).onlyTrashed().as(name))`.
- **The merge's target is never filtered**, so its arms reach retired target rows.

---

## Raw SQL and tagged templates

SQL text is never filtered: the [query verbs](../running-queries.md), a tagged template's own text, and a table reference interpolated into one, which writes the bare table name. A select builder interpolated into a template carries its filter, as it does everywhere else:

```typescript
// Illustrative — assumes the posts table above
import { db } from 'voltis/database';

const every = await db().sql`select * from ${posts}`;
// → select * from "posts" — retired rows included

const live = await db().sql`select * from ${posts} where deleted_at is null`;
// → the filter, written by hand

const spliced = await db().sql`select count(*)::int from (${db().from(posts).select(posts.id)}) as p`.value<number>();
// → select count(*)::int from (select "posts"."id" as "id" from "posts" where "posts"."deleted_at" is null) as p
```

What each interpolation becomes is on [Tagged templates — What an interpolation becomes](../tagged-templates.md#what-an-interpolation-becomes).

---

## Cursors

The filter's predicates are part of a keyset cursor's fingerprint, the hash of the query's shape ([Pagination — A cursor is bound to the query's shape](./pagination.md#a-cursor-is-bound-to-the-querys-shape)). So:

- **Declaring the option on a table invalidates the live cursors of every query over it**, since each query's WHERE changes shape.
- **A cursor minted under `withTrashed()` or `onlyTrashed()` is refused by the same query without it**, and the reverse, with `InvalidCursorError`. The request form answers it as `InvalidCursorException`, a `400`; the options form needs the app's own mapping ([Pagination — Handling a bad cursor](./pagination.md#handling-a-bad-cursor)).

---

## What to watch

- **Raw SQL sees retired rows.** A query written as SQL text reads every row; add `deleted_at is null` yourself, or interpolate a select builder, which carries the filter.
- **Writes reach retired rows.** An `update()` or `delete()` with a broad WHERE changes or deletes retired rows too. Add `where(posts.deletedAt.isNull())` to touch live rows only.
- **A unique constraint covers retired rows.** The database knows nothing of the option: a retired post's `slug` stays taken, and an upsert's update arm on it updates the retired row. A partial unique index scoped to live rows is what lets a live row reuse the value ([Constraints and indexes — Unique constraints](../schema/constraints-and-indexes.md#unique-constraints-and-the-unique-validation-rule)).
- **The database validation rules differ on retired rows.** `.unique()` reads through `withTrashed()`, so it counts them, while `.exists()` keeps the filter; a `where` narrows either ([Database rules — Retired rows](../../validation/database-rules.md#retired-rows)).
- **An opt-out applies to the statement it is called on.** A subquery, a named query or a set operation's side takes its own `withTrashed()`.
- **Adopting the option changes every read at once.** Every read of the table starts hiding the rows the column marks, and every keyset cursor in flight over it is refused.

---

## Related

- [ORM — Soft deletes](../orm/soft-deletes.md) — `remove()`, `restore()`, `hardDelete()` and the trashed views on repositories, and what a retired object is inside a request.
- [Reading](./reading.md) — sources, joins and nullability, and the terminals the filter applies to.
- [Writing](./writing.md#timestamps-and-versions) — the stamping and versioning a hand-written retirement or restore gets, and the unrestricted-write guard.
- [Upserts and merge](./upserts-and-merge.md) — the upsert arms and `merge` and its arms, whose source this page's refusal guards.
- [Composing queries](./composing-queries.md) — subqueries, named queries, set operations and CTEs, each filtered by its own builder.
- [Pagination](./pagination.md) — cursors and their fingerprint, which the filter is part of.
- [Database rules — Retired rows](../../validation/database-rules.md#retired-rows) — how `.unique()` and `.exists()` treat retired rows.
- [Errors — `QueryBuildError`](../errors.md#querybuilderror) — the reference entry for every refusal on this page.
