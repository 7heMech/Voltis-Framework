import { describe, expect, test } from "bun:test";

import {
    AggregateRepository,
    boolean,
    belongsTo,
    foreignId,
    hasMany,
    idPrimaryKey,
    relations,
    table,
    TableRepository,
    text,
} from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { MutableRow } from "@voltis/modules/Database/main";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How relation filters are typed. A handle's `exists()` is a never-null
 * boolean expression over the repository's table, and `count()` a
 * never-null number, so both read like a column in `where()`, with
 * `or()`, `not()` and the comparisons. `whereHas()` and
 * `whereDoesntHave()` take the same handles as `with()` and leave the
 * row type alone, since filtering loads nothing. Another repository's
 * handle, a string, a comparison of the wrong type and a filter on an
 * aggregate repository's query are compile errors.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const users = table("users", { id: idPrimaryKey(), name: text() });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });
const comments = table("comments", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    approved: boolean(),
});

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        comments: hasMany(comments),
    });
}

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;

    public readonly relations = relations(users, {
        posts: hasMany(posts, posts.authorId),
    });
}

class Post extends AggregateRoot<number>
{
    public static reconstitute(id: number): Post
    {
        return new Post(Identity.of(id));
    }
}

class PostAggregateRepository extends AggregateRepository<typeof posts, Post>
{
    protected readonly table = posts;

    protected toDomain(row: InferRow<typeof posts>): Post
    {
        return Post.reconstitute(row.id);
    }

    protected toRow(_post: Post): InferInsert<typeof posts>
    {
        return { title: "T", authorId: 1 };
    }
}

declare const postRepository: PostRepository;
declare const userRepository: UserRepository;
declare const postAggregates: PostAggregateRepository;

async function filterShapes(): Promise<void>
{
    const { comments: commentsRelation } = postRepository.relations;
    const withComments = await postRepository.query().whereHas(commentsRelation).get();
    const withoutApproved = await postRepository.query().whereDoesntHave(commentsRelation.where(comments.approved.eq(true))).get();
    const popular = await postRepository.query().where(commentsRelation.count().gte(10)).get();
    const either = await postRepository.query().where(commentsRelation.exists().or(posts.title.eq("pinned")).not()).get();
    const thenLoaded = await postRepository.query().whereHas(commentsRelation).with(postRepository.relations.author).get();
    const withRetired = await postRepository.query().whereHas(commentsRelation.withTrashed()).get();

    type _Shapes = [
        // A handle's filters read like a column of the repository's table.
        Expect<Equal<ReturnType<typeof commentsRelation.exists>, BooleanExpression<"posts", true>>>,
        Expect<Equal<ReturnType<typeof commentsRelation.count>, NumericExpression<number, "posts", true>>>,
        // Filtering loads nothing: the rows stay the table's rows.
        Expect<Equal<(typeof withComments)[number], MutableRow<typeof posts>>>,
        Expect<Equal<(typeof withoutApproved)[number], MutableRow<typeof posts>>>,
        Expect<Equal<(typeof popular)[number], MutableRow<typeof posts>>>,
        Expect<Equal<(typeof either)[number], MutableRow<typeof posts>>>,
        // A filtered query still loads relations.
        Expect<Equal<(typeof thenLoaded)[number]["author"]["name"], string>>,
        // withTrashed() handles filter too, and still load nothing.
        Expect<Equal<ReturnType<ReturnType<typeof commentsRelation.withTrashed>["exists"]>, BooleanExpression<"posts", true>>>,
        Expect<Equal<(typeof withRetired)[number], MutableRow<typeof posts>>>,
    ];

    const shapesHold: _Shapes = [true, true, true, true, true, true, true, true, true];

    void shapesHold;
}

async function refusedFilters(): Promise<void>
{
    const rows = await postRepository.query().whereHas(postRepository.relations.comments).get();
    // @ts-expect-error — filtering loads nothing, so the relation is not on the row
    void rows[0]?.comments;

    // @ts-expect-error — another repository's handle
    void postRepository.query().whereHas(userRepository.relations.posts);
    // @ts-expect-error — another repository's handle, as an expression
    void postRepository.query().where(userRepository.relations.posts.exists());
    // @ts-expect-error — a string
    void postRepository.query().whereDoesntHave("comments");
    // @ts-expect-error — a count compares with numbers
    void postRepository.relations.comments.count().gte("10");
    // @ts-expect-error — an aggregate repository's query has no whereHas()
    void postAggregates.query().whereHas(postRepository.relations.comments);
    // @ts-expect-error — nor whereDoesntHave()
    void postAggregates.query().whereDoesntHave(postRepository.relations.comments);
}

describe("the table repository's relation-filter typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof filterShapes, typeof refusedFilters]).toEqual(["function", "function"]);
    });
});
