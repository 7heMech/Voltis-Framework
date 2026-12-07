# Resources

A resource is a class that decides exactly what one value looks like in a response. It extends `Resource` from `voltis/http` and implements one method, `toJson()`, which builds a fresh plain object holding only the fields it names. `PostResource.make(post)` shapes one post, `PostResource.collection(posts)` a list, and `PostResource.page(page)` a page, with the page's meta and links kept. Resources live in a module's `Interface/Resources/` folder, beside the controllers that return them.

They exist because the objects an application holds are not the objects its API should send. A row a repository hands out carries every column, and an entity carries its private state. A resource stands between them and the client as a whitelist, and when it is typed to the relations it reads, a forgotten load fails to compile where the response is built.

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

A controller reads the post with its author and returns it through the resource:

```typescript
// Illustrative — PostController's show action, with PostRepository injected as posts
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response.json({ data: PostResource.make(post) });
}
```

The `posts` table, `PostRepository` and its relations are the Blog module's, from [Table repositories](../../database/orm/table-repositories.md) and [Relations](../../database/orm/relations.md).

---

## Why API output goes through a resource

A row or an entity handed straight to `response.json()` sends whatever it holds. A post read through `PostRepository` goes out with every column, its version and its soft-delete column included:

```
{"id":1,"authorId":7,"title":"Hello","slug":"hello","body":"First","version":1,"createdAt":"…","updatedAt":"…","deletedAt":null}
```

An entity goes out with its private fields: `JSON.stringify` reads every own enumerable property, and TypeScript's `private` does not hide a field at run time. An `Order` sends its identity and its recorded domain events beside its data:

```
{"identity":{"assignment":{"state":"assigned","id":"0192f0a0-…"}},"domainEvents":[],"customerId":7,"status":"placed","lines":[…]}
```

A resource answers each of these:

