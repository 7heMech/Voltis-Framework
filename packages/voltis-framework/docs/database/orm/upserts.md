# Upserts

An upsert writes a row by one of its table's unique keys, inserting it when no row holds that key: `this.tags.firstOrCreate({ name: 'news' })` hands back the `news` tag, creating it when there is none, and `this.posts.updateOrCreate({ slug }, { title, body, authorId })` creates the post or brings the stored one up to date. Both are verbs of a [table repository](./table-repositories.md), built on the query builder's INSERT … ON CONFLICT ([Upserts and merge](../query-builder/upserts-and-merge.md)).

They exist for the write that cannot be made safely in two steps. Reading a row and inserting it when the read finds nothing races with another request doing the same: both reads find nothing, and one INSERT breaks the unique key. One statement on the key lets the database decide which request inserts, and the other finds the row. That is also why an upsert, unlike every other repository write, **runs at once**: it is not staged, and no `commit()` is needed to write it.

The examples use the Blog module's `tags` and `posts` tables, whose `name` and `slug` columns are unique, and a repository over `tags`:

```typescript
// modules/Blog/Infrastructure/Persistence/TagRepository.ts
import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { tags } from '@modules/Blog/Infrastructure/Persistence/Schema/TagsTable';

export class TagRepository extends TableRepository<typeof tags>
{
    protected readonly table = tags;
}
```

An aggregate repository has no upserts; upserts on tier 2 are *Not yet implemented*. An aggregate is changed by loading its root, applying its rules and staging it ([Aggregate repositories](./aggregate-repositories.md)).

---

## `firstOrCreate()`

`firstOrCreate(match, values?)` hands back the row `match` finds, or inserts one from `match` and `values` when none does. It writes nothing to a row that exists:

```typescript
// Illustrative — inside a controller action, with TagRepository injected as this.tags
const name = await context.request.paramAs('name', v.string());
const tag = await this.tags.firstOrCreate({ name: name });   // the stored tag, or a new one

return context.response.json({ data: { id: tag.id, name: tag.name } });
```

It sends the INSERT, and reads the row back only when the INSERT left an existing row alone:

```sql
insert into "tags" ("name") values ($1) on conflict ("name") do nothing returning "tags"."id" as "c0", "tags"."name" as "c1"
-- only when a row already had the name:
select "tags"."id" as "c0", "tags"."name" as "c1" from "tags" where "tags"."name" = $1 limit $2
```

`values` holds the rest of the new row: the columns the INSERT needs beyond the match. It is required when the match leaves out a column the table needs a value for, and optional when the match already gives the INSERT everything, as `{ name }` does for `tags`. On `posts`, a new post needs its author, title and body:

```typescript
// Illustrative — inside a controller action, with input validated by StorePostRequest
const post = await this.posts.firstOrCreate(
    { slug: input.slug },
    { authorId: input.authorId, title: input.title, body: input.body }
);
```

When the slug is taken, the values are not written: the stored post comes back as it is, whatever title and body it holds.

---

## `updateOrCreate()`

`updateOrCreate(match, values)` inserts the row, or updates the one `match` finds with `values`, in one statement:

```typescript
// Illustrative — inside a controller action, with input validated by StorePostRequest
const post = await this.posts.updateOrCreate(
    { slug: input.slug },
    { authorId: input.authorId, title: input.title, body: input.body }
);
```

```sql
insert into "posts" ("slug", "author_id", "title", "body", "created_at", "updated_at") values ($1, $2, $3, $4, $5, $6)
on conflict ("slug") do update set "author_id" = excluded."author_id", "title" = excluded."title", "body" = excluded."body", "updated_at" = excluded."updated_at", "version" = "posts"."version" + $7
where "posts"."author_id"::text is distinct from excluded."author_id"::text or "posts"."title"::text is distinct from excluded."title"::text or "posts"."body"::text is distinct from excluded."body"::text
returning "posts"."id" as "c0", … "posts"."deleted_at" as "c8"
```

The update sets each value from `excluded`, the row the INSERT would have written, and only when one of them differs from what the stored row holds: that is the WHERE clause above, the update's guard. A row already holding every value is left alone, with no update time stamped and no version moved, and read back as it is, in a statement of its own.

### The guard compares values as text

The guard compares each value as Postgres prints it (`::text`, with IS DISTINCT FROM), which is exact for every type, even those whose own equality is looser:

- **A `citext` change of case is an update,** though `citext` compares `'News'` and `'news'` as equal.
- **On a `numeric()` column declared with no precision, a change of scale is an update,** though `1.5` and `1.50` are equal numbers. A column declared with a precision holds a fixed scale, so both values print alike.
- **A `json` document compares by the text it was stored with,** so the same document written with other spacing is an update.

The guard is dropped for the **whole statement**, so the matching row is always updated, stamped and its version moved, when any value belongs to:

- **an [encrypted column](../query-builder/encrypted-columns.md),** whose stored ciphertext never matches a fresh one;
- **a column declaring a collation** (`collate(...)`), which may compare unequal strings as equal.

### Keys and empty values

- **A primary-key value in `values` belongs to the new row only.** The INSERT sends it, and the update never moves the matching row's key.
- **With no values other than a primary key's, `updateOrCreate()` is `firstOrCreate()`:** an INSERT that does nothing on a conflict, and a read of the row it left alone.

---

## The match

The match names the row by a unique key, and that key is the INSERT's conflict target. So `match` must name exactly the columns of one unique key the table declares:

- a unique constraint, a column's `unique()` among them;
- a unique index over plain columns that is not partial, since a conflict target names columns, never an index's predicate;
- the primary key.

For any other match, the promise the call returns rejects with [`QueryBuildError`](../errors.md#querybuilderror) before any SQL, listing the keys the table offers. Matching posts by their title, which is not unique:

```typescript
// Illustrative — inside a controller action: title is no unique key of posts
await this.posts.firstOrCreate({ title: input.title }, { authorId: input.authorId, slug: input.slug, body: input.body });
```

```
The query cannot be built: firstOrCreate() matches by 'title', which is not one unique key table 'posts' declares: match by exactly the columns of one of ('slug'), ('id'). A partial unique index does not count: an upsert's conflict target names columns, never the index's predicate.
```

The list names the primary key even when the database generates it, as `posts`' `id` is, though no upsert can match by such a key (below).

Also refused with `QueryBuildError` before any SQL, its promise rejecting, inside a request scope or outside one. Each message begins `The query cannot be built:`, and the text quoted inline is what follows:

- **A match cell holding `null` or `undefined`.** NULL never conflicts with a unique key, so the row would always be inserted: `firstOrCreate() matches column 'name' against no value: NULL never conflicts with a unique key, so the row would always be inserted. Match by values.`
- **A column named in both `match` and `values`.** The match decides which row is meant, so each column is named once. The type refuses it in an object literal while the match leaves other insert columns for `values`; when it leaves none, as on `tags`, `values` is typed `{}` and the refusal comes at run time, as it does for values passed in from a variable.
- **An `undefined` value.** Leave the column out to let it take its default, or set it to `null` for SQL NULL.
- **A value for a column the table does not declare, or one the database generates,** refused by the INSERT as it is built, as the builder's `values()` refuses it: `table 'tags' (as 'tags') declares no column 'colour'`.
- **A versioned table's version column in `values`.** Only the table's writes move the version, and one set by hand could let a stale save through. The type admits it, so it is refused at run time:

  ```
  The query cannot be built: updateOrCreate() names the version column 'version' in its values: the repository's commits move the version themselves, and a version set by hand could let a stale save through. Leave it out.
  ```

`match` is typed to the table's insert columns, and `values` to the insert columns the match leaves out. A match by a key the database always generates, such as `posts`' `idPrimaryKey()`, is therefore a compile error: its INSERT could never send the key. Both upserts hand back the full row as a table repository types it: `MutableRow<typeof tags>` from `TagRepository`.

Before the match is judged, an upsert runs its repository's [declaration checks](./table-repositories.md#declaration-checks), the first time the repository is used.

---

## Where the write runs

An upsert writes when it is awaited, not at the next commit:

- **It is one atomic statement,** the INSERT … ON CONFLICT, followed by a read of its own when the statement left the matching row alone.
- **It runs on the write side of its table's connection,** whatever the repository's pin: `this.tags.read.firstOrCreate(...)` writes on the write side too.
- **It joins the transaction open on the table's connection,** if there is one — `this.transactional()` or a `db().transaction()` callback. A transaction open only on another connection does not take it, and the upsert runs and stands on its own.
- **An open manual handle on the table's connection refuses it before any SQL.** A `beginTransaction()` handle is not ambient, so an upsert cannot join it ([Transactions — Manual transactions](../transactions.md#manual-transactions--the-escape-hatch)). Like a `commit()` with writes, it throws [`ManualTransactionOpenError`](../errors.md#manualtransactionopenerror) while a handle is open in the current frame or any live parent frame, even if a callback transaction is also open on that connection. A handle on another connection, or in an unrelated request, does not refuse it. Settle the handle first, or use a callback transaction for the work it belongs to.
- **It is not staged.** `commit()` does not write it, `discard()` does not undo it, and a commit that later fails leaves it written. Only a rollback of the transaction it joined undoes it.

So work that must stand or fall with the upsert runs in one transaction with it. Here a tag is found or created, and the post linked to it through the `post_tags` pivot, both inside `this.transactional()`:

```typescript
// Illustrative — inside a PostController action; postTags is the Blog's post_tags table
await this.transactional(async () =>
{
    const tag = await this.tags.firstOrCreate({ name: name });   // joins the transaction

    await db().insert(postTags)
        .values({ postId: postId, tagId: tag.id })
        .onConflict(postTags.postId, postTags.tagId)
        .doNothing()
        .execute();
});
```

Outside any request scope an upsert still writes, and its row comes back untracked: a plain row the unit of work does not hold, which cannot be staged. An upsert that starts after its request scope has ended is refused with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror) (`scope-ended`) before it sends any SQL, after the match and value checks above, which come first. One whose scope ends while its statement runs is refused once its row is back, and by then the row is written.

