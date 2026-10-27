import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { RelationIntegrityError } from "@voltis/modules/Database/Errors/RelationIntegrityError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "@voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "@voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * Table repositories' relations as PostgreSQL evaluates them: every
 * filter kind — `whereHas()`, `whereDoesntHave()`, a handle's `exists()`
 * and `count()`, narrowed or not, through a pivot or not — counting a
 * nested handle's last relation; children and pivot-linked rows loaded
 * in the related table's key order, though the server stores them out
 * of it; a relation to the table itself and a path back to the filtered
 * table; retired rows left out by every kind, and let in by
 * `withTrashed()` at its own level alone; `bigint()` keys read as
 * strings; and a reference the database does not enforce, pointing at
 * no row, refused with `RelationIntegrityError`.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "relations" });

const users = table("voltis_live_rel_users", { id: idPrimaryKey(), name: text(), ...softDeletes() }, { softDeletes: true });
const posts = table("voltis_live_rel_posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });
const comments = table("voltis_live_rel_comments", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    authorId: foreignId((): ReferencedColumn => users.id),
    parentId: foreignId((): ReferencedColumn => comments.id).nullable(),
    approved: boolean(),
    ...softDeletes(),
}, { softDeletes: true });
const likes = table("voltis_live_rel_likes", { id: idPrimaryKey(), commentId: foreignId((): ReferencedColumn => comments.id) });
const tags = table("voltis_live_rel_tags", { id: idPrimaryKey(), name: text() });
const postTags = table("voltis_live_rel_post_tags", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
    ...softDeletes(),
}, { softDeletes: true });
const categories = table("voltis_live_rel_categories", {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => categories.id).nullable(),
});
const accounts = table("voltis_live_rel_accounts", { id: bigint().primaryKey(), name: text() });
const sessions = table("voltis_live_rel_sessions", {
    id: bigint().primaryKey(),
    accountId: bigint().references((): ReferencedColumn => accounts.id),
    label: text(),
});
// Declared with a reference, created without the foreign key.
const reviews = table("voltis_live_rel_reviews", { id: idPrimaryKey(), postId: foreignId((): ReferencedColumn => posts.id), body: text() });

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        comments: hasMany(comments, comments.postId, {
            author: belongsTo(users, comments.authorId),
            likes: hasMany(likes),
            post: belongsTo(posts, comments.postId),
            replies: hasMany(comments, comments.parentId),
        }),
        tags: belongsToMany(tags, postTags),
    });
}

class CategoryRepository extends TableRepository<typeof categories>
{
    protected readonly table = categories;

    public readonly relations = relations(categories, {
        children: hasMany(categories, categories.parentId),
    });
}

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;

    public readonly relations = relations(accounts, {
        sessions: hasMany(sessions),
    });
}

class ReviewRepository extends TableRepository<typeof reviews>
{
    protected readonly table = reviews;

    public readonly relations = relations(reviews, {
        post: belongsTo(posts, reviews.postId),
    });
}

