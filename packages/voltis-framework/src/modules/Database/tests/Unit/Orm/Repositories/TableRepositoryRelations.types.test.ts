import { describe, expect, test } from "bun:test";

import {
    AggregateRepository,
    belongsTo,
    belongsToMany,
    foreignId,
    hasMany,
    hasOne,
    idPrimaryKey,
    relations,
    table,
    TableRepository,
    text,
} from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { HandleLoads, MutableRow, RelationHandleFrom, WithRelations } from "@voltis/modules/Database/main";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How a table repository's relations are typed. `with()`, `load()` and
 * `query().with()` return the row with exactly the relations named: a
 * NOT NULL `belongsTo()` loads non-null, a nullable one or a narrowed
 * one `| null`, a `hasOne()` one row or `null`, and the many-relations
 * arrays; nested relations type their own rows, and two named under
 * one parent merge. `defaultWith` is typed onto `with()` results for
 * callers. A misspelt relation, another repository's handle, a string,
 * a `belongsTo()` column of the wrong table, a narrowing over another
 * table and the reserved names are all compile errors, and a tier-2
 * query has no `with()`. The helpers and types are imported from the
 * barrel, so each is nameable as userland names it.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const users = table("users", { id: idPrimaryKey(), name: text() });
const posts = table("posts", {
    id: idPrimaryKey(),
    title: text(),
    authorId: foreignId((): ReferencedColumn => users.id),
    editorId: foreignId((): ReferencedColumn => users.id).nullable(),
});
const comments = table("comments", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    authorId: foreignId((): ReferencedColumn => users.id),
    body: text(),
});
const tags = table("tags", { id: idPrimaryKey(), name: text() });
const postTags = table("post_tags", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
});
const orders = table("orders", { id: idPrimaryKey(), reference: text() });

type PostRow = MutableRow<typeof posts>;
type UserRow = MutableRow<typeof users>;

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        editor: belongsTo(users, posts.editorId),
        comments: hasMany(comments, {
            author: belongsTo(users, comments.authorId),
            post: belongsTo(posts, comments.postId),
        }),
        firstComment: hasOne(comments, comments.postId),
        tags: belongsToMany(tags, postTags),
    });

    public readonly defaultWith = [this.relations.author];

    /** A named load, whose return type names the loaded shape. */
    public async findForShowPage(id: number)
    {
        const post = await this.with(this.relations.comments.author, this.relations.tags).findOrFail(id);

        // Inside the repository's own method the requested relations are
        // typed; the defaults are typed for callers, where `this` is known.
        const firstAuthorName: string | undefined = post.comments[0]?.author.name;
        const tagNames: readonly string[] = post.tags.map((tag) => tag.name);

        void firstAuthorName;
        void tagNames;

        return post;
    }
}

class PlainPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });
}

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;

    public readonly relations = relations(users, {
        posts: hasMany(posts, posts.authorId),
    });
}

class Order extends AggregateRoot<number>
{
    public static reconstitute(id: number): Order
    {
        return new Order(Identity.of(id));
    }
}

class OrderRepository extends AggregateRepository<typeof orders, Order>
{
    protected readonly table = orders;

    protected toDomain(row: InferRow<typeof orders>): Order
    {
        return Order.reconstitute(row.id);
    }

    protected toRow(_order: Order): InferInsert<typeof orders>
    {
        return { reference: "R" };
    }
}

declare const postRepository: PostRepository;
declare const plainPosts: PlainPostRepository;
declare const userRepository: UserRepository;
declare const orderRepository: OrderRepository;

