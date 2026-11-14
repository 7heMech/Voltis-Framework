# ORM

The ORM is the typed way to load, change and save data through repositories. A repository over a declared table finds what you ask for — `await this.posts.findOrFail(id)` — your code changes it, `this.posts.stage(post)` records the write, and `await this.commit()` writes everything staged. It ships in `voltis/database`, built on the [query builder](../query-builder/index.md) and [transactions](../transactions.md): every read and write it sends is a builder statement over the same `table()` declarations ([Schema](../schema/index.md)), routed, logged and reported the same way, so repositories, builder queries and direct SQL mix freely in one codebase.

It exists for the code that changes data. A builder statement answers one question; a use case often reads several rows, applies its rules, and writes the result as one unit. The ORM keeps that work for you: one object per row within a request, writes held until you commit them, a commit planned in memory, so a mistake it can detect is refused before any SQL is sent, and, on a table with the `versionColumn` option, a version check that refuses a save made from a stale read. It comes in two tiers over one engine, the **unit of work**, and the pages of this section share two running examples: a Blog module at tier 1 and an Orders module at tier 2.

---

## Two tiers, one unit of work

- **Tier 1 — table repositories.** A `TableRepository` hands out the table's rows themselves, as tracked, writable objects: change a column by assigning it, stage the row, commit. It carries relations (`belongsTo()`, `hasOne()`, `hasMany()`, `belongsToMany()`), loaded explicitly, and the upserts `firstOrCreate()` and `updateOrCreate()`. There is no mapping code to write.
- **Tier 2 — aggregate repositories.** An `AggregateRepository` hands out aggregate roots — entities from [`voltis/domain`](../../core-concepts/domain-model.md) — built from a row by its `toDomain()` and written back through its `toRow()`, with every part the root owns loaded and written with it. Your code changes a root through its own methods, so its business rules hold wherever it is used.
- **One unit of work behind both.** Each request scope — the frame a kernel opens around an HTTP request or a console command — has its own, created on first use: its identity map, its staged writes and its waiting after-commit callbacks. It is not a container service and has no class to inject; your code reaches it through the commit methods on the [application layer's](../../core-concepts/application-layer.md) bases and on controllers, middleware and commands.

|  | Tier 1 — table repositories | Tier 2 — aggregate repositories |
|---|---|---|
| Hands out | the table's rows (`MutableRow<typeof posts>`), changed by assignment | aggregate roots (`Order`), changed through their own methods |
| You write | the table, and a repository naming it | the table, the entities, the repository's parts, `toDomain()` and `toRow()`, a contract and its binding |
| Related data | relations, loaded with `with()`, `load()` or the repository's `defaultWith` | owned parts, loaded and written with the root |
| New objects | `make()`, and `persisted()` once committed | the entity's own factory (`Order.place()`) |
| Upserts | `firstOrCreate()`, `updateOrCreate()` | none (*Not yet implemented*) |
| Reads go to | the side the connection routes them to, unless pinned with `.read` or `.write` | the write side, unless pinned with `.read` |
| Usually injected into | a controller or a service, as the class itself | a handler, through the module's contract |

Both tiers share the rest: the finders `find()`, `findOrFail()`, `findMany()` and `all()`; repository queries through `query()`, with their filters, row locks, pagination and `chunk()`; the staging verbs; `duplicateOf()` translations of a unique violation; and the `softDeletes`, `timestamps` and `versionColumn` table options.

### How to choose

- **Choose tier 1 when the row is what your code works with.** A screen reads and edits the table's columns, the rules are the request's validation and the table's unique keys, and reads want related rows beside them. Most create, read, update and delete work is this shape.
- **Choose tier 2 when the data has rules worth guarding wherever it changes, within one row or across rows changed together.** An order and its lines must agree — an order is never empty, a line's quantity is a positive whole number — so the code that changes them goes through `Order` and its parts, never through their columns. You pay for it in classes: the entities, the mapping, a contract in `Application/Contracts/`, and its binding in the module's service provider. Screens read through a read model, since a root is loaded whole, to be changed.
- **Choose per table, not per app.** The tiers share one unit of work, so a request can stage a post and an order and write both in one `commit()`, as long as their tables share a connection. A table can start at tier 1 and move to tier 2 when rules arrive: [Building a module](./building-a-module.md) walks that promotion.

`bun voltis create:repository` writes a tier-1 repository, or a tier-2 one with `--aggregate` ([Generators](../../console/generators.md)). Where each kind of class lives in a module, and which layer may import which, is set out in [Module structure](../../architecture/module-structure.md).

---

## The shape of the ORM

- **A repository holds no per-request state.** It works out what it needs from its table declaration once; everything about the current request lives in that request's unit of work. So a repository can be injected anywhere, at any lifetime.
- **One object per row in a request.** Inside a request scope a read comes back tracked, and a row read twice is the same object, until `clear()`, a `chunk()` release or the rollback of the transaction that first loaded it lets it go ([The unit of work — The identity map](./unit-of-work.md#the-identity-map)). A `find()` or `findOrFail()` of a row the request already holds answers from memory, querying only for the relations the read loads. When the read leaves the held row out — `this.posts.find(id)` leaves out a retired one, `this.posts.onlyTrashed().find(id)` a live one — it asks the database instead ([Soft deletes](./soft-deletes.md#reading-retired-rows--the-trashed-views)). A read outside any request scope comes back untracked, and cannot be staged.
- **Nothing is written until a commit.** `stage()`, `remove()`, `hardDelete()`, `restore()` and `unstage()` are synchronous and send nothing: they record what the next `commit()` writes. An object you change and never stage is not written; when a request completes, the report it logs warns of such an object outside production, and in production too when `database.orm.warnUnstagedChangesInProduction` is on. The upserts are the exception: they write at once, not at the next commit.
- **A commit is planned before it is sent.** `commit()` takes everything staged in its unit of work, plans every statement in memory, sends them in the transaction shape the situation calls for, and only then applies the results to the objects it wrote. A new row's INSERT hands back its key and its stamps; an UPDATE writes only the columns that changed, beside the stamp and the version its table's options manage.
- **Loading is explicit.** Relations and parts load in batched queries by key — one per relation or part per level, for every row read at once, and at most two for a `belongsToMany()`, its pivot and then the rows — never a query per row. A relation no load has filled is absent from the row, and one the read did not ask for is absent from its type.
- **Every object belongs to its request.** A row or an entity the ORM hands out inside a request (a loaded row, a `make()` row, an entity your code creates there) refuses a read or a write anywhere but that request: from another request, from code no request runs, or after its own has ended. The refusal is [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror), within the limits [Where state lives](./where-state-lives.md#known-limits) lists. A cache or a later task takes a copy instead: a row's, made with `copyOf()` while the request runs, or an entity's data as a DTO. [Where state lives](./where-state-lives.md) has the whole contract.

---

## Where the ORM runs

Application code reaches the unit of work through the commit methods, protected on `Service`, `Handler`, `Listener`, `Subscriber` and `Job` (from `voltis/application`), and on `Controller`, `Middleware` and `Command`:

| Method | What it does |
|---|---|
| `commit()` | Writes everything staged in its unit of work, whoever staged it: one statement alone, several in a transaction of their own, or, inside a read-write transaction open on the writes' connection, into that transaction. Inside a read-only one, a commit with writes is refused before any SQL with [`CommitInReadOnlyTransactionError`](../errors.md#commitinreadonlytransactionerror) |
| `transactional(work, options?)` | Runs `work` in a transaction on the default connection, or the one its `connection` option names. It writes nothing staged by itself: a `commit()` inside `work` writes into it, unless it was opened with `readOnly: true`. What `work` stages for that connection, and the callbacks it queues, that no `commit()` inside it takes are dropped at its COMMIT, with a warning, and undone with it on a rollback — the transaction's own rollback, not a nested call's, also letting go of the objects first loaded through it, so a retried attempt reads them afresh. Work it started and did not await can no longer use the staging verbs, `discard()`, `afterCommit()` or `commit()` through it, nor have the rows of a read it started tracked, once it has begun to settle ([`TransactionSettledError`](../errors.md#transactionsettlederror)) |
| `discard()` | Drops the staged writes and the callbacks waiting for a commit, writing nothing; the objects keep their edits and stay tracked |
| `afterCommit(callback)` | Queues `callback` to run once the next `commit()` stands — after the real COMMIT when a transaction surrounds that commit |
| `clear()` | Drops the identity map, so a long loop holds only what it is working on; refused while writes are staged |

Outside any request scope — a module's `boot()`, a command declaring `runsInRequestScope = false` — `commit()`, `discard()` and `clear()` do nothing, since nothing can have been staged — a `commit()` only hands on the events declared on it, at once or, inside a transaction, after its COMMIT — while staging and `afterCommit()` are refused with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror), and `transactional()` runs a plain transaction. That is what lets a handler's unit test run over an in-memory implementation of its contract, with no database and no scope. Once a request scope has ended, its commit methods, staging verbs and tracked reads are refused with `UnitOfWorkUnavailableError` (`scope-ended`); `make()` still hands back a row then, a plain one no request owns. [The unit of work](./unit-of-work.md) covers each method, the commit's shapes and refusals, and the report at a request's end.

---

## A quick tour

### Tier 1 — the Blog

The `posts` table references the `users` table from [Declaring tables](../schema/declaring-tables.md#declaring-a-table), and opts into the `softDeletes`, `timestamps` and `versionColumn` table options:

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

The repository names its table, declares its relations, and turns a duplicate slug into the application's own exception. The `comments`, `tags` and `post_tags` tables are declared beside `posts`, one file each:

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
}
```

A controller injects the repository and reads and writes through it; the commit is its own `this.commit()`:

```typescript
// Illustrative — PostController's show, store and update actions, over the PostRepository above
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response.json({ data: PostResource.make(post) });
}

public async store(context: Context): Promise<HttpResponse>
{
    const input = await context.request.validate(StorePostRequest);

    // A new row: nothing is written until it is staged and committed.
    const post = this.posts.make({
        authorId: input.authorId,
        title: input.title,
        slug: input.slug,
        body: input.body,
    });

    this.posts.stage(post);
    await this.commit();

    return context.response.json({ data: { id: this.posts.persisted(post).id } }, HttpStatus.CREATED);
}

public async update(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const input = await context.request.validate(UpdatePostRequest);
    const post = await this.posts.findOrFail(id);

    // The loaded row is the object to change: edit it, stage it, commit.
    post.title = input.title;
    post.body = input.body;

    this.posts.stage(post);
    await this.commit();

    return context.response.json({ data: { id: post.id } });
}
```

A missing post is the default 404, since `findOrFail()` throws `EntityNotFoundError`; a save made from a stale version is the default 409. `PostResource` is typed to the read `with(author)` hands back, so a `show()` that forgot the load would not compile ([Resources](../../core-concepts/http/resources.md)). The read leaves out retired posts; `store()`'s INSERT stamps both times, and `update()`'s UPDATE stamps the update time and moves the version. With a new title and the same body, `update()` sends:

```sql
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."id" = $1 and "posts"."deleted_at" is null limit $2
update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 and "posts"."version" = $5
```

### Tier 2 — Orders

An `Order` is an aggregate root that owns its `OrderLine` parts and refers to its customer by id; [The domain model](../../core-concepts/domain-model.md) builds both classes. The repository maps the root and its lines to their tables and back:

```typescript
// modules/Orders/Infrastructure/Persistence/OrderRepository.ts
import { ownsMany, parts } from 'voltis/database';
import type { InferInsert, InferRow } from 'voltis/database';

import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import { orderLines } from '@modules/Orders/Infrastructure/Persistence/Schema/OrderLinesTable';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';

type OrderParts = { readonly lines: OrderLine[] };

export class OrderRepository
    extends AggregateRepository<typeof orders, Order, OrderParts>
    implements OrderRepositoryInterface
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, Sku.reconstitute(row.sku), row.quantity, Money.reconstitute(row.unitPrice)),
            toRow: (line) => ({
                id: line.getId(),
                sku: line.getSku().getValue(),
                quantity: line.getQuantity(),
                unitPrice: line.getUnitPrice().getValue(),
            }),
        }),
    });

    public async findForCustomer(customerId: number): Promise<readonly Order[]>
    {
        return await this.query().where(orders.customerId.eq(customerId)).latest().get();
    }

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.customerId, row.status, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return {
            id: order.getId(),
            customerId: order.getCustomerId(),
            status: order.getStatus(),
        };
    }
}
```

The Application layer depends on a contract, `OrderRepositoryInterface`, not on that class: it extends `AggregateRepositoryContract`, which declares `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()`, so it adds only the module's own `findForCustomer()`, and the module's service provider binds it to the repository ([Aggregate repositories — the contract](./aggregate-repositories.md#the-contract)).

A handler builds the order through its own factory, stages it, commits, and hands back the new id — never the order itself:

```typescript
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { PlaceOrderAction } from './PlaceOrderAction';

