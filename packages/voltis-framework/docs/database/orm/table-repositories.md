# Table repositories

A table repository hands out a table's rows themselves, as writable objects the request keeps track of: `this.posts.findOrFail(id)` reads a post, you change its fields, `this.posts.stage(post)` marks it for writing, and `this.commit()` writes it. It is the ORM's first tier — a `TableRepository` from `voltis/database`, extended through the app's shared base — for modules whose rows need no domain model in front of them. When the rows should become domain objects with rules of their own, the second tier, [aggregate repositories](./aggregate-repositories.md), maps them to domain objects; both stand on the [query builder](../query-builder/index.md) and on [transactions](../transactions.md), and both write through the [unit of work](./unit-of-work.md).

A repository names its table, and the container injects it wherever it is needed:

```typescript
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

export class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;
}
```

```typescript
// modules/Blog/Interface/Controllers/PostController.ts — abridged: its index and store actions appear below
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import { UpdatePostRequest } from '@modules/Blog/Interface/Requests/UpdatePostRequest';

export class PostControllerDefinition extends Controller
{
    public constructor(private readonly posts: PostRepository)
    {
        super();
    }

    public async update(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const input = await context.request.validate(UpdatePostRequest);
        const post = await this.posts.findOrFail(id);   // the row itself, tracked by this request

        post.title = input.title;
        post.body = input.body;

        this.posts.stage(post);                          // nothing is written yet
        await this.commit();                             // one UPDATE of the changed columns

        return context.response.json({ data: { id: post.id } });
    }
}

export const PostController = bindController(PostControllerDefinition);
```

The `posts` table is the Blog module's, declared with each of the table options the ORM honours: `timestamps`, `softDeletes` and `versionColumn`; its `authorId` references the `users` table from [Declaring tables](../schema/declaring-tables.md). The sections below add to `PostRepository` as they go.

---

## Declaring a repository

A table repository is a class with one required field:

