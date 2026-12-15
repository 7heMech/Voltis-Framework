# Voltis database

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before declaring a table, writing a repository, a read model or a migration, or reading or writing the database in any other way.

## What it is

`voltis/database` runs on PostgreSQL 18 or later. Each table is declared once with `table()`. A **repository** hands out its rows (tier 1) or aggregate roots (tier 2), `stage()` records a change, and `this.commit()` writes everything the request staged. A **read model** answers a screen with the query builder. Every value reaches the server as a bound parameter. The two tiers are described in `voltis-app-structure.md`.

| File | Where it goes |
| --- | --- |
| A table declaration | `modules/<Name>/Infrastructure/Persistence/Schema/<Name>Table.ts`, or `shared/Infrastructure/Persistence/Schema/` for a table no module owns. Repositories and read models sit beside `Schema/` |
| The connections | `config/database.ts`: the `default` connection (`null` for no database), and each entry's `url` or `host`, `port`, `database`, `username` and `password`, read with `env()` from the `DB_*` variables. In production, `bootCheck: 'require'` makes the app refuse to start without its database. `db('analytics')` reaches another connection, and a table's `connection` option puts its repository on one |

## Tables

```ts
// modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts
import { foreignId, idPrimaryKey, table, text, timestamps } from 'voltis/database';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export const posts = table('posts', {
    id: idPrimaryKey(),
    authorId: foreignId(() => users.id),
    title: text(),
    slug: text().unique(),
    body: text(),
    ...timestamps(),
}, { timestamps: true });
```

- **One `table()` per table, in its own file,** exporting a camelCase name over the snake_case table. `bun voltis create:table posts -m Blog` writes it (`--uuid` for a uuid key, `--shared` for `shared/`).
- **A table has one owner.** Another module imports the owner's declaration, and `schema:validate` reports a second `table()` for the same table.
- **Keys are 64-bit.** `idPrimaryKey()` is the default key, read as a `number`, and a column that references it is `foreignId(() => users.id)`. A `uuidPrimaryKey()` is referenced by `uuid().references(() => tenants.id)`. A foreign-key column has exactly its key's type: nothing checks it, and an `integer()` beside an `idPrimaryKey()` fails once ids pass 2,147,483,647.
- **Rows use property names** (`authorId`), and the SQL name (`author_id`) is derived. The table options `timestamps`, `softDeletes` and `versionColumn` go in the third argument.
- **A declaration creates nothing:** the table must already exist as declared (see *Migrations*). Run `bun voltis schema:validate` after changing one; it checks declarations against each other, never against the database, and imports each file with nothing booted, so a schema file makes no `config()`, `env()`, `db()` or facade call at module scope.

## Two kinds of repository

| | Tier 1: `TableRepository` | Tier 2: `AggregateRepository` |
| --- | --- | --- |
| Hands out | the table's rows, changed by assignment | aggregate roots, changed through their methods |
| New objects | `make(values)`, and `persisted(row)` after the commit | the entity's own factory, with `Identity.uuid()`, or `Identity.pending()` for a key the database fills |
| Related data | relations, loaded with `with()` | parts, loaded and written with the root |
| Injected into | a controller or service, as the class | a handler, through its contract |

Both extend the app's shared base in `@shared/Infrastructure/Persistence/`, never a `voltis/database` class. `bun voltis create:repository Post -m Blog --table=posts` writes tier 1, with `--aggregate` for tier 2. A repository holds no per-request state. A table repository needs no binding; an aggregate repository is bound to its contract in the module's service provider.

```ts
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { belongsTo, relations } from 'voltis/database';
import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });
}
```

