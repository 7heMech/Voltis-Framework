# Working at scale

Every repository read inside a request reads whole rows, and the request's [unit of work](./unit-of-work.md) holds each object it hands out until the request ends: one object per row in its identity map, with a record of what was loaded, so a staged change is written as an UPDATE of only what changed. For a request that reads a page of rows that costs nothing worth noticing. For a walk over a whole table — a backfill, an export, a command that touches every post — holding every row until the end is the cost that matters, and this page covers the tools for it: `chunk()`, which walks a table in batches and lets each batch go; the tracking warning, which tells you when a request holds too much; and what each read and commit sends, so a screen or a mass write can take the cheaper path.

The examples use the Blog module's `posts` table and `PostRepository` from [Table repositories](./table-repositories.md).

---

## What a request holds

Inside a request scope, the unit of work holds:

- **every object a repository read or an upsert handed out** — a finder's or a query's rows or roots, the rows a relation loaded, an aggregate's parts — in its identity map, until the scope ends;
- **every object inserted by a commit,** from then on;
- **every staged object,** in its staged writes, until a commit writes it, or `discard()` or `unstage()` drops it.

The identity map lets go of an object before the scope ends when a `chunk()` walk releases its batch, when `clear()` drops the map, or when a commit deletes the object's row. A rollback that undoes the commit or upsert that started tracking an object lets go of it too, and so does a commit that inserts a row under a key the request already held another object for ([The unit of work — Applying the writes](./unit-of-work.md#applying-the-writes)). So does the rollback of a transaction the object was first loaded through — the transaction's own rollback, not a savepoint scope's ([The unit of work — A transaction owns its work](./unit-of-work.md#a-transaction-owns-its-work)). A builder read is never tracked, and neither are a repository query's `count()` and `exists()`, which hand out no objects. A repository read outside any request scope is untracked: nothing holds what it hands out.

---

## `chunk()` — walking a table in batches

A repository query's `chunk(size, ...)` reads the query's rows in batches of at most `size`, each batch its own statement, and hands each batch out as the repository hands rows out: tracked, and the request's own. Before it reads the next batch, it lets the identity map go of the one before, so a walk over a table holds one of its batches at a time, not the table.

A command that trims every post's title stages each change and commits once per batch:

```typescript
// modules/Blog/Interface/Commands/TrimPostTitlesCommand.ts
import { defineSignature } from 'voltis/console';

import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

export class TrimPostTitlesCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('blog:trim-titles');

    public static readonly description = 'Trim the whitespace around every post title.';

    public constructor(private readonly posts: PostRepository)
    {
        super();
    }

    public async handle(): Promise<number>
    {
        let trimmedCount = 0;

        await this.posts.query().chunk(500, async (batch) =>
        {
            for (const post of batch)
            {
                const trimmedTitle = post.title.trim();

                if (trimmedTitle !== post.title)
                {
                    post.title = trimmedTitle;
                    this.posts.stage(post);
                    trimmedCount += 1;
                }
            }

            await this.commit();   // this batch's UPDATEs, before the walk lets the batch go
        });

        return this.succeed(`Trimmed ${trimmedCount} titles.`);
    }
}
```

The walk is the query builder's keyset walk: one statement per batch, and outside a transaction nothing held between them — no connection, no cursor, no transaction:

```sql
-- the first batch
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8", "posts"."id" as "c9" from "posts" where "posts"."deleted_at" is null order by "posts"."id" asc limit $1

-- every later batch: the previous batch's last key is the boundary
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8", "posts"."id" as "c9" from "posts" where "posts"."deleted_at" is null and "posts"."id" > $1 order by "posts"."id" asc limit $2
```

Each commit inside the walk writes the batch's changes as any commit does ([The unit of work](./unit-of-work.md)); the walk itself never writes.

### The callback form and the async-iterable form

| Form | Call | Resolves to |
|---|---|---|
| Callback | `chunk(size, callback, options?)` | `Promise<void>`, settling when the walk ends or the callback returns `false` |
| Async iterable | `chunk(size, options?)` | an async generator of batches, for a `for await` loop; `break` ends the walk |

The async-iterable form suits a walk that may stop early:

```typescript
// Illustrative — inside a command's handle(), with PostRepository injected as this.posts
let printedCount = 0;

for await (const batch of this.posts.query().where(posts.authorId.eq(authorId)).chunk(200))
{
    for (const post of batch)
    {
        this.io.line(`${this.io.sanitise(post.slug)}  ${this.io.sanitise(post.title)}`);
        printedCount += 1;
    }

    if (printedCount >= wantedCount)
    {
        break;   // the walk ends; this batch stays tracked
    }
}
```

### The walk's rules

A repository query's walk is the builder's, with its options and its refusals, all on [Chunking](../query-builder/chunking.md):

- **`size`** is a positive safe integer.
- **`options`** takes `boundary` (`ChunkBoundary.Open`, the default, or `ChunkBoundary.Fixed`) and `by`, a key tuple ending in the table's primary key. On a repository query the type of `by` admits a column of any table; a column of another table is refused when the walk is set up.
- **The walk owns the ordering, the limit and the offset,** so a query bringing any of them is refused — `latest()`, `oldest()` and `orderBy()` included:

  ```typescript
  // Illustrative — inside a command's handle(): chunk() orders by the key itself
  await this.posts.query().latest().chunk(500, (batch) =>
  {
      this.io.line(`${batch.length} posts`);
  });
  ```

  ```
  The query cannot be built: chunk() owns the query's ordering, limit and offset — remove orderBy() / limit() / offset() from the query
  ```

- **The walk's checks run inside the `chunk()` call.** The async-iterable form throws at the call, before its first `for await` step. The callback form rejects the promise it returns, where the builder's callback form throws at the call; code that awaits the call meets both the same way.

Inside a request scope the batches are tracked; outside any scope they are untracked, as any repository read outside a scope is. The query's view travels with every batch: its filters, its trashed view, and the relations it loads.

### Relations and parts

A walk over a view that loads relations loads them for each batch, with the queries a load sends for that batch's rows, and releases them with the batch:

```typescript
// Illustrative — inside a command's handle(), with PostRepository injected as this.posts
await this.posts.with(this.posts.relations.author).query().chunk(500, (batch) =>
{
    for (const post of batch)
    {
        this.io.line(`${this.io.sanitise(post.title)} by ${this.io.sanitise(post.author.name ?? post.author.email)}`);
    }
});
```

An author who wrote posts in several batches is read again for each of them, as a new object each time, unless the request held that author before the walk, and a commit that would write the author's row through two of them is refused ([What a walk releases](#what-a-walk-releases)). An [aggregate repository](./aggregate-repositories.md)'s walk loads each batch's parts and releases them the same way.

---

## What a walk releases