const boundUnitsOfWork: LiveUnitOfWork[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/** The ids of rows, in the order they came. */
function idsOf(rows: readonly { readonly id: number | string }[]): readonly (number | string)[]
{
    return rows.map((row) => row.id);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    // Cyd is retired. The tags, and post 1's comments and pivot rows, are
    // stored out of key order; post 2's only comment and its only pivot
    // row are retired; comment 6 replies to comment 1.
    await harness.adminExecuteRaw(`
        create table voltis_live_rel_users (id bigint generated always as identity primary key, name text not null, deleted_at timestamptz(3));
        create table voltis_live_rel_posts (
            id bigint generated always as identity primary key,
            title text not null,
            author_id bigint not null references voltis_live_rel_users (id)
        );
        create table voltis_live_rel_comments (
            id bigint generated always as identity primary key,
            post_id bigint not null references voltis_live_rel_posts (id),
            author_id bigint not null references voltis_live_rel_users (id),
            parent_id bigint references voltis_live_rel_comments (id),
            approved boolean not null,
            deleted_at timestamptz(3)
        );
        create table voltis_live_rel_likes (id bigint generated always as identity primary key, comment_id bigint not null references voltis_live_rel_comments (id));
        create table voltis_live_rel_tags (id bigint generated always as identity primary key, name text not null);
        create table voltis_live_rel_post_tags (
            id bigint generated always as identity primary key,
            post_id bigint not null references voltis_live_rel_posts (id),
            tag_id bigint not null references voltis_live_rel_tags (id),
            deleted_at timestamptz(3)
        );
        create table voltis_live_rel_categories (
            id bigint generated always as identity primary key,
            name text not null,
            parent_id bigint references voltis_live_rel_categories (id)
        );
        create table voltis_live_rel_accounts (id bigint primary key, name text not null);
        create table voltis_live_rel_sessions (id bigint primary key, account_id bigint not null references voltis_live_rel_accounts (id), label text not null);
        create table voltis_live_rel_reviews (id bigint generated always as identity primary key, post_id bigint not null, body text not null);

        insert into voltis_live_rel_users (id, name, deleted_at) overriding system value values (1, 'Ann', null), (2, 'Bob', null), (3, 'Cyd', now());
        insert into voltis_live_rel_posts (id, title, author_id) overriding system value
            values (1, 'First', 1), (2, 'Second', 2), (3, 'Third', 3), (4, 'Fourth', 1);
        insert into voltis_live_rel_comments (id, post_id, author_id, parent_id, approved, deleted_at) overriding system value values
            (3, 1, 2, null, true, null),
            (1, 1, 1, null, false, null),
            (2, 1, 2, null, true, null),
            (4, 2, 1, null, true, now()),
            (5, 3, 1, null, false, null),
            (6, 1, 1, 1, true, null);
        insert into voltis_live_rel_likes (id, comment_id) overriding system value values (1, 3), (2, 3), (3, 2);
        insert into voltis_live_rel_tags (id, name) overriding system value values (3, 'third tag'), (1, 'first tag'), (2, 'second tag');
        insert into voltis_live_rel_post_tags (id, post_id, tag_id, deleted_at) overriding system value values
            (13, 1, 2, null),
            (11, 1, 3, null),
            (12, 1, 1, null),
            (14, 2, 1, now()),
            (15, 3, 2, null);
        insert into voltis_live_rel_categories (id, name, parent_id) overriding system value
            values (1, 'root', null), (2, 'leaf', 1), (3, 'branch', 1), (4, 'lonely', null);
        insert into voltis_live_rel_accounts (id, name) values (9007199254740993, 'past the safe range'), (2, 'small');
        insert into voltis_live_rel_sessions (id, account_id, label) values (2, 9007199254740993, 'second'), (1, 9007199254740993, 'first'), (3, 2, 'third');
        insert into voltis_live_rel_reviews (id, post_id, body) overriding system value values (1, 1, 'of a stored post'), (2, 999, 'of no post');
    `);
});

afterEach(async () => {
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("relation filters as the server evaluates them", () => {
    liveTest("whereHas() and whereDoesntHave() over each kind, narrowed or not, and exists() beside a column condition", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-filters");
        const repository = new PostRepository();
        const { author, comments: postComments, tags: postTags } = repository.relations;

        const filtered = await unitOfWork.inRequest(async () => ({
            withComments: idsOf(await repository.query().whereHas(postComments).orderBy(posts.id.asc()).get()),
            withoutComments: idsOf(await repository.query().whereDoesntHave(postComments).orderBy(posts.id.asc()).get()),
            withLiveAuthor: idsOf(await repository.query().whereHas(author).orderBy(posts.id.asc()).get()),
            withAnyAuthor: idsOf(await repository.query().whereHas(author.withTrashed()).orderBy(posts.id.asc()).get()),
            withTags: idsOf(await repository.query().whereHas(postTags).orderBy(posts.id.asc()).get()),
            withApprovedComments: idsOf(await repository.query().whereHas(postComments.where(comments.approved.eq(true))).orderBy(posts.id.asc()).get()),
            withCommentsOrFourth: idsOf(await repository.query().where(postComments.exists().or(posts.title.eq("Fourth"))).orderBy(posts.id.asc()).get()),
        }));

        expect(filtered).toEqual({
            // Post 2's only comment is retired.
            withComments: [1, 3],
            withoutComments: [2, 4],
            // Post 3's author is retired.
            withLiveAuthor: [1, 2, 4],
            withAnyAuthor: [1, 2, 3, 4],
            // Post 2's only pivot row is retired.
            withTags: [1, 3],
            withApprovedComments: [1],
            withCommentsOrFourth: [1, 3, 4],
        });
    });

    liveTest("a nested handle's count() counts its last relation's rows, and a narrowing on an inner level stays on that level", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-counts");
        const repository = new PostRepository();
        const { comments: postComments } = repository.relations;

        const counted = await unitOfWork.inRequest(async () => ({
            twoCommentingAuthors: idsOf(await repository.query().where(postComments.author.count().gte(2)).orderBy(posts.id.asc()).get()),
            threeLikes: idsOf(await repository.query().where(postComments.likes.count().eq(3)).orderBy(posts.id.asc()).get()),
            oneLikeOnUnapproved: idsOf(await repository.query()
                .where(postComments.where(comments.approved.eq(false)).likes.count().gte(1)).orderBy(posts.id.asc()).get()),
        }));

        // Post 1's comments are by Ann and Bob, and carry three likes,
        // all of them on its approved comments.
        expect(counted).toEqual({ twoCommentingAuthors: [1], threeLikes: [1], oneLikeOnUnapproved: [] });
    });

    liveTest("a relation to the table itself, and a path back to the filtered table, each filter as they should", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-self");
        const categoryRepository = new CategoryRepository();
        const postRepository = new PostRepository();

        const filtered = await unitOfWork.inRequest(async () => ({
            withLeafChild: idsOf(await categoryRepository.query().whereHas(categoryRepository.relations.children.where(categories.name.eq("leaf"))).get()),
            childless: idsOf(await categoryRepository.query().whereDoesntHave(categoryRepository.relations.children).orderBy(categories.id.asc()).get()),
            backToTheirPost: idsOf(await postRepository.query().whereHas(postRepository.relations.comments.post).orderBy(posts.id.asc()).get()),
            withReplies: idsOf(await postRepository.query().whereHas(postRepository.relations.comments.replies).orderBy(posts.id.asc()).get()),
        }));

        expect(filtered).toEqual({ withLeafChild: [1], childless: [2, 3, 4], backToTheirPost: [1, 3], withReplies: [1] });
    });
});