```ts
// modules/Blog/Interface/Controllers/PostController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';
import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import { StorePostRequest } from '@modules/Blog/Interface/Requests/StorePostRequest';

export class PostControllerDefinition extends Controller
{
    public constructor(private readonly posts: PostRepository)
    {
        super();
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(StorePostRequest);
        const post = this.posts.make({ authorId: context.auth.userOrFail().id, title: input.title, slug: input.slug, body: input.body });

        this.posts.stage(post);   // no SQL yet
        await this.commit();      // one INSERT

        return context.response.json({ data: { id: this.posts.persisted(post).id } }, HttpStatus.CREATED);
    }

    public async update(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const input = await context.request.validate(StorePostRequest);
        const post = await this.posts.findOrFail(id);   // the row itself; a missing post is a 404

        post.title = input.title;
        this.posts.stage(post);
        await this.commit();                            // an UPDATE of the changed columns

        return context.response.json({ data: { id: post.id } });
    }
}

export const PostController = bindController(PostControllerDefinition);
```

```ts
// modules/Orders/Infrastructure/Persistence/OrderRepository.ts
import { ownsMany, parts } from 'voltis/database';
import type { InferInsert, InferRow } from 'voltis/database';
import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { orderLines } from '@modules/Orders/Infrastructure/Persistence/Schema/OrderLinesTable';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';

type OrderParts = { readonly lines: OrderLine[] };

export class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts> implements OrderRepositoryInterface
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, row.quantity),
            toRow: (line) => ({ id: line.getId(), sku: line.getSku(), quantity: line.getQuantity() }),
        }),
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.customerId, row.status, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { id: order.getId(), customerId: order.getCustomerId(), status: order.getStatus() };
    }
}
```

- **`toDomain()` calls the entity's `reconstitute()`,** never `create()` or a domain verb, so no rule is checked again and no event is recorded. **`toRow()`** returns declared columns only, never the version column, and stays pure.
- **The contract** in `Application/Contracts/` extends `AggregateRepositoryContract<Order>` from `voltis/application` and declares only the module's own finders, never a row type or a query builder.
- **A part's `via` column** is a NOT NULL foreign key to its owner's key, and `children`'s parameter needs its type. A root loads whole, from the write side, and has no `with()`, `make()` or `persisted()`.

## Finding rows

- **`find(key)` returns the object or `null`**, for lookups where absence is normal. **`findOrFail(key)`** throws `EntityNotFoundError`, which the default handler answers with a 404; `findOrFail(id, { notFound: () => new PostNotFoundException(id) })` throws your own instead, which you map to a status. Read a route parameter to the key's type first, with `paramAs()` as above.
- **`findMany(keys)`, `all()` and `query()`** cover the rest. A query takes `where()`, `orderBy()`, `latest()`, `limit()` and `when()`, and ends in `get()`, `first()`, `firstOrFail()`, `count()`, `exists()`, `paginate()` or `chunk()`. `with()` comes first: `this.posts.with(this.posts.relations.author).query().latest()`. A module's own finders go on the repository, over `this.query()`.
- **One object per row in a request.** A second read of a row hands back the object already held, with your edits: no read refreshes it.

## Staging and committing