/** Places an order, writes it with its lines, and hands back its id. */
export class PlaceOrderHandler extends Handler
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        const lines = action.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));
        const order = Order.place(action.customerId, lines);

        this.orders.stage(order);   // no SQL yet
        await this.commit();        // writes the order and its lines

        return order.getId();
    }
}
```

Its commit sends two INSERTs, so they run in a transaction of their own; the lines' `order_id` is filled from the order they belong to:

```sql
insert into "orders" ("id", "customer_id", "status", "created_at", "updated_at") values ($1, $2, $3, $4, $5) returning …
insert into "order_lines" ("id", "sku", "quantity", "unit_price", "order_id") values ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10) returning …
```

The customer's order list reads through a read model over the builder instead — `OrderSummaryReadModel`, which the service provider binds beside the repository — so nothing is loaded whole or tracked for a screen. [Aggregate repositories](./aggregate-repositories.md) covers the root, the parts, the contract and read models.

---

## How it stands on the foundation

- **Statements.** Every read, write and upsert the ORM sends is a query builder statement, built from the table's declaration. What the builder does for a statement — bound values, encrypted columns, [statement annotations](../monitoring.md#statement-annotations), the slow-query log with a parameter count and never a value — it does for these.
- **Connections and routing.** A repository works on the connection its table declares, or the default one. A table repository's reads route as the connection routes them, sticky read-your-writes included ([Read/write splitting](../read-write-splitting.md)); an aggregate repository's go to the write side, since a root is loaded to be changed; `.read` and `.write` pin either. A commit's writes go to the write side of their tables' connection, and one commit writes through one connection.
- **Transactions.** Inside `db().transaction()` or `this.transactional()`, a repository's reads on the transaction's connection run in it, and a `commit()` writes the work staged for that connection into a read-write transaction, as a savepoint scope of its own: the rows stand only when the transaction commits ([Transactions — one scope at a time](../transactions.md#one-scope-at-a-time)). Inside a read-only one — opened with `readOnly: true`, as one on the read side always is — a commit with writes for its connection is refused before any SQL with [`CommitInReadOnlyTransactionError`](../errors.md#commitinreadonlytransactionerror), while one with nothing to write is not. A commit whose writes are for another connection, with no transaction open on that one, is refused before any SQL with [`CommitSpansConnectionsError`](../errors.md#commitspansconnectionserror). The upserts write at once, joining the transaction open on the table's connection, if any.
- **Table options.** The `timestamps` and `versionColumn` options are honoured by a repository's commits and by builder writes alike ([Writing — timestamps and versions](../query-builder/writing.md#timestamps-and-versions)). The `softDeletes` option's read filter is the builder's own, so repository reads leave retired rows out as builder reads do ([Query builder — soft deletes](../query-builder/soft-deletes.md)); on a table with the option, a repository's `remove()` retires the row rather than deleting it.
- **Errors.** The ORM's own errors are members of the [`DatabaseError` family](../errors.md#unit-of-work-and-repository-errors). Freezing, sealing or making non-extensible an object it hands out, in its own request, throws a `TypeError` instead, the language's own refusal ([Where state lives](./where-state-lives.md)). A statement the server refuses under a commit fails with the same typed errors a builder statement's would, unless a `duplicateOf()` translation turns a unique violation into the application's own exception. At the HTTP boundary, `findOrFail()`'s `EntityNotFoundError` is the default 404 and `StaleEntityError` the default 409 ([Exception handling — Database errors](../../core-concepts/exception-handling.md#database-errors--404-and-409)).

---

## Requirements

- **A table the repository can key.** A repository finds, tracks and writes rows by their primary key, so its table declares one, on a column or through the table's `primaryKey` option; a table without one is refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) before any SQL, at the repository's first use — a read, a staging call (`unstage()` aside), `versionOf()`, `expectVersion()` or an upsert ([Table repositories — declaration checks](./table-repositories.md#declaration-checks)).
- **A request scope to track and stage.** Reads are tracked, and objects staged, only inside one. HTTP requests, console commands and jobs run in one already, unless a command declares `runsInRequestScope = false`; work outside a request, such as a one-off script, opens its own with `container.runInScope()` ([Where state lives](./where-state-lives.md)).
- **The declarations are trusted.** As with the builder, nothing compares a `table()` declaration with the database's catalogue. A repository's own declarations — its relations, parts, `duplicates` and `defaultWith` — are checked against the tables the first time the repository needs them, before any SQL ([Table repositories](./table-repositories.md)).

---

## What it is not

- **Not Active Record.** If you know Active Record: there is no `save()` on a row, and an entity knows nothing about SQL. A row or an entity is written by staging it on its repository and committing, and an entity's columns come from its repository's `toRow()`.
- **No lazy loading.** Reading a property never loads anything. A relation loads only when a read asks for it, with `with()` or `load()`, or when the repository lists it in its `defaultWith`; one that was not loaded is absent from the row and from its type, and reading it sends no SQL.
- **No partial aggregate.** A root is loaded with every part it owns, at every level, because the rules it guards span all of them. A screen that needs a slice of an aggregate reads it through a read model or the builder.
- **Not automatic change tracking.** Only staged objects are written. The unit of work compares a staged object with what was loaded, to write only what changed, but it never walks your objects looking for edits to write; it only reports, when a request completes, an object changed and never staged — outside production, unless a setting asks for it there too.
- **Not a runtime registry.** The ORM keeps no registry of tables or repositories: each repository names its table in its `table` field, and its declarations are checked the first time it needs them, not at boot.
- **Not a second SQL generator.** Every read, write and upsert the ORM sends is a query builder statement, so the builder's checks apply to each of them.
- **Planned, and not in this release:**
  - tenant scoping (*Not yet implemented*);
  - auditing (*Not yet implemented*);
  - `explain()` on a repository query (*Not yet implemented*). A repository query has no inspection methods today; the builder's are on [Inspecting and explaining](../query-builder/debugging.md);
  - a builder join shortcut over a declared relation (*Not yet implemented*);
  - `findBySql()`, a repository read from hand-written SQL (*Not yet implemented*);
  - an ORM-level MERGE (*Not yet implemented*). The builder's `merge()` is on [Upserts and merge](../query-builder/upserts-and-merge.md#merge);
  - upserts on aggregate repositories (*Not yet implemented*);
  - `stream()` on a repository query (*Not yet implemented*). Walk with `chunk()`, or read with the builder's `stream()` ([Working at scale](./working-at-scale.md));
  - an untracked repository read for large read-only lists (*Not yet implemented*);
  - testing helpers for userland (*Not yet implemented*).

---

## Further reading

The example app runs both tiers. Its `Calendar` module (`apps/example-app/modules/Calendar/`) writes through an aggregate repository, `CalendarEventRepository`, reached through its contract, and reads through an in-memory read model; its `DatabaseDemo` module (`apps/example-app/modules/DatabaseDemo/`) has a table repository, `DemoUserRepository`, beside the builder demos.

---

## Documentation

**Start here**

- [Building a module](./building-a-module.md) — a guided walk through the Blog module: the table, the repository, a controller that reads and writes with `this.commit()`, a relation and a resource, then promoting the table to tier 2.

**Tier 1 — table repositories**

- [Table repositories](./table-repositories.md) — declaring a repository over the app's shared base, the finders and the identity map, reads outside a request, keys, not found, repository queries with their filters, finishers, row locks and pagination, read and write pins, `make()` and `persisted()`, the cells a row hands out, the staging verbs, `duplicateOf()` for both tiers, writing your own finders, the declaration checks and mass assignment.
- [Upserts](./upserts.md) — `firstOrCreate()` and `updateOrCreate()`: the match rules, the write that runs at once, retired rows, the retry and `UpsertRaceError`, and the row that comes back tracked.

**Relations**

- [Relations](./relations.md) — declaring the relation kinds over the schema's foreign keys, loading with `with()` and `load()`, named loads, how a load runs and what it costs, narrowing, `defaultWith`, retired related rows, relation filters, connections and transactions, cycles, and integrity.

**Tier 2 — aggregate repositories**

- [Aggregate repositories](./aggregate-repositories.md) — the aggregate root, `toDomain()` and `toRow()`, owned parts and how they load and are written, new roots and their keys, reads, duplicates, the contract, the declaration checks, `create:repository --aggregate`, one aggregate per transaction, keeping aggregates small, and reads through read models.

**The unit of work**

- [The unit of work](./unit-of-work.md) — its lifetime per scope and the identity map, staging, `commit()` with its write order, transaction shapes and the refusals before any SQL, a transaction owning the work staged inside it, after-commit callbacks, `transactional()`, `discard()` and `clear()`, outside and after a scope, lost connections and answers that do not match, an object whose row a commit deleted, the report at a scope's end, and another request's object.

**Table options**

- [Soft deletes](./soft-deletes.md) — `remove()`, `restore()` and `hardDelete()`, the trashed views, a retired object staying tracked, a bin end to end, soft deletes on aggregates and their parts, retired rows in relations, and upserts.
- [Timestamps](./timestamps.md) — what a commit stamps and when, a time the object sets itself, aggregates and their parts, how commits, upserts and builder writes compare, and frozen clocks in tests.
- [Optimistic locking](./optimistic-locking.md) — `versionColumn`, what a commit checks, `StaleEntityError` and its default 409, the `versionOf()` / `expectVersion()` round trip with an edit form, aggregates, versions over HTTP with `ETag` and `If-Match`, a version the application sets, builder writes, `int8` versions, and row locks as the alternative.

**Events**

- [Events](../../events/index.md) — what a commit releases and delivers once its writes stand: domain events, and the events declared on it.

**Working at scale**

- [Working at scale](./working-at-scale.md) — what a request holds, `chunk()` and what a walk releases, loops of your own with `clear()`, the tracking warning, what each read and each commit costs, and screens through read models and the builder.

**State and safety**

- [Where state lives](./where-state-lives.md) — what is process-wide and what is per request, request-owned objects and what they hand out and take in, handing data on with `copyOf()`, singletons and caches, inspecting, logging and freezing an object, out-of-band work through `container.runInScope()`, commands called in-process, memory, and the known limits.
- [Safety](./safety.md) — the ORM's guarantees in one place — bound values, writes that reach the row they were loaded from, prototype-safe keys, errors and logs that name no bound value, no data crossing requests — and what stays the application's, each linking the page that owns it.
