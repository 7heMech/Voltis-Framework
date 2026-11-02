# Relations

A relation tells a [table repository](./table-repositories.md) how its rows connect to rows of another table: a post's author, its comments, its tags. You declare them once, in the repository's `relations` field, and each becomes a typed **handle** — `this.posts.relations.author` — that you pass to `with()` or `load()` to load the related rows, or to `whereHas()` and `whereDoesntHave()` to filter by them; its `exists()` and `count()` turn it into a condition, and `count()` into an ordering too. A relation follows the foreign keys your [table declarations](../schema/keys-and-relations.md#foreign-keys) already carry, so there is no key to repeat and no join to write.

Loading is always explicit. Nothing loads because a property was read: a relation loads when a read asks for it, in batched queries for every row the read found, and the row's type shows the relations the read asked for:

```typescript
// Illustrative — inside PostController, which injects PostRepository
const relations = this.posts.relations;
const post = await this.posts.with(relations.author, relations.comments.author, relations.tags).findOrFail(id);

post.author.name;               // the post's author
post.comments[0]?.author.email; // each comment's author, loaded through comments
post.tags.map((tag) => tag.name);
```

Relations belong to tier 1. An [aggregate repository](./aggregate-repositories.md) has no `with()`: its root loads whole with the parts it owns, and another aggregate is reached by id through its own repository.

---

## Declaring relations

A table repository declares its relations in a `public readonly relations` field, made with `relations()` over the repository's own table. Each entry names a relation and says which kind it is:

```typescript
// modules/Blog/Infrastructure/Persistence/PostRepository.ts
import { belongsTo, belongsToMany, hasMany, relations } from 'voltis/database';

import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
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

    // … its duplicates and finders, as on Table repositories
}
```

The `posts`, `comments`, `tags` and `post_tags` tables are the Blog module's, one schema file each; `users` is the table from [Declaring tables](../schema/declaring-tables.md#declaring-a-table).

| Kind | What it holds | How it finds its rows |
|---|---|---|
| `belongsTo(target, via, nested?)` | one related row | `via` is a column of the table the relation hangs from, with a foreign key to `target`: the related row is the one whose referenced column — its primary key, or the `unique()` column the foreign key references — holds `via`'s value |
| `hasOne(target, via?, nested?)` | one related row, or `null` | the related table's foreign key to the owner, found from the schema |
| `hasMany(target, via?, nested?)` | a readonly list, ordered by the related table's primary key | the same as `hasOne()` |
| `belongsToMany(target, pivot, nested?)` | a readonly list, each related row once however many pivot rows link it, ordered by the related table's primary key | the pivot's foreign keys, found from the schema: exactly one to the owner and one to the related table |

What a `belongsTo()` is typed as depends on its column and on the related table: `| null` when `via` is nullable, and `| null` too when the related table may retire rows ([Retired related rows](#retired-related-rows)). The `users` table declares no `softDeletes` option and `posts.authorId` is NOT NULL, so `post.author` above is typed as a row, never `null`.

### Foreign keys, found from the schema

A relation works out which columns it matches rows by from the foreign keys the tables declare with `references(() => …)` or `foreignId(…)`. The Blog's `comments` table has one foreign key to `posts` and one to `users`, and its `post_tags` pivot one to each side:

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/CommentsTable.ts
import { foreignId, idPrimaryKey, now, table, text, timestamptz } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
import { posts } from './PostsTable';

export const comments = table('comments', {
    id: idPrimaryKey(),
    postId: foreignId(() => posts.id),
    authorId: foreignId(() => users.id),
    body: text(),
    createdAt: timestamptz(3).default(now()),
});
```

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/PostTagsTable.ts
import { foreignId, table } from 'voltis/database';
import { posts } from './PostsTable';
import { tags } from './TagsTable';

export const postTags = table('post_tags', {
    postId: foreignId(() => posts.id),
    tagId: foreignId(() => tags.id),
}, { primaryKey: ['postId', 'tagId'] });
```

So `hasMany(comments)` from `posts` needs no column: `comments.postId` is the only foreign key to `posts`. `belongsTo(users, comments.authorId)` names its column, a column of `comments` itself. And `belongsToMany(tags, postTags)` finds `postId` and `tagId` from the pivot. When a related table has several foreign keys to the owner, a `hasOne()` or `hasMany()` names the one it follows with `via`, a column of the related table:

```typescript
// Illustrative — assumes posts also carried an editorId column referencing users.id, and a repository over users
public readonly relations = relations(users, {
    authoredPosts: hasMany(posts, posts.authorId),
    editedPosts: hasMany(posts, posts.editorId),
});
```

Relations follow one-column foreign keys only, over columns of a type the ORM keys rows by — on both tables and the pivot — as a primary key must be ([Table repositories — How keys are matched](./table-repositories.md#how-keys-are-matched)); a relation over any other type is refused when it is first loaded or filtered on, before any SQL. A relation from a table to itself through a pivot is *Not yet implemented*: `belongsToMany()` refuses a pivot joining a table to itself.

### Nested relations

A relation's last argument declares the related table's own relations, loaded through it: `comments: hasMany(comments, { author: belongsTo(users, comments.authorId) })` gives the handle `relations.comments.author`. Nested relations are checked against their own table, by the types and at run time, at every level.

### Reading the handles

Every relation becomes a handle, a property of `this.relations` under its name, and each nested relation a property of its parent's handle. Read them through the field, or a local named `relations`:

```typescript
// Illustrative — inside a PostRepository method
const relations = this.relations;

return await this.with(relations.author, relations.comments.author).findOrFail(id);
```

Destructuring the handles (`const { comments } = this.relations`) works, but a handle's name is often the name of the table it reaches, and the destructured `comments` hides the imported `comments` table in the same scope — the one a narrowing's condition needs.

### Names a relation may not take

A relation's name becomes a property of its handle and of every row it loads onto, so some names are taken:

- **A handle's own names**: `where`, `withTrashed`, `exists` and `count`, and `onlyTrashed`, which is kept for one.
- **Any name starting with `$`**, which handles keep for their own fields, and `__proto__`.
- **The name of a column of the table the relation hangs from**, whose value the loaded relation would replace on each row.

The types refuse each of these in the declaration, `__proto__` aside. At run time the repository refuses them — and an entry not made by a relation helper — with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) at its first read, `with()` or `load()`:

```
The repository 'PostRepository' cannot work as declared: the relation 'title' takes the name of a column of 'posts', whose value the loaded relation would replace on each row. Name it differently.
```

### When the declarations are checked

- **The `relations` and `defaultWith` fields are checked at every read, `with()` and `load()`,** so the first of them refuses a field that cannot stand: a `relations` field not made with `relations()`, or made over another table than the repository's own. Staging and the upserts never read them.
- **A column on the wrong table is a compile error.** The types refuse a `belongsTo()` column that is not a column of the table the relation hangs from, and a `hasOne()` or `hasMany()` column that is not the related table's; the run-time refusals below catch what a cast lets through.
- **A relation's foreign keys are worked out the first time a read or a filter asks for that relation,** once every schema file has loaded, and kept. A relation that cannot stand is refused each time it is asked for, before any SQL, with `RepositoryDefinitionError` naming its path and the fix:
  - a `belongsTo()` column that is not a column of the table the relation hangs from, or that has no foreign key, or several, to the related table;
  - a `hasOne()` or `hasMany()` whose related table has no foreign key to the owner, or several with none named, or whose named column is not the related table's or has no foreign key to the owner;
  - a `belongsToMany()` pivot without exactly one foreign key to each side;
  - a foreign key over several columns;
  - a related table with no primary key, since the rows a relation loads are tracked by their key.

A `tags: belongsToMany(tags, comments)` declaration in `PostRepository`, naming as its pivot a table with no foreign key to `tags`, is refused with:

```
The repository 'PostRepository' cannot work as declared: the relation 'tags' — its pivot 'comments' has 1 foreign key to 'posts' and 0 foreign keys to 'tags', and a pivot needs exactly one foreign key to each side.
```

---

## Loading with `with()`

`with(...handles)` gives a view of the repository that loads the named relations on every read: the finders, `all()`, `query()`, and a row answered from the request's identity map. The rows it hands back are typed with exactly the relations named:

```typescript
// Illustrative — inside PostController, which injects PostRepository
const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

post.author.name;  // typed: the author is loaded
post.comments;     // a compile error: comments were not asked for
```

Naming a nested handle loads the relations on the way to it: `with(relations.comments.author)` loads each post's comments, then each comment's author. A relation named more than once in one load, directly or on the way to one nested under it, loads once with everything named under it, so long as every mention is the same relation, whichever repository declared the handle. A different relation under the same name on the same table's rows is refused ([One set of rows per relation per load](#one-set-of-rows-per-relation-per-load)).

`with()` checks its handles, merges them with the repository's `defaultWith` and works out their foreign keys at the call, so a load that cannot run is refused before any SQL, whether or not the read finds rows.

### `load()` — onto rows already read

`load(rowOrRows, ...handles)` loads relations onto rows you already hold, in place, and hands back the same row or rows typed with them:

```typescript
// Illustrative — inside PostController, which injects PostRepository
const latest = await this.posts.query().latest().limit(20).get();
const withTags = await this.posts.load(latest, this.posts.relations.tags);

withTags[0]?.tags; // the same row objects as latest, now typed with their tags
```

`load()` loads only the relations it names, never the repository's `defaultWith`. A row handed to it twice is loaded once. It also loads onto a plain row, such as one read with the query builder: the row stays untracked, and the related rows it gets are tracked like any other.

It refuses, before any SQL and attaching nothing, a row it may not change: another request's row, tracked or not, a row whose request has ended, and a row a request holds handed to code no request runs, each with that row's own [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror); a row another unit of work of the same request holds — a caller's row, inside a command called in-process — with [`CrossRequestEntityError`](../errors.md#crossrequestentityerror); and, with [`UntrackedRowError`](../errors.md#untrackedrowerror), an object this request places elsewhere — a row of another table, even one whose columns this table's rows share (`other-table`), or a root an aggregate repository maps from this table (`tracked-elsewhere`) — and a value read off an object the ORM handed out, such as a jsonb document (`value-of-another-object`). [Where state lives](./where-state-lives.md) covers which objects belong to which request.

### `query().with()`

A repository query loads relations onto every row it hands back, and chained `with()` calls merge:

```typescript
// Illustrative — inside a PostRepository method
return await this.query()
    .where(posts.authorId.eq(authorId))
    .with(this.relations.tags)
    .get();
```

### What `with()` takes

`with()`, `load()` and the relation filters take relation handles whose relations start from the repository's table — a handle from another repository over the same table included. A string, or a handle over another table, is a compile error, and refused at run time with [`QueryBuildError`](../errors.md#querybuilderror) before any SQL, naming the value's kind or both tables, never the value:

```
The query cannot be built: with() takes relation handles from a repository's relations, such as relations.author, and was handed a value of type string
```

A handle from another repository loads the relation it declares, under its name. It is one relation with this repository's own when the two are declared alike, and loads once; it may not share a name on the same table's rows with a different relation, such as this repository's own or one its `defaultWith` loads: that is refused with `QueryBuildError` before any SQL ([One set of rows per relation per load](#one-set-of-rows-per-relation-per-load)).

---

## Named loads

Put each screen's loads behind a repository method named for its use. What a page loads then changes in one place, and the method's return type names the loaded shape:

```typescript
// Illustrative — a method of PostRepository
/** One post with everything its page shows. */
public async findForShow(id: number)
{
    const relations = this.relations;

    return await this.with(relations.author, relations.comments.author, relations.tags).findOrFail(id);
}
```

```typescript
// modules/Blog/Interface/Resources/PostForShow.ts
// Illustrative — assumes the findForShow() above is a method of PostRepository
import type { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';

export type PostForShow = Awaited<ReturnType<PostRepository['findForShow']>>;
```

A resource typed to that shape turns a forgotten load into a compile error at the response, as the Blog's `PostResource` does with the post and its author ([Resources](../../core-concepts/http/resources.md)). The `HandleLoads` and `WithRelations` types from `voltis/database` spell the same shape without a method: `WithRelations<MutableRow<typeof posts>, HandleLoads<[PostRepository['relations']['author']]>>` is a post with its author loaded. `RelationHandleFrom<Alias>` is the type of any handle starting from the table aliased `Alias`, for a method of your own that takes handles. A handle a caller passes loads the relation it declares: the same relation as the receiving repository's handle of that name when the two are declared alike, as the relations of two instances of one repository class always are, and otherwise a different relation, which is refused where the receiving repository's own handle, or one of its defaults, gives the same name on the same table's rows ([One set of rows per relation per load](#one-set-of-rows-per-relation-per-load)).

---

## How a load runs

Each relation loads in **one query per relation per level**, for every row the read found, selecting the related rows by key with one `= any($1)` parameter — never a JOIN, and never a query per row. Relations nested under one load onto the rows just loaded. A `belongsToMany()` takes up to two queries, its pivot and then the rows the pivot links, the second only when the pivot links a row. A relation with no keys to match sends no query: a `load()` of no rows, a read that finds nothing, or rows whose keys are all null.

`with(relations.author, relations.comments.author, relations.tags).findOrFail(1)` sends:

```sql
select "posts"."id" as "c0", … "posts"."deleted_at" as "c8" from "posts" where "posts"."id" = $1 and "posts"."deleted_at" is null limit $2
select … from "users" where "users"."id" = any($1)
select … from "comments" where "comments"."post_id" = any($1) order by "comments"."id" asc
select … from "users" where "users"."id" = any($1)
select "post_tags"."post_id" as "c0", "post_tags"."tag_id" as "c1" from "post_tags" where "post_tags"."post_id" = any($1)
select "tags"."id" as "c0", "tags"."name" as "c1" from "tags" where "tags"."id" = any($1) order by "tags"."id" asc
```

What a load does with the rows it gets:

- **A `hasMany()` and a `belongsToMany()` list their rows in the related table's primary-key order.** Another order is *Not yet implemented*.
- **Keys are matched under the referenced column's SQL type.** Equivalent integer and UUID spellings meet, while JSON numbers, strings and booleans stay distinct. Binary keys compare bytes. These rules apply when deduplicating lookup keys and attaching rows through every relation kind, including pivots ([Table repositories — How keys are matched](./table-repositories.md#how-keys-are-matched)).
- **Every load runs its queries again and replaces the property,** on a row that already carries it too: a narrowed load replaces a full one, and a full load a narrowed one.
- **A load finds the related rows in the database,** and places each by the keys the database stores for it. A new row staged and not yet committed is not among them, so code that writes and then shows what it wrote reloads after its `commit()`.
- **The rows a load starts from are read as they hold them.** A read's own rows, and those handed to `load()`, ask for their related rows by the keys they hold, unsaved edits included: after an unsaved `comment.postId = 2`, a load of the comment's `post` loads post 2.
- **A loaded relation is the row's own enumerable property.** It serialises with the row, an accessor the row inherits under the same name never runs, and the commit ignores it: only the table's columns are written.
- **There is no lazy loading.** Reading a relation's property sends no SQL: a relation no load has filled is absent from the row, and one the read did not ask for is absent from its type.

### Related rows and the unit of work

Inside a request scope, related rows are tracked as rows of their own table, through the request's [unit of work](./unit-of-work.md):

- **A row reached by two paths is one object.** A post's author and its comments' author, when they are the same user, are the same object.
- **A row the request already holds is the one attached:** the same object the request already has, with its unsaved edits, not a second copy. It is placed by the keys the database stores for it, and the relations nested under it ask with those keys too, so an unsaved edit to a key the load matches it by — its foreign key, its primary key, or a unique column a foreign key references — moves it nowhere in the load. An edited foreign key or unique column takes effect once a commit writes it and a later load reads it; a changed primary key is never written ([`ImmutableColumnChangedError`](../errors.md#immutablecolumnchangederror)).
- **A row read again keeps the relations earlier loads gave it.** A read hands back the object the request holds, so a `findOrFail()` with no `with()` still carries the comments an earlier `with()` loaded onto that post — at run time, though not in its type — and they serialise with it.
- **A related row is changed and staged through its own table's repository.** A comment loaded through `relations.comments` is staged with a `CommentRepository`'s `stage()`, like a comment that repository read itself. One changed and never staged is reported at request end like any other object changed and never staged ([The unit of work](./unit-of-work.md)).
- **A relation load never applies the related repository's own `defaultWith`.**

Outside any request scope, relations load untracked, so one row reached by two paths is two objects.

---

## Narrowing a relation

`handle.where(condition)` is the same relation, limited to the related rows that match a condition over the related table:

```typescript
// Illustrative — a method of PostRepository; Instant is from voltis/datetime
/** One post with the comments written since `since`, each with its author. */
public async findWithCommentsSince(id: number, since: Instant)
{
    const recentComments = this.relations.comments.where(comments.createdAt.gte(since));

    return await this.with(recentComments, recentComments.author).findOrFail(id);
}
```

```sql
select … from "comments" where "comments"."post_id" = any($1) and "comments"."created_at" >= $2 order by "comments"."id" asc
```

- **The condition runs inside the batched query,** beside the keys. Chained `where()` calls combine with AND.
- **Relations nested under a narrowed handle load under its matching rows:** `recentComments.author` loads the authors of the recent comments only.
- **A narrowed one-row relation may hold none,** so a narrowed `belongsTo()` or `hasOne()` is typed `| null`.
- **The narrowed set fills the same property,** and a narrowed list is typed as the full list. Until another load of `comments` onto the post replaces it, `post.comments` holds only the recent comments, for any code later in the request that reads it, so name a narrowed load for what it holds, as `findWithCommentsSince()` does.
- **The condition is over the related table alone.** One that references another table is a compile error, and refused at the call with `QueryBuildError`:

  ```
  The query cannot be built: where() on the relation 'comments' takes a condition over its related table, aliased 'comments', and this one also references 'posts'
  ```

### One set of rows per relation per load

A loaded relation fills one property on each row, so one load cannot ask for two different sets of a relation's rows. Every mention of a relation in a load — `defaultWith` included — must ask for the same rows: none narrowed, or all through the one handle `where()` returned, and all with or all without `withTrashed()`. Two `where()` calls are two narrowings, even with the same condition. A disagreement is refused with `QueryBuildError`, naming the relation's path, before any SQL:

```
The query cannot be built: with() asks for the relation 'comments' with two different narrowings, and its property holds one set of rows. Narrow it once and pass that handle, and the handles nested under it, wherever the relation is named.
```

Narrow once and reuse the handle, as `with(recentComments, recentComments.author)` does above.

For the same reason, a load holds one relation under each name on each table's rows, wherever in the load the name sits: among the relations it names at its top, under one relation, or under different ones. Inside a request, a user reached as a post's author and as its editor is one object, so the author's `posts` and the editor's `posts` would fill one property, and the one loaded last would win. Two different relations under one name on one table's rows are refused with `QueryBuildError` before any SQL — at `with()`, a query's `with()` and `load()` — naming the call and the relations' paths, whether or not the rows overlap, since the check is made at the call.

Two relations are one when they are:

- **the same kind:** `belongsTo()`, `hasOne()`, `hasMany()` or `belongsToMany()`;
- **hanging from the same table, and relating the same table;**
- **declared with the same foreign key or pivot.** The declarations are compared, not the keys the schema resolves them to: `hasMany(comments)` and `hasMany(comments, comments.postId)` are two relations.

Which repository declared a relation does not matter, nor how often it was declared: the handles of two repositories that each declare `author: belongsTo(users, posts.authorId)`, of two instances of one repository class, and of one declaration placed by two `relations()` calls are one relation, and load once. What is nested under a relation is no part of it, and neither is a handle's narrowing, which is compared on its own, above. Two repositories over `posts` that declare `author` over different keys, `posts.authorId` and `posts.editorId`, declare two relations. A `with()` given `this.posts.relations.author` and the `author` handle of such a repository:

```
The query cannot be built: with() asks for two different relations named 'author', and the property they fill holds one set of rows. Two relations are one only when they are the same kind, hang from the same table, relate the same table and are declared with the same foreign key or pivot. Declare one of them under a name of its own.
```

The same name under two parents is checked as one. A repository whose `author` and `editor` are both users, each declaring a `posts` of its own, refuses `with(relations.author.posts, relations.editor.posts)`, naming both paths:

```
The query cannot be built: with() asks for two different relations named 'posts' on the rows of 'users' ('author.posts' and 'editor.posts'), and the property they fill holds one set of rows. Two relations are one only when they are the same kind, hang from the same table, relate the same table and are declared with the same foreign key or pivot. Declare one of them under a name of its own.
```

A relation declared alike under both parents, such as a `profile` under `author` and under `editor`, is one relation, and loads under each. The relation is compared before its narrowing, so a narrowed or `withTrashed()` handle of a different relation meets this refusal, not the narrowing one. The types do not catch it: both handles start from the repository's table.

---

## `defaultWith` — relations every read loads

A repository can list relations to load on every read, in a `public readonly defaultWith` field of handles from its own `relations`, declared above it:

```typescript
// Illustrative — CommentRepository, below, with one more field
public readonly defaultWith = [this.relations.author];
```

- **It loads on every read:** a finder, `all()`, a query, and a row the request already holds. A `with()` adds to it, and a default named again in `with()`, through a handle of the same relation, loads once. The upserts, `firstOrCreate()` and `updateOrCreate()`, load no relation onto the row they hand back, on a `with()` view too: `load()` onto it the handles it needs.
- **It is typed only on rows read through a `with()` view.** `this.comments.findOrFail(id)` loads the author, but its type does not show it; `this.comments.with(this.comments.relations.post).findOrFail(id)` shows both, and a `with()` with no handles shows the defaults alone. The type is read from the repository's own class, so the defaults show wherever that class is the static type, its own methods included, and not where the repository is held as `TableRepository<typeof comments>` or another type without the field. Only a `public` field is typed: a `protected` `defaultWith` still loads, but is never typed.
- **`load()` never loads it,** but checks against it: the rows it loads onto may already hold the default.
- **A handle that asks for a default relation differently** — narrowed, or with `withTrashed()` — is refused by `with()` and by `load()` with `QueryBuildError`, before any SQL:

  ```
  The query cannot be built: with() asks for the relation 'author' narrowed differently from the repository's defaultWith, which every load includes, and its property holds one set of rows. Load it as defaultWith does, or take it out of defaultWith.
  ```

- **A different relation under a name a default gives is refused the same way,** by `with()`, a query's `with()` and `load()`, wherever the name sits on the same table's rows. A handle of the same relation is never refused, whichever repository or instance declared it:

  ```
  The query cannot be built: with() asks for two different relations named 'author', and the property they fill holds one set of rows. The repository's defaultWith names one of them, which every load includes. Two relations are one only when they are the same kind, hang from the same table, relate the same table and are declared with the same foreign key or pivot. Declare one of them under a name of its own.
  ```

- **Two defaults that are different relations under one name** on the same table's rows, such as `this.relations.author.posts` beside `this.relations.editor.posts`, are refused at every read, `with()` and `load()` included, with `QueryBuildError`, saying `defaultWith` names both.

- **Its entries are checked** at every read, `with()` and `load()`: a `defaultWith` that is not a list, or an entry that is not a handle of the repository's own `relations` — another repository's included — is refused with `RepositoryDefinitionError`, naming the entry's position, counted from 1.
- **There is no per-query opt-out.** *Not yet implemented.*

Keep it small. Every read pays for it, so `defaultWith` is for the relation nearly every reader needs, not every one some reader might.

---

## Retired related rows

Every kind of relation leaves out the retired rows of a related table with the [`softDeletes` option](./soft-deletes.md), in loads and filters alike, unless its handle asks for them with `withTrashed()`. So a relation never loads or matches a retired row unless its handle asks for one.

`posts` has the option, so a comment's post may be retired. `CommentRepository` relates each comment to its author and its post:

```typescript
// modules/Blog/Infrastructure/Persistence/CommentRepository.ts
import { belongsTo, hasMany, relations } from 'voltis/database';

import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';
import { comments } from '@modules/Blog/Infrastructure/Persistence/Schema/CommentsTable';
import { posts } from '@modules/Blog/Infrastructure/Persistence/Schema/PostsTable';

export class CommentRepository extends TableRepository<typeof comments>
{
    protected readonly table = comments;

    public readonly relations = relations(comments, {
        author: belongsTo(users, comments.authorId),
        post: belongsTo(posts, comments.postId, {
            comments: hasMany(comments),
        }),
    });
}
```

```typescript
// Illustrative — inside a controller that injects CommentRepository as comments
const relations = this.comments.relations;

const comment = await this.comments.with(relations.post).findOrFail(id);
comment.post;         // typed `| null`: null when the post is retired

const withRetired = await this.comments.with(relations.post.withTrashed()).findOrFail(id);
withRetired.post.title; // the post, retired or not: no `| null`
```

- **A `belongsTo()` whose key holds a retired row loads `null`,** and is typed `| null` for that reason, unless its handle asks `withTrashed()`. The retired row is read in the same statement as the live ones and set aside untracked, so a retired row is told apart from a missing one ([Integrity](#integrity)) against one snapshot.
- **A table declared without the `softDeletes` option is marked so** ([the table's type marks](../schema/declaring-tables.md#the-tables-type-marks)), and a NOT NULL `belongsTo()` to it is typed as a row, never `null`: `comment.author` above. A table type that lost the mark — a hand-written `TableReference<…>` annotation, say — reads as one that may retire rows, so its `belongsTo()` is typed `| null`.
- **`withTrashed()` lets retired rows into its own relation alone.** The relations nested under it still leave theirs out, and on a table without the option it changes nothing.
- **A pivot's retired rows never link,** `withTrashed()` included.
- **A repository's own `withTrashed()` view lets its own retired rows in,** not its relations': each relation still asks with its own handle.
- **Relation handles have no `onlyTrashed()`.** The name is reserved for one.

[Soft deletes](./soft-deletes.md) covers retiring rows and the repository's trashed views.

---

## Filtering by a relation

A repository query keeps the rows that have a related row with `whereHas(handle)`, and the rows that have none with `whereDoesntHave(handle)`:

```typescript
// Illustrative — methods of PostRepository
/** Posts with at least one comment. */
public async commented()
{
    return await this.query().whereHas(this.relations.comments).get();
}

/** Posts with no tag. */
public async untagged()
{
    return await this.query().whereDoesntHave(this.relations.tags).get();
}
```

Each is one correlated `exists (...)`, or `not exists (...)`, over the relation's tables, built from the keys the relation follows — no JOIN, and nothing loaded:

```sql
select … from "posts" where exists (select … from "comments" where "comments"."post_id" = "posts"."id") and "posts"."deleted_at" is null
```

A filter loads nothing. To load what you filtered by, add `with()` with the same handle:

```typescript
// Illustrative — a method of PostRepository; Instant is from voltis/datetime
/** Posts with a comment since `since`, with those comments loaded. */
public async withRecentComments(since: Instant)
{
    const recentComments = this.relations.comments.where(comments.createdAt.gte(since));

    return await this.query().whereHas(recentComments).with(recentComments).get();
}
```

### `exists()` and `count()` — relations as expressions

A handle's `exists()` is a boolean expression, so it takes `and()`, `or()` and `not()`; its `count()` is a numeric expression, so it takes `gte()`, `eq()` and the other comparisons. Both go wherever a condition over the repository's table goes:

```typescript
// Illustrative — methods of PostRepository
/** Posts with at least `minimum` comments. */
public async discussed(minimum: number)
{
    return await this.query().where(this.relations.comments.count().gte(minimum)).get();
}

/** Posts with a tag, or whose title mentions a release. */
public async taggedOrAboutReleases()
{
    const relations = this.relations;

    return await this.query().where(relations.tags.exists().or(posts.title.ilike('%release%'))).get();
}
```

- **There is no `orWhereHas()`.** Chained `where()` calls combine with AND, and OR lives on the expression: `relations.tags.exists().or(...)`.
- **`count()` is never null:** a post with no comments counts `0`, so it compares without a `COALESCE`.
- **A nested handle's `count()` counts its last relation's rows, each once.** `relations.comments.author.count()` is the number of different people who commented on a post, not the number of comments; `exists()` holds exactly when that count is above zero.
- **A narrowing stays on the level it is attached to.** `recentComments.exists()` asks for a recent comment.
- **A `belongsToMany()` level meets its link through an `exists (...)` over the pivot,** so a row two pivot rows link counts once.
- **Retired rows are left out at each level** unless that level's handle asks `withTrashed()`, and a pivot's retired rows link nothing, so a filter and a load of one handle agree on which rows exist.
- **A table a subquery would read twice under one name** — a relation from a table to itself, a path back to the filtered table, two adjacent levels over one table, or a pivot whose name is one of its sides' — is read under a generated alias, `voltis_relation_<n>`, or `voltis_relation_pivot_<n>` for a pivot, which shows in the SQL.

The expressions also work in a query-builder `where()` over the same table:

```typescript
// Illustrative — wherever PostRepository is injected as posts; db() is from voltis/database
const commented = await db().from(posts).select(posts.id, posts.title).where(this.posts.relations.comments.exists()).get();
```

### What a filter refuses

- **Anything but a handle whose relations start from the query's table** is a compile error and refused with `QueryBuildError` before any SQL, as `with()` refuses it.
- **An aggregate repository's query** has no `whereHas()` or `whereDoesntHave()`: a compile error, and `QueryBuildError` at run time. An aggregate is reached by its own repository.
- **A relation the schema does not support** is refused with `RepositoryDefinitionError` when the filter is built. The message names the repository once it has been used, or else its declaration, `relations(posts, …)`.
- **A table on another connection** is refused when the filter is built: see [Connections and transactions](#connections-and-transactions).

A filter builds its subqueries through the Database module when it is called, so it needs a booted application. A filter built at module scope, before the application boots, throws `GlobalServiceNotBoundError`: build filters inside a method, as above.

---

## Ordering by a relation

A repository query orders its rows by a related table through an expression over its own table, so the rows it hands back stay tracked, loaded with whatever `with()` asks for. A handle's `count()` is one such expression: it is numeric, so `desc()` and `asc()` make it an ordering. For any other related value — an aggregate other than a count, or a related row's column — write a subquery with the builder, correlated to the repository's table by the key the relation follows, and take its one column with `single()`:

```typescript
// Illustrative — methods of PostRepository; max is from voltis/database
/** Posts with the most comments first. */
public async mostDiscussed()
{
    return await this.query()
        .orderBy(this.relations.comments.count().desc(), posts.id.desc())
        .get();
}

/** Posts with the newest comment first; posts with no comment last. */
public async recentlyDiscussed()
{
    const latestComment = this.connection
        .from(comments)
        .select(max(comments.createdAt))
        .where(comments.postId.eq(posts.id))
        .single();

    return await this.query()
        .orderBy(latestComment.desc().nullsLast(), posts.id.desc())
        .get();
}

/** Posts by their author's name. */
public async byAuthorName()
{
    const authorName = this.connection
        .from(users)
        .select(users.name)
        .where(users.id.eq(posts.authorId))
        .single();

    return await this.query()
        .orderBy(authorName.asc(), posts.id.asc())
        .get();
}
```

Each is one statement, with the ordering's subquery evaluated per row and no JOIN:

```sql
select … from "posts" where "posts"."deleted_at" is null
order by (select count(*) as "count" from "comments" where "comments"."post_id" = "posts"."id") desc, "posts"."id" desc
```

- **A handle's `count()` follows its relation:** a narrowed handle counts only its rows, retired rows are left out as a filter leaves them out, and a post with no comments counts `0`, so it orders without a `COALESCE`.
- **A subquery you write is a builder read of its own.** It leaves out the retired rows of a table declaring the `softDeletes` option, as every builder read does ([Soft deletes in the query builder](../query-builder/soft-deletes.md)), but it carries no relation's narrowing: write its conditions in its own `where()`, and correlate it with the column the relation follows, `comments.postId` against `posts.id`.
- **A subquery that finds no row orders by NULL.** A post with no comment has no latest comment, and Postgres sorts NULL as larger than any value, so it comes first in a descending order. `nullsFirst()` and `nullsLast()` on the ordering place it.
- **End the ordering with the table's key.** Rows with the same count, or the same author, otherwise come back in no fixed order, so a page can repeat or skip one.
- **Pagination.** `paginateByOffset()` pages any of these orderings. `paginate()` needs an ordering that can never be NULL, so it takes `count()`, and refuses a subquery whose value can be missing, such as `latestComment`, with `QueryBuildError`; wrap such a subquery in `coalesce()` to page it by keyset ([Pagination](../query-builder/pagination.md)).
- **One subquery per row.** On a long listing, page the query and index the foreign key the subquery matches on.

A subquery like these is a value like any other ([Composing queries — Subqueries as values](../query-builder/composing-queries.md#subqueries-as-values)). Joining along a declared relation instead, `orderBy(author.name)` after a join, is *Not yet implemented*.

---

## A count per row

A listing often shows a count beside each row — "12 comments" — without the rows counted. Loading such a count onto the rows a repository hands out, as `with()` loads a relation, is *Not yet implemented*; until it is, read the count as a column, either way below, and leave the related rows unloaded.

**The relation's `count()` as a column of a builder select.** The expression that [filters by a relation](#exists-and-count--relations-as-expressions) is also a column: `.as()` names it, and it reads as a subquery per row, so a narrowed handle counts only the rows it asks for and retired rows are left out, as a filter leaves them out. A repository method reads it on its table's connection:

```typescript
// Illustrative — methods of PostRepository; Instant is from voltis/datetime
/** Each post's title, with how many comments it has. */
public async titlesWithCommentCounts()
{
    return await this.connection
        .from(posts)
        .select(posts.id, posts.title, this.relations.comments.count().as('commentCount'))
        .orderBy(posts.id.desc())
        .get();
    // → readonly { id: number; title: string; commentCount: number }[]
}

/** Each post's title, with how many comments it has had since `since`. */
public async titlesWithRecentCommentCounts(since: Instant)
{
    const recentComments = this.relations.comments.where(comments.createdAt.gte(since));

    return await this.connection
        .from(posts)
        .select(posts.id, posts.title, recentComments.count().as('recentCommentCount'))
        .get();
}
```

- **The rows are the select's, not the repository's:** plain objects typed by what the select names, never tracked, so nothing is staged or written through them.
- **A post with no comments counts `0`,** never `null`.
- **One subquery per row and count.** On a long listing, page the select ([Pagination](../query-builder/pagination.md)) and index the foreign key the count matches on.

**A read model, for a screen an application handler serves.** The handler asks a read-model contract for exactly what the screen shows, as DTOs, and the read model selects the count with the builder: through a relation handle of a table repository it is given, or a `count()` subquery of its own ([Composing queries — Subqueries as values](../query-builder/composing-queries.md#subqueries-as-values)). That is how a tier-2 module reads a listing, since an aggregate repository has no relations ([Working at scale — Screens](./working-at-scale.md#screens-read-models-and-the-builder)).

**Rows the page loads anyway.** When a page already loads the relation for other reasons, `post.comments.length` is its count, with no second query. Loading a relation only to count it is the costly way: every related row is read and tracked.

---

## Connections and transactions

- **A load reads each related table and pivot on its own declared connection,** on the side the repository reads from: its pin (`this.posts.read`, `this.posts.write`) or its default side. A `with()` view keeps its relations when pinned. A load can therefore cross connections.
- **A filter cannot.** Its subqueries run inside the filtered table's query, so every table its path reads, a pivot included, must be on the filtered table's connection. Otherwise `QueryBuildError` names the relation and both connections when the filter is built. For a `remoteNotes: hasMany(remoteNotes)` relation whose table declares the `connection: 'archive'` option:

  ```
  The query cannot be built: whereHas() filters by the relation 'remoteNotes' inside the query over 'posts', on connection 'primary', and its table 'remote_notes' is on 'archive'. A relation across connections can be loaded with with(), but not filtered by.
  ```

- **Inside a [transaction](../transactions.md),** a relation whose related or pivot table is on the transaction's connection is read in the transaction, once the read's own rows are back; a related table on another connection is read on its own connection, outside it. While a [stream](../query-builder/streaming.md) holds the transaction's session, a load that reads a table on that connection is refused with [`TransactionStreamOpenError`](../errors.md#transactionstreamopenerror). Load before the stream starts, or after it closes.

---

## Cycles

Inside a request scope, one row is one object, so an inverse relation loaded back onto its own row is that row itself. A comment's post's comments include the comment:

```typescript
// Illustrative — inside a controller that injects CommentRepository as comments
const comment = await this.comments.with(this.comments.relations.post.comments).findOrFail(id);

comment.post?.comments.includes(comment); // true: the same object
```

That holds while the comment's `postId` is the key it is stored with. After an unsaved change to it, the post loads by the key the comment holds, and the post's comments by the keys the database stores, which leave the comment out.

`response.json()` refuses an object graph with a cycle, with `ResponseCycleError` naming the path that closes it ([Response](../../core-concepts/http/response.md)). Shape such a row through a [resource](../../core-concepts/http/resources.md), which whitelists what each level returns and so carries no cycle. Outside any request scope each row is built afresh, so the same load holds no cycle.

---

## Integrity

- **A `belongsTo()` whose key points at no row of the related table, live or retired, is refused** with [`RelationIntegrityError`](../errors.md#relationintegrityerror), naming the relation's path and both tables: a value no row holds, through a nullable key too, or a NOT NULL key holding null. A nullable key holding null loads `null`. A narrowed relation is never checked, since its row need not match the narrowing. Only `belongsTo()` raises it.

  ```
  Loading the relation 'author' found a row of table 'posts' whose foreign key points at no row of 'users', live or retired. A key the row holds must match a row: put the missing row back or correct the key, or check the relation's declared key.
  ```

  A related row the load read is matched, at every level, by the keys the database stores for it, so an unsaved edit to a key of a related row the request holds never trips it. The rows the load starts from are read as they hold them, so an unsaved edit to one's foreign key that names no row trips it too. A foreign key constraint in the database keeps a dangling key from being stored in the first place; an unsaved edit is no stored key, and its fix is the edit.

- **A pivot row whose related row did not load** — retired, outside the narrowing, or gone — links nothing.
- **A `hasOne()` that finds several rows for one row is refused** with `RepositoryDefinitionError` when it loads. For a `UserRepository` declaring `profile: hasOne(profiles)` over a `profiles` table with a `userId` foreign key:

  ```
  The repository 'UserRepository' cannot work as declared: the relation 'profile' is declared with hasOne(), but a row of 'users' has several rows in 'profiles'. Declare it with hasMany(), or give the foreign key a unique constraint, so each row has at most one.
  ```

- **A related row with no value in a primary-key column is refused** with `RepositoryDefinitionError`, inside a request scope and outside one, as a repository's own read refuses one: the table in the database does not have the key its declaration names.

---

## What to watch

- **A `hasMany()` loads every related row.** There is no per-parent limit, such as "the latest five comments of each post" (*Not yet implemented*). A relation that grows without bound costs one large query and one tracked object per row. Narrow it with `where()`, query the related repository for what the screen needs, or read through a read model whose query ranks the rows with a window function ([Working at scale](./working-at-scale.md)).
- **A count is not loaded onto rows yet.** To show one per row, select the relation's `count()` as a column ([A count per row](#a-count-per-row)) rather than loading the relation to count it.
- **Ordering by a related table runs a subquery per row.** Index the foreign key it matches on, and end the ordering with the table's key ([Ordering by a relation](#ordering-by-a-relation)).
- **Every related row is tracked.** Inside a request each one joins the identity map and counts towards the tracking warning, like a row the repository read itself ([Working at scale](./working-at-scale.md)).
- **`defaultWith` is paid by every read.** A default that only some screens need belongs in a named load instead.
- **Two relations can claim one name.** A load holds one relation under each name on each table's rows, so a handle of a different relation under a name another handle of the load already gives on the same table's rows — a default's, another repository's, or one under another parent — is refused, whether or not the rows overlap. Relations declared alike are one: a handle of another repository, or of another instance of the same class, never collides with its twin. Give different relations names of their own.
- **A load does not see new rows you have staged.** Commit, then reload, to show what you wrote.
- **A narrowed load fills the full relation's property.** Until another load replaces it, code later in the request that reads `post.comments` sees the narrowed set; name the load for what it holds.
- **A row read again carries what earlier loads gave it.** Inside a request, a read without `with()` hands back the held object with every relation an earlier load attached, which its type does not show and `response.json()` serialises. Shape responses through a resource.
- **An inverse relation forms a cycle inside a request,** which `response.json()` refuses. Return such rows through a resource.
- **Filters need a booted application.** Build them inside methods, never as module-scope constants.

---

## Related

- [Table repositories](./table-repositories.md) — the repository relations are declared on: its finders, `query()`, `make()` and the staging verbs.
- [The unit of work](./unit-of-work.md) — the identity map related rows join, how they are staged and committed, and the request-end report.
- [Soft deletes](./soft-deletes.md) — retiring rows, the trashed views and the `softDeletes` option relations honour.
- [Resources](../../core-concepts/http/resources.md) — typing a response to a named load, and keeping cycles out of it.
- [Working at scale](./working-at-scale.md) — what loads cost, the tracking warning, `chunk()` and read models.
- [Keys and relations — Relations over foreign keys](../schema/keys-and-relations.md#relations-over-foreign-keys) — the foreign keys relations follow, and the schema side of how each relation kind finds its key and treats retired rows.
- [Errors — `RelationIntegrityError`](../errors.md#relationintegrityerror) — the reference entry for a dangling `belongsTo()` key, with `RepositoryDefinitionError` and `QueryBuildError` beside it.