- **Nothing is written until `this.commit()`.** `stage()`, `remove()`, `hardDelete()`, `restore()` and `unstage()` send nothing. There is no `save()`: an object changed and never staged is never written.
- **`this.commit()` writes everything the request staged,** whoever staged it, in one transaction when it sends several statements, through one connection. It is protected on `Controller`, `Middleware`, `Command`, `Service`, `Handler`, `Listener`, `Subscriber` and `Job`.
- **`this.transactional(async () => { … })`** is for several commits that stand or fall together, a row lock (`lockForUpdate()`), or options such as `isolation`. It writes nothing itself: a `commit()` inside it does, and what is staged there and never committed is dropped with a warning. `this.afterCommit(callback)` runs work once the writes stand, `this.discard()` drops what is staged, and `this.clear()` lets go of the objects held, in a long loop.
- **A unique violation becomes your own exception** through `duplicateOf(posts.slug, (post: MutableRow<typeof posts>) => new PostSlugTakenException(post.slug))` in the repository's `protected override readonly duplicates`, over columns a unique key covers exactly.
- **Outside a request** (a module's `boot()`, a command with `runsInRequestScope = false`), staging is refused and `commit()` writes nothing. A script runs its work in `container.runInScope()`.
- **Every row and entity belongs to its request.** Read in another request, a timer, or a later request through a cache, it throws `RequestOwnedObjectError`. Cache `copyOf(row)` from `voltis/database`, made while the request runs, or plain values. `copyOf()` refuses an entity: hand its data on as a DTO.

## Read models and the query builder

- **A screen reads through a read model:** a contract in `Application/Contracts/` (`OrderSummaryReadModelInterface`) returning DTOs, implemented in `Infrastructure/Persistence/` and bound in the service provider. It tracks nothing: `const rows = await db().from(orders).where(orders.customerId.eq(customerId)).orderBy(orders.createdAt.desc()).get();`, then map each row to a DTO.
- **The query builder belongs in Infrastructure,** and on the tier-1 path in a route, controller or command, never in `Application/` or `Domain/`. A builder write runs at once, is never staged, and leaves an object the request holds with its old values.
- **Never build SQL from strings.** Use the builder, and for hand-written SQL bind values with `:name` (`DB.select('select * from posts where id = :id', { id })`) or the `sql` tag (`` db().sql`select * from posts where id = ${id}` ``), and pass a dynamic column name through `identifier()`.
- **`paginate(context.request)`** pages a builder or repository query, reading `?size=`, `?after=` and `?before=`: a bad size is a 422, an edited cursor a 400. `paginateByOffset(context.request, { withTotal: true })` gives numbered pages, and `paginate({ size: 20 })` serves code with no request. The query's ordering is the keyset, with the primary key added as the tie-breaker. Shape the rows with `PostResource.page(page)`, never `page.through(PostResource.make)`.

## Migrations

Full migrations are not built yet, and will replace what follows. Today each change to the app's own tables is a plain PostgreSQL file, and `bun voltis db:migrate` runs each one not yet run, in a transaction of its own, recorded in `app_migrations_scripts`.

- **One change per file,** named `<number>_<description>.sql`, run in number order. `db:migrate --dry-run` lists what would run.
- **Never edit a migration that has run anywhere,** and write no `BEGIN`, `COMMIT` or `ROLLBACK`. There is no rollback: a new migration reverses a change. Change the `table()` declaration in the same commit as its migration.
- **Times are `timestamptz(3)`, and a foreign-key column has its key's type:** `bigint` for `idPrimaryKey()` (`id bigint generated always as identity primary key`), `uuid` for `uuidPrimaryKey()`.
- **The framework's tables come from install commands,** run before your migrations: `users:install` (users and auth's tables), `session:install-table`, `queue:install-tables` and `mail:install-table`. A column added to `users` later is a migration.

## Mistakes to avoid

- A `table()` inside a repository or a service, or a second declaration of another module's table.
- Changing an object and expecting it written without `stage()` and `this.commit()`, or a raw route parameter handed to `findOrFail()`.
- A row or an entity kept in a singleton or a cache, or handed to `context.response.json()` instead of a resource.
- `db()` or SQL in a handler, an application service, a listener, a job or a domain class.
- SQL joined together from strings and values, or `unsafeRaw()` for anything but an SQL script you were given.
- Editing a migration that has run, or a migration that creates a framework table.

## Read next

- `../../docs/database/schema/index.md`: declarations, column types, keys and `schema:validate`.
- `../../docs/database/orm/index.md`: the two tiers and the unit of work.
- `../../docs/database/orm/building-a-module.md`: a module from its table to tier 2, step by step.
- `../../docs/database/orm/where-state-lives.md`: objects that belong to their request, and `copyOf()`.
- `../../docs/database/query-builder/index.md`: reading, writing and paginating with the builder.
- `../../docs/database/migrations.md`: `db:migrate`, and deploying with migrations.
