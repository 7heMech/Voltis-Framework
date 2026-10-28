import { describe, expect, test } from "bun:test";

import {
    AggregateRepository,
    alias,
    belongsTo,
    belongsToMany,
    foreignId,
    hasMany,
    hasOne,
    idPrimaryKey,
    relations,
    softDeletes,
    table,
    TableRepository,
    text,
    timestamptz,
} from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { HandleLoads, MutableRow, RelationHandleFrom, TableReference, WithRelations } from "@voltis/modules/Database/main";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { NoSoftDeletesTable } from "@voltis/modules/Database/Schema/Types/NoSoftDeletesTable";

/**
 * How a table repository's relations are typed. `with()`, `load()` and
 * `query().with()` return the row with exactly the relations named: a
 * NOT NULL `belongsTo()` loads non-null, a nullable one or a narrowed
 * one `| null`, a `hasOne()` one row or `null`, and the many-relations
 * arrays. A NOT NULL `belongsTo()` of a table with the `softDeletes`
 * option is `| null` too, since a retired row loads `null`, until
 * `withTrashed()` asks for it; so is one whose table type lost its
 * no-soft-deletes mark to a hand-written annotation, the safe reading.
 * Nested relations type their own rows, and two named under one parent
 * merge. `defaultWith` is typed onto `with()` results for callers. A
 * misspelt relation, another repository's handle, a string, a
 * `belongsTo()` column of the wrong table, a narrowing over another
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
const members = table("members", {
    id: idPrimaryKey(),
    name: text(),
    mentorId: foreignId((): ReferencedColumn => members.id),
    ...softDeletes(),
}, { softDeletes: true });
const reviewers = alias(members, "reviewers");
// Soft deletes over a column declared another way, named by the setting.
const archives = table("archives", { id: idPrimaryKey(), archivedAt: timestamptz(3).nullable() }, { softDeletes: "archivedAt" });
const authors = alias(users, "authors");
// Hand-written annotations, which drop the no-soft-deletes mark `table()` gives.
const annotatedUsers: TableReference<"users", (typeof users)["$definitions"]> = users;
const annotatedMembers: TableReference<"members", (typeof members)["$definitions"]> = members;
const notes = table("notes", {
    id: idPrimaryKey(),
    memberId: foreignId((): ReferencedColumn => members.id),
    reviewerId: foreignId((): ReferencedColumn => members.id).nullable(),
    body: text(),
});

type PostRow = MutableRow<typeof posts>;
type UserRow = MutableRow<typeof users>;
type MemberRow = MutableRow<typeof members>;

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        editor: belongsTo(users, posts.editorId),
        comments: hasMany(comments, {
            author: belongsTo(users, comments.authorId, {
                posts: hasMany(posts, posts.authorId),
            }),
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
        // typed, and so are a default's columns; a default's row stays a
        // type over the unresolved `this`, so it is the exact row type
        // only for callers, where `this` is known.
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

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public readonly relations = relations(notes, {
        member: belongsTo(members, notes.memberId, {
            mentor: belongsTo(members, members.mentorId),
        }),
        reviewer: belongsTo(members, notes.reviewerId),
    });
}

class AnnotatedTablesRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public readonly relations = relations(notes, {
        member: belongsTo(annotatedMembers, notes.memberId),
    });
}

class AnnotatedAuthorRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(annotatedUsers, posts.authorId),
    });
}

declare const postRepository: PostRepository;
declare const noteRepository: NoteRepository;
declare const annotatedNotes: AnnotatedTablesRepository;
declare const annotatedPosts: AnnotatedAuthorRepository;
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
    const threeLevels = await postRepository.with(commentsRelation.author.posts).findOrFail(1);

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
        // Three levels down, the innermost row is typed, and each list an array.
        Expect<Equal<(typeof threeLevels.comments)[number]["author"]["posts"][number]["title"], string>>,
    ];

    const mappedNames: readonly string[] = merged.comments.map((comment) => comment.author.name + comment.post.title);
    const shapesHold: _Shapes = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];

    void mappedNames;
    void shapesHold;
}

async function retiredRowShapes(): Promise<void>
{
    const { member, reviewer } = noteRepository.relations;
    const hidden = await noteRepository.with(member, reviewer).findOrFail(1);
    const trashed = await noteRepository.with(member.withTrashed(), reviewer.withTrashed()).findOrFail(1);
    const narrowedThenTrashed = await noteRepository.with(member.where(members.name.eq("ada")).withTrashed()).findOrFail(1);
    const trashedThenNarrowed = await noteRepository.with(member.withTrashed().where(members.name.eq("ada"))).findOrFail(1);
    const nestedUnderTrashed = await noteRepository.with(member.withTrashed().mentor).findOrFail(1);
    const annotatedNote = await annotatedNotes.with(annotatedNotes.relations.member).findOrFail(1);
    const annotatedPost = await annotatedPosts.with(annotatedPosts.relations.author).findOrFail(1);

    type _RetiredShapes = [
        // A table without the softDeletes option carries the
        // no-soft-deletes mark, and an alias keeps it; a soft-delete
        // table carries none.
        Expect<Equal<typeof users extends NoSoftDeletesTable ? true : false, true>>,
        Expect<Equal<typeof authors extends NoSoftDeletesTable ? true : false, true>>,
        Expect<Equal<typeof members extends NoSoftDeletesTable ? true : false, false>>,
        Expect<Equal<typeof reviewers extends NoSoftDeletesTable ? true : false, false>>,
        Expect<Equal<typeof archives extends NoSoftDeletesTable ? true : false, false>>,
        // A hand-written annotation drops the mark, so the relation is
        // read the safe way, as one whose row may be retired.
        Expect<Equal<null extends typeof annotatedPost.author ? true : false, true>>,
        Expect<Equal<null extends typeof annotatedNote.member ? true : false, true>>,
        // A NOT NULL key whose row may be retired loads `| null` …
        Expect<Equal<typeof hidden.member, WithRelations<MemberRow, {}> | null>>,
        // … until withTrashed() asks for the retired row too.
        Expect<Equal<typeof trashed.member, WithRelations<MemberRow, {}>>>,
        // A nullable key stays `| null` either way.
        Expect<Equal<typeof hidden.reviewer, WithRelations<MemberRow, {}> | null>>,
        Expect<Equal<typeof trashed.reviewer, WithRelations<MemberRow, {}> | null>>,
        // A narrowing may leave the row out, in either order.
        Expect<Equal<typeof narrowedThenTrashed.member, WithRelations<MemberRow, {}> | null>>,
        Expect<Equal<typeof trashedThenNarrowed.member, WithRelations<MemberRow, {}> | null>>,
        // withTrashed() is its own relation's: the one nested under it
        // still hides its retired rows.
        Expect<Equal<typeof nestedUnderTrashed.member.mentor, WithRelations<MemberRow, {}> | null>>,
    ];

    const retiredShapesHold: _RetiredShapes = [true, true, true, true, true, true, true, true, true, true, true, true, true, true];

    // @ts-expect-error — a retired member loads as null, so its name needs a check
    void hidden.member.name;
    // @ts-expect-error — and so does one reached through an annotated table
    void annotatedNote.member.name;

    void retiredShapesHold;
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
    // @ts-expect-error — true means the deletedAt column, which this table does not declare
    table("plain", { id: idPrimaryKey(), name: text() }, { softDeletes: true });
    // @ts-expect-error — the setting takes true or a column's name, never false
    table("plain", { id: idPrimaryKey(), ...softDeletes() }, { softDeletes: false });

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

    relations(posts, {
        // @ts-expect-error — a handle's method name
        withTrashed: belongsTo(users, posts.authorId),
    });

    relations(posts, {
        // @ts-expect-error — a name kept for a handle's method
        onlyTrashed: belongsTo(users, posts.authorId),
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
        expect([typeof loadedShapes, typeof retiredRowShapes, typeof namedLoadShapes, typeof refusedShapes, typeof refusedDeclarations])
            .toEqual(["function", "function", "function", "function", "function"]);
    });
});
