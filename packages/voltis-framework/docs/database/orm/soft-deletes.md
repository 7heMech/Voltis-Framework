# Soft deletes

On a table declared with the `softDeletes` option, a repository's `remove()` **retires** a row rather than deleting it: the commit sets the row's soft-delete column to the commit's time, and from then on every repository read leaves the row out, as every query-builder read does. `restore()` brings a retired row back, `hardDelete()` deletes it for good, and `withTrashed()` and `onlyTrashed()` give a view of the repository that reads retired rows too, or only them.

A soft delete keeps what a user deleted without every query having to remember to hide it: a post can come back from a bin, an audit can still read it, and rows that point at it keep a row to point at. The filter that hides retired rows lives in the query builder and is the same for every read — which reads it covers, how joins keep their meaning, the opt-outs and raw SQL are on [Query builder — Soft deletes](../query-builder/soft-deletes.md). This page covers what repositories add on top: the staging verbs, the views and what a retired object is inside a request.

---

## Declaring the option

The option is declared once, on the table. The Blog's `posts` table declares it beside the other table options:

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

- **`softDeletes: true` means the `deletedAt` column** that `...softDeletes()` declares, a `timestamptz(3).nullable()`. A string names a nullable `timestamptz` column declared another way: `softDeletes: 'archivedAt'`.
- **A live row holds `NULL` there; a retired row holds the time it was retired.** Nothing else marks a row retired.
- **The declaration is checked when the table is declared** — the column must exist, be nullable and be a `timestamptz` — with the messages on [Declaring tables — Declaration checks](../schema/declaring-tables.md#declaration-checks).

A repository over the table needs nothing more: `PostRepository` from [Table repositories](./table-repositories.md) reads and writes `posts` with every behaviour below.

---

## Removing a row — `remove()`

`remove(row)` stages the row's removal, and the next `commit()` writes it. On a table with the option, the removal is a retirement:

```typescript
// Illustrative — a controller action over PostRepository, from modules/Blog/Interface/Controllers/PostBinController.ts below
public async destroy(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.findOrFail(id);

    // Staged: the commit retires the row rather than deleting it.
    this.posts.remove(post);
    await this.commit();

    return context.response.noContent();
}
```

```sql
update "posts" set "deleted_at" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 and "posts"."deleted_at" is null
```

What a retirement writes:

- **One UPDATE, at the commit's time.** The soft-delete column takes the time the commit read from the framework clock — the same instant every write of that commit is stamped with ([Timestamps](./timestamps.md)). On a table with the `timestamps` option the update time is stamped too, and on one with the `versionColumn` option the version moves on, unchecked: a removal takes the row as it is, whatever was saved since the load ([Optimistic locking](./optimistic-locking.md)).
- **Only the retirement is written.** Changes made to the object's own columns are not part of it. A later `restore()` or save writes them — see [What to watch](#what-to-watch).
- **Only a live row is retired.** The UPDATE requires the soft-delete column to be `NULL`. A row someone else retired or deleted since this request loaded it matches no row, and that is no failure: nothing is written, the row keeps the time it was first retired at, no version moves, and the object is held as retired with the values it was loaded with — so its `deletedAt` still reads `null`.
- **An object the request already holds as retired** writes nothing when it is removed again.
- **A new row that was never committed** has nothing stored to retire: `remove()` takes back its staged INSERT.

On a table without the option, `remove()` stages a DELETE instead ([Table repositories](./table-repositories.md)).

---

## A retired object stays tracked

A committed retirement does not end the object's place in the request. It stays in the request's identity map, marked retired, holding the values the UPDATE wrote — on a row, `deletedAt` holds the commit's time, and `updatedAt` and `version` their new values. So the request can still reach it, and bring it back:

- **A plain view skips it.** `this.posts.find(id)` does not answer from the retired object the request holds; it asks the database, whose filter leaves the retired row out, so while the row stays retired the answer is `null`, and `findOrFail()` throws its not-found error — [`EntityNotFoundError`](../errors.md#entitynotfounderror) unless the repository or the call names another.
- **A `withTrashed()` view answers it.** `this.posts.withTrashed().find(id)` hands back the object the request holds, with no query for the row; the view's relations still load onto it, as on any read.
- **`restore()` still works on it**, within the same request, as below.

The mark follows what a commit writes, never what is merely staged:

- **Until the commit that retires it stands, the object reads as live.** A staged `remove()` changes nothing a read sees.
- **A save that sets or clears the soft-delete column itself moves the mark to match** once it is committed, as a retirement or a restore does.
- **If the transaction the retirement was written in rolls back**, the object reads as live again — [The unit of work](./unit-of-work.md) covers what a rollback puts back.

On an [aggregate repository](./aggregate-repositories.md) the entity takes none of the values a commit writes itself: the retired mark is the unit of work's, not a field on the entity.

---

## Reading retired rows — the trashed views

A repository leaves retired rows out of every read. The trashed views read them:

| View | Its finders, `all()` and `query()` read |
|---|---|
| `this.posts` | live rows only |
| `this.posts.withTrashed()` | live and retired rows |
| `this.posts.onlyTrashed()` | retired rows only |

Each view is the repository with one difference, so it composes with the others — `this.posts.withTrashed().with(this.posts.relations.author)`, `this.posts.read.onlyTrashed()` — and its `query()` keeps the view's selection. A bin's listing is a custom finder over `onlyTrashed()`:

```typescript
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { belongsTo, belongsToMany, duplicateOf, hasMany, relations } from 'voltis/database';
import type { MutableRow } from 'voltis/database';

import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
import { PostSlugTakenException } from '@modules/Blog/Application/Exceptions/PostSlugTakenException';
import { comments } from '@modules/Blog/Infrastructure/Persistence/Schema/CommentsTable';
import { postTags } from '@modules/Blog/Infrastructure/Persistence/Schema/PostTagsTable';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';
import { tags } from '@modules/Blog/Infrastructure/Persistence/Schema/TagsTable';

export class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        comments: hasMany(comments, {
            author: belongsTo(users, comments.authorId),
        }),
        tags: belongsToMany(tags, postTags),
    });

    protected override readonly duplicates = [
        duplicateOf(posts.slug, (post: MutableRow<typeof posts>) => new PostSlugTakenException(post.slug)),
    ];

    /** The newest posts first, each with its author: the listing's named load. */
    public latestWithAuthors()
    {
        return this.with(this.relations.author).query().latest();
    }

    /** The retired posts, the most recently retired first: the bin's listing. */
    public retired()
    {
        return this.onlyTrashed().query().orderBy(posts.deletedAt.desc());
    }
}
```

```sql
-- this.posts.retired().limit(50).get()
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."deleted_at" is not null order by "posts"."deleted_at" desc limit $1
```

How the views read:

- **A repository query takes the same calls.** `this.posts.query().withTrashed()` and `.onlyTrashed()` behave as the repository's views do, and a call on the query after the view's wins: `this.posts.onlyTrashed().query().withTrashed()` reads every row.
- **`find()` and `findOrFail()` answer from the request's identity map only when the view reads the object as it is held.** A plain view skips a retired object the request holds and asks the database; an `onlyTrashed()` view skips a held live one the same way; a `withTrashed()` view answers any object the request holds. An answer from the identity map sends no query for the row, and the view's relations still load onto it.
- **A row the request already holds comes back as the object it holds**, as every read does ([Table repositories](./table-repositories.md)): the view decides which rows the SQL returns, and a row someone else retired or restored since this request loaded it comes back as this request last saw it, values and retired mark included.
- **On a table without the option** `withTrashed()` changes nothing, and `onlyTrashed()` is a compile error, since no row of such a table is ever retired. A table whose type lost its mark — through a cast, say — is refused at the call with [`QueryBuildError`](../errors.md#querybuilderror), before any SQL:

  ```
  The query cannot be built: onlyTrashed() works on retired rows, and table 'users' declares no softDeletes option, so none of its rows is ever retired
  ```

- **A view's selection reaches only the repository's own rows.** The relations a read loads leave their own retired rows out unless the handle asks for them — [Retired rows in relations](#retired-rows-in-relations) below.

---

## Bringing a row back — `restore()`

`restore(row)` stages a retired row's restore: the next commit saves it with its soft-delete column cleared. The row is found through a view that reads retired rows:

```typescript
// Illustrative — a controller action over PostRepository, from modules/Blog/Interface/Controllers/PostBinController.ts below
public async restore(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.withTrashed().findOrFail(id);

    this.posts.restore(post);
    await this.commit();

    return context.response.json({ data: { id: post.id } });
}
```

```sql
update "posts" set "deleted_at" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 and "posts"."version" = $5
```

- **A restore is a save.** It writes the object's other changes in the same UPDATE, edits made before its removal included, and stamps the update time.
- **It is checked.** On a table with the `versionColumn` option it requires the version this request holds for the object — the one it was loaded with, or the one this request's retirement moved it to — and fails with [`StaleEntityError`](../errors.md#staleentityerror) when someone saved the row in between ([Optimistic locking](./optimistic-locking.md)).
- **Restoring a live object saves it**, as `stage()` would: its changes are written, and nothing is when it has none. **Restoring a new row** stages its INSERT.
- **On a table without the option** `restore()` is a compile error, and refused at the call with `QueryBuildError` should the table's type lose its mark: `The query cannot be built: restore() works on retired rows, and table 'users' declares no softDeletes option, so none of its rows is ever retired`.

### Changing your mind before the commit

Staging records what the next commit does to each object, and a later call on the same object changes it:

- **`restore()` or `stage()` after `remove()`** cancels the removal: the commit saves the object instead.
- **`stage()` after `restore()`** keeps the restore, which saves the object's changes too.
- **`remove()` or `hardDelete()` after `restore()`** stages that removal instead.
- **`unstage()`** takes the object out of the commit, whatever was staged for it.

---

## Deleting for good — `hardDelete()`

`hardDelete(row)` stages a real DELETE, on any table — on a soft-delete table too, where `remove()` retires instead. A purge of the bin finds the row through `onlyTrashed()`:

```typescript
// Illustrative — a controller action over PostRepository, from modules/Blog/Interface/Controllers/PostBinController.ts below
public async purge(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.onlyTrashed().findOrFail(id);

    this.posts.hardDelete(post);
    await this.commit();

    return context.response.noContent();
}
```

```sql
delete from "posts" where "posts"."id" = any($1)
```

- **It deletes a live row or a retired one alike**, whichever view loaded it.
- **A DELETE is not version-checked**, and a row already gone when it runs is no failure.
- **A new row that was never committed** has nothing stored: `hardDelete()` takes back its staged INSERT.
- **Once its commit stands, the object is no longer tracked** — what the request can still do with it is on [The unit of work](./unit-of-work.md).

---

## The bin, end to end

The actions above, in one controller beside `PostController`:

```typescript
// modules/Blog/Interface/Controllers/PostBinController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';

export class PostBinControllerDefinition extends Controller
{
    public constructor(private readonly posts: PostRepository)
    {
        super();
    }

    public async destroy(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const post = await this.posts.findOrFail(id);

        // Staged: the commit retires the row rather than deleting it.
        this.posts.remove(post);
        await this.commit();

        return context.response.noContent();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const retired = await this.posts.retired().limit(50).get();

        return context.response.json({
            data: retired.map((post) => ({ id: post.id, title: post.title, deletedAt: post.deletedAt })),
        });
    }

    public async restore(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const post = await this.posts.withTrashed().findOrFail(id);

        this.posts.restore(post);
        await this.commit();

        return context.response.json({ data: { id: post.id } });
    }

    public async purge(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const post = await this.posts.onlyTrashed().findOrFail(id);

        this.posts.hardDelete(post);
        await this.commit();

        return context.response.noContent();
    }
}

export const PostBinController = bindController(PostBinControllerDefinition);
```

```typescript
// modules/Blog/Interface/Routes/bin.routes.ts
import type { Router } from 'voltis/http';
import { PostBinController } from '@modules/Blog/Interface/Controllers/PostBinController';

export function registerPostBinRoutes(router: Router): void
{
    router.delete('/posts/:id', PostBinController.destroy).name('posts.destroy');
    router.get('/posts-bin', PostBinController.index).name('posts.bin');
    router.post('/posts-bin/:id/restore', PostBinController.restore).name('posts.restore');
    router.delete('/posts-bin/:id', PostBinController.purge).name('posts.purge');
}
```

The module registers the bin's routes beside the blog's, in its `boot()` hook:

```typescript
// modules/Blog/BlogModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerPostBinRoutes } from '@modules/Blog/Interface/Routes/bin.routes';
import { registerBlogRoutes } from '@modules/Blog/Interface/Routes/blog.routes';

export class BlogModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controllers inject PostRepository, a concrete class.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerBlogRoutes(router);
        registerPostBinRoutes(router);
    }
}
```

The view each action reads through decides which posts its `findOrFail()` can find. `purge` reads only retired rows, so a live post answers with the 404 the default exception handler gives `EntityNotFoundError`, as a post that does not exist does. `restore` reads every row, so a live post is found, and restoring it writes nothing unless it was changed.

---

## Aggregates and their parts

An [aggregate repository](./aggregate-repositories.md) has the same verbs and views, and they act on the whole aggregate:

- **`remove()` retires the root alone.** Its parts are left as they are, so `restore()` brings the aggregate back whole.
- **`hardDelete()` deletes every part row whose `via` holds the root's key first**, at every level and the deepest first, then the root.
- **A part table may declare the option too.** A part the root no longer holds is then retired at the commit rather than deleted, and retired parts never load — not even when the root is read through `withTrashed()`.

`AggregateRepositoryContract` carries `remove()`, but not `restore()`, `hardDelete()` or the views, so a contract exposes only what its handlers need. A module's contract that needs one declares it — and only when its table has the option, since the compile error those verbs give on a table without it does not reach through a contract, and a call there is refused at runtime instead:

```typescript
// modules/Orders/Application/Contracts/OrderRepositoryInterface.ts
// Illustrative — assumes the orders table declared with { timestamps: true, softDeletes: true } and ...softDeletes()
import type { AggregateRepositoryContract } from 'voltis/application';
import type { Order } from '@modules/Orders/Domain/Entities/Order';

export interface OrderRepositoryInterface extends AggregateRepositoryContract<Order>
{
    findForCustomer(customerId: number): Promise<readonly Order[]>;

    // Declared because the orders table has the softDeletes option.
    findRetired(id: string): Promise<Order | null>;
    restore(order: Order): void;
}
```

Every class that implements the contract now provides both methods, the module's `InMemoryOrderRepository` included. `OrderRepository` already has `restore()` from its base, and implements the finder through a view:

```typescript
// Illustrative — a method of OrderRepository, under the same assumption
public async findRetired(id: string): Promise<Order | null>
{
    return await this.onlyTrashed().find(id);
}
```

---

## Retired rows in relations

Every relation leaves its related table's retired rows out, in a load and in a relation filter alike, whichever view the repository reads through: a `belongsTo()` whose key holds a retired row loads `null`. A handle asks for them with `withTrashed()`, for that relation alone. A comment's post may be retired, so `CommentRepository`, from [Relations — Retired related rows](./relations.md#retired-related-rows), loads it that way:

```typescript
// Illustrative — inside a controller action that injects CommentRepository as comments
const comment = await this.comments.with(this.comments.relations.post.withTrashed()).findOrFail(id);
comment.post.title; // the post, retired or not
```

On a related table without the option, the handle's `withTrashed()` changes nothing.

Loading, narrowing and the rest are on [Relations](./relations.md).

---

## Upserts

`firstOrCreate()` and `updateOrCreate()` match a retired row too, since the unique key they match on covers retired rows: the row they hand back may be retired. They are on [Upserts](./upserts.md).

---

## What to watch

- **Edits made before `remove()` are not written.** The retirement writes only its own columns, and the edited object is then a tracked object changed but never staged, which the request-end report warns about outside production (the `database.orm.warnUnstagedChangesInProduction` setting turns it on there):

  ```
  The unit of work ended with 1 tracked object changed but never staged, so the changes were not written. Stage each object whose changes should be written before committing.
  ```

  Staging the object again after `remove()` cancels the removal. To keep an edit and retire the row, commit the edit first, then remove:

  ```typescript
  // Illustrative — inside a PostController action
  post.title = input.title;
  this.posts.stage(post);
  await this.commit();

  this.posts.remove(post);
  await this.commit();
  ```

- **A unique constraint still holds a retired row's value.** The database knows nothing of the option, so a retired post's `slug` stays taken, and a new post with it fails the commit with `PostSlugTakenException` through the repository's `duplicateOf()`. The `.unique()` validation rule counts retired rows too, matching the constraint ([Database rules — Retired rows](../../validation/database-rules.md#retired-rows)). A partial unique index scoped to live rows, with the rule's `where` scoped the same way, is what lets a live row reuse the value ([Constraints and indexes — Unique constraints](../schema/constraints-and-indexes.md#unique-constraints-and-the-unique-validation-rule)).
- **A staged removal is invisible until its commit.** Between `remove()` and `commit()` the object reads as live, and a plain `find()` still answers it.
- **The views reach only the repository's own rows.** `this.comments.withTrashed()` reads retired comments, but does not bring back a retired post a comment points at; the relation handle's own `withTrashed()` does.
- **Query-builder writes and raw SQL reach retired rows.** A builder `update()` or `delete()` matches its WHERE with retired rows included, and SQL text is never filtered — [Query builder — Soft deletes](../query-builder/soft-deletes.md).

---

## Related

- [Query builder — Soft deletes](../query-builder/soft-deletes.md) — the read filter itself: which reads it covers, joins, the builder's opt-outs, write targets, MERGE and raw SQL.
- [Table repositories](./table-repositories.md) — the finders and staging verbs these views and removals build on, and `remove()` on a table without the option.
- [The unit of work](./unit-of-work.md) — staging, the commit, rollbacks, an object whose row a commit deleted, and the request-end report.
- [Optimistic locking](./optimistic-locking.md) — why a retirement moves the version unchecked and a restore requires it.
- [Timestamps](./timestamps.md) — the one time a commit stamps, the soft-delete column's included.
- [Aggregate repositories](./aggregate-repositories.md) — roots, owned parts and the contracts that declare `restore()`.
- [Relations](./relations.md#retired-related-rows) — retired related rows, and a relation handle's own `withTrashed()`.
- [Upserts](./upserts.md) — `firstOrCreate()` and `updateOrCreate()`, whose match may be a retired row.
- [Declaring tables — Declaration checks](../schema/declaring-tables.md#declaration-checks) — the `softDeletes` option and the checks it runs at declaration.