An upsert keeps the request scope and transaction it started in while it checks for open manual handles. If its scope ends or that transaction begins to settle during the check, it is refused before any SQL with `UnitOfWorkUnavailableError` (`scope-ended`) or [`TransactionSettledError`](../errors.md#transactionsettlederror) (`handle use`), respectively. Await every upsert before returning from its transaction's callback.

---

## The row that comes back

Inside a request, the row an upsert hands back is tracked by the request's [unit of work](./unit-of-work.md), like a row a finder reads, and belongs to the request ([Where state lives](./where-state-lives.md)). Change it, stage it and commit, and the commit writes an UPDATE of what changed.

**An upsert refreshes the object the request already holds for the row.** A read never does: a finder hands a held object back with the values it holds. An upsert's answer is what the database holds now, so the held object takes every cell of the returned row, and any change the request made to it and has not committed is overwritten:

```typescript
// Illustrative — inside a PostController action, with input validated by StorePostRequest
const post = await this.posts.findOrFail(42);

post.body = 'An edit not yet committed';

const same = await this.posts.firstOrCreate(
    { slug: post.slug },
    { authorId: input.authorId, title: input.title, body: input.body }   // not written: the slug is taken
);
// same === post, and post.body is the stored body again: the edit is gone
```

A row the request did not hold is tracked from then on.

Inside a transaction on the table's connection, the change is undone with the transaction: a rollback that undoes the upsert puts the held object back as it was, its unsaved edit included, or stops tracking a row the request did not hold before the upsert, whether the upsert inserted it or found it. When the whole transaction rolls back, a held object the transaction first loaded then leaves the identity map too, as every object it first loaded does, so a later read of the row builds a new object ([The unit of work — A transaction owns its work](./unit-of-work.md#a-transaction-owns-its-work)).

### Times and versions

- **On a table with the `timestamps` option, the INSERT stamps both times** with `Clock.now()`, read once per call. A time `values` sets is sent as given, and `updateOrCreate()`'s update writes it too, `createdAt` included: leave a creation time out of the values unless the stored row's should change.
- **The update stamps the update time.** A row the guard leaves alone keeps its times.
- **On a table with the `versionColumn` option, the INSERT starts the version at the column's default, and the update moves it on unchecked.** An upsert matches by its key, not by a version it loaded, so it compares no version and is never refused as stale. A row the guard leaves alone keeps its version.

How a commit stamps and checks the same columns is on [Timestamps](./timestamps.md) and [Optimistic locking](./optimistic-locking.md).

---

## Retired rows

On a table with the `softDeletes` option, as `posts` has, a unique key covers retired rows too: a retired post still holds its slug. So the row an upsert matches may be retired:

- **`firstOrCreate()` may hand back a retired row,** read back with its soft-delete column set. It inserts nothing, since the key is taken.
- **`updateOrCreate()` may update a retired row,** which stays retired.

To bring the row back, set the soft-delete column to `null` in `updateOrCreate()`'s values. The guard counts a retired time against NULL as a difference, so the row is updated and comes back live:

```typescript
// Illustrative — inside a controller action, with input validated by StorePostRequest
const post = await this.posts.updateOrCreate(
    { slug: input.slug },
    { authorId: input.authorId, title: input.title, body: input.body, deletedAt: null }
);
```

Or check what `firstOrCreate()` handed back, and restore it through the unit of work:

```typescript
// Illustrative — inside a controller action
if (post.deletedAt !== null)
{
    this.posts.restore(post);
    await this.commit();
}
```

[Soft deletes](./soft-deletes.md) covers `restore()` and the trashed views.

---

## Races and `UpsertRaceError`

Two requests upserting one key at once are what the statement is for: one INSERT writes the row, and the other's statement finds the key taken — `firstOrCreate()`'s leaves the row alone and reads it back, and `updateOrCreate()`'s updates it.

One race remains. When the statement leaves the matching row alone, the read that follows is a statement of its own, and a concurrent transaction can remove the row in between. The upsert then tries once more, and if the row is gone again, it is refused with [`UpsertRaceError`](../errors.md#upsertraceerror), whose `operation` names the call and `tableName` the table:

```
firstOrCreate() on table 'tags' settled on no row, after one retry: a concurrent transaction kept removing the matching row between the upsert, which left it alone, and the read that followed. Retry the operation.
```

Both upserts retry the same way: `updateOrCreate()` leaves a row alone when the row already holds every value.

---

## Other unique keys

The conflict target is the match's key only, so the INSERT can still break another unique key of the table:

- **A violation of another unique key is translated** by the repository's `duplicates`, as a commit's is ([Table repositories — Duplicate keys](./table-repositories.md#duplicate-keys--duplicateof)). The translator then receives the upsert's insert values — `match`, `values` and the stamped times as one plain object, not a tracked row — so it reads only what the call gave. Without a translation, the [`UniqueViolationError`](../errors.md#uniqueviolationerror) propagates.
- **A primary-key collision is refused** with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`primary-key-collision`), with the violation as its `cause`, when the match is another unique key and the INSERT sends a primary key a stored row already holds — on a table whose key the application assigns — and the repository does not translate the primary key.

---

## What to watch

- **An upsert is written though the request then fails.** It runs at once, so a later throw, a failed commit or `discard()` leaves it in place. Put it inside `this.transactional()` with the work it belongs to, so a rollback undoes both.
- **An upsert overwrites a held object's unsaved edits.** Upsert before editing a row, or commit the edits first.
- **An upsert's update is never refused as stale.** On a table with the `versionColumn` option it moves the version without checking it, so it overwrites a change another request committed since your request loaded the row. When a stale write must be refused, load the row, edit it, stage it and commit ([Optimistic locking](./optimistic-locking.md)).
- **A retired row can come back.** On a soft-delete table, check the soft-delete column of what an upsert hands back, or restore the row through `updateOrCreate()`'s values.
- **The guard is exact, not semantic.** A `citext` value in other case, a value at another scale in a `numeric()` column declared with no precision, or a `json` document with other spacing is an update, stamped and versioned; an encrypted or collated value makes every match an update. Normalise values before they reach `updateOrCreate()` when equal-looking input should leave the row alone.
- **An upsert the database refuses inside a transaction leaves the transaction aborted,** as any failed statement does — another unique key's violation, say, translated or not. The refusals above that come before any SQL leave it untouched. Let the failure end the transaction, or run the upsert in a savepoint scope ([Transactions — Savepoints](../transactions.md#savepoints--partial-failure-without-losing-the-transaction)).

---

## Related

- [Table repositories](./table-repositories.md) — the finders, `make()` and the staging verbs, and `duplicateOf()`, which also translates an upsert's violations.
- [Upserts and merge](../query-builder/upserts-and-merge.md) — the builder's INSERT … ON CONFLICT and MERGE, for an upsert of your own shape or many rows in one statement, up to the 65,535 parameters one statement can bind.
- [The unit of work](./unit-of-work.md) — the staged writes an upsert stands apart from, and the identity map it refreshes.
- [Soft deletes](./soft-deletes.md) — retired rows, `restore()` and the trashed views.
- [Transactions](../transactions.md) — the transaction an upsert joins, and savepoints for one that may fail.
- [Errors — `UpsertRaceError`](../errors.md#upsertraceerror) — the reference entry, with its code and fields.
