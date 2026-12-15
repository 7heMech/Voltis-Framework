# Building a module

This page builds the Blog module from nothing. It starts with a `posts` table and a repository over it, adds a controller that reads and writes posts with `this.commit()`, then a relation to each post's author and a resource that shapes the response. That is a tier-1 module: the table's rows are what the code works with ([Table repositories](./table-repositories.md)). Then posts gain rules of their own, and the page promotes the table to tier 2: a `Post` aggregate root, a repository that maps it, a contract, handlers for the writes and a read model for the reads ([Aggregate repositories](./aggregate-repositories.md)).

Each step does one thing and links to the page that owns it; this page teaches the path, not every option. It assumes an app with a database connection configured ([Configuration](../configuration.md)) and the Accounts module's `users` table from [Declaring tables](../schema/declaring-tables.md#declaring-a-table), which every post's author refers to. What the ORM is, and how to choose a tier, is on the [ORM](./index.md) overview.

---

## What you will build

The tier-1 module, once every step below is done:

```tree
modules/Blog/
  BlogModule.ts
  Application/
    Exceptions/
      PostSlugTakenException.ts
  Infrastructure/
    Persistence/
      Schema/
        PostsTable.ts
      PostRepository.ts
  Interface/
    Controllers/
      PostController.ts
    Requests/
      StorePostRequest.ts
      UpdatePostRequest.ts
    Resources/
      PostResource.ts
    Routes/
      blog.routes.ts
```

It serves these routes: `GET /posts` lists the newest posts with their authors, `GET /posts/:id` shows one, `POST /posts` writes a new one and `PUT /posts/:id` edits one. The promotion keeps those route paths, though `GET /posts` then answers a list rather than a page, and adds a `Domain/` folder, the module's handlers, contracts and DTOs under `Application/`, a read model and a service provider; the result is laid out under [Tier 2, whole](#tier-2-whole). Where each kind of class lives, and which layer may import which, is on [Module structure](../../architecture/module-structure.md).

---

## The module