- **It is a whitelist.** `toJson()` returns a fresh object naming its fields, so a column the table gains, such as a password hash or a decrypted column, reaches no client until a resource names it. `PostResource` sends the author's `id` and `name`, and never their email.
- **It catches a forgotten load, when it is typed to the named load.** A row read without `with(...)` has no relation property at all, so `json()` would send the post without its author and say nothing. `PostResource` is typed to a post with its author loaded, so shaping a post read without that load fails to compile. See [Typing a resource to a load](#typing-a-resource-to-a-load).
- **It keeps cycles out.** Inside a request one row is one object, so related rows loaded both ways refer to each other, and `json()` refuses a value that refers back to itself with `ResponseCycleError` ([Response — what `json()` refuses](./response.md#what-json-refuses)). `toJson()` builds new objects, and a resource nested inside it builds its own, so as long as it names its fields and nests a resource for each related row, the output holds no cycle.

The input need not be a row. A resource shapes whatever its type argument names: a row, a row with relations loaded, or a DTO from the application layer. The example app's `CalendarEventResource` shapes a `CalendarEventDTO`.

### Choosing a resource's input

Pick the input by where the controller got its data:

- **A table's row, on the tier-1 path,** where a controller works on a table repository and hands the rows it reads straight to the resource.
- **A DTO a query handler answers, on the tier-2 path,** where a controller asks a handler and the handler answers from a read model. The resource shapes the DTO, and never reaches into the domain behind it.
- **`AuthUser`, for a user auth hands out,** such as `context.user`. It is already a read-only copy of the user's row without the password hash, so a DTO of it would copy the same fields again. The starter kit's `UserResource` takes one ([Authentication](../../auth/the-users-table.md#the-user-auth-hands-out)).

A domain object, such as an aggregate a handler loaded, is shaped by a DTO first, never sent through a resource as it is: the DTO is what the application layer promises its callers, and the domain stays free to change behind it ([Module structure](../../architecture/module-structure.md)). [Data and forms](../../frontend/data-and-forms.md#one-endpoint-file-by-file) shows one endpoint's files together, with the plain JSON type a resource returns.

---

## Writing a resource

A resource extends `Resource<InputType>` and implements `public toJson(input: InputType)`, returning the JSON-ready shape of one input. Nothing else is declared. The output type is inferred from what `toJson()` returns, so `make()`, `collection()` and `page()` are typed to it, and so is a resource nested inside another.

`create:resource` writes one into a module:

```bash
bun voltis create:resource Post -m Blog --table=posts
```

With `--table`, the input is the table's row, `InferRow<typeof posts>`, typed from the table's declaration. Without it, the input is a placeholder alias over `object` named after the resource, under a TODO to replace it with the type the resource shapes. Either way the fields of `toJson()` are left as a TODO. There is no `--shared`: a resource belongs to a module, as a controller does. The command's options, refusals and next steps are on [Generators](../../console/generators.md).

### No constructor dependencies

`make()`, `collection()` and `page()` build the resource with a bare `new` and no arguments on every call. A resource is never resolved from the container. One whose constructor requires a parameter fails to compile at those calls; an optional or defaulted parameter compiles, but is never given a value, since the resource is built with no arguments.

Anything the output needs beyond the input, such as a URL or a value looked up elsewhere, is resolved first, where the response is built, and passed in with the input:

```typescript
// modules/Blog/Interface/Resources/PostLinkResource.ts
import { Resource } from 'voltis/http';

import type { PostWithAuthor } from './PostResource';

/** A post and the URL of its page, resolved before the resource runs. */
export type LinkedPost = {
    readonly post: PostWithAuthor;
    readonly url: string;
};

export class PostLinkResource extends Resource<LinkedPost>
{
    public toJson(input: LinkedPost)
    {
        return {
            id: input.post.id,
            title: input.post.title,
            url: input.url,
        };
    }
}
```

```typescript
// Illustrative — a PostController action, with PostRepository injected as posts and UrlGenerator as urls
const post = await this.posts.with(this.posts.relations.author).findOrFail(id);
const url = this.urls.route('posts.show', { id: post.id });

return context.response.json({ data: PostLinkResource.make({ post, url }) });
```

A resource sees only its input. There is no viewer or request context handed to it (*Not yet implemented*), so what depends on who is asking is decided before the call and passed in the same way.

---

## `make()`, `collection()` and `page()`

The static methods are called on the resource class. Each builds one instance of the resource for the call, and shapes values through its `toJson()`.

### `make(input)` — one value

`make()` shapes one value, and passes `null` through without calling `toJson()`, so a nullable relation needs no branch. Type the resource to the non-null value, as every resource here is, and leave `null` to `make()`: its result is then typed as the output, or as the output or `null` when the value passed may be `null`:

```typescript
// Illustrative — a user's team, loaded through a belongsTo() over the nullable teamId
team: TeamResource.make(user.team),   // → { id, name }, or null for a user without a team
```

Only `null` passes through. `undefined` is handed to `toJson()` like any other value.

### `collection(inputs)` — a list

`collection()` shapes every value of an array through one instance and returns the array of outputs. There is no separate collection class:

```typescript
// Illustrative — a PostController action, with PostRepository injected as posts
const latest = await this.posts.latestWithAuthors().limit(10).get();

return context.response.json({ data: PostResource.collection(latest) });
```

### `page(page)` — a page

`page()` maps every row of a page through the page's own `through()`, so the result is the same kind of page — a `Page`, an `OffsetPage`, a `LinkedPage` or a `LinkedOffsetPage` — with its meta and links exactly as the paginator built them, and its JSON envelope unchanged:

```typescript
// Illustrative — PostController's index action, with PostRepository injected as posts
public async index(context: Context): Promise<HttpResponse>
{
    const page = await this.posts.latestWithAuthors().paginate(context.request);

    return context.response.json(PostResource.page(page));
}
```

The page's rows are checked against the resource's input: a page of bare post rows through `PostResource`, which wants the author loaded, fails to compile. The result is typed loosely, as the same page class over `unknown` rows; typing it to the resource's output is planned (*Not yet implemented*). It serialises the same either way. The example app's `DemoUserResource` (`apps/example-app/modules/DatabaseDemo/Interface/Resources/`), over a table's row, is returned this way by `GET /database/query-builder/offset-page`. The page kinds and their envelopes are on [Page objects](../../pagination/page-objects.md) and [The JSON envelope](../../pagination/json-envelope.md).

### Calling `toJson()` directly

`toJson()` is public, because the static methods read its return type to type their output. Calling it directly shapes one input without what `make()` adds around it: it does not pass `null` through, and it does not refuse a promise it returns. Call `make()`.

---

## Nesting resources

A resource called inside another's `toJson()` shapes that part of the output, and stays fully typed. An `AuthorResource` shapes a user:

```typescript
// modules/Blog/Interface/Resources/AuthorResource.ts
import { Resource } from 'voltis/http';
import type { InferRow } from 'voltis/database';

import type { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

type UserRow = InferRow<typeof users>;

export class AuthorResource extends Resource<UserRow>
{
    public toJson(user: UserRow)
    {
        return {
            id: user.id,
            name: user.name,
        };
    }
}
```

`PostResource` above writes its author's fields inline. It could nest `AuthorResource` for them instead:

```typescript
// Illustrative — a variant of PostResource's toJson(), nesting AuthorResource for the author
public toJson(post: PostWithAuthor)
{
    return {
        id: post.id,
        title: post.title,
        author: AuthorResource.make(post.author),
    };
}
```

`collection()` nests a list the same way, and `make()`'s `null` pass-through covers a nullable relation with no related row, such as a `belongsTo()` over a nullable key. The example app's `DemoMemberResource` (`apps/example-app/modules/DatabaseDemo/Interface/Resources/`) nests `DemoTeamResource.make(member.team)`, which is `null` for a user without a team.

The framework exports no name for a resource's output type (*Not yet implemented*). `ReturnType<PostResource['toJson']>` names it where another type needs it.

---

## Typing a resource to a load

A resource typed to a row with its relations loaded makes the load part of the contract. `PostWithAuthor` is a post with its author, spelt with `WithRelations` and `HandleLoads` from `voltis/database` over the repository's own handle, so it follows the relation as declared. A finder that returns the load names the same shape by its return type, as the example app's `DemoMemberResource` does with `Awaited<ReturnType<DemoUserRepository['findMembers']>>[number]`. [Relations](../../database/orm/relations.md) covers these spellings under its named loads.

The mistake it catches is a read without the load:

```typescript
// Illustrative — the author is not loaded, so the post has no author property
const post = await this.posts.findOrFail(id);

return context.response.json({ data: PostResource.make(post) });
// → does not compile: the row is missing `author`, which PostWithAuthor requires
```

The check holds only for a resource typed to the load. One typed to the bare row, `MutableRow<typeof posts>` or `InferRow<typeof posts>`, accepts any post, and a relation it reads is then a type error inside `toJson()` instead.

---

## `toJson()` is synchronous

A resource shapes values it already holds, and `make()`, `collection()` and `page()` hand back what `toJson()` returned, as it is. A promise in a response body serialises as `{}`, dropping every field, so a promise `toJson()` returns is refused:

- **At compile time,** wherever `toJson()`'s return type shows a promise. An `async toJson()` makes every `make()`, `collection()` and `page()` call on that resource a compile error, whose diagnostic names the missing property `"toJson() must return the JSON-ready value itself, not a promise"`.
- **At run time,** for any output that is a thenable — an object or function with a callable `then` — with [`AsyncResourceOutputError`](#asyncresourceoutputerror). This catches what the type does not show: a `toJson()` typed `any` or `unknown`, or one returning an object whose `then` method is not promise-shaped. In `collection()` and `page()` it fires at the first item whose output is a thenable.

Only the value `toJson()` returns is checked: a promise held in one of its fields is not refused, and is sent as `{}`. Fields that load asynchronously are planned (*Not yet implemented*). Resolve anything asynchronous before the call and pass it in with the input, as [No constructor dependencies](#no-constructor-dependencies) shows.

---

## Passing `make` as a callback

`make` is a static method that reads its class from the call. Passed as a callback, it loses it:

```typescript
// Illustrative — PostController actions; each line compiles
return context.response.json({ data: latest.map(PostResource.make) });   // throws at the first post
return context.response.json(page.through(PostResource.make));           // throws at the first row
```

Each compiles, and each throws [`ResourceInvocationError`](#resourceinvocationerror) at the first value `make` is handed:

```
A resource's make(), collection() or page() ran without its class: call it on the class, as UserResource.make(user). Passing make as a callback, as in items.map(UserResource.make), detaches it from its class; use UserResource.collection(items) for a list, or UserResource.page(page) for a page.
```

An empty list or page never calls `make`, so it passes, and the mistake shows only once there are rows. Use `PostResource.collection(latest)` for a list and `PostResource.page(page)` for a page. Calling `make()`, `collection()` or `page()` on the abstract `Resource` itself, which has no `toJson()`, fails to compile, and at run time throws the same error at the call, empty input included.

---

## Resources and the request

A resource reads its input when it runs, so it belongs in the request that loaded the rows: every object the ORM hands out inside a request, an entity constructed there included, belongs to that request, and a read of its fields from another request, from code no request runs, or after its request has ended is refused at the property with [`RequestOwnedObjectError`](../../database/errors.md#requestownedobjecterror). Shaping inside the controller action that read the rows, as every example here does, keeps to that.

The output of `toJson()` is a new object, but a value it passes through as it is stays its request's own: a jsonb document, an array cell, or a loaded relation's rows returned whole. `json()` serialises it in the same request, so a response is unaffected. To keep an output beyond the request, in a cache for example, copy it with `copyOf()` from `voltis/database`, inside the request: it copies plain objects, arrays, a `Map`'s values, dates and bytes at any depth, and copies a row it meets as a plain object. Any other class instance, such as a temporal value, is kept as it is, not looked into, so a row or an entity inside one stays its request's own. A `Map`'s keys and a `Set`'s members are kept as they are too, so a row or an entity held there stays its request's own: keep them to primitives and immutable values. An entity the ORM hands out, met as a value `copyOf()` copies — on its own, or in a plain object, an array or a `Map`'s values — is refused with [`UncopyableEntityError`](../../database/errors.md#uncopyableentityerror), so name an entity's fields, or nest a resource for it. [Where state lives](../../database/orm/where-state-lives.md) covers what belongs to a request, and why.

---

## Errors

The resource errors extend `ResourceError`, which extends `Error` directly rather than `HttpException`. They are programmer errors, not responses with a status: unless a userland handler maps them, the default exception handler logs them in full on the `HTTP` channel and answers with the generic 500, so their message never reaches a client. One mapping, `{ exceptions: [ResourceError], handler: … }`, catches every one of them ([Exception handling](../exception-handling.md)).

### `ResourceError`

| | |
|---|---|
| Kind | abstract base, exported from `voltis/http` |
| Fields | `code: string`, set by each subclass; `cause`, when one was given |

### `ResourceInvocationError`

| | |
|---|---|
| `code` | `"http-resource-invocation"` |
| Fields | none beyond `message` and `cause` |
| Fires when | `make()`, `collection()` or `page()` runs without a resource class as its `this`: `make` passed as a callback, at the first value it is handed, or a call on the abstract `Resource`, at the call |

```
A resource's make(), collection() or page() ran without its class: call it on
the class, as UserResource.make(user). Passing make as a callback, as in
items.map(UserResource.make), detaches it from its class; use
UserResource.collection(items) for a list, or UserResource.page(page) for a
page.
```

**Resolution:** call the method on the class: `PostResource.collection(posts)` for a list, `PostResource.page(page)` for a page.

### `AsyncResourceOutputError`

| | |
|---|---|
| `code` | `"http-resource-async-output"` |
| Fields | `resourceName: string` — the resource, as its class is named |
| Fires when | `toJson()` returns a promise or another thenable, in `make()`, `collection()` or `page()` |

```
<resourceName>.toJson() returned a promise, which a response would send as {}.
A resource shapes values it already holds: resolve anything asynchronous, such
as a signed URL or a lookup, before calling make(), collection() or page(), and
pass it in with the input.
```

The message says "a promise" for any thenable it refuses. `resourceName` names the class, never a value; in a minified build it can be the class's mangled name.

**Resolution:** make `toJson()` synchronous, and resolve what it awaited before the call.

---

## What to watch

- **An empty list hides a detached `make`.** `latest.map(PostResource.make)` and `page.through(PostResource.make)` compile and pass on an empty result, and throw once there is a row. Call `collection()` and `page()` on the class.
- **Only `null` passes through `make()`.** A value that is `undefined`, such as a relation that was never loaded on an untyped input, reaches `toJson()`, which then reads properties of `undefined`.
- **The whitelist holds only while `toJson()` names its fields.** A `toJson()` that returns its input, or a nested document as it is, sends everything in it. Name each field, and nest a resource for each related row.
- **A promise in a field is sent as `{}`.** Only the value `toJson()` returns is refused when it is a promise; `{ url: signer.sign(post) }`, with `sign()` asynchronous, sends `url` as `{}` and says nothing. Resolve the value first and pass it in with the input.
- **A loosely typed `toJson()` skips the compile check.** One typed `any` or `unknown` is refused for a promise only when it runs. Let the return type be inferred.
- **`page()`'s result is typed loosely.** Its rows are `unknown` to the compiler, so code that reads the shaped rows back names their type itself, with `ReturnType<PostResource['toJson']>`.

---

## Related

- [Response](./response.md) — `response.json()`, and what it refuses: a value with a cycle (`ResponseCycleError`) and a value written as nothing.
- [Relations](../../database/orm/relations.md) — named loads, the `WithRelations` and `HandleLoads` types, and why loaded rows form cycles.
- [Table repositories](../../database/orm/table-repositories.md) — the rows a resource most often shapes, read and written through a repository.
- [Page objects](../../pagination/page-objects.md) — the page kinds `page()` keeps, and `through()`, which it maps with.
- [Generators](../../console/generators.md) — `create:resource`, its `--table` option and its refusals.
- [Exception handling](../exception-handling.md) — mapping `ResourceError` to a handler of your own.
- [Data and forms](../../frontend/data-and-forms.md#one-endpoint-file-by-file) — a resource, its JSON type, and the request beside it, for a Vue page.