async function loadedShapes(): Promise<void>
{
    const { comments: commentsRelation, tags: tagsRelation } = postRepository.relations;
    const post = await postRepository.with(commentsRelation.author, tagsRelation).findOrFail(1);
    const editorPost = await postRepository.with(postRepository.relations.editor, postRepository.relations.firstComment).findOrFail(1);
    const merged = await postRepository.with(commentsRelation.author, commentsRelation.post).findOrFail(1);
    const bare = await plainPosts.with().findOrFail(1);
    const narrowed = await plainPosts.with(plainPosts.relations.author.where(users.name.eq("ada"))).findOrFail(1);
    const narrowedMany = await plainPosts.with().findOrFail(1);
    const queried = await postRepository.query().where(posts.title.eq("x")).with(tagsRelation).get();
    const loadedRows = await postRepository.load(await postRepository.query().get(), commentsRelation);
    const loadedRow = await postRepository.load(await postRepository.findOrFail(1), commentsRelation);
    const shown = await postRepository.findForShowPage(1);

    type _Shapes = [
        Expect<Equal<typeof post.title, string>>,
        Expect<Equal<(typeof post.comments)[number]["author"]["name"], string>>,
        Expect<Equal<(typeof post.tags)[number]["name"], string>>,
        // A NOT NULL belongsTo() loads non-null — here the default.
        Expect<Equal<typeof post.author, WithRelations<UserRow, {}>>>,
        // A nullable belongsTo() and a hasOne() load one row or null.
        Expect<Equal<typeof editorPost.editor, WithRelations<UserRow, {}> | null>>,
        Expect<Equal<(typeof editorPost.firstComment & {})["body"], string>>,
        Expect<Equal<null extends typeof editorPost.firstComment ? true : false, true>>,
        // Two relations named under one parent merge on its element type.
        Expect<Equal<(typeof merged.comments)[number]["author"]["name"], string>>,
        Expect<Equal<(typeof merged.comments)[number]["post"]["title"], string>>,
        // with() with nothing named, and no defaults, is the bare row.
        Expect<Equal<keyof typeof bare, keyof PostRow>>,
        // A narrowed belongsTo() may match nothing.
        Expect<Equal<typeof narrowed.author, WithRelations<UserRow, {}> | null>>,
        Expect<Equal<keyof typeof narrowedMany, keyof PostRow>>,
        Expect<Equal<(typeof queried)[number]["tags"][number]["name"], string>>,
        Expect<Equal<(typeof loadedRows)[number]["comments"][number]["body"], string>>,
        Expect<Equal<(typeof loadedRow)["comments"][number]["body"], string>>,
        // A named load's return type, for callers: what it asked for and the defaults.
        Expect<Equal<(typeof shown)["comments"][number]["author"]["name"], string>>,
        Expect<Equal<(typeof shown)["author"]["name"], string>>,
    ];

    const mappedNames: readonly string[] = merged.comments.map((comment) => comment.author.name + comment.post.title);
    const shapesHold: _Shapes = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];

    void mappedNames;
    void shapesHold;
}

/**
 * A parameter that takes this repository's handles, typed by the
 * exported names.
 */
function namedLoads<Handles extends readonly RelationHandleFrom<"posts">[]>(
    ..._handles: Handles
): (row: PostRow) => WithRelations<PostRow, HandleLoads<Handles>>
{
    return (row) => row as WithRelations<PostRow, HandleLoads<Handles>>;
}

function namedLoadShapes(): void
{
    const withAuthor = namedLoads(postRepository.relations.author);

    type _NamedLoads = [Expect<Equal<ReturnType<typeof withAuthor>["author"]["name"], string>>];

    const namedLoadsHold: _NamedLoads = [true];

    void namedLoadsHold;
}

async function refusedShapes(): Promise<void>
{
    const post = await plainPosts.with(plainPosts.relations.author).findOrFail(1);
    // @ts-expect-error — a relation that was not asked for
    void post.comments;

    const nested = await postRepository.with(postRepository.relations.comments).findOrFail(1);
    // @ts-expect-error — a nested relation that was not asked for
    void nested.comments[0]?.author;

    // @ts-expect-error — an unknown relation
    void postRepository.relations.nope;
    // @ts-expect-error — an unknown nested relation
    void postRepository.relations.comments.nope;

    // @ts-expect-error — another repository's handle
    await postRepository.with(userRepository.relations.posts).findOrFail(1);
    // @ts-expect-error — another repository's handle, on a query
    await postRepository.query().with(userRepository.relations.posts).get();
    // @ts-expect-error — another repository's handle, on load()
    await postRepository.load(await postRepository.findOrFail(1), userRepository.relations.posts);

    // @ts-expect-error — a string
    await postRepository.with("comments").findOrFail(1);

    // @ts-expect-error — a narrowing condition over another table
    void postRepository.relations.comments.where(posts.title.eq("x"));

    // @ts-expect-error — a tier-2 query has no with()
    void orderRepository.query().with();
}

function refusedDeclarations(): void
{
    relations(posts, {
        // @ts-expect-error — a belongsTo() whose column is not the owner's
        author: belongsTo(users, comments.authorId),
    });

    relations(posts, {
        // @ts-expect-error — a nested belongsTo() whose column is not its own table's
        comments: hasMany(comments, { author: belongsTo(users, posts.authorId) }),
    });

    relations(posts, {
        // @ts-expect-error — a handle's method name
        where: belongsTo(users, posts.authorId),
    });

    relations(posts, {
        // @ts-expect-error — a handle's method name
        count: belongsTo(users, posts.authorId),
    });

    // @ts-expect-error — a $-prefixed name
    relations(posts, { $author: belongsTo(users, posts.authorId) });

    relations(posts, {
        // @ts-expect-error — the name of a column of the table it hangs from
        title: belongsTo(users, posts.authorId),
    });

    // @ts-expect-error — a hasMany() column of another table than the related one
    hasMany(comments, posts.authorId);
}

describe("the table repository's relation typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof loadedShapes, typeof namedLoadShapes, typeof refusedShapes, typeof refusedDeclarations])
            .toEqual(["function", "function", "function", "function"]);
    });
});
