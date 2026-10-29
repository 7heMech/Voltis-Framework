# Optimistic locking

On a table declared with the `versionColumn` option, every row carries a version: an integer that each UPDATE a commit writes moves on by one. A query-builder UPDATE moves it too, unless it sets the version itself or opts out with `withoutVersioning()`. A repository's save requires the version this request holds for its object, the one it loaded or the one its last commit moved it to, so when someone else saved the row in between, the UPDATE matches no row and the commit fails with [`StaleEntityError`](../errors.md#staleentityerror) rather than overwrite their change:

```sql
update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 and "posts"."version" = $5
```

Without it, two requests that load the same post and save it both succeed, and where they changed the same column, the second silently overwrites the first. Optimistic locking takes no lock while anyone reads or edits: a conflict is found when it happens, at the save, and the losing request is told. The commit's check covers one request, from the load to the commit. A change a user asks for from a form they opened minutes earlier needs the version they saw, so `versionOf()` hands a version to the caller and `expectVersion()` checks the one that comes back. The query builder moves the version too, without checking it: [Builder writes move the version](#builder-writes-move-the-version).

---

## Declaring a version

The Blog's `posts` table declares a `version` column and turns the option on:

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

- **`versionColumn: true`** names a column called `version`; a string names one declared another way.
- **The column is a NOT NULL integer the database fills.** It sits outside the primary key, is not generated, and takes its first value from the database when an INSERT leaves it out: `integer().default(1)` is the usual form. The forms the option accepts are on [Declaring tables](../schema/declaring-tables.md#declaring-a-table), and the checks `table()` runs on it, with their messages, on [Declaration checks](../schema/declaring-tables.md#declaration-checks).
- **`integer()` serves ordinary rows.** The counter is per row, so it overflows only after that one row has been updated two billion times. A row updated extremely often takes `bigint()` ([`int8` versions](#int8-versions)). Postgres refuses an UPDATE that would overflow the column rather than wrapping it round.

On a table repository the version is one of the row's columns, so `post.version` reads it. The commits move it, and the application never writes it ([A version the application sets](#a-version-the-application-sets)).

---

## What a commit checks

- **A save that writes something.** Its UPDATE moves the version on and requires the version this request holds for the object: the one it was loaded with, or the one this request's last commit moved it to. After the commit, the row holds the new version, and its next save requires that.
- **A restore.** A `restore()` is a save, and is checked the same way ([Soft deletes](./soft-deletes.md)).
- **A save that writes nothing checks nothing.** When none of an object's columns changed, no UPDATE is sent, so nothing compares its version. Only `expectVersion()` refuses a stale view of an object that is saved unchanged.
- **A change to an aggregate's parts alone checks the root.** On a versioned root, adding an order line writes the line and an UPDATE of the root that moves its version and requires the loaded one, so two edits of one aggregate conflict even when they touch different parts:

  ```sql
  insert into "order_lines" ("id", "sku", "quantity", "unit_price", "order_id") values ($1, $2, $3, $4, $5) returning …
  update "orders" set "updated_at" = $1, "version" = "orders"."version" + $2 where "orders"."id" = $3 and "orders"."version" = $4
  ```

  The SQL is from a variant of the Orders module whose `orders` table has the option.

- **A retirement moves the version without checking it.** On a table with the `softDeletes` option, a `remove()` takes the row as it is, whatever was saved since the load. It retires only a live row: one retired or deleted since the load matches nothing, which is no failure, and no version moves. After a retirement that retired the row, this request holds the version it was loaded with plus one, so a later restore or save of the object in the same request is refused when someone saved the row before the retirement.
- **A DELETE is not checked.** `hardDelete()`, and `remove()` on a table without the `softDeletes` option, delete the row by its key, and a row already gone is no failure.
- **An INSERT leaves the version to the column's default.** The new row takes the version the database gave it, and its first save requires that.
- **`updateOrCreate()` moves the version without checking it.** An upsert matches its row by a unique key, not by a version it loaded, so its UPDATE moves the version on unchecked; `firstOrCreate()`, and a row an upsert leaves alone, keep theirs ([Upserts — Times and versions](./upserts.md#times-and-versions)).
- **A rollback puts the version back.** When the transaction around a commit rolls back, the object's recorded version goes back with the rest of it, so its next save requires the version the object held before that commit.

---

## `StaleEntityError` — when the check fails

When a save's UPDATE matches no row, the commit fails with `StaleEntityError`, reason `update-affected-no-row`, `versionChecked: true`:

```
Updating a row of table 'posts' affected no row: the row was deleted, or saved
by someone else (its version moved on), after this request loaded it. None of
the commit's writes stand, and nothing was applied. Load it again and reapply
the change, or let the caller retry.
```

- **Nothing of the commit stands.** A commit in its own transaction rolls back, and an UPDATE the commit sent on its own changed nothing; how a commit inside a transaction of yours fails is on [The unit of work](./unit-of-work.md). Nothing is applied to the objects in memory.
- **The write stays staged.** A later commit in the same request sends it again, and is refused again. To retry in the same request, drop the write with `unstage()` or the commit method `discard()`, then call `clear()` — refused while any write is staged — so the next read builds a new object from the row as it stands, and reapply the change to that object ([`discard()` and `clear()`](./unit-of-work.md#discard-and-clear)).
- **It fires on an unversioned table too.** On a table without the option, a save whose row was deleted after the load matches no row, and fails with the same reason, `versionChecked: false`, and a message that names only the deletion. On a versioned table the same deletion fails with `versionChecked: true` and the message above, which names both causes. A retirement is the exception: one that matches no live row is no failure.
- **`expectVersion()` fails with it too**, with the reason `expected-version-mismatch` ([Carrying a version across requests](#carrying-a-version-across-requests)).
- **Neither message names a version.** The error's own fields, beside `code`, are `reason`, `tableName`, `entityName` (`null` for a row) and `versionChecked`; its full entry is on [Errors — `StaleEntityError`](../errors.md#staleentityerror).

### At the HTTP boundary

The framework's default exception handler answers `StaleEntityError` with **409 Conflict**, for either reason and either value of `versionChecked`, and leaves it out of the error log, as it does every 4xx. The body is generic, since the message names the table; a JSON client receives:

```json
{ "code": "conflict", "message": "409 Conflict" }
```

A userland mapping runs first. A global handler can answer an edit conflict in the application's own words and leave the rest to the default:

```typescript
// shared/Interface/Exceptions/EditConflictExceptionHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import { StaleEntityError } from 'voltis/database';

export class EditConflictExceptionHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        // An edit conflict is an expected outcome, not a fault.
        return ExceptionReport.suppress();
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof StaleEntityError && error.versionChecked)
        {
            return context.response.json(
                {
                    code: 'edit_conflict',
                    message: 'Someone changed or deleted this after you opened it. Reload it to see where it stands.',
                },
                HttpStatus.CONFLICT
            );
        }

        // A row of a table without the option, deleted since the load: the framework default answers its 409.
        return null;
    }
}
```

```typescript
// Illustrative — bootstrap/HttpKernel.ts, showing only its exceptionHandlers field
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { StaleEntityError } from 'voltis/database';
import { EditConflictExceptionHandler } from '@shared/Interface/Exceptions/EditConflictExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        {
            exceptions: [StaleEntityError],
            handler: EditConflictExceptionHandler,
        },
    ];
}
```

The handler layers and the dispatch rule are on [Exception handling](../../core-concepts/exception-handling.md).

---

## Carrying a version across requests

A commit checks the version its own request holds. An edit form is two requests: one shows the post, and a later one saves it, by when someone else may have saved it too. The version the form was shown with travels with it — a hidden field in an HTML form, a property in a JSON body — and comes back with the save:

- **`versionOf(object)`** hands back, as its decimal digits, the version this request holds for one of the repository's objects: the one it was loaded with, or the one its last commit moved it to. It is a plain string, so it can go in a response, a form or a cache.
- **`expectVersion(object, version)`** refuses an object when the version this request holds for it is not the one the caller saw: it throws `StaleEntityError`, reason `expected-version-mismatch`, at once, before any SQL. When the two match it returns, and the commit that saves the object checks the version again, against anyone who saves in the meantime.

The save validates through a form request of its own, `EditPostRequest`: the fields of the Blog's `UpdatePostRequest`, with the version beside them, as the digits `versionOf()` hands out:

```typescript
// modules/Blog/Interface/Requests/EditPostRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class EditPostRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:   v.string().required().max(200),
            body:    v.string().required(),
            version: v.string().required().regex(/^\d{1,18}$/),
        });
    }
}
```

The controller hands the version out with the post, and checks it before changing anything:

```typescript
// Illustrative — PostController's edit and update actions, routed as GET /posts/:id/edit and PUT /posts/:id
public async edit(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response.json({
        data: PostResource.make(post),
        version: this.posts.versionOf(post),   // → '4'
    });
}

public async update(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const input = await context.request.validate(EditPostRequest);
    const post = await this.posts.findOrFail(id);

    // Refuses a stale view before anything is changed or sent.
    this.posts.expectVersion(post, input.version);

    post.title = input.title;
    post.body = input.body;

    this.posts.stage(post);
    await this.commit();   // checks the version again, against a save made since the load

    return context.response.json({ data: { id: post.id }, version: this.posts.versionOf(post) });   // → '5'
}
```

When someone saved the post after the form was shown, `expectVersion()` refuses:

```
The caller expected another version of a row of table 'posts' than the one
this request holds: someone saved it after the caller saw it, so the change
asked for was made against a state that no longer stands. Nothing was written.
Show the caller the row as it is now, or let them retry.
```

At the HTTP boundary it is the same 409 as a stale commit ([At the HTTP boundary](#at-the-http-boundary)). `update` hands back the version its commit moved the post to, so the client can save again without reloading.

### What `expectVersion()` takes

The caller's version comes from outside the process, so `expectVersion()` checks it is an integer a version column can hold before comparing:

- **a number** that is a safe integer, and stays one when moved on;
- **a bigint**, or **decimal digits** — at most nineteen, with an optional minus sign — inside the range of an `int8`.

The two versions are compared as integers, so `"5"`, `"05"` and `5` all meet a version of 5. Anything else is refused with [`QueryBuildError`](../errors.md#querybuilderror), which names the kind of value it was and never the value:

```
The query cannot be built: expectVersion() takes the version the caller saw as
an integer — a number, a bigint, or its decimal digits — in the range of an
int8, and was given a string that is not the decimal digits of an integer in
the range of an int8. Validate the caller's version before passing it in.
```

`QueryBuildError` answers the default 500 at the HTTP boundary, so validate the version first, as `EditPostRequest` does: eighteen digits or fewer always fit an `int8`.

### What `versionOf()` and `expectVersion()` refuse

- **A table without the option.** Both are compile errors on a repository whose table is declared without `versionColumn`, and refused with `QueryBuildError` should a table whose type lost that mark reach them.
- **No live request scope.** Outside any request scope, or after it has ended, with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror).
- **An object the request holds no record of**, with [`UntrackedRowError`](../errors.md#untrackedrowerror): `not-tracked` for a new object before the commit that inserts it, and for a row read outside any request scope; `deleted-by-commit` for one whose row a commit of this request deleted from the repository's table.
- **An object the request places elsewhere**, with `UntrackedRowError` too: `other-table` for one of another table — loaded, staged or committed through a repository of it, deleted from it by a commit of this request, or made for it with `make()` — naming both tables; and `tracked-elsewhere` for one this request holds through another repository of the table that maps it differently, such as a root of an aggregate repository given to a table repository.
- **A value read off an object the ORM handed out** — a jsonb document, say — with `UntrackedRowError` (`value-of-another-object`).
- **Another request's object**, with [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror).
- **An object another unit of work of this request holds** — a command called in-process, or the caller of one — with [`CrossRequestEntityError`](../errors.md#crossrequestentityerror).
- **A version column holding no integer** — the table in the database does not match its declaration — with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror). A commit that plans an UPDATE of such an object is refused the same way, before any SQL:

  ```
  The repository 'PostRepository' cannot work as declared: its table's
  versionColumn 'version' holds no integer for a row of table 'posts': the table
  in the database does not match its declaration. Make the column a NOT NULL
  integer.
  ```

Both read the version this request recorded for the object, never its `version` property, so a version changed by hand on a row does not change what they answer.

---

## On an aggregate repository

An aggregate's entities never see their version: an `AggregateRepository` keeps it beside the root, and moves it as a table repository does. `versionOf()` is how it reaches a caller, and `expectVersion()` how it comes back. Neither is part of `AggregateRepositoryContract`, so a contract whose handlers need them declares them, in the repository's own signature, and only over a table with the option, as `StockItemRepositoryInterface` does over `stock_items` ([Aggregate repositories — The contract](./aggregate-repositories.md#the-contract)). A handler checks the version its action carries before changing the root:

```typescript
// modules/Catalogue/Application/Actions/ReserveStock/ReserveStockHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { StockItemRepositoryInterface } from '@modules/Catalogue/Application/Contracts/StockItemRepositoryInterface';
import type { ReserveStockAction } from './ReserveStockAction';

export class ReserveStockHandler extends Handler
{
    public constructor(private readonly stockItems: StockItemRepositoryInterface)
    {
        super();
    }

    public async handle(action: ReserveStockAction): Promise<string>
    {
        const item = await this.stockItems.findOrFail(action.sku);

        this.stockItems.expectVersion(item, action.version);   // the stock the caller saw still stands
        item.reserve(action.quantity);

        this.stockItems.stage(item);
        await this.commit();

        return item.getId();
    }
}
```

`ReserveStockAction` carries the SKU, the quantity and the version, a string. `StockItemRepository`, which implements the contract, leaves the version column out of its `toRow()` ([A version the application sets](#a-version-the-application-sets)):

```typescript
// Illustrative — StockItemRepository's toRow(), over stock_items
protected toRow(item: StockItem): InferInsert<typeof stockItems>
{
    return { sku: item.getId(), available: item.getAvailable() };
}
```

---

## Versions over HTTP — `ETag` and `If-Match`

HTTP's own carrier for a version is the entity tag: a response names the version it shows in an `ETag` header, and the client sends it back in `If-Match` with its change. The framework does not evaluate `If-Match` itself yet: an automatic layer, answering a failed precondition with 412 Precondition Failed, is *Not yet implemented*. Today it is done by hand, with `response.etag(...)` and `request.header('If-Match')`:

```typescript
// Illustrative — PostController's show and update actions, with BadRequestException from voltis/http
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response
        .json({ data: PostResource.make(post) })
        .etag(this.posts.versionOf(post));   // ETag: "4"
}

public async update(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const input = await context.request.validate(UpdatePostRequest);
    const post = await this.posts.findOrFail(id);

    // One strong entity tag, as show() sent it: "4" → 4.
    const version = /^"(\d{1,18})"$/.exec(context.request.header('If-Match') ?? '')?.[1];

    if (version === undefined)
    {
        throw new BadRequestException('Send the ETag you read the post with in an If-Match header.');
    }

    this.posts.expectVersion(post, version);

    post.title = input.title;
    post.body = input.body;

    this.posts.stage(post);
    await this.commit();

    return context.response
        .json({ data: { id: post.id } })
        .etag(this.posts.versionOf(post));
}
```

- **`etag()` adds the quotes**, so the header reads `ETag: "4"`, and `If-Match` arrives quoted. The pattern above takes the digits from between them.
- **This example takes one strong tag.** A weak tag (`W/"4"`), a list of tags and `*` all fail the pattern, and a missing header is a 400 here.
- **A mismatch is a 409, not a 412.** `expectVersion()` throws `StaleEntityError`, which the default handler answers with 409 Conflict; a userland mapping may answer it otherwise.
- **The tag covers the post's own row.** `show()` embeds the post's author, and the author's row plays no part in the post's version, so renaming the author leaves the tag as it was. That is right for `If-Match`, which guards a change to the post, and too coarse for a `304` answer to `If-None-Match` on this response: tag a cached representation with something that changes whenever any of it does, as [Caching — ETags](../../core-concepts/http/caching.md#etags--responseetag) does for a response built from the post's own columns.

The `ETag` header and its validation are on [Caching — ETags](../../core-concepts/http/caching.md#etags--responseetag).

---

## A version the application sets

The version belongs to the writes that move it, so a version the application sets is refused before any SQL: by the commit, with [`ImmutableColumnChangedError`](../errors.md#immutablecolumnchangederror) and `columnKind: 'version'`, or by an upsert at the call:

- **A new row holding a version**, whatever the value, `null` included (`isNewObject: true`). `make()`'s type still offers the column, since it is the table's insert shape, so the mistake compiles. A compile-time refusal of the version column in `make()` and `toRow()` is *Not yet implemented*.

  ```typescript
  // Illustrative — inside a PostController action
  const post = this.posts.make({ authorId: 7, title: 'Hello', slug: 'hello', body: '…', version: 1 });

  this.posts.stage(post);
  await this.commit();   // refused: leave the version to the column's default
  ```

  ```
  The unit of work cannot write a row of table 'posts': it is new, and holds a
  value in its version column 'version'. A new row takes its version from the
  column's default, and each commit moves it on, so the application never
  writes it: leave it unset.
  ```

  A new entity whose `toRow()` returns the version is refused the same way, and so is a new part whose `toRow()` returns its own versioned table's version.

- **A loaded row whose version was changed by hand** (`isNewObject: false`):

  ```
  The unit of work cannot write a row of table 'posts': its version column
  'version' changed since it was loaded. The unit of work moves the version on
  each UPDATE, so the application never writes it: leave it as loaded.
  ```

  An entity whose `toRow()` returns the version is refused by the first commit that plans it after a commit has moved its version on. Leave the version out of `toRow()`.

- **An upsert's values naming the version** — in `firstOrCreate()` or `updateOrCreate()` — are refused at the call with `QueryBuildError`, which names the call:

  ```
  The query cannot be built: updateOrCreate() names the version column 'version'
  in its values: the repository's commits move the version themselves, and a
  version set by hand could let a stale save through. Leave it out.
  ```

---

## Builder writes move the version

A query-builder `update()`, and a builder upsert's or merge's update arm, moves the version on a versioned table as a commit does, without checking it ([Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions)). The unit of work does not see it: an object this request holds keeps the version it was loaded with, and a later read of the row hands back that same object, unrefreshed. Its next save that writes a change requires the old version, matches no row, and fails with `StaleEntityError`. A table repository's `firstOrCreate()` or `updateOrCreate()` is different: it brings the object the request holds up to date with the stored row, its version included ([Upserts](./upserts.md)).

So run a builder write after the request's last save of the rows it touches, or load them again after it: `clear()` drops the request's identity map, so the next read builds a new object with the row as it stands. `clear()` is refused while writes are staged, with [`StagedWritesPendingError`](../errors.md#stagedwritespendingerror) ([`discard()` and `clear()`](./unit-of-work.md#discard-and-clear)).

`withoutVersioning()` leaves the version alone for one builder write, which makes the write invisible to optimistic locking: a repository that loaded the row before it passes its check, and a save that changes the same column overwrites it. Keep it for columns nobody saves through a repository.

---

## `int8` versions

A `bigint()` version column holds a version up to the `int8` range. Its cell arrives as decimal digits under the default decode, as every `int8` does, so a counter's `version` is a string such as `'5'`; `bigint().asNumber()` decodes it as a number under a safe-integer guard, and `bigint().asBigInt()` as a bigint ([Values and types](../values-and-types.md)):

```typescript
// Illustrative — a counters table updated extremely often
import { bigint, idPrimaryKey, table, text } from 'voltis/database';

export const counters = table('counters', {
    id: idPrimaryKey(),
    label: text(),
    version: bigint().default('1'),
}, { versionColumn: true });
```

Whatever the decode, a commit counts the version on in the form it arrived in, `versionOf()` hands it out as digits, and `expectVersion()` takes any of the forms [above](#what-expectversion-takes).

---

## Row locks — the pessimistic alternative

A row lock stops a conflict happening rather than detecting it. `lockForUpdate()` on a repository query, inside a transaction, holds the rows until the transaction settles, so no other transaction changes them in between ([Table repositories — Row locks](./table-repositories.md#row-locks)):

```typescript
// Illustrative — inside a PostController action, with posts from PostsTable
await this.transactional(async () =>
{
    const post = await this.posts.query().where(posts.id.eq(id)).lockForUpdate().firstOrFail();

    post.title = title;
    this.posts.stage(post);
    await this.commit();
});
```

- **A lock suits one request's read-then-write**: read a balance, then debit it. The other request waits instead of failing.
- **A version suits work that spans requests**: an edit form, an approval a user returns to. A lock is held only for one transaction, so it cannot cover the time a user spends on a form.
- **A lock needs a transaction**, and every request that wants the rows waits for it. The strengths, the wait options and the timeouts are on [Locking reads](../query-builder/locking.md).

---

## What to watch

- **The commit's check covers one request.** It compares the version the request loaded, so it never sees a change saved after the caller looked at a form but before this request loaded the row. Carry the caller's version and pass it to `expectVersion()`.
- **Call `expectVersion()` before changing the object.** It refuses at once, so a refused request has changed nothing, in the database or in memory. An object edited first and then refused is left holding edits that were never saved.
- **A save that writes nothing is not checked.** A form submitted unchanged sends no UPDATE, so only `expectVersion()` refuses its stale view.
- **A removal wins over a concurrent edit.** A retirement and a DELETE are not checked, so a `remove()` retires or deletes a row someone saved since the load.
- **A builder write leaves held objects stale.** A read of the row after it hands back the object the request holds, unrefreshed, and the next save of that object that writes a change fails with `StaleEntityError` — unless the builder write left the version as it was (`withoutVersioning()`), when the save passes the check and writes over any column the builder wrote that it also changes. With nothing staged — `clear()` is refused while writes are — call [`clear()`](./unit-of-work.md#discard-and-clear), read the rows again after it and save the objects that read hands back: an object kept from before `clear()` still commits from the record it was loaded with, its version included, so its save meets `StaleEntityError`, or that overwrite, just the same — and a commit in which both it and the object the new read handed back write the row is refused before any SQL with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`row-written-twice`). Or run the builder write after the request's last save of them.
- **A caught `StaleEntityError` leaves the write staged.** Drop it before retrying in the same request, or every later commit fails the same way.
- **A version-only `ETag` covers the row's own columns.** A related row loaded into the response, such as the post's author, can change without the post's version moving, so a tag from `versionOf()` suits `If-Match` on the post's writes, not a cache's revalidation of the whole response.
- **`make()` offers the version, and the commit refuses it.** Leave the version column out of new rows and out of `toRow()`.

---

## Related

- [Errors — `StaleEntityError`](../errors.md#staleentityerror) — the reference entry, with its code, fields and reasons, beside `ImmutableColumnChangedError` and `RepositoryDefinitionError`.
- [Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions) — how builder writes move the version, and `withoutVersioning()`.
- [The unit of work](./unit-of-work.md) — what a commit writes, its transaction shapes, a failed commit, and `discard()` and `clear()`.
- [Soft deletes](./soft-deletes.md) — the retirement that moves the version unchecked, and the restore that requires it.
- [Aggregate repositories](./aggregate-repositories.md) — the contract that declares `versionOf()` and `expectVersion()`, and `toRow()`.
- [Timestamps](./timestamps.md) — the update time every checked save stamps beside the version.
- [Exception handling — Database errors](../../core-concepts/exception-handling.md#database-errors--404-and-409) — the default handler's 409, and the handler layers for mapping `StaleEntityError` yourself.
- [Caching — ETags](../../core-concepts/http/caching.md#etags--responseetag) — `response.etag(...)` and entity tags.
- [Locking reads](../query-builder/locking.md) — row locks, the pessimistic alternative.