- **`protected readonly table` names the table.** It binds the class's type to the declaration, so every finder, query and staging verb is typed by the table's own columns. The base reads it when the repository is first used, never in its constructor.
- **It extends the app's shared base,** `TableRepository` from `@shared/Infrastructure/Persistence/TableRepository`, never `voltis/database`'s class directly. A new app ships that base, so behaviour every repository should share has one home.
- **Its connection is its table's.** A repository reads and writes on the table's `connection` option, or on the default connection when the table names none ([Declaring tables](../schema/declaring-tables.md#declaring-a-table)).
- **It needs no constructor.** A repository that needs services of its own declares a constructor for them and calls `super()` with no arguments; the container injects them, and the finders work as on any repository.
- **It holds no per-request state.** Everything a request reads, holds or stages lives in that request's unit of work, so any container lifetime is safe: even a repository registered as a singleton, one instance serving every request, carries nothing from one request to the next.

`bun voltis create:repository` scaffolds one. Tier 1 is the default, and `--aggregate` writes a tier-2 repository instead; [Generators](../../console/generators.md#what-each-command-writes) has every option and refusal:

```bash
bun voltis create:repository Post --module=Blog --table=posts
```

A concrete repository needs no binding: the container builds it from its constructor, so a controller, a handler or a service names it as a constructor parameter, as `PostController` does above, and the module's `register()` binds nothing for it.

The declarations that override a member the base already gives a value — `duplicates` and `notFoundError()`, below — take the `override` modifier. A new app's TypeScript compiler options turn on `noImplicitOverride`, which makes leaving it off a compile error (`TS4114`). `table` implements an abstract member, and `relations` and `defaultWith` are read by the base without being declared on it, so none of them takes `override`.

Relations — `relations`, `defaultWith`, `with()` and `load()` — have their own page: [Relations](./relations.md).

---

## Reading

The finders read by key, or read everything:

```typescript
// Illustrative — assumes the posts table and PostRepository above, inside a controller action
const post = await this.posts.find(42);              // → MutableRow<typeof posts> | null
const sure = await this.posts.findOrFail(42);        // → MutableRow<typeof posts>, or EntityNotFoundError
const some = await this.posts.findMany([3, 1, 3]);   // → posts 1 and 3, in key order
const every = await this.posts.all();                // → every live post, in key order
```

| Finder | What it hands back |
|---|---|
| `find(key)` | The row with that key, or `null` when no row the repository reads has it |
| `findOrFail(key, options?)` | The row with that key, or the not-found error ([Not found](#not-found)) |
| `findMany(keys)` | The rows with any of these keys, in primary-key order, one per row: a key given twice collapses, and a key no row has, or one the finders do not look up ([How keys are matched](#how-keys-are-matched)), is skipped. `findMany([])` sends nothing and returns `[]` |
| `all()` | Every row the repository reads, in primary-key order |

On a table with the `softDeletes` option, as `posts` has, each of them leaves retired rows out; `withTrashed()` and `onlyTrashed()` give a view that reads them ([Soft deletes](./soft-deletes.md)).

`findMany()` sends one SELECT for all the keys it looks up, ordered by the key: one array bind for a scalar one-column key, and an OR of the key matches for a composite or array-valued key. Each whole array key binds as its own parameter.

```sql
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."id" = any($1) and "posts"."deleted_at" is null order by "posts"."id" asc
```

A composite key's OR binds a parameter for each key column of each key, and one statement carries at most 65,535 parameters, so a `findMany()` over a composite key that looks up more keys than 65,535 ÷ the key's columns — 32,767 is the most for two — is refused with [`QueryBuildError`](../errors.md#querybuilderror) before any SQL. Find such keys in several calls:

```
The query cannot be built: the statement binds 65536 parameters, more than the 65535 one PostgreSQL statement can carry; split it into several statements of at most 65535 parameters each
```

Every row comes back typed `MutableRow<typeof posts>`: the table's row with every column writable, so the object you read is the object you change and stage. The query builder's own rows stay readonly. A row a repository hands out is its request's own, usable only in that request ([Where state lives](./where-state-lives.md)).

### One object per row

Inside a request, the request's **identity map** holds one object per row, keyed by the row's key. A row read twice is the same object, with any change the request has made to it since:

```typescript
// Illustrative — assumes PostRepository, inside a controller action
const first = await this.posts.findOrFail(42);
first.title = 'Draft title';

const again = await this.posts.findOrFail(42);       // no SQL: the request holds row 42
// again === first, and again.title is 'Draft title'
```

The identity map holds the object until the request scope ends, unless something lets it go sooner, such as [`clear()`](./unit-of-work.md#discard-and-clear), a `chunk()` walk's release of its batch, or the rollback of the transaction that first loaded it — a savepoint scope's rollback lets none go ([Working at scale — What a request holds](./working-at-scale.md#what-a-request-holds)). A read of the row after that builds a new object.

What each read sends while the request holds a row:

- **`find()` and `findOrFail()` answer from the identity map, with no SQL for the row** — on a table with the `softDeletes` option, when the held row is one the view reads: a view that leaves retired rows out sends its SELECT for a held retired row, and so does `onlyTrashed()` for a held live one. The row may have been read by any table repository over the table, or loaded by a relation. Relations the read asks for are still queried, and loaded onto the held object.
- **`all()` and the query finishers still send their SELECT, and so does `findMany()` when it has a key the finders look up,** and hand back the object the request already holds for each row it holds.
- **No finder or query refreshes a held object.** Its columns keep the values it was loaded with, and any changes the request made; a read that loads relations replaces only the relation properties it loads. To read a row afresh, drop what the request holds with [`clear()`](./unit-of-work.md#discard-and-clear), read the row again, and use the object that read hands back: `clear()` is refused while writes are staged, and an object kept from before it still commits from the record it was loaded with — though never in one commit with the object the new read hands back, since a commit that would write one row through two objects is refused before any SQL with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`row-written-twice`). An upsert is the exception: it brings the held object up to date with the row it stored ([Upserts](./upserts.md)).
- **Two reads of one row in flight at once** — under `Promise.all`, say — both miss the identity map and send two queries, and both hand back one object.

A row a repository hands out and a root an [aggregate repository](./aggregate-repositories.md) maps from the same table are separate objects: each repository hands back its own for the row. Staging one through the other's repository is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`tracked-elsewhere`), and so is `persisted()` of the root through the table repository, since an entity is no row; a commit that would write the row through both objects is refused before any SQL, with `UntrackedRowError` (`row-written-twice`).

### Reads outside a request

The identity map lives in a request scope: the scope a kernel opens around one HTTP request, console command or attempt at a job. A repository read outside any scope — in a module's `boot()`, say — comes back **untracked**: a fresh object each read, with no identity map, which cannot be staged. A tracked read that starts after its request scope has ended is refused with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror) (`scope-ended`) before it sends any SQL, and one whose scope ends while its statement runs is refused once its rows are back. [The unit of work](./unit-of-work.md) has the full lifetime.

---

## Keys

A finder takes the key as its column is typed:

- **A one-column key is the cell itself.** `posts` keys by `idPrimaryKey()`, a number, so `this.posts.find(42)` compiles and `this.posts.find('42')` does not.
- **A composite key is an object naming every key column, and nothing else.** `post_tags` declares `{ primaryKey: ['postId', 'tagId'] }`, so its repository takes both:

  ```typescript
  // Illustrative — assumes a PostTagRepository over the post_tags table
  const link = await this.postTags.find({ postId: 42, tagId: 7 });
  ```

  A key declared through the table's `primaryKey` option is typed exactly as one flagged with `.primaryKey()` on its columns, and `RepositoryKey` reads the same key from an `alias()` of the table. A hand-written `TableReference<…>` annotation drops that option's mark, so on such a type a finder takes a key in either form — a string, number or bigint cell of one of the table's columns, or an object of its cells — and checks the form against the key when it runs ([Declaring tables — The table's type marks](../schema/declaring-tables.md#the-tables-type-marks)).

A key argument of the wrong shape is refused with [`QueryBuildError`](../errors.md#querybuilderror) before any SQL, naming the key columns and never a value. A one-column key given `null`, `undefined` or a plain object:

```
The query cannot be built: find() takes the value of the key column 'id' of 'posts'
```

A composite key given anything but an object naming every key column, each holding a value:

```
The query cannot be built: find() takes an object naming every key column of 'post_tags' and nothing else: 'postId', 'tagId'
```

For a one-column key, an array, a `Date` or any other object that is not a plain object is no key of the wrong shape: it is taken as the key's cell, and judged as every cell is ([How keys are matched](#how-keys-are-matched)).

### How keys are matched

- **A key is of a type the ORM keys rows by.** The unit of work tracks and writes a row by the value its key decodes to, which is safe only where that value names exactly one stored value. So a primary key, and a column a relation matches rows on, must be one of: `smallint`, `integer` or `bigint` (`serial()`, `bigserial()`, `idPrimaryKey()` and `foreignId()` included), `uuid` (`uuidPrimaryKey()` included), `text`, `varchar` or `citext`, `date`, an enum, `bytea`, `jsonb`, or an array of any of these; a composite key of such columns is fine. A repository over a key of any other type — a `timestamptz`, which decodes to milliseconds while the server stores microseconds, a `numeric`, which writes one value in several ways, a `boolean`, a float — is refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) at its first read or write, before any SQL, naming the column and its type. Read and write such a table through the [query builder](../query-builder/index.md); keys of those types are *Not yet implemented* in the ORM. Columns of any type outside the key are unaffected.
- **Keys match under their column's SQL type.** On an integer key, `find(1)`, `find("1")` and `find(1n)` identify the same held row. Equivalent integer spellings such as `"01"`, and equivalent UUID spellings such as uppercase hex digits, reuse that identity too. On a `jsonb` key, `1`, `"1"`, `true` and `"true"` identify different rows: JSON primitive types stay distinct during tracking, relation loading, returned-key matching and key-change checks. Only a key the finders look up reaches the identity map: on a scalar integer, uuid or text column, an array holding `"1"` never finds a held row 1.
- **Binary keys compare bytes.** A `bytea()` key is typed as `Uint8Array`; a `Buffer` holding the same bytes identifies the same row. For untyped callers supplying PostgreSQL text input, `"\\x31"` and `"\\061"` represent the byte `0x31`, while `"31"` represents the two bytes `0x33, 0x31`. A byte array's hexadecimal display is not interchangeable with text input. Recognised equivalent spellings share the same identity; unrecognised spellings go to PostgreSQL for judgement rather than matching cached bytes.
- **Array keys retain their structure.** On an array column such as `text().array().primaryKey()`, `find(["a,b", "c"])` and `find(["a", "b,c"])` identify different rows. Element boundaries, nesting, empty arrays and null elements stay distinct during identity tracking, relation loading and commit matching, including an array cell inside a composite key. When matching an INSERT's returned keys or checking for a key change, integer and UUID elements use their stored form, so `"+005"` and `"5"` in an integer array still name the same element. JSON array elements retain their primitive types and document contents.
- **An array key keeps its bounds.** PostgreSQL compares an array's bounds as well as its elements, so a key stored as `'[0:0]={owner}'` (a lower bound of 0, which prepending an element can make) and one stored as `'{owner}'` are two rows, though both read back as `['owner']`. A row the table returns keeps the bounds its key is stored with: the two rows are two objects, and saving or removing either writes that row alone. A relation load matches by the bounds a row stores too, on any array column the object still holds as it was loaded. A key passed to a finder is its elements alone, so `find(['owner'])` names the row stored with the default lower bound of 1; read a row stored with other bounds through a query.
- **A JSON key keeps the document it is stored as.** Every document a read hands out has an own `__proto__` key, and a `constructor` key whose value owns `prototype`, stripped ([Values and types — Pinned scalars](../values-and-types.md#pinned-scalars)), so a row keyed `{"scope": "safe", "__proto__": {"role": "admin"}}` reads back with the same key as a row keyed `{"scope": "safe"}`. To the repository they are still two rows: two objects, each saved, removed and matched in a relation load by the document its row stores, and a document holding such a key that you insert is matched to the row it returns. The stripped keys are never handed out.
- **A JSON key keeps the numbers it is stored with.** A number in a document arrives as a JavaScript `number`, rounded when it has more significant digits than one holds, so a row keyed `{"n": 12345678901234567890}` reads back with the key `{"n": 12345678901234567000}`, another row's key. A row the table returns keeps the number its key is stored with: the two rows are two objects, saving or removing either writes that row alone, and a relation load matches each by its stored number. A key you build in JavaScript holds a number JavaScript holds, so a row you insert is matched to the row it returns.
- **Editing a loaded key in place is still a key change.** Changing an array element or a field inside a JSON key cannot move the tracked row's identity: a save is refused before any SQL with `ImmutableColumnChangedError`. Restoring the original key allows the save; removals keep targeting the original row ([The unit of work — Refusals before any SQL](./unit-of-work.md#the-refusals-before-any-sql)).
- **A key the finders do not look up is one no row holds.** Before any SQL, a finder judges each key cell against its column's type, on an integer key (`smallint`, `integer` or `bigint`, `serial()` and `bigserial()` included), a `uuid` key, or a `text`, `varchar` or `citext` key. It does not look up a cell the server's own input rules for the type would refuse — on an integer key, a fraction, `NaN`, `"abc"` or a number outside the type's range; on a `uuid` key, a malformed uuid; on a text key, text holding a NUL or a lone surrogate — since the server would refuse the statement, and inside a transaction a refused statement fails the whole transaction. Nor does it look up a cell that is not a string, a number, a bigint or a boolean, whatever its string form: an array, such as `context.request.query.get('id')` reads from `?id[]=1&id[]=2`, a `Date`, bytes, or any other object. A composite key with any such cell is one no row holds too, whatever its other cells. Such a key is not found, and is never sent: `find()` returns `null` and `findOrFail()` throws its not-found error, with no query, and `findMany()` leaves it out of its one query, sending none when no key it was given is left. On a key column of any other type, a string, number or bigint key is sent as given, and the server decides.
- **A lookup that reaches PostgreSQL binds the key as written.** Encoding an identity never rewrites the SQL parameter: a cold lookup with `"01"`, `"+1"` or `" 1"` on an integer key sends that spelling. Once row 1 is held, these equivalent spellings reuse it without a SELECT. `findMany()` still queries and binds its original inputs. A `text` or `varchar` key matches as the server compares it, exactly, so `"01"` and `"1"` are two keys, while a `citext` key matches without regard to case.

A route parameter arrives as a string, so read it to the key's type before it reaches a finder — `context.request.paramAs('id', v.number().integer().positive())`, as the controllers on this page do. `integer()` takes only a safe integer, at most `Number.MAX_SAFE_INTEGER` either side of zero, so an id a number cannot hold exactly is refused there, with a 422, rather than rounded to a neighbour on its way to the finder.

---

## Not found

`findOrFail()` throws when no row has the key. The error it throws is the first of these that applies:

1. the call's own `notFound`, a function asked only when no row matched: `findOrFail(id, { notFound: () => new NotFoundException('No post has that id.') })`;
2. the repository's `notFoundError()`, when it overrides it;
3. [`EntityNotFoundError`](../errors.md#entitynotfounderror), which names its call in `operation`, the table in `tableName`, and the lookup's statement — never the key:

```
No row of table 'posts' matched — statement: select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."id" = $1 and "posts"."deleted_at" is null limit $2. Use find() for lookups that may legitimately match nothing, or pass notFound to findOrFail() to throw an error of your own.
```

A repository's own error for its key lookups comes from overriding `notFoundError()`. It receives the key as the call gave it, typed with `RepositoryKey`, and the lookup's statement text, which the default names. The type is the call's, not a check of the value: a key the finders do not look up reaches the override too, and code the compiler does not check can pass any value, an array or a `Date` among them, so an override does not rely on the key holding its declared type. On a table type that shows no key ([Keys](#keys)), `RepositoryKey` admits a cell or an object, so an override that reads a key cell narrows it first (`typeof key === 'object'`):

```typescript
// Illustrative — PostRepository with its own not-found error; PostNotFoundException is an AppException of the Blog module, taking the post's id
import type { RepositoryKey } from 'voltis/database';

protected override notFoundError(key: RepositoryKey<typeof posts>, _statementText: string): Error
{
    return new PostNotFoundException(key);
}
```

A repository query's `firstOrFail()` throws the call's `notFound`, or else `EntityNotFoundError`. A query has no key, so the repository's `notFoundError()` never applies there.

**At the HTTP boundary,** the framework's default exception handler answers an uncaught `EntityNotFoundError` with the generic 404 an unmatched route gets — never the statement text — and leaves it out of the error log, as it does every 4xx. It does so because `EntityNotFoundError` extends [`RecordNotFoundError`](../errors.md#recordnotfounderror), the builders' own not-found error. To answer otherwise:

- **A call's `notFound` replaces the error itself.** An `HttpException` it returns answers with that exception's own status — a `NotFoundException` from `voltis/http`, a 404.
- **A userland mapping runs first.** An `HttpExceptionHandler` mapped to `RecordNotFoundError` or `EntityNotFoundError` takes over from the default ([Exception handling — Database errors](../../core-concepts/exception-handling.md#database-errors--404-and-409) shows one, beside [Global exception handlers](../../core-concepts/exception-handling.md#global-exception-handlers)).
- **An overridden `notFoundError()` throws whatever it returns.** An application exception the app does not map answers the default 500, so a repository that returns one, as above, pairs it with a mapping.

---

## Repository queries

`query()` starts a query over the table whose finishers hand back what the finders do — tracked rows, with the relations the repository's view loads:

```typescript
// Illustrative — assumes the posts table and PostRepository, inside a controller action
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

const recent = await this.posts.query()
    .where(posts.authorId.eq(authorId))
    .latest()
    .limit(10)
    .get();
```

A repository query is the builder's SELECT narrowed to whole rows of one table, and immutable as the builder is: each call returns a new query. It has no joins, no `select()`, no set operations, no grouping and no `stream()`: joins, partial selects, set operations and grouping change what a row is, and a stream hands rows out one at a time, so all of them stay on the [query builder](../query-builder/reading.md). A large read walks the table in batches with `chunk()` ([Working at scale](./working-at-scale.md)).

| Call | What it does |
|---|---|
| `where(condition)` | Filters by a condition over the table; chained calls combine with AND |
| `orderBy(...orders)`, `reorder(...orders)` | Appends to the ordering, or replaces it; an ordering by a related table is a subquery ([Relations — Ordering by a relation](./relations.md#ordering-by-a-relation)) |
| `latest(column?)`, `oldest(column?)` | Newest or oldest first, by the column given or by the table's `createdAt` property, replacing any ordering before them; with no column on a table that declares no `createdAt`, refused at the call with `QueryBuildError` |
| `limit(count)`, `offset(count)` | A non-negative safe integer, sent as a bind; anything else refused with `QueryBuildError` naming the option, before any SQL |
| `when(condition, callback)`, `unless(condition, callback)` | Applies the callback when `condition` is `true` — or, for `unless()`, `false` |
| `whenPresent(value, callback)`, `whenAbsent(value, callback)` | Applies the callback, with the value, when it is neither `null` nor `undefined` (`0`, `""` and `false` count as present) — or, for `whenAbsent()`, when it is one of them |
| `pipe(transform)` | Applies a function to the query and carries on with the query it returns |
| `withTrashed()`, `onlyTrashed()` | The query's own view of retired rows ([Soft deletes](./soft-deletes.md)) |
| `with(...)`, `whereHas(...)`, `whereDoesntHave(...)` | Loads relations, and filters by them ([Relations](./relations.md)) |

`when()` and `unless()` take a boolean, never a truthy value: `0`, `"false"`, `null` and `undefined` are refused with `QueryBuildError`, naming the kind of value and never the value — `when() takes a boolean — received null; test a value's presence with whenPresent() / whenAbsent()`. A conditional whose callback does not run hands back the same query, unchanged:

```typescript
// Illustrative — inside a controller action; search, authorId and oldestFirst come from the validated input
const listing = await this.posts.query()
    .whenPresent(search, (query, term) => query.where(posts.title.ilike(`%${term}%`)))
    .whenPresent(authorId, (query, id) => query.where(posts.authorId.eq(id)))
    .when(oldestFirst, (query) => query.oldest())
    .pipe((query) => query.limit(20))
    .get();
```

The finishers:

| Finisher | What it hands back |
|---|---|
| `get()` | Every matching row |
| `first()` | The first row, or `null` |
| `firstOrFail(options?)` | The first row, or the not-found error ([Not found](#not-found)) |
| `count()`, `exists()` | A number or a boolean, through the query's view of retired rows. They hand out no objects and track nothing, so they also run outside a request scope and after one has ended |
| `paginate(...)`, `paginateByOffset(...)` | A page of tracked rows (below) |
| `chunk(...)` | Batches of tracked rows, each let go of before the next ([Working at scale](./working-at-scale.md)) |

### Row locks

`lockForUpdate()`, `lockForNoKeyUpdate()`, `lockForShare()` and `lockForKeyShare()` add the builder's locking clause, take its lock options — `noWait` or `skipLocked`, not both, and `of` — and hand back tracked rows. A lock needs a transaction: a locked repository query run outside one is refused with [`LockOutsideTransactionError`](../errors.md#lockoutsidetransactionerror) when it runs, naming its lock, with nothing sent. Inside a controller, `this.transactional()` gives it one:

```typescript
// Illustrative — assumes the posts table and PostRepository, inside a controller action
await this.transactional(async () =>
{
    const post = await this.posts.query().where(posts.id.eq(id)).lockForUpdate().firstOrFail();

    post.title = title;
    this.posts.stage(post);
    await this.commit();
});
```

The finders take no lock. The strengths and their options are on [Locking](../query-builder/locking.md); the commit's place in a transaction is on [The unit of work](./unit-of-work.md).

### Pagination

`paginate()` and `paginateByOffset()` are the builder's pagination terminals, each in both of its forms, and their rows are the repository's tracked rows. Given the request, `paginate(context.request)` reads the cursor and size from it and hands back a `LinkedPage` linked to it:

```typescript
// Illustrative — PostController's index action; latestWithAuthors() is PostRepository's own finder (below), and PostResource the Blog's resource
const page = await this.posts.latestWithAuthors().paginate(context.request);

return context.response.json(PostResource.page(page));
```

Given an options object instead, `paginate({ size: 20 })` hands back a plain `Page`, and `paginateByOffset()` an `OffsetPage` or a `LinkedOffsetPage`. The page kinds are on [Page objects](../../pagination/page-objects.md), and the cursor rules on [Pagination](../../pagination/index.md).

---

## Read and write pins

`this.posts.read` and `this.posts.write` are the repository with its reads pinned to the read or the write side of its connection:

```typescript
// Illustrative — assumes PostRepository, inside a controller action
const fromReplica = await this.posts.read.all();
const fromPrimary = await this.posts.write.findOrFail(42);
```

Unpinned, a table repository's reads route as its connection routes them, sticky read-your-writes included ([Read/write splitting](../read-write-splitting.md#sticky-read-your-writes)). A pin is a view of the same repository, never a second one: it shares the request's identity map, and a view's pin keeps what the view reads — its relations and its retired rows. Inside a transaction a pinned read joins the transaction, as a builder read does ([Read/write splitting](../read-write-splitting.md#pinned-views--read-and-write)).

---

## New rows

`make(values)` returns a new row of the table. It sends and records nothing: the row is written only once it is staged and committed.

```typescript
// Illustrative — PostController's store action; HttpStatus is from voltis/http
const input = await context.request.validate(StorePostRequest);

const post = this.posts.make({
    authorId: input.authorId,
    title: input.title,
    slug: input.slug,
    body: input.body,
});

this.posts.stage(post);
await this.commit();

return context.response.json({ data: { id: this.posts.persisted(post).id } }, HttpStatus.CREATED);
```

```sql
insert into "posts" ("author_id", "title", "slug", "body", "created_at", "updated_at") values ($1, $2, $3, $4, $5, $6) returning "posts"."id" as "c0", … "posts"."deleted_at" as "c8"
```

What `make()` does with the values:

- **It stores a copy of each value, at every depth.** A document, an array, bytes, a `Date`, a `Map` or a `Set` the caller keeps, or changes later, are not the row's. A value assigned to the row later, inside its request, is stored the same way. A row or an entity the ORM handed out keeps its identity instead — one of another request is refused with `RequestOwnedObjectError` — and an instance of any other class, such as a `voltis/datetime` value or a value object, is kept as it is, since the framework treats those as immutable.
- **It types the row as the values given,** writable. Every column the database fills — `posts`' identity key, its version, its times — is absent from the type until the commit inserts the row, and a key the table does not write, such as a generated column or a property the table does not declare, is a compile error.
- **It fills a UUIDv7 key** when the table's primary key is one `uuid` column with a default — flagged with `.primaryKey()`, as `uuidPrimaryKey()` declares it, or named by the table's `primaryKey` option — and the values leave it out: the row has its key before it is committed. The key is a UUIDv7 whatever default the column declares. A key given is kept, and no key is made for an identity key, a `serial()` key, a uuid key with no default, or a composite key, its uuid columns with defaults included, which the database fills on INSERT. The row's type includes the filled key, as a `string`, wherever the table's type shows its key: `typeof` the table always does, while a hand-written `TableReference<…>` annotation drops the `primaryKey` option's mark, so that type leaves out a key the option names, though the row holds it ([Declaring tables — The table's type marks](../schema/declaring-tables.md#the-tables-type-marks)).
- **It belongs to the table it was made for.** Staging it through a repository of another table — a table repository or an aggregate repository — is refused at the call, before any SQL, with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`other-table`), naming both tables, and so are `persisted()`, `versionOf()` and `expectVersion()` of it through one, before its commit and after. An aggregate repository of its own table refuses to stage it with `tracked-elsewhere`, since it is a row, not that repository's root. Any table repository over its own table may stage it, one over an `alias()` of the table included; a table of the same name in another schema is another table.

After the commit that inserts it, the row holds every column as the server stored it: the key and the defaults the database filled, and the cells it sent, in the server's form — a `jsonb` cell is a freshly parsed copy, and an uppercase uuid key comes back lowercased. A column changed on the row while the commit ran keeps the change, for the next commit. After a commit's UPDATE, the row takes the values the commit wrote itself: the stamped update time, the soft-delete column, the next version.

Outside any request scope, `make()` hands back a plain row that belongs to no request, and so does a `make()` called after its request has ended. Neither can be staged: a staging call outside a scope, or after it ends, is refused with `UnitOfWorkUnavailableError` (`no-scope` or `scope-ended`), and one inside a live request with `UntrackedRowError` (`not-request-owned`), as any plain object is. `persisted()` refuses either with `RowNotPersistedError`.

### `persisted()`

`persisted(row)` hands back the same row typed as the full stored row, `MutableRow<typeof posts>`, once the unit of work holds a record of it as a row of the repository's table: one a repository of the table, or a relation load, read in this request, or a `make()` row after the commit that inserted it. That is how the `store` action above reads the new `id`. It sends nothing and reads no column of the row; it asks the unit of work's record of the object.

An object the unit of work places elsewhere is refused first, with [`UntrackedRowError`](../errors.md#untrackedrowerror): an object of another table — loaded, staged or committed through a repository of it, deleted from it by a commit of this request, or made for it with `make()` — as `other-table`, naming both tables; an aggregate root of this table as `tracked-elsewhere`, since an entity is no row; and a value read off an object the ORM handed out, such as a jsonb document, as `value-of-another-object`. A `users` row given to `PostRepository`'s `persisted()`:

```
The unit of work cannot take a row of table 'users' through a repository of table 'posts': an object is written, handed back by persisted(), or given relations by load(), only through a repository of the table it belongs to — the one this request loaded it from, or staged or made it for.
```

Any other object it holds no record of is refused with [`RowNotPersistedError`](../errors.md#rownotpersistederror), such as a `make()` row of this table before its commit, or a row read with the query builder or outside any request scope:

```
persisted() was called on a row of table 'posts' that the unit of work holds no record of, so its stored columns are not known: a row made with make() before the commit that inserts it, or one read with the query builder or outside any request scope. Call commit() first, then persisted(row).
```

A row a commit of this request deleted from this table is refused with `UntrackedRowError` (`deleted-by-commit`), and another request's row, before any of these, with [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror), as every call that takes an object refuses it.

---

## Cells as a row hands them out

A row's cells read and change as plain values, with these rules for the ones that hold more than one value:

- **Documents and arrays edit in place.** A `jsonb` document or an array cell read off a row is the row's own, at any depth, so a change made inside it is a change to the row: the commit compares it with what was loaded and writes the column.

  ```typescript
  // Illustrative — assumes a UserRepository over the users table from Declaring tables
  const user = await this.users.findOrFail(7);

  if (user.settings !== null)
  {
      user.settings.theme = 'dark';                    // an edit in place, which the commit sees
  }

  this.users.stage(user);
  await this.commit();
  ```

  A new row's documents and arrays are replaced, once the commit that inserts it stands, by the ones its INSERT returned — a document's dates as ISO text — so one read off the row before that commit is no longer the row's: read it off the row again ([The unit of work — Applying the writes](./unit-of-work.md#applying-the-writes)).

- **A value assigned to a row is stored as a copy.** Changing the object you assigned afterwards does not change the row. A row or an entity assigned keeps its identity, and one of another request is refused at the assignment with `RequestOwnedObjectError`:

  ```typescript
  // Illustrative — assumes UserRepository, inside a controller action
  const defaults = { theme: 'light' as const, newsletter: false };
  const user = await this.users.findOrFail(7);

  user.settings = defaults;                            // stored as a copy
  defaults.newsletter = true;                          // the row's settings are unchanged
  ```

- **A bytes cell is read as a copy,** a new one at each read, so nothing another request holds can change it. A table repository's row types it `Readonly<Uint8Array>`: `attachment.payload[0] = 0x25` is a compile error, and the cell changes by assigning a new array:

  ```typescript
  // Illustrative — assumes a PostAttachmentRepository over a post_attachments table with a bytea() payload column
  const attachment = await this.attachments.findOrFail(3);

  attachment.payload = attachment.payload.with(0, 0x25);   // a new array, assigned
  this.attachments.stage(attachment);
  await this.commit();
  ```

  The cell still goes to anything that takes a `Uint8Array`. The query builder's rows keep `Uint8Array`.

Every cell, and every row, is its request's own. To hand data to a cache or to code that runs after the request, copy it with `copyOf()` from `voltis/database` while the request runs: `copyOf(post)` is a plain deep copy that belongs to no request ([Where state lives](./where-state-lives.md)).

---

## Staging

The staging verbs record what the next commit writes. Each is synchronous, sends nothing, and takes a row the repository handed out:

| Verb | What the next commit does |
|---|---|
| `stage(row)` | An INSERT when the row is new; an UPDATE of its changed columns when this request tracks it — loaded, upserted, or inserted by an earlier commit. Staging a row whose removal is staged cancels the removal |
| `remove(row)` | Retires the row on a table with the `softDeletes` option — sets its soft-delete column — or DELETEs it on any other |
| `hardDelete(row)` | DELETEs the row, on any table, a soft-delete one included |
| `restore(row)` | Saves a retired row with its soft-delete column cleared, its other changes included. A compile error on a table declared without the `softDeletes` option ([Soft deletes](./soft-deletes.md)) |
| `unstage(row)` | Takes the row out of the next commit; it stays loaded. Unstaging a row that is not staged does nothing |

Removing or hard-deleting a row that was never inserted only takes back its staged INSERT. The commit writes what the row holds when it runs, so a change made after `stage()` and before `commit()` is written too. On `posts`, which stamps times and versions its rows, the UPDATE after an edit to `title` reads:

```sql
update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 and "posts"."version" = $5
```

What a commit then does — its transaction shapes, its write order, its refusals before any SQL, its callbacks — is on [The unit of work](./unit-of-work.md). Retirement is on [Soft deletes](./soft-deletes.md), the stamped times on [Timestamps](./timestamps.md) and the version on [Optimistic locking](./optimistic-locking.md).

### What the staging verbs refuse

The unit of work tracks only the objects its request owns, each where it belongs, so `stage()`, `remove()`, `hardDelete()` and `restore()` take only a row of the repository's table that a repository or a relation load handed out in this request, or one `make()` made for the table in it. Each refusal comes at the call, before any SQL, and nothing of the object enters the unit of work:

- **A plain object is refused** with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`not-request-owned`): an object literal, a copy, a row read with the query builder or outside any request scope. A new row comes from `make()`:

  ```
  The unit of work cannot track a row of table 'posts': it is a plain object, which no repository handed out in this request — a literal, a copy, a row read with the query builder or outside any request scope, an entity built outside any request, or a domain object that does not extend Entity — and the unit of work tracks only objects that belong to their request. Make a new row with make(), find a stored one through its repository, or build the entity, extending Entity, inside the request.
  ```

- **A value read off an object the ORM handed out is refused** with `UntrackedRowError` (`value-of-another-object`) — a jsonb document or a list cell of a row, even one whose keys match the table's columns: it belongs to the object it was read off, and is written with it. To store its values as a new row, pass them to `make()`.
- **Another request's object is refused** with its own [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror), tracked or not, and so is one whose request has ended. An object another unit of work of the same request tracks — a command called in-process, or its caller — is refused with [`CrossRequestEntityError`](../errors.md#crossrequestentityerror).
- **A new row carrying a key only the database could have given it is refused** with `UntrackedRowError` (`carries-generated-key`), on a table whose key the database always generates, as `idPrimaryKey()`'s identity is: such a row was not loaded by this request, so its key cannot be inserted.
- **An object of another table is refused** with `UntrackedRowError` (`other-table`), naming the table asked for (`tableName`) and the object's own (`otherTableName`), as [`persisted()`](#persisted) shows: one this request loaded, staged or committed through a repository of that table, one a commit of this request deleted from it, or a `make()` row made for it. Any table repository over a row's own table may stage it.
- **An object held as another mapping of the same table is refused** with `UntrackedRowError` (`tracked-elsewhere`): a root an aggregate repository maps from the table, staged through a table repository, and the reverse — a row, a `make()` row among them, given to an aggregate repository of its table.
- **`unstage()` refuses less.** It refuses another request's object with `RequestOwnedObjectError` and one another unit of work of this request tracks with `CrossRequestEntityError`; any other object that is not staged, a plain one included, it leaves alone. It checks no table: through any repository, it takes a staged object out of the next commit.
- **Work a transaction started and did not await is refused** once that transaction has begun to settle, when it hands `stage()`, `remove()`, `hardDelete()` or `restore()` an object of the transaction's connection, or unstages a staged one: [`TransactionSettledError`](../errors.md#transactionsettlederror) (`work: "unit-of-work change"`), since a commit would then write the change outside the transaction. Await everything a transaction's work starts ([The unit of work — Work a settled transaction left running](./unit-of-work.md#work-a-settled-transaction-left-running)).
- **Outside any request scope** the staging verbs are refused with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror) (`no-scope`), and after their scope has ended with `scope-ended`.

---

## Duplicate keys — `duplicateOf()`

A unique key the database enforces surfaces, untranslated, as a [`UniqueViolationError`](../errors.md#uniqueviolationerror) out of the commit. `duplicateOf(columns, translate)` turns one into the application's own error, listed in the repository's `duplicates` field:

```typescript
// Illustrative — PostRepository's duplicate translation
import { duplicateOf } from 'voltis/database';
import type { MutableRow } from 'voltis/database';

import { PostSlugTakenException } from '@modules/Blog/Application/Exceptions/PostSlugTakenException';

protected override readonly duplicates = [
    duplicateOf(posts.slug, (post: MutableRow<typeof posts>) => new PostSlugTakenException(post.slug)),
];
```

When a commit's write of one of the repository's objects breaks a unique key covering exactly those columns, the commit throws what `translate` returns for that object, with the `UniqueViolationError` as its `cause` unless `translate` gave it one. A commit that inserts a new post with the slug `hello`, which another post already has, throws `PostSlugTakenException`, naming the slug.

How a translation is declared and matched:

- **Annotate the translator's parameter.** A field initialiser's callback is not typed from the base class, so left unannotated the parameter is typed `object`, and `post.slug` does not compile. On tier 1 it is the row, `MutableRow<typeof posts>`; on tier 2 it is the root the repository maps.
- **The field takes `override`,** since the base declares `duplicates` with a value.
- **Each entry covers exactly one unique key of the repository's own table** — a unique constraint, a unique index over plain columns (a partial one included) or the primary key — and no key is translated twice. The entries are checked at the repository's first use ([Declaration checks](#declaration-checks)), refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror):

  ```
  The repository 'PostRepository' cannot work as declared: a duplicateOf() names the columns 'title', which no unique constraint, unique index or primary key of table 'posts' covers exactly. Declare that unique key on the table, or name the columns of one it has.
  ```

- **A violation is matched by the name the table declares for the key** ([Constraints and indexes — Names](../schema/constraints-and-indexes.md#names)). The database reports which constraint or index broke by its name, so a key named differently in the database is not translated, and the `UniqueViolationError` propagates unchanged.
- **A table with translations inserts one row per statement,** so a violation names the object that caused it. Without translations, new rows that already hold their keys — a uuid key the application gives, say — may share multi-row INSERTs, each taking as many rows as the 65,535 parameters one statement can carry hold at one per column the table declares ([The unit of work — Write order](./unit-of-work.md#write-order)).

`duplicateOf()` serves both tiers. An aggregate repository annotates the translator with its root, and may translate the primary key — here, an order placed twice under one application-assigned id:

```typescript
// Illustrative — an OrderRepository translation; OrderAlreadyPlacedException is an AppException of the Orders module
protected override readonly duplicates = [
    duplicateOf(orders.id, (order: Order) => new OrderAlreadyPlacedException(order.getId())),
];
```

Without a translation of the primary key, a new object's INSERT that meets a stored row's key — reported by the database under the key's declared name, `<table>_pkey`, `orders_pkey` here — throws [`UntrackedRowError`](../errors.md#untrackedrowerror) (`primary-key-collision`), with the violation as its `cause`. Only an INSERT is read as a collision.

An aggregate's parts are never translated: a part's unique violation propagates as `UniqueViolationError`, apart from a part INSERT's primary-key collision. An upsert's violation of another unique key than its match is translated too, and `translate` then receives the upsert's insert values — a plain values object, not a tracked row ([Upserts](./upserts.md)).

What a translation throws is the application's error, and the HTTP default handler answers an application exception it has no mapping for with a 500: map it to the status the client should see ([Exception handling](../../core-concepts/exception-handling.md#global-exception-handlers)).

---

## Writing your own finders

A repository's own finders are methods built on `query()`, or on a `with()` view's `query()`, so their rows are tracked, keyed and typed as the built-in finders' are. `PostRepository` keeps the listing's read beside its declarations:

```typescript
// Illustrative — a finder on PostRepository, whose relations field declares author as on Relations
public latestWithAuthors()
{
    return this.with(this.relations.author).query().latest();
}
```

A condition several finders share is written once, as a scope: a method from a query to a query, applied with `pipe()`, or with `when()`, `unless()`, `whenPresent()` or `whenAbsent()` when it depends on a value. Type it with `RepositoryQuery`'s two-argument form, which leaves open whether the query loads relations, and make it generic over the rows, so it fits a plain query, a `with()` view's query and a query after `with()` alike:

```typescript
// Illustrative — more PostRepository members, whose relations field declares author and comments as on Relations
import type { MutableRow, RepositoryQuery } from 'voltis/database';

/** The posts one author wrote: a scope for any query over posts. */
public static writtenBy<Row extends MutableRow<typeof posts>>(query: RepositoryQuery<typeof posts, Row>, authorId: number): RepositoryQuery<typeof posts, Row>
{
    return query.where(posts.authorId.eq(authorId));
}

public latestWithAuthorsBy(authorId: number | null)
{
    return this.with(this.relations.author).query().whenPresent(authorId, PostRepository.writtenBy).latest();
}

public async withCommentsBy(authorId: number)
{
    return await this.query().pipe((query) => PostRepository.writtenBy(query, authorId)).with(this.relations.comments).get();
}
```

The query a scope hands back keeps the relation loading of the query it was applied to, so after one a table repository's query still takes `with()`, `whereHas()` and `whereDoesntHave()`, and an aggregate repository's still does not. A scope typed for the table's plain rows, `RepositoryQuery<typeof posts, MutableRow<typeof posts>>`, fits `query()` before any `with()` only: a `with()` view's query, and a query after `with()`, hand out rows that also carry their relations, and the compiler refuses the scope there.

For a read that should not be tracked, or a write that runs at once rather than at the next commit, a repository reaches the query builder on its table's connection:

- **`this.connection`** is the table's connection on the view's pin: the read or write side when pinned, and unpinned, the connection itself, which routes as it does.
- **`this.writeConnection`** is that connection's write side, whatever the pin.

```typescript
// Illustrative — more PostRepository methods; postTags is the Blog's post_tags table
public async slugsBy(authorId: number): Promise<readonly string[]>
{
    return await this.connection.from(posts).where(posts.authorId.eq(authorId)).pluck(posts.slug);
}

public async clearTags(postId: number): Promise<number>
{
    return await this.writeConnection.delete(postTags).where(postTags.postId.eq(postId)).execute();
}
```

Both run outside the unit of work: the read tracks nothing, and the write is not staged and needs no commit. A write through either leaves the objects the request holds as they were (see [What to watch](#what-to-watch)).

A table repository's `query()` returns `RepositoryQuery<typeof posts, MutableRow<typeof posts>, true>`, so a finder that hands back a plain query can name that as its return type; a `with()` view's query types its rows with the relations it loads, so `latestWithAuthors()` leaves its return type to the compiler. `voltis/database` also exports, type-only, the other types a repository is annotated with: `MutableRow`, `RepositoryKey`, `NewRow` (what `make()` returns), `FindOrFailOptions` (`{ notFound?: () => Error }`, the options of `findOrFail()` and `firstOrFail()`) and `AnyTable` (any declared table, what `table` holds).

The declarations on this page, `query()`, `connection` and `writeConnection` are what a repository is written with. Every other protected member of the repository bases is the framework's own.

---

## Declaration checks

A repository's declarations are checked once, at its first use, before any SQL, inside a request scope or outside one: its table's primary key and its `duplicates` (and, on tier 2, its parts). A misdeclared repository is refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror), naming the repository, at the first of these calls:

- a finder, `all()` or `query()` — at the call, whether or not the read finds rows;
- a staging verb other than `unstage()`, before its scope check, so a misdeclared repository fails even outside a scope;
- `versionOf()` or `expectVersion()` ([Optimistic locking](./optimistic-locking.md));
- an upsert ([Upserts](./upserts.md)).

`make()`, `persisted()`, `unstage()`, `with()` and `load()` run no such check. A table repository's `relations` and `defaultWith` are checked at every read, `with()` and `load()`, so the first of them refuses a misdeclared field ([Relations](./relations.md)).

What the checks refuse:

- **A table that declares no primary key.** A repository finds, tracks and writes rows by their key. For a `PageViewRepository` over a `page_views` table that declares none:

  ```
  The repository 'PageViewRepository' cannot work as declared: the table 'page_views' declares no primary key, and a repository finds, tracks and writes rows by their key. Declare one with .primaryKey() on a column, or the table's primaryKey option for a composite key.
  ```

- **A `duplicateOf()` that covers no declared unique key exactly, names another table's column, or translates a key twice** ([Duplicate keys](#duplicate-keys--duplicateof)).

One check runs on every read instead: a stored row with no value in a declared primary-key column is refused, by finders, queries, relation loads and upserts alike, inside a request scope or outside one, since the table in the database does not have the key its declaration names:

```
The repository 'PostRepository' cannot work as declared: a row read from table 'posts' has no value in its primary-key column 'id', so the table in the database does not have the primary key its declaration names. A repository finds and tracks rows by their key: declare the key the table really has, or give the table that key in the database.
```

---

## Mass assignment

A row's write shape is every declared column the row holds. Anything else on it — a loaded relation, a property of the application's own, an undeclared field spread from input — is never written, compared or reported as a change. `make()`'s type refuses a key the table does not declare; at run time it copies every key it is given, and the undeclared ones still never reach SQL.

So the guard against mass assignment is the input, not the row. `context.request.validate()` hands back only the fields its schema declares ([Form requests](../../validation/form-requests.md)), and the `store` action above names each field it passes to `make()`. What stays the application's to guard is this: **a row built from unvalidated input sets any writable declared column the input names,** the timestamps and the soft-delete column included. A time the row sets wins over the commit's stamp, and a `deletedAt` on a new row inserts it retired.

The columns a row may not set are refused instead of written, each before any SQL:

| Column | Refused |
|---|---|
| The version column, on a new row | Whatever it holds, `null` included, at commit: [`ImmutableColumnChangedError`](../errors.md#immutablecolumnchangederror) (`columnKind: 'version'`) |
| The version column, on a loaded row | When changed, at commit, the same way |
| A generated column | On a new row, with `QueryBuildError` as its INSERT is built; on a loaded row, when changed, with `ImmutableColumnChangedError` (`generated`) |
| A loaded row's key | When changed, at commit: `ImmutableColumnChangedError` (`primary-key`) |
| A key the database always generates | On a new row given one, at `stage()`: `UntrackedRowError` (`carries-generated-key`) |

The version column on a new row reads:

```
The unit of work cannot write a row of table 'posts': it is new, and holds a value in its version column 'version'. A new row takes its version from the column's default, and each commit moves it on, so the application never writes it: leave it unset.
```

A key the database fills only by default is one the application may assign: a `serial()` key, an identity `by default` or a defaulted uuid key set on a new row from input is inserted as given. An upsert's `match` or `values` naming a column the table does not declare is refused with `QueryBuildError` before any SQL ([Upserts](./upserts.md)).

---

## Further reading

The example app's `DatabaseDemo` module (`apps/example-app/modules/DatabaseDemo/`) has a working table repository: `DemoUserRepository`, with a relation, a named load and a relation filter, injected straight into `DemoUserController`, whose `POST` action makes a user, stages it, commits, and answers with the persisted row through `DemoUserResource`.

---

## What to watch

- **A builder write leaves the request's objects as they were.** A write through `this.writeConnection`, `this.connection` or any builder runs at once, outside the unit of work: the identity map keeps each held object with its loaded values, and a later read of the row hands that object back unrefreshed. On a table with the `versionColumn` option the builder's UPDATE moves the version on, unless it calls `withoutVersioning()`, so a later save of the held object is refused with [`StaleEntityError`](../errors.md#staleentityerror). Make a change through the repository and a commit, or, with nothing staged, call [`clear()`](./unit-of-work.md#discard-and-clear) and read the row again, saving only the object that read hands back: one kept from before `clear()` still commits from the record it was loaded with, its version included, and a commit that would write the row through it and through the new object is refused before any SQL with `UntrackedRowError` (`row-written-twice`).
- **A locked read does not refresh a held object.** When the request already holds the row, `lockForUpdate()` locks it and hands back the held object with the values it had. Take the lock in the first read of the row, or rely on the `versionColumn` option when the held values may be stale.
- **Read keys to their type at the boundary.** A route parameter is text even when its key column is numeric. `paramAs()` validates it before lookup; the identity map's matching rules do not replace application input validation.
- **Each read of a bytes cell is a new copy.** `attachment.payload === attachment.payload` is `false`, and a method that changes an array — `fill()` and `set()` among them — still compiles on the `Readonly<Uint8Array>`, but changes only that copy, so the commit sees no change. Assign a new array instead.
- **A row outlives nothing.** A row, or a document read off one, put in a singleton or a cache is refused in the next request with `RequestOwnedObjectError`. Cache `copyOf(row)`, or the values you need ([Where state lives](./where-state-lives.md)).
- **A key or a translation must match the database.** A `duplicateOf()` is matched by the key's declared name, so a key the database names otherwise passes through as `UniqueViolationError`; a primary key the database names other than `<table>_pkey` is not read as a collision either.
- **`make()` writes nothing by itself.** A `make()` row that is never staged, or staged and never committed, is never inserted; a commit after `stage()` is what writes it.

---

## Related

- [The unit of work](./unit-of-work.md) — what a commit writes, in which transaction shape and order, what it refuses before any SQL, and `clear()` and `discard()`.
- [Relations](./relations.md) — `relations`, `defaultWith`, `with()`, `load()` and the relation filters on a table repository.
- [Aggregate repositories](./aggregate-repositories.md) — the second tier, for rows that become domain objects, with its own `duplicateOf()` translations.
- [Where state lives](./where-state-lives.md) — why every row is its request's own, `copyOf()`, and what a cache may hold.
- [Upserts](./upserts.md) — `firstOrCreate()` and `updateOrCreate()`, whose violations `duplicateOf()` also translates.
- [Constraints and indexes — Unique keys and the ORM](../schema/constraints-and-indexes.md#unique-keys-and-the-orm) — the unique keys and their names, which `duplicateOf()` and the upserts match by, and why the names must match the database.
- [Declaring tables — The table's type marks](../schema/declaring-tables.md#the-tables-type-marks) — the marks that make `versionOf()`, `restore()` and `onlyTrashed()` compile errors on a table without their option, and why to annotate with `typeof`.
- [Resources](../../core-concepts/http/resources.md) — shaping the rows a repository hands out into a response.
- [Soft deletes](./soft-deletes.md), [Timestamps](./timestamps.md) and [Optimistic locking](./optimistic-locking.md) — the table options a repository honours.
- [Errors — Unit-of-work and repository errors](../errors.md#unit-of-work-and-repository-errors) — every error this page names, with its code and fields.
- [Generators](../../console/generators.md#what-each-command-writes) — `create:repository` and its `--table` and `--aggregate` options.
- [Building a module](./building-a-module.md) — the Blog module built step by step over a table repository, then promoted to tier 2.