Before the walk reads its next batch, the identity map lets go of the objects the batch **started** tracking: its rows, the rows its relations loaded, and an aggregate's parts. A later read of one of those rows builds a new object. Outside a transaction, a released row your code does not keep can be garbage-collected while the request still runs, so a walk's memory stays flat. Inside a transaction — `this.transactional()` or a `db().transaction()` callback around the walk — each commit keeps what it wrote until the transaction ends, so that a rollback can put it back ([The unit of work — When the transaction rolls back after a flush](./unit-of-work.md#when-the-transaction-rolls-back-after-a-flush)), and an upsert inside it keeps the object it tracked the same way. A walk meant to stay flat does not run inside one transaction.

What stays:

- **An object the request held before the walk stays tracked,** though a batch reaches it again.
- **A released object keeps its record.** One staged in its batch still commits, and one your code keeps, changes and stages after the walk commits as an UPDATE of its changes — though never in a commit that also writes its row through an object a later read handed back (below).
- **Rows your callback, or your loop body, reads itself stay tracked.** The walk releases only what its own batches loaded; a `findOrFail()` inside the callback tracks its row until the request ends, like any other read.

When each form lets go:

- **The callback form releases a batch once its callback returns,** a `false` included. A callback that throws ends the walk and leaves its batch tracked.
- **The async-iterable form releases a batch when the loop asks for the next one.** A walk stopped early — a `break`, a `return`, a throw from the loop body — leaves its last batch tracked.
- **In both forms, a batch whose loading throws is let go of** before the error ends the walk: one whose relation load is refused or whose relation's query fails, or, on an aggregate repository, whose `toDomain()` or a part's mapping throws. Its rows, the rows its relations loaded and the parts built for it all go, and the walk rejects with that error, unchanged; an object the request held before the walk stays tracked.

When each form begins its read:

- **The callback form begins at the call,** before the first batch's SQL.
- **The async-iterable form begins at its first pull,** in the code that pulls it. Pulled by work its request left running after it ended, it is refused with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror) (`scope-ended`), as any read is.

Once released, an object is out of the unit of work's sight. **The request-end report no longer sees it,** so a released object changed and never staged is not reported. And **a released row read again is a second object** for the same row: the one your code kept stays as it was. Each can be changed and staged, but a commit that would write the row through both is refused before any SQL with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`row-written-twice`), nothing written and both still staged:

```
The unit of work cannot write a row of table 'posts': this commit already writes its row through another object, and a commit writes a row through one object only, since two objects' writes to one row can undo each other, or fail against the version one of them moved on. The request holds two objects for the row, as when it is read again after a chunk() walk released it or after clear(), or read through two repositories that each keep their own, such as a table repository and an aggregate repository. Nothing was written, and what was staged stays staged: change the row through one object, and unstage the other, or the aggregate that holds it.
```

Staged in two commits, each object sends its own UPDATE ([What to watch](#what-to-watch)). Keeping one object per row across releases is *Not yet implemented*.

---

## Loops of your own — `clear()`

A loop that is not a `chunk()` walk — over a list of ids from a file, say, read with `findMany()` a slice at a time — lets go of what it loaded with `clear()`, which drops the whole identity map. It is refused while writes are staged, so the loop commits each slice, then clears:

```typescript
// Illustrative — inside a command's handle(), for each slice of ids
const slice = await this.posts.findMany(ids);

// … change and stage the posts …

await this.commit();
this.clear();
```

`clear()` also lets go of every object the request held before the loop. Its rules are on [The unit of work — `discard()` and `clear()`](./unit-of-work.md#discard-and-clear).

---

## The tracking warning

When a unit of work's identity map passes `database.orm.trackedObjectWarningThreshold` objects, it logs one warning on the `Database` channel, naming the counts and pointing at the tools above. Under the default threshold it reads:

```
The unit of work in this request scope tracks 10001 objects, more than its warning threshold of 10000, and holds every one until the scope ends. Walk a large read with chunk(), which releases each batch before the next, or call clear() between the batches of a loop that commits.
```

Its context carries `trackedObjectCount` and `threshold`, never a value of a row.

- **It warns once per scope,** the first time the count passes the threshold, by a read or an upsert that tracks a row, or a commit that inserts one.
- **It warns in every environment, production included,** where a request's data is largest.
- **It counts per unit of work:** one per request scope. A command called in-process has a unit of work of its own, and its own count.
- **It counts the identity map, not the staged writes, nor what a transaction keeps for its rollback.** A `chunk()` walk stays quiet while what the request held before the walk, one batch with its related rows or parts, and whatever the walk's callbacks read themselves or their commits insert stay under the threshold.

The setting is in the `orm` block of `config/database.ts`:

```typescript
// Illustrative — the orm block of config/database.ts
orm: {
    trackedObjectWarningThreshold: 10_000,   // null turns the warning off
    warnUnstagedChangesInProduction: false,
},
```

| Setting | Meaning |
|---|---|
| `trackedObjectWarningThreshold` | A positive safe integer, or `null` to turn the warning off. Left out, it is `10_000`. Anything else fails the boot with [`DatabaseConfigInvalidError`](../errors.md#databaseconfiginvaliderror) |

The rest of the block is on [Configuration](../configuration.md#the-config-file), and the warning beside the database's other log lines on [Monitoring](../monitoring.md).

---

## What each read costs

There is no lazy loading: reading a property never sends SQL, so every statement a read costs is sent by the read itself.

| Read | What it sends |
|---|---|
| `find(key)`, `findOrFail(key)` of a row the request holds, as the view reads it — live, or retired through `withTrashed()` | No SELECT for the row; the relations it loads are still queried |
| `find(key)`, `findOrFail(key)` of a key the finders do not look up — on an integer, uuid or text key, one the server cannot read as its column's type, or a cell that is not a string, a number, a bigint or a boolean | No SELECT: `find()` answers `null` and `findOrFail()` throws its not-found error ([Table repositories — How keys are matched](./table-repositories.md#how-keys-are-matched)) |
| `find(key)`, `findOrFail(key)` | One SELECT |
| `findMany(keys)` | One SELECT for every key it looks up, those of rows the request holds included; none for `findMany([])`, or when it looks up none of its keys. Over a composite key the SELECT binds a parameter per key column for each key, so more keys than 65,535 divided by the key's columns — 32,767 for two columns — are refused before any SQL with [`QueryBuildError`](../errors.md#querybuilderror): find them in several calls |
| `all()`, a query's `get()`, `first()`, `firstOrFail()` | One SELECT, even when the request holds the rows, which come back as the held objects |
| a query's `count()`, `exists()` | One SELECT, tracking nothing |
| a query's `paginate()`, `paginateByOffset()` | One SELECT for the page, plus the query's `count()` for `paginateByOffset()` with `withTotal: true`, and the page's relation or part queries; the rows come back tracked ([Pagination](../query-builder/pagination.md)) |
| each relation a read loads | One query per relation per level, for every row the read found, and up to two for a `belongsToMany()`, its pivot and then the rows the pivot links; none when no row has a key to match ([Relations — How a load runs](./relations.md#how-a-load-runs)) |
| an aggregate's parts | One query per part per level, for every root the read found, sent again when the read hands back roots the request holds ([Aggregate repositories — How parts load](./aggregate-repositories.md#how-parts-load)) |
| `chunk(size, ...)` | One SELECT per batch, plus each batch's relation or part queries, and one more before the first batch under `ChunkBoundary.Fixed`, as on [Chunking](../query-builder/chunking.md#connection-use) |
| an upsert | One INSERT … ON CONFLICT, plus a SELECT when it leaves the matching row alone ([Upserts](./upserts.md)) |

Each read hands out whole rows — every column of the table — and inside a request tracks each one with a record of what was loaded. A screen that needs a few columns of many rows, and will change none of them, pays for both.

---

## What a commit costs

A commit sends one statement per write, apart from the INSERTs and DELETEs it can combine:

- **An UPDATE per changed object,** of the columns whose value differs, beside what the table's options manage. A staged object with nothing changed sends nothing.
- **Multi-row INSERTs** shared by a table's new rows that already hold their key — a key the application assigns, or the UUIDv7 `make()` fills for a one-column uuid key with a default, `uuidPrimaryKey()`'s among them — each taking at most as many rows as 65,535 divided by the columns the table declares, rounded down, since one statement binds at most 65,535 parameters. A repository that declares `duplicateOf()` translations inserts one row per statement instead, so a violation names its row.
- **An INSERT per row** for a row whose key the database fills, such as `idPrimaryKey()`'s.
- **One DELETE per table** for the objects the commit deletes when it has a scalar one-column key, its keys bound as one array. A composite or array-valued key binds a parameter per key column for each row, so its DELETEs each take at most as many rows as 65,535 divided by the key's columns.

A commit with more rows than one statement can carry is split for you: its INSERTs or DELETEs go as several statements, in the commit's own transaction or, inside a transaction of yours, in its flush, so they stand or fall together.

So a mass change written through the unit of work costs a statement per row, and holds every row it changes. A change that applies one rule to many rows is one statement through the query builder:

```typescript
// Illustrative — inside a command's handle(): one UPDATE for every matching post
const movedCount = await db().update(posts)
    .set({ authorId: newAuthorId })
    .where(posts.authorId.eq(oldAuthorId))
    .execute();
```

```sql
update "posts" set "author_id" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."author_id" = $4
```

A builder write runs at once, outside the unit of work. Its `set()` stamps the update time and moves the version on, as above ([Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions)), and it reaches retired rows too, since the builder never filters the table a write changes ([Soft deletes in the builder](../query-builder/soft-deletes.md)). It leaves the objects the request holds as they were: see [Table repositories — What to watch](./table-repositories.md#what-to-watch).

---

## Screens: read models and the builder

**Actions load what they change; screens read what they show.** A listing that changes nothing needs neither whole rows nor tracking.

A count per row — "12 comments" — is a column of the same select: the relation's `count()` named with `.as()` ([Relations — A count per row](./relations.md#a-count-per-row)).

- **Tier 1:** a repository method reads the listing through the builder on its table's connection, `this.connection`, selecting only the columns the screen shows. Nothing is tracked:

  ```typescript
  // Illustrative — a PostRepository method; InferRow is from voltis/database
  public async recentTitles(): Promise<readonly Pick<InferRow<typeof posts>, 'id' | 'title' | 'createdAt'>[]>
  {
      return await this.connection.from(posts)
          .select(posts.id, posts.title, posts.createdAt)
          .orderBy(posts.createdAt.desc())
          .limit(50)
          .get();
  }
  ```

  ```sql
  select "posts"."id" as "c0", "posts"."title" as "c1", "posts"."created_at" as "c2" from "posts" where "posts"."deleted_at" is null order by "posts"."created_at" desc limit $1
  ```

- **Tier 2:** a query handler reads through a read model, a contract the Application layer declares and Infrastructure implements, usually with one builder query. `OrderSummaryReadModel` on [Aggregate repositories](./aggregate-repositories.md) is the running example.
- **A walk over rows it will not change** reads them with the builder's own `chunk()` or `stream()` ([Chunking](../query-builder/chunking.md), [Streaming](../query-builder/streaming.md)), whose rows are never tracked.

Planned for repositories, and not in this release:

- an untracked repository read, handing out rows neither tracked nor recorded, for large read-only lists (*Not yet implemented*);
- `stream()` on a repository query (*Not yet implemented*). Walk with `chunk()`, or read with the builder's `stream()`.

---

## What to watch

- **A walk that commits once, at the end, holds every row it staged.** The staged writes keep each staged object until a commit writes it, released or not, and the tracking warning does not count them. Commit inside the walk, once per batch, as `TrimPostTitlesCommand` does.
- **A walk inside one transaction holds every row it commits.** Each commit inside a transaction keeps what it wrote until the transaction ends, so a rollback can put it back, and the tracking warning does not count it. Run a walk meant to stay flat outside a transaction, committing once per batch.
- **Your callback's own reads are not released.** A read inside the callback or the loop body tracks its rows until the request ends. Load what each batch needs through the walk's own view — `with()` on a table repository — so it is released with the batch.
- **A released row read again is a second object.** Two objects of one row can each be changed and staged, but a commit that would write the row through both — two UPDATEs, a retirement or a DELETE beside an UPDATE, or a write of a part through each — is refused before any SQL with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`row-written-twice`), on every table, nothing written and both still staged: unstage one to commit the other. Written in two commits, each object sends its own UPDATE: the later commit's changed columns win where the two overlap, and on a table with the `versionColumn` option, as `posts` has, an UPDATE from an object read before the other's commit moved the version on fails with [`StaleEntityError`](../errors.md#staleentityerror). Change a row through one object: commit each batch's changes before the walk moves on, and do not keep objects from a released batch to edit beside a fresh read.
- **A walk your code ends early keeps a batch.** A throwing callback, or a `for await` loop left by a `break`, a `return` or a throw from its body, leaves its last batch tracked until the request ends. A walk ended by a batch that fails to load keeps no batch.
- **Related rows shared across batches are read again.** An author whose posts span ten batches is loaded ten times, as ten objects, unless the request held the author before the walk, and two of those objects written in one commit are refused before any SQL (`row-written-twice`).
- **A held row still costs a query to most reads.** Only `find()` and `findOrFail()` answer from the identity map, for a row held as their view reads it; `findMany()`, `all()` and a query's finishers send their SELECT every time.
- **A `hasMany()` loads every related row.** There is no per-parent limit (*Not yet implemented*); narrow the relation, or read through a read model ([Relations](./relations.md)).

---

## Related

- [Chunking](../query-builder/chunking.md) — the keyset walk `chunk()` stands on: its rules, refusals, boundaries, custom keys and connection use.
- [The unit of work](./unit-of-work.md) — the identity map, what a commit writes and in which shape, `clear()`, and the request-end report.
- [Relations](./relations.md) — how a load runs, what it costs, and the related rows it tracks.
- [Aggregate repositories](./aggregate-repositories.md) — how parts load, keeping aggregates small, and read models.
- [Upserts](./upserts.md) — the one repository write that runs at once.
- [Key rotation — Re-encryption sweeps](../../encryption/key-rotation.md#re-encryption-sweeps) — a full console command that walks a repository with `chunk()` and commits each batch.
- [Monitoring](../monitoring.md) — the `Database` channel the tracking warning is logged on.
- [Configuration](../configuration.md) — the `orm` block of `config/database.ts`.