The generators write into a module that already exists, so the module comes first: a folder under `modules/` holding one module class, named after the folder. Voltis discovers it at boot ([Modules — Auto-Discovery](../../core-concepts/modules.md#auto-discovery)):

```typescript
// modules/Blog/BlogModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';

export class BlogModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind yet.
    }
}
```

`register()` is abstract on `Module`, so every module declares it. The Blog binds nothing in it, even once tier 1 is finished: its repository is a concrete class, which the container builds without a binding.

---

## The table — `create:table`

```bash
bun voltis create:table posts --module=Blog
```

It writes `modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts`, declaring `posts` over the `'posts'` table with an `idPrimaryKey()` key and the `timestamps()` pair under the table's `timestamps: true` option, and leaves the columns as a TODO ([Schema files — `create:table`](../schema/schema-files.md#createtable)). Fill them in:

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

- **`id`** is a `bigint` identity the database generates, read back as a `number` ([Keys and relations — primary keys](../schema/keys-and-relations.md#primary-keys)).
- **`authorId`** holds the author's key. It references the `users` declaration the Accounts module owns, imported through `@modules/…`, and `foreignId()` gives it that key's type ([Keys and relations — foreign keys](../schema/keys-and-relations.md#foreign-keys)).
- **`slug`** is unique: `unique()` declares a unique constraint, named `posts_slug_key` by convention ([Constraints and indexes](../schema/constraints-and-indexes.md)), which a later step turns into the module's own error.
- **The table options** set here are each honoured by the ORM:

| Option | What it does for posts |
|---|---|
| `timestamps` | A commit stamps `createdAt` and `updatedAt` on an INSERT, and `updatedAt` on an UPDATE ([Timestamps](./timestamps.md)) |
| `softDeletes` | `remove()` retires a post by setting `deletedAt`, and reads leave retired posts out ([Soft deletes](./soft-deletes.md)) |
| `versionColumn` | Every save checks `version` against the one it read and moves it on, so a save made from a stale read fails ([Optimistic locking](./optimistic-locking.md)) |

The declaration describes a table that must already exist. `table()` emits no DDL, and migrations are *Not yet implemented*, so create the `posts` table in the database to match, with the checklist on [Declaring tables — The database must match the declaration](../schema/declaring-tables.md#the-database-must-match-the-declaration). `bun voltis schema:validate` checks the declarations against each other ([Validating schemas](../schema/validating-schemas.md)); nothing compares them with the database.

---

## The repository — `create:repository`

```bash
bun voltis create:repository Post --module=Blog --table=posts
```

It writes `modules/Blog/Infrastructure/Persistence/PostRepository.ts`, importing the `posts` declaration, and its next steps say to inject the repository where posts are read or written and to stage changes for `this.commit()` to write ([Generators](../../console/generators.md#what-each-command-writes)). The class is all a repository needs:

```typescript
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

export class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;
}
```

- **`table` names the table**, and types every finder, query and staging verb by its columns.
- **It extends the app's shared base,** `@shared/Infrastructure/Persistence/TableRepository`, never `voltis/database`'s class directly.
- **It holds no per-request state.** Each request's reads and staged writes live in that request's unit of work, so the repository can be injected anywhere, at any lifetime.

[Table repositories](./table-repositories.md) has the finders, repository queries, keys and staging verbs in full.

---

## Validated input — the requests

The controller writes from validated input. `bun voltis create:request StorePostRequest --module=Blog` scaffolds a form request. The Blog's requests read:

```typescript
// modules/Blog/Interface/Requests/StorePostRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class StorePostRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            authorId: v.number().required().integer().positive(),
            title:    v.string().required().max(200),
            slug:     v.string().required().max(200),
            body:     v.string().required(),
        });
    }
}
```

```typescript
// modules/Blog/Interface/Requests/UpdatePostRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class UpdatePostRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().max(200),
            body:  v.string().required(),
        });
    }
}
```

The author's id comes in the body here, to keep the example to the ORM. In an app that signs people in, the author is the signed-in user: the routes that write sit in the web and auth groups, and the controller takes the id from `context.auth.userOrFail().id`, with no `authorId` in the request ([Protecting routes](../../auth/protecting-routes.md)). Form requests are covered on [Form requests](../../validation/form-requests.md).

---

## The controller — writing with `this.commit()`

`bun voltis create:controller Post --module=Blog` scaffolds a controller over `bindController`. The Blog's first version writes posts: `store` makes a new one, `update` edits a stored one. The controller injects `PostRepository` as a constructor parameter, and the commit is its own protected `this.commit()`:

```typescript
// modules/Blog/Interface/Controllers/PostController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import { StorePostRequest } from '@modules/Blog/Interface/Requests/StorePostRequest';
import { UpdatePostRequest } from '@modules/Blog/Interface/Requests/UpdatePostRequest';

export class PostControllerDefinition extends Controller
{
    public constructor(private readonly posts: PostRepository)
    {
        super();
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
}

export const PostController = bindController(PostControllerDefinition);
```

### `store` — a new row

`make()` returns a new row of the table and sends nothing. `stage()` records it for the next commit, and `this.commit()` writes it: one INSERT, sent alone, since a single statement is atomic ([The unit of work](./unit-of-work.md)). The commit stamps both times, and the row comes back holding every column as the database stored it:

```sql
insert into "posts" ("author_id", "title", "slug", "body", "created_at", "updated_at") values ($1, $2, $3, $4, $5, $6) returning "posts"."id" as "c0", … "posts"."deleted_at" as "c8"
```

The row from `make()` is typed as the values given, so its `id`, which the database fills, is not on its type. `persisted(post)` hands back the same row typed as the full stored row once the commit has inserted it. Called before the commit, it is refused with [`RowNotPersistedError`](../errors.md#rownotpersistederror):

```
persisted() was called on a row of table 'posts' that the unit of work holds no record of, so its stored columns are not known: a row made with make() before the commit that inserts it, or one read with the query builder or outside any request scope. Call commit() first, then persisted(row).
```

### `update` — a stored row

`findOrFail()` hands back the row itself, tracked by the request: change its fields by assigning them, stage it, commit. The UPDATE writes only the columns that changed, beside the update time and the version the table's options manage, and requires the version the row was read with. For an edit that changes both the title and the body:

```sql
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."id" = $1 and "posts"."deleted_at" is null limit $2
update "posts" set "title" = $1, "body" = $2, "updated_at" = $3, "version" = "posts"."version" + $4 where "posts"."id" = $5 and "posts"."version" = $6
```

What the defaults answer, with nothing mapped:

- **A post that does not exist, or is retired, is a 404.** `findOrFail()` throws [`EntityNotFoundError`](../errors.md#entitynotfounderror), which the framework's default exception handler answers with a generic 404 ([Exception handling — Database errors](../../core-concepts/exception-handling.md#database-errors--404-and-409)).
- **A save from a stale read is a 409.** When another request saved the post after this one read it, the UPDATE matches no row, and the commit throws [`StaleEntityError`](../errors.md#staleentityerror), which the default handler answers with a 409 ([Optimistic locking](./optimistic-locking.md)).

**Only staged objects are written.** An edit with no `stage()` after it is lost: the commit writes nothing for the row. When the request completes, the request-end report warns of it on the `Database` log channel — outside production, unless the `database.orm.warnUnstagedChangesInProduction` setting asks for it there too:

```
The unit of work ended with 1 tracked object changed but never staged, so the changes were not written. Stage each object whose changes should be written before committing.
```

---

## Routes

The module registers its routes in its `boot()` hook, which runs once every module has registered ([Modules — The `boot()` Hook](../../core-concepts/modules.md#the-boot-hook)). A route file names each action by its bound reference:

```typescript
// modules/Blog/Interface/Routes/blog.routes.ts
import type { Router } from 'voltis/http';
import { PostController } from '@modules/Blog/Interface/Controllers/PostController';

export function registerBlogRoutes(router: Router): void
{
    router.post('/posts', PostController.store).name('posts.store');
    router.put('/posts/:id', PostController.update).name('posts.update');
}
```

```typescript
// modules/Blog/BlogModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerBlogRoutes } from '@modules/Blog/Interface/Routes/blog.routes';

export class BlogModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controller injects PostRepository, a concrete class.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerBlogRoutes(router);
    }
}
```

The module now writes and edits posts. [Routing](../../core-concepts/routing.md) and [Controllers](../../core-concepts/controllers.md) cover routes and actions in full.

---

## A taken slug — `duplicateOf()`

A second post with a slug another post already has breaks the `posts_slug_key` constraint, and the database refuses the INSERT. Untranslated, that surfaces out of the commit as [`UniqueViolationError`](../errors.md#uniqueviolationerror), which the default exception handler answers with a 500. A repository's `duplicates` field turns it into the module's own error. The error first, an application exception in the module's `Application/Exceptions/`:

```typescript
// modules/Blog/Application/Exceptions/PostSlugTakenException.ts
import { AppException } from 'voltis/exceptions';

// A post whose slug another post already has: what the posts table's
// unique key on slug refuses, as the module's own error.
export class PostSlugTakenException extends AppException
{
    public static override readonly displayName: string = 'PostSlugTakenException';

    public readonly slug: string;

    public constructor(slug: string, options?: { cause?: unknown })
    {
        super(`The slug '${slug}' is already taken by another post.`, options);
        this.name = 'PostSlugTakenException';
        this.slug = slug;
    }
}
```

Then the translation, on the repository:

```typescript
// Illustrative — the duplicates field of PostRepository; duplicateOf and MutableRow are from voltis/database
protected override readonly duplicates = [
    duplicateOf(posts.slug, (post: MutableRow<typeof posts>) => new PostSlugTakenException(post.slug)),
];
```

- **The field takes `override`,** since the base declares `duplicates` with a value, and the template's compiler options turn on `noImplicitOverride`.
- **Annotate the translator's parameter** with the row's type, `MutableRow<typeof posts>`; left unannotated it is typed `object`, and `post.slug` does not compile.
- **It matches the key by its declared name,** `posts_slug_key`. A key the database names otherwise is not translated, and the `UniqueViolationError` passes through.

The commit now throws `PostSlugTakenException`, with the violation as its `cause`. An application exception the app does not map is still answered with a 500: map it to the status the client should see, a 409 or a 422, with an exception handler ([Exception handling — Global exception handlers](../../core-concepts/exception-handling.md#global-exception-handlers)). [Table repositories](./table-repositories.md) covers how a translation is declared, matched and checked.

---

## The author — a relation

A post's author is a row of `users`, reached through `authorId`. Declare the relation once, in the repository's public `relations` field; `belongsTo()` follows the foreign key `posts.authorId` already declares, so there is no key to repeat:

```typescript
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { belongsTo, duplicateOf, relations } from 'voltis/database';
import type { MutableRow } from 'voltis/database';

import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
import { PostSlugTakenException } from '@modules/Blog/Application/Exceptions/PostSlugTakenException';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

export class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });

    protected override readonly duplicates = [
        duplicateOf(posts.slug, (post: MutableRow<typeof posts>) => new PostSlugTakenException(post.slug)),
    ];
}
```

`this.posts.relations.author` is a handle. Nothing loads a relation unless a read asks for it: `with()` gives a view of the repository that loads the relations named, and the rows it hands back are typed with them. A `show` action reads a post with its author:

```typescript
// Illustrative — a first show action in PostController, before the resource below replaces its response
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response.json({
        data: { id: post.id, title: post.title, body: post.body, author: post.author.name },
    });
}
```

The load is one query for the posts the read found and one for their authors, by key, never a query per post:

```sql
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."id" = $1 and "posts"."deleted_at" is null limit $2
select … from "users" where "users"."id" = any($1)
```

Without `with()`, `post.author` is a compile error: a relation that was not loaded is absent from the row and from its type, and reading a property never loads anything. [Relations](./relations.md) covers the other kinds — `hasOne()`, `hasMany()` and `belongsToMany()`, with which the Blog's comments and tags are declared there — and narrowing, `defaultWith` and the relation filters.

---

## The response — a resource

A row handed straight to `response.json()` sends every column it holds: the version and the soft-delete column, and, through a loaded author, every column of the user, their email included. A resource is the whitelist between the two. `bun voltis create:resource Post --module=Blog --table=posts` scaffolds one whose input is the table's row; type it instead to the post with its author loaded, so the load becomes part of its contract. It builds on the `PostRepository` with relations from [The author — a relation](#the-author--a-relation), naming the load through that repository's `author` relation:

```typescript
// modules/Blog/Interface/Resources/PostResource.ts
import { Resource } from 'voltis/http';
import type { HandleLoads, MutableRow, WithRelations } from 'voltis/database';

import type { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import type { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

/** A post with its author loaded: what a read through `with(relations.author)` hands back. */
export type PostWithAuthor = WithRelations<MutableRow<typeof posts>, HandleLoads<[PostRepository['relations']['author']]>>;

export class PostResource extends Resource<PostWithAuthor>
{
    public toJson(post: PostWithAuthor)
    {
        return {
            id: post.id,
            title: post.title,
            slug: post.slug,
            body: post.body,
            author: {
                id: post.author.id,
                name: post.author.name,
            },
            createdAt: post.createdAt,
        };
    }
}
```

The listing reads through a method on the repository named for its use, so what the screen loads changes in one place. Add it to `PostRepository`:

```typescript
// Illustrative — a method of PostRepository, beside its relations and duplicates
/** The newest posts first, each with its author: the listing's named load. */
public latestWithAuthors()
{
    return this.with(this.relations.author).query().latest();
}
```

Then `show` returns its post through `PostResource.make()`, and a new `index` action pages the listing and maps the page through `PostResource.page()`:

```typescript
// Illustrative — PostController's index and show actions, beside store and update, with PostResource imported from '@modules/Blog/Interface/Resources/PostResource'
public async index(context: Context): Promise<HttpResponse>
{
    const page = await this.posts.latestWithAuthors().paginate(context.request);

    return context.response.json(PostResource.page(page));
}

public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response.json({ data: PostResource.make(post) });
}
```

- **A forgotten load does not compile.** A `show` that reads with `findOrFail(id)` alone hands `PostResource.make()` a row without `author`, which `PostWithAuthor` requires.
- **`latest()` orders by the table's `createdAt`,** newest first.
- **`paginate(context.request)` pages by keyset,** reading `?size=` and `?after=` / `?before=` from the request, and the page `PostResource.page()` returns keeps its meta and links ([Paginating requests](../../pagination/paginating-requests.md)).

Register the reads beside the writes, in `blog.routes.ts`:

```typescript
// Illustrative — the GET routes, added to registerBlogRoutes()
router.get('/posts', PostController.index).name('posts.index');
router.get('/posts/:id', PostController.show).name('posts.show');
```

[Resources](../../core-concepts/http/resources.md) covers `make()`, `collection()` and `page()`, nesting, and typing a resource to a load.

---

## Tier 1, whole

The module is now the tree under [What you will build](#what-you-will-build). Each file is as its last section shows it, with the additions the resource section makes: `latestWithAuthors()` on `PostRepository`, and the GET routes in `registerBlogRoutes()`. The finished controller holds `index` and `show` beside `store` and `update`, and imports `PostResource`:

```typescript
// modules/Blog/Interface/Controllers/PostController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import { StorePostRequest } from '@modules/Blog/Interface/Requests/StorePostRequest';
import { UpdatePostRequest } from '@modules/Blog/Interface/Requests/UpdatePostRequest';
import { PostResource } from '@modules/Blog/Interface/Resources/PostResource';

export class PostControllerDefinition extends Controller
{
    public constructor(private readonly posts: PostRepository)
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const page = await this.posts.latestWithAuthors().paginate(context.request);

        return context.response.json(PostResource.page(page));
    }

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
}

export const PostController = bindController(PostControllerDefinition);
```

It needed:

- one table declaration and one repository naming it;
- no contract, no service provider and no binding: `BlogModule.register()` binds nothing;
- no mapping code: the repository hands out the rows themselves, and a controller changes them by assignment.

That is enough for most create, read, update and delete work. The example app's `DatabaseDemo` module (`apps/example-app/modules/DatabaseDemo/`) is a working table repository of the same shape, with a relation, a named load and a resource.

---

## Promoting posts to tier 2

Promote a table when its data gains rules worth guarding wherever it changes. Say posts gain rules: a title is never blank, and a slug, once set, never changes. On tier 1 every place that writes a post — this controller, a console command, an import — would have to repeat them. On tier 2 they live on a `Post` entity, through which the module makes every change to a post, so they hold wherever a post changes.

What the promotion changes:

- **The domain class is added:** `Post`, an aggregate root in `Domain/Entities/`, made through `create()` and rebuilt through `reconstitute()`.
- **The repository changes base,** to the shared `AggregateRepository`, and gains `toDomain()` and `toRow()`.
- **A contract is added and bound,** so the Application layer depends on it rather than on the repository class.
- **The writes move into handlers.** The controller's `make()`, edits, `stage()` and `this.commit()` become an action and a handler for each write.
- **The reads move to a read model.** An aggregate repository has no relations, no `with()`, no `make()` and no `persisted()`, so the relation, the named load and the resource typed to it give way to a read model behind its own contract, reached through query handlers.

What stays: the table and its declaration, the route paths, the requests, `PostSlugTakenException`, and how the unit of work writes — still staged objects, written by a commit.

### The aggregate root

`Post` holds a post's data and guards its rules. Its fields are private, so code outside it changes a post through `edit()`, which checks the title, and nothing can set the slug:

```typescript
// modules/Blog/Domain/Entities/Post.ts
import { Identity } from 'voltis/domain';

import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import { BlankPostTitleException } from '@modules/Blog/Domain/Exceptions/BlankPostTitleException';

// A post. Its title is never blank, and its slug, once set, never changes.
export class Post extends AggregateRoot<number>
{
    private constructor(
        identity: Identity<number>,
        private readonly authorId: number,
        private title: string,
        private readonly slug: string,
        private body: string,
    )
    {
        super(identity);
    }

    // A new post: the database gives it its id when the commit inserts it.
    public static create(authorId: number, title: string, slug: string, body: string): Post
    {
        Post.requireTitle(title);

        return new Post(Identity.pending(), authorId, title, slug, body);
    }

    // A stored post, rebuilt from its row: no rule is checked again.
    public static reconstitute(id: number, authorId: number, title: string, slug: string, body: string): Post
    {
        return new Post(Identity.of(id), authorId, title, slug, body);
    }

    public edit(title: string, body: string): void
    {
        Post.requireTitle(title);

        this.title = title;
        this.body = body;
    }

    public getAuthorId(): number
    {
        return this.authorId;
    }

    public getTitle(): string
    {
        return this.title;
    }

    public getSlug(): string
    {
        return this.slug;
    }

    public getBody(): string
    {
        return this.body;
    }

    private static requireTitle(title: string): void
    {
        if (title.trim().length === 0)
        {
            throw new BlankPostTitleException();
        }
    }
}
```

```typescript
// modules/Blog/Domain/Exceptions/BlankPostTitleException.ts
import { DomainException } from 'voltis/exceptions';

// A post created or edited with a title that is empty or only whitespace.
export class BlankPostTitleException extends DomainException
{
    public static override readonly displayName: string = 'BlankPostTitleException';

    public constructor()
    {
        super('A post needs a title.');
        this.name = 'BlankPostTitleException';
    }
}
```

- **It extends the shared `AggregateRoot`,** `@shared/Domain/AggregateRoot`, with the id type of its table's key: `number`, for `idPrimaryKey()`.
- **`create()` gives a new post `Identity.pending()`.** `posts.id` is an identity the database generates, so a new post has no id until the commit that inserts it; the post then takes the key the database gave its row.
- **`reconstitute()` rebuilds a stored post** with `Identity.of(id)`, checking no rule: the row was accepted when it was stored.
- **Keep the fields TypeScript-private** (`private`), not `#private`: the framework checks an entity's methods and accessors against the request that owns it, but a function held in a field still reads a `#private` field unchecked ([Where state lives](./where-state-lives.md)).
- **The domain layer imports no `voltis/database` and no `voltis/http`.** `BlankPostTitleException` extends `DomainException`, and carries no status code.

[The domain model](../../core-concepts/domain-model.md) covers `Identity`, entities, value objects and domain events.

### The repository — from rows to the root

Change `PostRepository`'s base to the shared `AggregateRepository`, name the root in its generics, and add the two mappings. Rewrite the file by hand, or regenerate it with `bun voltis create:repository Post --module=Blog --table=posts --aggregate --force`, which overwrites it with a stub mapping `posts` rows to `Post`, whose `toDomain()` and `toRow()` throw until you fill them in:

```typescript
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { duplicateOf } from 'voltis/database';
import type { InferInsert, InferRow } from 'voltis/database';

import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import type { PostRepositoryInterface } from '@modules/Blog/Application/Contracts/PostRepositoryInterface';
import { PostSlugTakenException } from '@modules/Blog/Application/Exceptions/PostSlugTakenException';
import { Post } from '@modules/Blog/Domain/Entities/Post';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

export class PostRepository
    extends AggregateRepository<typeof posts, Post>
    implements PostRepositoryInterface
{
    protected readonly table = posts;

    protected override readonly duplicates = [
        duplicateOf(posts.slug, (post: Post) => new PostSlugTakenException(post.getSlug())),
    ];

    protected toDomain(row: InferRow<typeof posts>): Post
    {
        return Post.reconstitute(row.id, row.authorId, row.title, row.slug, row.body);
    }

    protected toRow(post: Post): InferInsert<typeof posts>
    {
        return {
            authorId: post.getAuthorId(),
            title: post.getTitle(),
            slug: post.getSlug(),
            body: post.getBody(),
        };
    }
}
```

- **`AggregateRepository<typeof posts, Post>`** takes the table and the root. A root that owns parts — as an `Order` owns its lines — adds a third generic and a `parts` field; a post owns none.
- **`toDomain(row)`** builds the root from the stored row, through `reconstitute()`.
- **`toRow(post)`** returns the columns the root writes, and the commit writes those that changed. It leaves out every column the framework or the database manages: `id`, which the database generates, so it is not in `InferInsert` and returning it does not compile; `version`, which commits move themselves, and which a new post's mapping may not return ([Optimistic locking](./optimistic-locking.md)); the two times, which a commit stamps; and `deletedAt`, since a retirement is recorded by the unit of work, not on the entity.
- **The translation now receives the root,** so annotate its parameter `(post: Post)`.
- **`relations` and `latestWithAuthors()` are gone.** An aggregate loads whole, with the parts it owns, and has no relations to load.
- **Reads go to the write side** of the table's connection, unless a read is pinned with `.read`: an aggregate is loaded to be changed.

Once the base has changed, the compiler points at what has to move. In the tier-1 controller and resource, `make()`, `persisted()`, `with()`, `relations` and `latestWithAuthors()` no longer exist on `PostRepository`, `post.title = …` is refused because the field is private, and `Post` has no `id` property. The steps below replace each of them. [Aggregate repositories](./aggregate-repositories.md) covers `toDomain()`, `toRow()`, owned parts and the declaration checks.

### The contract

Handlers depend on a contract in the module's `Application/Contracts/`, not on the repository class. It extends `AggregateRepositoryContract` from `voltis/application`, which declares the finders and staging verbs a handler needs — `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()` — so the module adds only its own finders, and posts need none yet. A verb a table option adds, such as `versionOf()` or `restore()`, is declared in the contract when a handler needs it ([Aggregate repositories — The contract](./aggregate-repositories.md#the-contract)):

```typescript
// modules/Blog/Application/Contracts/PostRepositoryInterface.ts
import type { AggregateRepositoryContract } from 'voltis/application';
import type { Post } from '@modules/Blog/Domain/Entities/Post';

// The posts the Application layer changes. AggregateRepositoryContract
// declares find(), findOrFail(), findMany(), stage(), remove() and unstage();
// the module's own finders would go here.
export interface PostRepositoryInterface extends AggregateRepositoryContract<Post>
{
}
```

Every `AggregateRepository` implements `AggregateRepositoryContract`, keyed by its table's primary key, so `PostRepository` satisfies the contract with nothing restated; its `implements PostRepositoryInterface` has the compiler check it. The key type defaults to the root's id type, `number` here. Why contracts belong to the Application layer is on [Module structure](../../architecture/module-structure.md).

### The writes — actions and handlers

Each write becomes an action, the intent, and its handler, which carries it out: it builds or loads the root, asks it to change, stages it and commits. A handler extends the shared `Handler`, which carries the same commit methods as a controller, and hands back at most an id, never the root:

```typescript
// modules/Blog/Application/Actions/CreatePost/CreatePostAction.ts
/** Create a new post. */
export class CreatePostAction
{
    public constructor(
        public readonly authorId: number,
        public readonly title: string,
        public readonly slug: string,
        public readonly body: string,
    ) {}
}
```

```typescript
// modules/Blog/Application/Actions/CreatePost/CreatePostHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { Post } from '@modules/Blog/Domain/Entities/Post';
import type { PostRepositoryInterface } from '@modules/Blog/Application/Contracts/PostRepositoryInterface';
import type { CreatePostAction } from './CreatePostAction';

/** Creates a new post and hands back its id. */
export class CreatePostHandler extends Handler
{
    public constructor(private readonly posts: PostRepositoryInterface)
    {
        super();
    }

    public async handle(action: CreatePostAction): Promise<number>
    {
        const post = Post.create(action.authorId, action.title, action.slug, action.body);

        this.posts.stage(post);   // no SQL yet
        await this.commit();      // one INSERT; the post takes the id the database gave it

        return post.getId();
    }
}
```

```typescript
// modules/Blog/Application/Actions/EditPost/EditPostAction.ts
/** Change a post's title and body. */
export class EditPostAction
{
    public constructor(
        public readonly postId: number,
        public readonly title: string,
        public readonly body: string,
    ) {}
}
```

```typescript
// modules/Blog/Application/Actions/EditPost/EditPostHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { PostRepositoryInterface } from '@modules/Blog/Application/Contracts/PostRepositoryInterface';
import type { EditPostAction } from './EditPostAction';

/** Changes a post through its own edit(), so its rules hold. */
export class EditPostHandler extends Handler
{
    public constructor(private readonly posts: PostRepositoryInterface)
    {
        super();
    }

    public async handle(action: EditPostAction): Promise<void>
    {
        const post = await this.posts.findOrFail(action.postId);

        post.edit(action.title, action.body);

        this.posts.stage(post);
        await this.commit();
    }
}
```

The SQL does not change: `CreatePostHandler`'s commit sends the same INSERT the tier-1 `store` sent, and `EditPostHandler` the same SELECT and versioned UPDATE as `update`. So do the defaults: a missing post is still the 404 of `EntityNotFoundError`, and a stale save the 409 of `StaleEntityError`. A blank title is now refused by `Post` before anything is staged, with `BlankPostTitleException`, which, like `PostSlugTakenException`, answers a 500 until the app maps it.

The new post's id is pending until the commit that inserts it. Read before the commit, `getId()` throws [`EntityIdentityNotAssignedError`](../../core-concepts/domain-model.md#entityidentitynotassignederror) rather than hand back a placeholder:

```
Post's id is not assigned yet: it was created with Identity.pending(), so the database assigns the id when the entity is first committed. Commit before reading the id, inside transactional() if it is needed mid-operation.
```

Handlers, the commit methods, and testing a handler over an in-memory contract are on [The application layer](../../core-concepts/application-layer.md).

### The reads — a read model

A screen does not need a post as an entity to change: it needs its fields and its author's name. It reads through a read model, a contract the Application layer declares and Infrastructure implements, which returns DTOs. The DTO and the contract:

```typescript
// modules/Blog/Application/DTOs/PostDTO.ts
export interface PostDTO
{
    readonly id: number;
    readonly title: string;
    readonly slug: string;
    readonly body: string;
    readonly authorId: number;
    readonly authorName: string | null;
    readonly createdAt: string;
}
```

```typescript
// modules/Blog/Application/Contracts/PostReadModelInterface.ts
import type { PostDTO } from '@modules/Blog/Application/DTOs/PostDTO';

// The posts the screens show, already in the shape a response carries.
export interface PostReadModelInterface
{
    latest(limit: number): Promise<readonly PostDTO[]>;

    findOrFail(postId: number): Promise<PostDTO>;
}
```

The implementation joins each post to its author with the query builder. A builder read loads nothing whole and tracks nothing, and it applies the `softDeletes` option's read filter as a repository read does:

```typescript
// modules/Blog/Infrastructure/Persistence/PostReadModel.ts
import { db } from 'voltis/database';
import type { InferRow } from 'voltis/database';

import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
import type { PostDTO } from '@modules/Blog/Application/DTOs/PostDTO';
import type { PostReadModelInterface } from '@modules/Blog/Application/Contracts/PostReadModelInterface';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

/** A post's columns as the read model selects them, with its author's name. */
type PostWithAuthorRow = Pick<InferRow<typeof posts>, 'id' | 'title' | 'slug' | 'body' | 'authorId' | 'createdAt'> & {
    readonly authorName: string | null;
};

// Builder queries joining each post to its author: nothing is loaded
// whole, and nothing is tracked.
export class PostReadModel implements PostReadModelInterface
{
    public async latest(limit: number): Promise<readonly PostDTO[]>
    {
        const rows = await this.postsWithAuthors()
            .orderBy(posts.createdAt.desc())
            .limit(limit)
            .get();

        return rows.map((row) => this.toDto(row));
    }

    public async findOrFail(postId: number): Promise<PostDTO>
    {
        const row = await this.postsWithAuthors()
            .where(posts.id.eq(postId))
            .firstOrFail();

        return this.toDto(row);
    }

    private postsWithAuthors()
    {
        return db().from(posts)
            .innerJoin(users, users.id.eq(posts.authorId))
            .select(posts.id, posts.title, posts.slug, posts.body, posts.authorId, posts.createdAt, users.name.as('authorName'));
    }

    private toDto(row: PostWithAuthorRow): PostDTO
    {
        return {
            id: row.id,
            title: row.title,
            slug: row.slug,
            body: row.body,
            authorId: row.authorId,
            authorName: row.authorName,
            createdAt: row.createdAt.toIso(),
        };
    }
}
```

Each read is one statement, the author joined in:

```sql
select "posts"."id" as "c0", "posts"."title" as "c1", "posts"."slug" as "c2", "posts"."body" as "c3", "posts"."author_id" as "c4", "posts"."created_at" as "c5", "users"."name" as "c6" from "posts" inner join "users" on "users"."id" = "posts"."author_id" where "posts"."deleted_at" is null order by "posts"."created_at" desc limit $1
select "posts"."id" as "c0", "posts"."title" as "c1", "posts"."slug" as "c2", "posts"."body" as "c3", "posts"."author_id" as "c4", "posts"."created_at" as "c5", "users"."name" as "c6" from "posts" inner join "users" on "users"."id" = "posts"."author_id" where "posts"."id" = $1 and "posts"."deleted_at" is null limit $2
```

`findOrFail()` reads through the builder's `firstOrFail()`, which throws [`RecordNotFoundError`](../errors.md#recordnotfounderror) when no post matches; the default exception handler answers it with the same 404 as `EntityNotFoundError`. `latest()` returns the newest posts as one list, where the tier-1 `index` paged by keyset: this page's read model takes a count and does not page, so `GET /posts` now answers a list of the newest posts, with no page meta or links.

Each read is a query, answered by its own handler:

```typescript
// modules/Blog/Application/Queries/GetPost/GetPostQuery.ts
/** One post, with its author's name. */
export class GetPostQuery
{
    public constructor(public readonly postId: number) {}
}
```

```typescript
// modules/Blog/Application/Queries/GetPost/GetPostHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { PostDTO } from '@modules/Blog/Application/DTOs/PostDTO';
import type { PostReadModelInterface } from '@modules/Blog/Application/Contracts/PostReadModelInterface';
import type { GetPostQuery } from './GetPostQuery';

/** Answers a GetPostQuery from the posts read model. */
export class GetPostHandler extends Handler
{
    public constructor(private readonly postReads: PostReadModelInterface)
    {
        super();
    }

    public async handle(query: GetPostQuery): Promise<PostDTO>
    {
        return await this.postReads.findOrFail(query.postId);
    }
}
```

`GetLatestPostsQuery` carries the count, and `GetLatestPostsHandler` hands it to `latest()`, in the same shape:

```typescript
// modules/Blog/Application/Queries/GetLatestPosts/GetLatestPostsQuery.ts
/** The newest posts, each with its author's name. */
export class GetLatestPostsQuery
{
    public constructor(public readonly limit: number) {}
}
```

```typescript
// modules/Blog/Application/Queries/GetLatestPosts/GetLatestPostsHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { PostDTO } from '@modules/Blog/Application/DTOs/PostDTO';
import type { PostReadModelInterface } from '@modules/Blog/Application/Contracts/PostReadModelInterface';
import type { GetLatestPostsQuery } from './GetLatestPostsQuery';

/** Answers a GetLatestPostsQuery from the posts read model. */
export class GetLatestPostsHandler extends Handler
{
    public constructor(private readonly postReads: PostReadModelInterface)
    {
        super();
    }

    public async handle(query: GetLatestPostsQuery): Promise<readonly PostDTO[]>
    {
        return await this.postReads.latest(query.limit);
    }
}
```

The read model is also where a post's times come from: after its commit, an entity takes none of the values the commit wrote itself — the stamped times, the moved version, the soft-delete column — so this page keeps `createdAt` off `Post` and reads it through the read model. [Working at scale](./working-at-scale.md) covers what each kind of read costs.

### The resource, over the DTO

The resource stays, retyped to the DTO. `PostWithAuthor` and the named load it named are gone; the response keeps its fields, the author nested as before:

```typescript
// modules/Blog/Interface/Resources/PostResource.ts
import { Resource } from 'voltis/http';

import type { PostDTO } from '@modules/Blog/Application/DTOs/PostDTO';

export class PostResource extends Resource<PostDTO>
{
    public toJson(post: PostDTO)
    {
        return {
            id: post.id,
            title: post.title,
            slug: post.slug,
            body: post.body,
            author: {
                id: post.authorId,
                name: post.authorName,
            },
            createdAt: post.createdAt,
        };
    }
}
```

### The binding

The handlers ask for the contracts, so the module binds each to the class that implements it. Contracts are bound by name, in the module's service provider, `Infrastructure/Providers/`:

```typescript
// modules/Blog/Infrastructure/Providers/BlogServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { PostReadModel } from '@modules/Blog/Infrastructure/Persistence/PostReadModel';
import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';

// One binding per contract the Application layer depends on.
export class BlogServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('PostRepositoryInterface', PostRepository);
        container.bind('PostReadModelInterface', PostReadModel);
    }
}
```

The module registers the provider in `register()` and boots it in `boot()`, before its routes:

```typescript
// modules/Blog/BlogModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { BlogServiceProvider } from '@modules/Blog/Infrastructure/Providers/BlogServiceProvider';
import { registerBlogRoutes } from '@modules/Blog/Interface/Routes/blog.routes';

export class BlogModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [BlogServiceProvider]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        const router = await container.resolve(Router);
        registerBlogRoutes(router);
    }
}
```

The token is the interface's own name, the name the handlers' constructor parameters are typed with, so a renamed interface needs its binding renamed with it. [Service providers](../../core-concepts/service-providers.md) covers providers and their hooks.

### The controller

The controller now calls handlers, and holds no repository:

```typescript
// modules/Blog/Interface/Controllers/PostController.ts
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { CreatePostAction } from '@modules/Blog/Application/Actions/CreatePost/CreatePostAction';
import { CreatePostHandler } from '@modules/Blog/Application/Actions/CreatePost/CreatePostHandler';
import { EditPostAction } from '@modules/Blog/Application/Actions/EditPost/EditPostAction';
import { EditPostHandler } from '@modules/Blog/Application/Actions/EditPost/EditPostHandler';
import { GetLatestPostsHandler } from '@modules/Blog/Application/Queries/GetLatestPosts/GetLatestPostsHandler';
import { GetLatestPostsQuery } from '@modules/Blog/Application/Queries/GetLatestPosts/GetLatestPostsQuery';
import { GetPostHandler } from '@modules/Blog/Application/Queries/GetPost/GetPostHandler';
import { GetPostQuery } from '@modules/Blog/Application/Queries/GetPost/GetPostQuery';
import { StorePostRequest } from '@modules/Blog/Interface/Requests/StorePostRequest';
import { UpdatePostRequest } from '@modules/Blog/Interface/Requests/UpdatePostRequest';
import { PostResource } from '@modules/Blog/Interface/Resources/PostResource';

export class PostControllerDefinition extends Controller
{
    public constructor(
        private readonly createPost: CreatePostHandler,
        private readonly editPost: EditPostHandler,
        private readonly getLatestPosts: GetLatestPostsHandler,
        private readonly getPost: GetPostHandler,
    )
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const latest = await this.getLatestPosts.handle(new GetLatestPostsQuery(20));

        return context.response.json({ data: PostResource.collection(latest) });
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const post = await this.getPost.handle(new GetPostQuery(id));

        return context.response.json({ data: PostResource.make(post) });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(StorePostRequest);
        const id = await this.createPost.handle(new CreatePostAction(input.authorId, input.title, input.slug, input.body));

        return context.response.json({ data: { id } }, HttpStatus.CREATED);
    }

    public async update(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.number().integer().positive());
        const input = await context.request.validate(UpdatePostRequest);

        await this.editPost.handle(new EditPostAction(id, input.title, input.body));

        return context.response.json({ data: { id } });
    }
}

export const PostController = bindController(PostControllerDefinition);
```

There is no bus: the controller injects each handler and calls its `handle()`, an ordinary method call the compiler checks. The route file is unchanged.

### Telling other modules — events

A root can record what happened, and the commit that writes it announces that once its writes stand, with no line in the handler. This step is optional, and the tree below leaves it out.

The fact goes beside the root, and `Post.create()` records it:

```typescript
// modules/Blog/Domain/Events/PostCreated.ts
import { DomainEvent } from '@shared/Domain/DomainEvent';

export class PostCreated extends DomainEvent
{
    public static override readonly displayName: string = 'PostCreated';

    public constructor(public readonly authorId: number)
    {
        super();
    }
}
```

```typescript
// Illustrative — Post.create(), recording the event
const post = new Post(Identity.pending(), authorId, title, slug, body);

post.addDomainEvent(new PostCreated(authorId));

return post;
```

A domain event stays inside its module. What other modules may hear is an application event, which builds itself from the domain event. A new post has no id when it records the event, and `getAggregateId()` reads the one the database gave it, since the commit has stamped it by the time `from()` runs:

```typescript
// modules/Blog/Application/Events/PostCreatedEvent.ts
import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';
import type { PostCreated } from '@modules/Blog/Domain/Events/PostCreated';

export class PostCreatedEvent extends ApplicationEvent
{
    public constructor(
        public readonly postId: number,
        public readonly authorId: number,
    )
    {
        super();
    }

    public static from(event: PostCreated): PostCreatedEvent
    {
        return new PostCreatedEvent(event.getAggregateId() as number, event.authorId);
    }
}
```

The Blog module publishes one as the other in its `events()` hook, and any module that cares listens to `PostCreatedEvent` in its own:

```typescript
// Illustrative — in BlogModule
public override events(events: EventRegistrar): void
{
    events.publish(PostCreated, PostCreatedEvent);
}
```

[Events](../../events/index.md) teaches the rest: listeners, what a rollback does, and events a handler declares on its commit.

---

## Tier 2, whole

```tree
modules/Blog/
  BlogModule.ts
  Domain/
    Entities/
      Post.ts
    Exceptions/
      BlankPostTitleException.ts
  Application/
    Actions/
      CreatePost/
        CreatePostAction.ts
        CreatePostHandler.ts
      EditPost/
        EditPostAction.ts
        EditPostHandler.ts
    Contracts/
      PostReadModelInterface.ts
      PostRepositoryInterface.ts
    DTOs/
      PostDTO.ts
    Exceptions/
      PostSlugTakenException.ts
    Queries/
      GetLatestPosts/
        GetLatestPostsHandler.ts
        GetLatestPostsQuery.ts
      GetPost/
        GetPostHandler.ts
        GetPostQuery.ts
  Infrastructure/
    Persistence/
      Schema/
        PostsTable.ts
      PostReadModel.ts
      PostRepository.ts
    Providers/
      BlogServiceProvider.ts
  Interface/
    Controllers/
      PostController.ts
    Requests/
      StorePostRequest.ts
      UpdatePostRequest.ts
    Resources/
      PostResource.ts
    Routes/
      blog.routes.ts
```

What replaced what:

| Tier 1 | Tier 2 |
|---|---|
| `store`'s `make()`, `stage()`, `this.commit()` and `persisted()` | `CreatePostAction` and `CreatePostHandler`, over `Post.create()` |
| `update`'s `findOrFail()`, assignments, `stage()` and `this.commit()` | `EditPostAction` and `EditPostHandler`, over `post.edit()` |
| the `author` relation, `with()` and `latestWithAuthors()` | `PostReadModel` behind `PostReadModelInterface`, through `GetPostHandler` and `GetLatestPostsHandler` |
| `PostResource` typed to `PostWithAuthor`, the named load | `PostResource` typed to `PostDTO` |
| `index`'s keyset page, through `paginate()` and `PostResource.page()` | a list of the newest 20, through `PostResource.collection()`, with no paging |
| `PostRepository extends TableRepository<typeof posts>` | `PostRepository extends AggregateRepository<typeof posts, Post>`, with `toDomain()` and `toRow()`, behind `PostRepositoryInterface` |
| the slug translator over the row | the slug translator over the root |
| nothing bound | `BlogServiceProvider` binding each contract |

The table, its declaration and its options, the route paths and the requests did not change, and neither did the SQL each write sends. The example app's `Calendar` module (`apps/example-app/modules/Calendar/`) is a working tier-2 module of this shape, with an in-memory read model in place of a builder one, and the [ORM](./index.md) overview's Orders module is one whose root owns parts.

---

## What to watch

- **A contract bound nowhere fails at the first request, not at boot.** The boot-time check of the dependency graph starts from the container's bindings, and a controller wired through `bindController` is not one. So a missing `container.bind('PostRepositoryInterface', …)` surfaces when `PostController` is first resolved, at the first request to one of its routes, failing that request. Bind every contract a handler names in the same change that adds it ([Service container — Boot-time dependency graph validation](../../core-concepts/service-container.md#boot-time-dependency-graph-validation)).
- **Write a promoted table through its aggregate repository only.** The same row read through a table repository and through an aggregate repository is two objects in one request. Staging the root through another repository of its table is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`tracked-elsewhere`), and through a repository of another table with `other-table`; a commit that would write the one row through both objects is refused before any SQL, with `UntrackedRowError` (`row-written-twice`). Reads that need relations go to the read model or the builder, never to a table repository left beside the aggregate one for writes.
- **An entity holds none of the values a commit writes itself.** After its commit, a `Post` has its id and nothing else new: no stamped times, no moved version. Read the times through the read model, and a version through the repository's `versionOf()` ([Optimistic locking](./optimistic-locking.md)).
- **A pending id is unreadable until its commit.** `post.getId()` before `await this.commit()` throws `EntityIdentityNotAssignedError`. A post that needs its id before the commit — to put it in an event, say — would be given its id when it is created, with `Identity.uuid()` (a UUIDv7) over a uuid key, as the Orders module's `Order.place()` does ([The domain model — Pending ids](../../core-concepts/domain-model.md#pending-ids)).
- **An application or domain exception is a 500 until it is mapped.** `PostSlugTakenException` and `BlankPostTitleException` each need a mapping to the status a client should see ([Exception handling](../../core-concepts/exception-handling.md#global-exception-handlers)).
- **Every object the ORM hands out belongs to its request.** A row or a `Post` kept in a singleton or a cache is refused in the next request with [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror). Cache a copy instead: `copyOf(row)` for a row, the DTO for a post ([Where state lives](./where-state-lives.md)).
- **Promotion costs files.** Every write above gained an action and a handler, every read a query and a handler, and the module gained a root, a contract for its repository and one for its read model, a DTO, a read model and a provider. Promote a table when its rules are worth guarding wherever it changes, not by default.

---

## Related

- [ORM](./index.md) — the two tiers side by side, and how to choose between them.
- [Table repositories](./table-repositories.md) — tier 1 in full: finders, repository queries, `make()`, `persisted()`, the staging verbs and `duplicateOf()`.
- [Relations](./relations.md) — the relation kinds, `with()` and `load()`, named loads and `defaultWith`.
- [Aggregate repositories](./aggregate-repositories.md) — tier 2 in full: `toDomain()`, `toRow()`, owned parts, the contract and read models.
- [The unit of work](./unit-of-work.md) — what a commit writes, in which transaction shape, and the request-end report.
- [The domain model](../../core-concepts/domain-model.md) — `AggregateRoot`, `Identity` and the entity factories `Post` follows.
- [The application layer](../../core-concepts/application-layer.md) — handlers, the commit methods, and testing a handler without a database.
- [Events — Publishing](../../events/publishing.md) — how a module tells others about what its domain records.
- [Resources](../../core-concepts/http/resources.md) — shaping a row, a load or a DTO into a response.
- [Module structure](../../architecture/module-structure.md) — where each file of both tiers lives, and the rules between the layers.
- [Domain-driven design and MVC](../../architecture/ddd-and-mvc.md) — the ideas the two tiers come from, and how to tell which a table needs.