describe("relation loads", () => {
    liveTest("a hasMany() and a belongsToMany() load in the related table's key order, over rows the server hands back out of it", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-order");
        const repository = new PostRepository();

        // Read with no ordering, the server hands the rows back as it stored them.
        expect((await harness.adminExecute("select id from voltis_live_rel_comments where post_id = 1")).rows).toEqual([
            { id: "3" }, { id: "1" }, { id: "2" }, { id: "6" },
        ]);
        expect((await harness.adminExecute("select tag_id from voltis_live_rel_post_tags where post_id = 1")).rows).toEqual([
            { tag_id: "2" }, { tag_id: "3" }, { tag_id: "1" },
        ]);
        expect((await harness.adminExecute("select id from voltis_live_rel_tags")).rows).toEqual([{ id: "3" }, { id: "1" }, { id: "2" }]);

        const loaded = await unitOfWork.inRequest(async () =>
        {
            const post = await repository.with(repository.relations.comments, repository.relations.tags).findOrFail(1);

            return { comments: idsOf(post.comments), tags: post.tags.map((tag) => tag.name) };
        });

        expect(loaded).toEqual({ comments: [1, 2, 3, 6], tags: ["first tag", "second tag", "third tag"] });
    });

    liveTest("retired rows are left out by every kind, and withTrashed() lets them in at its own level alone, a pivot's retired rows still linking nothing", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-retired");
        const repository = new PostRepository();
        const { author, comments: postComments, tags: postTags } = repository.relations;

        const loaded = await unitOfWork.inRequest(async () => ({
            liveComments: idsOf((await repository.with(postComments).findOrFail(2)).comments),
            everyComment: idsOf((await repository.with(postComments.withTrashed()).findOrFail(2)).comments),
            liveAuthor: (await repository.with(author).findOrFail(3)).author,
            anyAuthor: (await repository.with(author.withTrashed()).findOrFail(3)).author?.name ?? null,
            // Copied out: the loaded array is the request's own.
            tagsThroughRetiredPivot: [...(await repository.with(postTags.withTrashed()).findOrFail(2)).tags],
        }));

        expect(loaded).toEqual({ liveComments: [], everyComment: [4], liveAuthor: null, anyAuthor: "Cyd", tagsThroughRetiredPivot: [] });
    });

    liveTest("bigint() keys read as strings meet: an account past the numbers' safe range loads its sessions, in key order", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-bigint");
        const repository = new AccountRepository();

        const loaded = await unitOfWork.inRequest(async () =>
        {
            // findMany() hands rows back in key order, which the server
            // compares as numbers.
            const [small, large] = await repository.with(repository.relations.sessions).findMany(["9007199254740993", "2"]);

            return {
                large: { id: large?.id, sessions: idsOf(large?.sessions ?? []) },
                small: { id: small?.id, sessions: idsOf(small?.sessions ?? []) },
            };
        });

        expect(loaded).toEqual({
            large: { id: "9007199254740993", sessions: ["1", "2"] },
            small: { id: "2", sessions: ["3"] },
        });
    });

    liveTest("a reference the database does not enforce, pointing at no row, is refused with RelationIntegrityError, naming the relation and both tables", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-rel-integrity");
        const repository = new ReviewRepository();

        const outcome = await unitOfWork.inRequest(async () => ({
            loadedPost: (await repository.with(repository.relations.post).findOrFail(1)).post?.title ?? null,
            refusal: await FailureCapture.rejection(async () => await repository.with(repository.relations.post).findOrFail(2), RelationIntegrityError),
        }));

        expect(outcome.loadedPost).toBe("First");
        expect([outcome.refusal.relationName, outcome.refusal.tableName, outcome.refusal.relatedTableName]).toEqual([
            "post",
            "voltis_live_rel_reviews",
            "voltis_live_rel_posts",
        ]);
    });
});
