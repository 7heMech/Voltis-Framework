import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestOwnedObjectError } from "#voltis/modules/Database/Errors/RequestOwnedObjectError";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { RelationIntegrityError } from "#voltis/modules/Database/Errors/RelationIntegrityError";
import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { TransactionStreamOpenError } from "#voltis/modules/Database/Errors/TransactionStreamOpenError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "#voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "#voltis/modules/Database/Orm/Helpers/hasMany";
import { hasOne } from "#voltis/modules/Database/Orm/Helpers/hasOne";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { ResponseCycleError } from "#voltis/modules/Http/Errors/ResponseCycleError";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Identity } from "#voltis/modules/Domain/Identity";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RepositoryQuery } from "#voltis/modules/Database/Orm/Repositories/RepositoryQuery";
import type { MutableRow } from "#voltis/modules/Database/Orm/Types/MutableRow";
import type { RelationHandleFrom } from "#voltis/modules/Database/Orm/Types/RelationHandleFrom";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { FakeOrmDatabaseOptions, FakeOrmStatement } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a table repository loads the relations it declares: one query per
 * relation per level for every row read, with the related rows matched
 * by the keys the database stores and tracked as their own table's
 * rows, a row the request holds attached with its unsaved edits, which
 * never move it; every kind leaves retired related rows out unless the
 * handle asks with `withTrashed()`, a `belongsTo()` loading `null` for a
 * retired row; a dangling key — one no row holds, live or retired — is
 * refused rather than handed back as `null`; a narrowing runs inside
 * the batched query, and a load never asks for two sets of one
 * relation, nor for two different relations under one name on one
 * table's rows; `defaultWith` loads on every read; and a
 * relation-loaded row stages through its own table's repository.
 *
 * The fake answers a select by its first key comparison and evaluates
 * nothing else, so the soft-delete filter, ordering and narrowing are
 * pinned by the statement text.
 */

// users takes the option's shorthand, true; comments, below, names its column.
const users = table("users", { id: idPrimaryKey(), name: text(), ...softDeletes() }, { softDeletes: true });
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
    approved: boolean(),
    ...softDeletes(),
}, { softDeletes: "deletedAt" });
const tags = table("tags", { id: idPrimaryKey(), name: text(), ...softDeletes() }, { softDeletes: "deletedAt" });
const postTags = table("post_tags", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
    ...softDeletes(),
}, { softDeletes: "deletedAt" });
const profiles = table("profiles", { id: idPrimaryKey(), userId: foreignId((): ReferencedColumn => users.id), bio: text() });
// A plain bigint() column reads as a string, while the posts key reads as a number.
const audits = table("audits", { id: idPrimaryKey(), postId: bigint().references((): ReferencedColumn => posts.id), note: text() });
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
// A related table and a pivot on another connection than their owner's.
const remoteNotes = table("remote_notes", { id: idPrimaryKey(), postId: foreignId((): ReferencedColumn => posts.id), body: text() }, { connection: "archive" });
const archivedPostTags = table("archived_post_tags", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
}, { connection: "archive" });
// A tree: each category's parent is a category.
const categories = table("categories", {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => categories.id).nullable(),
});
// Invoices name their account by its unique code, not by its key.
const accounts = table("accounts", { id: idPrimaryKey(), code: text().unique(), name: text() });
const invoices = table("invoices", {
    id: idPrimaryKey(),
    accountCode: text().references((): ReferencedColumn => accounts.code),
    reference: text(),
});

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId, {
            profile: hasOne(profiles),
        }),
        editor: belongsTo(users, posts.editorId),
        comments: hasMany(comments, {
            author: belongsTo(users, comments.authorId),
        }),
        tags: belongsToMany(tags, postTags),
        audits: hasMany(audits),
    });
}

class DefaultedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        comments: hasMany(comments),
    });

    public readonly defaultWith = [this.relations.author];
}

/**
 * Posts whose `author` is the post's editor: a relation under the name
 * PostRepository and DefaultedPostRepository give the post's author.
 */
class EditedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.editorId, {
            profile: hasOne(profiles),
        }),
    });
}

/**
 * Posts whose relations take names an object's prototype carries, which
 * the merge of a load's handles holds as plain names like any other.
 * The cases below build loads of them and never run one.
 */
class PrototypeNamedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        constructor: belongsTo(users, posts.authorId),
        toString: hasMany(comments),
    });
}

/**
 * Posts whose prototype-named relations are other relations than
 * PrototypeNamedPostRepository's under the same names.
 */
class OtherPrototypeNamedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        constructor: belongsTo(users, posts.editorId),
    });
}

/**
 * One belongsTo() declaration, which each instance of the repository
 * below places with a relations() call of its own.
 */
const sharedAuthorDeclaration = belongsTo(users, posts.authorId);

class SharedDeclarationPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, { author: sharedAuthorDeclaration });
}

/** Posts whose `Author`, capitalised, is a name of its own beside `author`. */
class CapitalisedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        Author: belongsTo(users, posts.editorId),
    });
}

/**
 * Posts whose `defaultWith` loads the author with its profile declared
 * under it. Every instance declares these relations again, so two
 * instances hold two declarations of one relation.
 */
class ProfiledDefaultedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId, {
            profile: hasOne(profiles),
        }),
    });

    public readonly defaultWith = [this.relations.author];
}

/**
 * Posts whose `relations` is a getter, so every access declares the
 * relations anew and no two handles share a declaration.
 */
class GetterRelationsPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public get relations()
    {
        return relations(posts, {
            author: belongsTo(users, posts.authorId, {
                profile: hasOne(profiles),
            }),
        });
    }
}

/**
 * Posts whose author and editor are both users, so a user reached both
 * ways is one object. Under each, `posts` is a relation of its own — the
 * posts the user wrote, and the posts the user edited — while `profile`
 * is declared alike under both. Under the author, `edited` leads back to
 * posts whose own `author` follows the editor's key, a relation of its
 * own beside the post's `author`. The comments' authors hang from users
 * too, with a `profile` that is another kind of relation.
 */
class AuthoredAndEditedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId, {
            posts: hasMany(posts, posts.authorId),
            profile: hasOne(profiles),
            edited: hasMany(posts, posts.editorId, {
                author: belongsTo(users, posts.editorId),
            }),
        }),
        editor: belongsTo(users, posts.editorId, {
            posts: hasMany(posts, posts.editorId),
            profile: hasOne(profiles),
        }),
        comments: hasMany(comments, {
            author: belongsTo(users, comments.authorId, {
                profile: hasMany(profiles),
            }),
        }),
    });
}

/** The relations of AuthoredAndEditedPostRepository, with the author's posts loaded on every read. */
class DefaultAuthoredPostsRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId, {
            posts: hasMany(posts, posts.authorId),
        }),
        editor: belongsTo(users, posts.editorId, {
            posts: hasMany(posts, posts.editorId),
        }),
    });

    public readonly defaultWith = [this.relations.author.posts];
}

/**
 * A repository whose `defaultWith` lists two different relations named
 * `posts` on the rows of users: itself, the repository cannot read.
 */
class ConflictingDefaultsPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId, {
            posts: hasMany(posts, posts.authorId),
        }),
        editor: belongsTo(users, posts.editorId, {
            posts: hasMany(posts, posts.editorId),
        }),
    });

    public readonly defaultWith = [this.relations.author.posts, this.relations.editor.posts];
}

/** Categories whose parent declares the same relation again as its own `parent`. */
class TreeCategoryRepository extends TableRepository<typeof categories>
{
    protected readonly table = categories;

    public readonly relations = relations(categories, {
        parent: belongsTo(categories, categories.parentId, {
            parent: belongsTo(categories, categories.parentId),
        }),
    });
}

/** Categories whose parent's `parent` is a relation of another kind. */
class DivergentTreeCategoryRepository extends TableRepository<typeof categories>
{
    protected readonly table = categories;

    public readonly relations = relations(categories, {
        parent: belongsTo(categories, categories.parentId, {
            parent: hasMany(categories, categories.parentId),
        }),
    });
}

/** Posts whose related table and pivot are on the archive connection. */
class ArchiveLinkedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        remoteNotes: hasMany(remoteNotes),
        archivedTags: belongsToMany(tags, archivedPostTags),
    });
}

/** Posts whose author's posts lead back to them: an inverse relation. */
class InversePostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId, {
            posts: hasMany(posts, posts.authorId),
        }),
    });
}

/** Four levels below a post: its comments, their authors, the authors' profiles, and the profiles' users. */
class FourLevelPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        comments: hasMany(comments, {
            author: belongsTo(users, comments.authorId, {
                profile: hasOne(profiles, {
                    user: belongsTo(users, profiles.userId),
                }),
            }),
        }),
    });
}

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;

    public readonly relations = relations(users, {
        profile: hasOne(profiles),
    });
}

class CommentRepository extends TableRepository<typeof comments>
{
    protected readonly table = comments;
}

class ProfileRepository extends TableRepository<typeof profiles>
{
    protected readonly table = profiles;
}

class TagRepository extends TableRepository<typeof tags>
{
    protected readonly table = tags;
}

class PostTagRepository extends TableRepository<typeof postTags>
{
    protected readonly table = postTags;
}

/** Posts whose tags carry, nested under them, the posts each tag is linked to. */
class TagLinkedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        tags: belongsToMany(tags, postTags, {
            posts: belongsToMany(posts, postTags),
        }),
    });
}

/** Users whose posts carry their author again: an inverse relation through the posts' foreign key. */
class AuthoredUserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;

    public readonly relations = relations(users, {
        posts: hasMany(posts, posts.authorId, {
            author: belongsTo(users, posts.authorId),
        }),
    });
}

/** Posts whose comments carry their post again: an inverse relation through the comments' foreign key. */
class CommentedPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        comments: hasMany(comments, {
            post: belongsTo(posts, comments.postId),
        }),
    });
}

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
}

class InvoiceRepository extends TableRepository<typeof invoices>
{
    protected readonly table = invoices;

    public readonly relations = relations(invoices, {
        account: belongsTo(accounts, invoices.accountCode),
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

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/**
 * The fake for one case: posts 1 (by ann, edited by bob) and 2 (by bob,
 * no editor); post 1's comments stored out of key order, 12 then 11;
 * post 1 tagged blue then red, post 2 tagged red twice; ann's profile;
 * and an audit of post 1 whose key is stored as a string.
 */
function bindStoredPosts(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options)
        .hold("users", [{ id: 1, name: "ann", deleted_at: null }, { id: 2, name: "bob", deleted_at: null }])
        .hold("posts", [{ id: 1, title: "first", author_id: 1, editor_id: 2 }, { id: 2, title: "second", author_id: 2, editor_id: null }])
        .hold("comments", [
            { id: 12, post_id: 1, author_id: 1, body: "second comment", approved: false, deleted_at: null },
            { id: 11, post_id: 1, author_id: 2, body: "first comment", approved: true, deleted_at: null },
        ])
        .hold("tags", [{ id: 1, name: "red", deleted_at: null }, { id: 2, name: "blue", deleted_at: null }])
        .hold("post_tags", [
            { id: 1, post_id: 1, tag_id: 2, deleted_at: null },
            { id: 2, post_id: 1, tag_id: 1, deleted_at: null },
            { id: 3, post_id: 2, tag_id: 1, deleted_at: null },
            { id: 4, post_id: 2, tag_id: 1, deleted_at: null },
        ])
        .hold("profiles", [{ id: 1, user_id: 1, bio: "ann's profile" }])
        .hold("audits", [{ id: 1, post_id: "1", note: "reviewed" }]);

    boundDatabases.push(database);

    return database;
}

/** The connection the remote tables are on. */
const archiveConnection: FakeOrmDatabaseOptions["extraConnections"] = {
    archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" },
};

/** When the retired rows below were retired; the fake hands cells back undecoded. */
const RETIRED_AT = "2026-10-01 00:00:00+00";

/**
 * The stored posts, plus cat, a retired user, as the author of post 3
 * and of comment 13 on post 1; a retired comment 14 on post 1; and a
 * retired tag linked to post 1.
 */
function bindStoredPostsWithRetiredRows(): FakeOrmDatabase
{
    return bindStoredPosts()
        .hold("users", [{ id: 3, name: "cat", deleted_at: RETIRED_AT }])
        .hold("posts", [{ id: 3, title: "third", author_id: 3, editor_id: null }])
        .hold("comments", [
            { id: 13, post_id: 1, author_id: 3, body: "by a retired user", approved: true, deleted_at: null },
            { id: 14, post_id: 1, author_id: 1, body: "retired", approved: true, deleted_at: RETIRED_AT },
        ])
        .hold("tags", [{ id: 3, name: "retired tag", deleted_at: RETIRED_AT }])
        .hold("post_tags", [{ id: 5, post_id: 1, tag_id: 3, deleted_at: null }]);
}

/** The table each select read, in the order they were sent. */
function selectedTables(statements: readonly FakeOrmStatement[]): readonly (string | undefined)[]
{
    return statements
        .filter((statement) => statement.text.startsWith("select "))
        .map((statement) => /^select "([^"]+)"\./.exec(statement.text)?.[1]);
}

/** The one select that read `tableName`. */
function selectOf(database: FakeOrmDatabase, tableName: string): FakeOrmStatement
{
    const [statement, ...laterStatements] = database.statements().filter((candidate) => candidate.text.startsWith(`select "${tableName}".`));

    if (statement === undefined || laterStatements.length > 0)
    {
        throw new Error(`expected exactly one select of '${tableName}'`);
    }

    return statement;
}

async function failureOf(work: Promise<unknown>): Promise<unknown>
{
    return await work.then(() => null, (failure: unknown) => failure);
}

/**
 * The failure of a call that may throw where it is made, such as
 * `with()`, which builds its load at the call; `null` when it returns.
 */
async function failureOfCall(call: () => unknown): Promise<unknown>
{
    return await failureOf(Promise.resolve().then(call));
}

/**
 * The tables `work` selected from, in order, run in a request scope of
 * its own, so no row an earlier read tracked answers from memory.
 */
async function tablesSelectedBy(database: FakeOrmDatabase, work: () => Promise<unknown>): Promise<readonly (string | undefined)[]>
{
    const statementsBefore = database.statements().length;

    await runInTestRequestScope(work);

    return selectedTables(database.statements().slice(statementsBefore));
}

/**
 * A capturing logger for a case that reads the request-end report,
 * installed before the fake binds.
 */
function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

describe("loading relations with with()", () => {
    test("each relation level loads in one query for every row read, the nested one onto the rows just loaded", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const { author, comments: commentsRelation, tags: tagsRelation } = repository.relations;

        await runInTestRequestScope(async () =>
        {
            const [first, second] = await repository.with(author, commentsRelation.author, tagsRelation).findMany([1, 2]);

            expect([first?.author?.name, second?.author?.name]).toEqual(["ann", "bob"]);
            expect(first?.comments.map((comment) => [comment.body, comment.author?.name])).toEqual([
                ["second comment", "ann"],
                ["first comment", "bob"],
            ]);
            expect(second?.comments).toEqual([]);
            // Loaded relations are the row's own enumerable properties,
            // so a response serialises them with the row.
            expect(Object.keys(first ?? {}).filter((propertyName) => ["author", "comments", "tags"].includes(propertyName))).toEqual(["author", "comments", "tags"]);
        });

        expect(selectedTables(database.statements())).toEqual(["posts", "users", "comments", "users", "post_tags", "tags"]);
        // Every owner's key in one bind, each key once.
        expect(selectOf(database, "comments").parameters).toEqual([[1, 2]]);
    });

    test("a related row reached by two paths is one object, tracked as its own table's row, so its repository's find() answers without a query", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first, second] = await repository.with(repository.relations.comments.author, repository.relations.author).findMany([1, 2]);
            const statementsBefore = database.statements().length;
            const bob = await new UserRepository().find(2);

            expect(first?.comments[1]?.author as object).toBe(second?.author as object);
            expect(bob as object).toBe(second?.author as object);
            expect(database.statements().length).toBe(statementsBefore);
        });
    });

    test("a hasMany() asks for its rows in the related table's key order and keeps that order per row", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.comments).findOrFail(1);

            // The fake hands rows back as held, 12 then 11, so the order the
            // loader keeps is the query's, which the text asks to be by key.
            expect(post.comments.map((comment) => comment.id)).toEqual([12, 11]);
            expect(selectOf(database, "comments").text).toContain('order by "comments"."id" asc');
        });
    });

    test("a belongsToMany() lists each related row once, in the related query's order, however the pivot links them", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first, second] = await repository.with(repository.relations.tags).findMany([1, 2]);

            // Post 1's pivot rows link blue, then red; the related query
            // returned red, then blue, and that order wins.
            expect(first?.tags.map((tag) => tag.name)).toEqual(["red", "blue"]);
            // Post 2's two pivot rows both link red.
            expect(second?.tags.map((tag) => tag.name)).toEqual(["red"]);
            expect(selectOf(database, "post_tags").parameters).toEqual([[1, 2]]);
            // Three pivot rows link red, and each key is bound once.
            expect(selectOf(database, "tags").parameters).toEqual([[2, 1]]);
            expect(selectOf(database, "tags").text).toContain('order by "tags"."id" asc');
        });
    });

    test("a nullable belongsTo() is null for a null key, and a null key is never bound", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first, second] = await repository.with(repository.relations.editor).findMany([1, 2]);

            expect(first?.editor?.name).toBe("bob");
            expect(second?.editor).toBeNull();
            expect(selectOf(database, "users").parameters).toEqual([[2]]);
        });
    });

    test("a key read as a string meets the same key read as a number", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.audits).findOrFail(1);

            expect(post.audits.map((audit) => [audit.note, typeof audit.postId])).toEqual([["reviewed", "string"]]);
        });
    });

    test("a nested hasOne() loads one row or null under each parent", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first, second] = await repository.with(repository.relations.author.profile).findMany([1, 2]);

            expect(first?.author?.profile?.bio).toBe("ann's profile");
            expect(second?.author?.profile).toBeNull();
        });
    });

    test("relations nest four levels deep, one query per level, and a row reached at two levels is one object", async () => {
        const database = bindStoredPosts();
        const repository = new FourLevelPostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.comments.author.profile.user).findOrFail(1);
            const [annsComment, bobsComment] = post.comments;

            // Comment 12 is ann's, who has a profile; comment 11 is bob's, who has none.
            expect(annsComment?.author?.profile?.user?.name).toBe("ann");
            expect(annsComment?.author?.profile?.user).toBe(annsComment?.author);
            expect(bobsComment?.author?.profile).toBeNull();
        });

        expect(selectedTables(database.statements())).toEqual(["posts", "comments", "users", "profiles", "users"]);
    });

    test("no keys send no relation query: load() of no rows, a finder of no keys, a read that finds nothing, and rows whose keys are all null", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const noRows: readonly MutableRow<typeof posts>[] = [];

        await runInTestRequestScope(async () =>
        {
            expect(await repository.load(noRows, repository.relations.comments)).toEqual([]);
            expect(await repository.with(repository.relations.comments).findMany([])).toEqual([]);
            expect(database.statements()).toEqual([]);
            expect(await repository.query().where(posts.id.eq(99)).with(repository.relations.comments).get()).toEqual([]);

            // Post 2 has no editor, so its editor's key is null.
            expect((await repository.with(repository.relations.editor).findOrFail(2)).editor).toBeNull();
        });

        expect(selectedTables(database.statements())).toEqual(["posts", "posts"]);
    });

    test("a row handed to load() more than once is loaded once: its key bound once, its relation filled once", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first, second] = await repository.query().get() as readonly [MutableRow<typeof posts>, MutableRow<typeof posts>];
            const loaded = await repository.load([first, first, second, first], repository.relations.comments);

            expect(loaded.map((post) => post.id)).toEqual([1, 1, 2, 1]);
            expect(loaded[0]?.comments.map((comment) => comment.id)).toEqual([12, 11]);
        });

        expect(selectOf(database, "comments").parameters).toEqual([[1, 2]]);
    });

    test("a thousand rows load a relation in one query, every key in one = any($1) parameter", async () => {
        const database = bindStoredPosts().hold(
            "posts",
            Array.from({ length: 1000 }, (_, index) => ({ id: 1000 + index, title: `post ${index}`, author_id: 1, editor_id: null }))
        );
        const repository = new PostRepository();

        const loadedPosts = await repository.query().with(repository.relations.comments).get();
        const commentsSelect = selectOf(database, "comments");

        expect(loadedPosts).toHaveLength(1002);
        expect(commentsSelect.parameters).toHaveLength(1);
        expect(commentsSelect.parameters[0]).toHaveLength(1002);
        expect(commentsSelect.text).toContain('"comments"."post_id" = any($1)');
        expect(commentsSelect.text).not.toContain("$2");
    });

    test("a related table and a pivot on another connection are each read on their own connection", async () => {
        const database = bindStoredPosts({ extraConnections: archiveConnection })
            .hold("remote_notes", [{ id: 1, post_id: 1, body: "kept in the archive" }])
            .hold("archived_post_tags", [{ id: 1, post_id: 1, tag_id: 2 }]);
        const repository = new ArchiveLinkedPostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.remoteNotes, repository.relations.archivedTags).findOrFail(1);

            expect(post.remoteNotes.map((note) => note.body)).toEqual(["kept in the archive"]);
            expect(post.archivedTags.map((tag) => tag.name)).toEqual(["blue"]);
            expect(selectedTables(database.statementsOn("archive"))).toEqual(["remote_notes", "archived_post_tags"]);
            expect(selectedTables(database.statementsOn("primary"))).toEqual(["posts", "tags"]);
        });
    });

    test("a handle of another repository over the same table is taken, and loads that repository's relation, not this one's under the same name", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const editedRepository = new EditedPostRepository();

        await runInTestRequestScope(async () =>
        {
            // PostRepository's own author of post 1 is ann; the edited
            // repository's author is the post's editor, bob.
            const post = await repository.with(editedRepository.relations.author).findOrFail(1);
            const withComments = await repository.with(new DefaultedPostRepository().relations.comments).findOrFail(2);

            expect(post.author?.name).toBe("bob");
            expect(withComments.comments).toEqual([]);
        });

        expect(selectedTables(database.statements())).toEqual(["posts", "users", "posts", "comments"]);
        // The editor's key, 2, was bound, never the author's, 1.
        expect(selectOf(database, "users").parameters).toEqual([[2]]);
    });

    test("a hasOne() that finds several rows for one row is refused, naming the fix", async () => {
        bindStoredPosts().hold("profiles", [{ id: 2, user_id: 1, bio: "a second profile" }]);
        const repository = new UserRepository();

        const failure = await runInTestRequestScope(async () => await failureOf(repository.with(repository.relations.profile).findOrFail(1)));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain("the relation 'profile' is declared with hasOne(), but a row of 'users' has several rows in 'profiles'");
    });
});

describe("retired related rows", () => {
    test("a hasMany() and a belongsToMany() leave retired rows out in their query, the pivot's own included", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.with(repository.relations.comments, repository.relations.tags).findOrFail(1);
        });

        expect(selectOf(database, "comments").text).toContain('"comments"."deleted_at" is null');
        expect(selectOf(database, "post_tags").text).toContain('"post_tags"."deleted_at" is null');
        expect(selectOf(database, "tags").text).toContain('"tags"."deleted_at" is null');
    });

    test("a belongsTo() whose key holds a retired row loads null, and the retired row stays untracked", async () => {
        const database = bindStoredPostsWithRetiredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first, third] = await repository.with(repository.relations.author).findMany([1, 3]);
            const statementsBefore = database.statements().length;

            expect([first?.author?.name, third?.author]).toEqual(["ann", null]);

            // The retired row was set aside, never tracked: find()
            // answers from the identity map when it holds a row, so a
            // query here proves it holds none.
            await new UserRepository().find(3);

            expect(database.statements().length).toBe(statementsBefore + 1);
        });

        // One statement reads the live and retired rows together, so a
        // retired row is told apart from a missing one against one
        // snapshot; filtering them out in SQL would make a retired row
        // look missing, and refuse it.
        expect(selectedTables(database.statements())).toEqual(["posts", "users", "users"]);
        expect(database.statements()[1]?.text).not.toContain('"users"."deleted_at" is');
    });

    test("withTrashed() loads the retired row instead, tracked, and its type drops the null", async () => {
        const database = bindStoredPostsWithRetiredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.author.withTrashed()).findOrFail(3);

            // No optional chaining: withTrashed() typed the row as present.
            expect(post.author.name).toBe("cat");
            expect(database.engine.isTracked(post.author)).toBe(true);
        });
    });

    test("withTrashed() lets retired rows into its own relation alone: the relations nested under it still leave theirs out, and a pivot's retired rows still link nothing", async () => {
        const database = bindStoredPostsWithRetiredRows();
        const repository = new PostRepository();
        const allComments = repository.relations.comments.withTrashed();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(allComments, allComments.author, repository.relations.tags.withTrashed()).findOrFail(1);

            expect(selectOf(database, "comments").text).not.toContain('"comments"."deleted_at" is null');
            expect(selectOf(database, "tags").text).not.toContain('"tags"."deleted_at" is null');
            expect(selectOf(database, "post_tags").text).toContain('"post_tags"."deleted_at" is null');
            // Comment 13's author is retired: the nested belongsTo() hides it.
            expect(post.comments.map((comment) => [comment.id, comment.author?.name ?? null])).toEqual([
                [12, "ann"],
                [11, "bob"],
                [13, null],
                [14, "ann"],
            ]);
        });
    });

    test("a narrowed belongsTo() hides a retired row too, unless asked with withTrashed(), in either order", async () => {
        bindStoredPostsWithRetiredRows();
        const repository = new PostRepository();
        const namedCat = repository.relations.author.where(users.name.eq("cat"));

        await runInTestRequestScope(async () =>
        {
            // The fake evaluates no narrowing, so each select hands back
            // cat, and what each relation holds is the loader's choice.
            // Every load fills the one tracked post afresh, so each is
            // read before the next.
            const hidden = (await repository.with(namedCat).findOrFail(3)).author;
            const narrowedThenTrashed = (await repository.with(namedCat.withTrashed()).findOrFail(3)).author;
            const trashedThenNarrowed = (await repository.with(repository.relations.author.withTrashed().where(users.name.eq("cat"))).findOrFail(3)).author;

            expect(hidden).toBeNull();
            expect([narrowedThenTrashed?.name, trashedThenNarrowed?.name]).toEqual(["cat", "cat"]);
        });
    });

    test("one relation asked for both with and without its retired rows is refused before any SQL, naming its path", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const { author, comments: commentsRelation } = repository.relations;

        const plainThenTrashed = await failureOf(Promise.resolve().then(() => repository.with(author, author.withTrashed())));
        const nestedUnderTrashed = await failureOf(Promise.resolve().then(() => repository.with(commentsRelation.withTrashed().author, commentsRelation)));

        expect(plainThenTrashed).toBeInstanceOf(QueryBuildError);
        expect((plainThenTrashed as Error).message).toContain("with() asks for the relation 'author' both with and without its retired rows");
        expect((nestedUnderTrashed as Error).message).toContain("the relation 'comments' both with and without its retired rows");
        expect(database.statements()).toEqual([]);
    });

    test("handles that agree on withTrashed() merge, the nested one loading under its rows", async () => {
        const database = bindStoredPostsWithRetiredRows();
        const repository = new PostRepository();
        const author = repository.relations.author.withTrashed();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(author, author.profile).findOrFail(3);

            expect([post.author.name, post.author.profile]).toEqual(["cat", null]);
            expect(selectedTables(database.statements())).toEqual(["posts", "users", "profiles"]);
        });
    });

    test("asking for a defaultWith relation with its retired rows is refused, naming defaultWith", async () => {
        bindStoredPosts();
        const repository = new DefaultedPostRepository();

        const failure = await failureOf(Promise.resolve().then(() => repository.with(repository.relations.author.withTrashed())));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain("with or without its retired rows differently from the repository's defaultWith");
    });
});

describe("a belongsTo() whose key points at no row", () => {
    test("is refused with RelationIntegrityError, naming the relation's path and both tables", async () => {
        // users has the softDeletes option, so this also proves a key no
        // row holds, live or retired, is told apart from a retired one.
        bindStoredPosts().hold("comments", [{ id: 13, post_id: 1, author_id: 999, body: "orphaned", approved: true, deleted_at: null }]);
        const repository = new PostRepository();

        const failure = await runInTestRequestScope(async () => await failureOf(repository.with(repository.relations.comments.author).findOrFail(1)));

        expect(failure).toBeInstanceOf(RelationIntegrityError);
        expect([(failure as RelationIntegrityError).relationName, (failure as RelationIntegrityError).tableName, (failure as RelationIntegrityError).relatedTableName])
            .toEqual(["comments.author", "comments", "users"]);
    });

    test("is refused through a nullable key too, since the key the row holds names a row", async () => {
        const database = bindStoredPosts();
        database.hold("posts", [{ id: 3, title: "third", author_id: 1, editor_id: 999 }]);
        const repository = new PostRepository();

        const failure = await runInTestRequestScope(async () => await failureOf(repository.with(repository.relations.editor).findOrFail(3)));

        expect(failure).toBeInstanceOf(RelationIntegrityError);
    });

    test("is refused when a NOT NULL key holds null", async () => {
        bindStoredPosts().hold("comments", [{ id: 13, post_id: 2, author_id: null, body: "keyless", approved: true, deleted_at: null }]);
        const repository = new PostRepository();

        const failure = await runInTestRequestScope(async () => await failureOf(repository.with(repository.relations.comments.author).findOrFail(2)));

        expect(failure).toBeInstanceOf(RelationIntegrityError);
    });

    test("is null when the relation is narrowed, since its row need not match", async () => {
        const database = bindStoredPosts();
        database.hold("posts", [{ id: 3, title: "third", author_id: 999, editor_id: null }]);
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.author.where(users.name.eq("ann"))).findOrFail(3);

            expect(post.author).toBeNull();
        });
    });
});

describe("narrowing a relation", () => {
    test("runs the narrowing's condition inside the batched query, beside the keys", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.with(repository.relations.comments.where(comments.approved.eq(true))).findOrFail(1);
        });

        const commentsSelect = selectOf(database, "comments");

        expect(commentsSelect.text).toContain('"comments"."post_id" = any($1) and "comments"."approved" = $2');
        expect(commentsSelect.parameters).toEqual([[1], true]);
    });

    test("chained where() calls combine with AND", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.with(repository.relations.comments.where(comments.approved.eq(true)).where(comments.body.eq("first comment"))).findOrFail(1);
        });

        expect(selectOf(database, "comments").text).toContain('and "comments"."approved" = $2 and "comments"."body" = $3');
    });

    test("relations nested under a narrowed handle agree with it, and load under its rows", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const approved = repository.relations.comments.where(comments.approved.eq(true));

        await runInTestRequestScope(async () =>
        {
            await repository.with(approved, approved.author).findOrFail(1);
        });

        expect(selectedTables(database.statements())).toEqual(["posts", "comments", "users"]);
    });

    test("one relation narrowed two different ways is refused before any SQL, naming its path", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const approved = repository.relations.comments.where(comments.approved.eq(true));

        const failure = await runInTestRequestScope(async () => await failureOf(Promise.resolve().then(() => repository.with(approved, repository.relations.comments.author))));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain("with() asks for the relation 'comments' with two different narrowings");
        expect(database.statements()).toEqual([]);
    });

    test("two where() calls are two narrowings, even with the same condition", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        const failure = await failureOf(Promise.resolve().then(() => repository.with(
            repository.relations.comments.where(comments.approved.eq(true)),
            repository.relations.comments.where(comments.approved.eq(true))
        )));

        expect(failure).toBeInstanceOf(QueryBuildError);
    });

    test("narrowing a defaultWith relation differently is refused, naming defaultWith", async () => {
        bindStoredPosts();
        const repository = new DefaultedPostRepository();

        const failure = await failureOf(Promise.resolve().then(() => repository.with(repository.relations.author.where(users.name.eq("ann")))));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain("narrowed differently from the repository's defaultWith");
    });

    test("where() takes a condition over the related table alone, and refuses anything else", () => {
        bindStoredPosts();
        const repository = new PostRepository();

        // @ts-expect-error — a condition over another table is refused by the types too
        expect(() => repository.relations.comments.where(posts.title.eq("first"))).toThrow("also references 'posts'");
        // @ts-expect-error — not a condition at all
        expect(() => repository.relations.comments.where(true)).toThrow(QueryBuildError);
    });
});

describe("defaultWith", () => {
    test("loads on every read — a finder, a query, and a row the request already holds", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultedPostRepository();

        await runInTestRequestScope(async () =>
        {
            const found = await repository.find(1);
            const afterFind = database.statements();
            const [queried] = await repository.query().get();
            const afterQuery = database.statements().slice(afterFind.length);
            await repository.find(1);
            const afterHeldFind = database.statements().slice(afterFind.length + afterQuery.length);

            expect(selectedTables(afterFind)).toEqual(["posts", "users"]);
            expect(selectedTables(afterQuery)).toEqual(["posts", "users"]);
            expect(selectedTables(afterHeldFind)).toEqual(["users"]);
            expect(Reflect.get(found as object, "author")).toEqual(expect.objectContaining({ name: "ann" }));
            expect(Reflect.get(queried as object, "author")).toEqual(expect.objectContaining({ name: "ann" }));
        });
    });

    test("with() adds to the defaults, and a default named again loads once", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultedPostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.comments, repository.relations.author).findOrFail(1);

            expect([post.author?.name, post.comments.length]).toEqual(["ann", 2]);
            expect(selectedTables(database.statements())).toEqual(["posts", "users", "comments"]);
        });
    });

    test("an entry that is not a handle of the repository's own relations is refused, naming its position counted from 1", async () => {
        bindStoredPosts();

        class ForeignDefaultsRepository extends TableRepository<typeof posts>
        {
            protected readonly table = posts;

            public readonly relations = relations(posts, { author: belongsTo(users, posts.authorId) });

            public readonly defaultWith = [this.relations.author, new PostRepository().relations.author];
        }

        const failure = await failureOf(new ForeignDefaultsRepository().find(1));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        // The foreign handle is the list's second entry.
        expect((failure as Error).message).toContain("entry 2 of its defaultWith is not a handle of its own relations");
    });

    test("a defaultWith that is not a list is refused", async () => {
        bindStoredPosts();

        class UnlistedDefaultsRepository extends TableRepository<typeof posts>
        {
            protected readonly table = posts;

            public readonly relations = relations(posts, { author: belongsTo(users, posts.authorId) });

            public readonly defaultWith = this.relations.author;
        }

        const failure = await failureOf(new UnlistedDefaultsRepository().find(1));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain("its defaultWith is not a list");
    });

    test("load() refuses a default relation asked for differently before any SQL, saying the rows it is handed may hold the default already, while with() says every load includes it", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultedPostRepository();
        const narrowedAuthor = repository.relations.author.where(users.name.eq("ann"));
        const trashedAuthor = repository.relations.author.withTrashed();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);
            const statementsBefore = database.statements().length;
            const narrowedFailure = await failureOf(repository.load(post, narrowedAuthor));
            const trashedFailure = await failureOf(repository.load(post, trashedAuthor));

            expect(narrowedFailure).toBeInstanceOf(QueryBuildError);
            expect((narrowedFailure as Error).message).toContain(
                "load() asks for the relation 'author' narrowed differently from the repository's defaultWith, which every " +
                "read loads, so the rows load() is handed may hold it already, and its property holds one set of rows. " +
                "Load it as defaultWith does, or take it out of defaultWith."
            );
            expect(trashedFailure).toBeInstanceOf(QueryBuildError);
            expect((trashedFailure as Error).message).toContain(
                "load() asks for the relation 'author' with or without its retired rows differently from the repository's " +
                "defaultWith, which every read loads, so the rows load() is handed may hold it already"
            );
            expect(database.statements().length).toBe(statementsBefore);
        });

        const withFailure = await failureOfCall(() => repository.with(narrowedAuthor));

        expect((withFailure as Error).message).toContain(
            "with() asks for the relation 'author' narrowed differently from the repository's defaultWith, which every load " +
            "includes, and its property holds one set of rows."
        );
    });
});

/** How every refusal of two different relations ends. */
const SAMENESS_RULE =
    "Two relations are one only when they are the same kind, hang from the same table, relate the same table and are " +
    "declared with the same foreign key or pivot. Declare one of them under a name of its own.";

/**
 * A loaded relation fills the property named after it, and a row two
 * paths reach is one object inside a request, so one load holds one
 * relation under each name on each table's rows, wherever in the load it
 * sits. Relations are one when they are the same kind, hang from the same
 * table, relate the same table and are declared with the same foreign key
 * or pivot, however many `relations()` calls, repositories or instances
 * declare them; the load refuses two different ones rather than filling
 * the property with one of them. The types raise nothing here, since both
 * handles start from the repository's table.
 */
describe("two different relations under one name", () => {
    test("Regression: another repository's relation named like one of this repository's own is refused before any SQL, in either order, by with(), query().with(), a with() view and load()", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const ownAuthor = repository.relations.author;
        const editor = new EditedPostRepository().relations.author;

        const failures = [
            await failureOfCall(() => repository.with(ownAuthor, editor)),
            await failureOfCall(() => repository.with(editor, ownAuthor)),
            await failureOfCall(() => repository.query().with(ownAuthor, editor)),
            await failureOfCall(() => repository.query().with(editor, ownAuthor)),
            await failureOfCall(() => repository.with(ownAuthor).with(editor)),
            await failureOfCall(() => repository.with(editor).with(ownAuthor)),
            await failureOfCall(() => repository.with(ownAuthor).query().with(editor)),
        ];

        for (const failure of failures)
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as QueryBuildError).code).toBe("database-query-build-invalid");
            expect((failure as Error).message).toContain(
                `with() asks for two different relations named 'author', and the property they fill holds one set of rows. ${SAMENESS_RULE}`
            );
        }

        expect(database.statements()).toEqual([]);

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);
            const statementsBefore = database.statements().length;
            const loadFailures = [
                await failureOf(repository.load(post, ownAuthor, editor)),
                await failureOf(repository.load(post, editor, ownAuthor)),
            ];

            for (const failure of loadFailures)
            {
                expect(failure).toBeInstanceOf(QueryBuildError);
                expect((failure as Error).message).toContain(
                    "load() asks for two different relations named 'author', and the property they fill holds one set of rows."
                );
            }

            expect(database.statements().length).toBe(statementsBefore);
            expect(Object.hasOwn(post, "author")).toBe(false);
        });
    });

    test("Regression: another repository's relation under the name of a defaultWith relation is refused before any SQL, naming defaultWith, by with(), query().with() and a with() view", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultedPostRepository();
        const editor = new EditedPostRepository().relations.author;

        const failures = [
            await failureOfCall(() => repository.with(editor)),
            await failureOfCall(() => repository.query().with(editor)),
            await failureOfCall(() => repository.with(repository.relations.comments).with(editor)),
            await failureOfCall(() => repository.with(repository.relations.comments).query().with(editor)),
        ];

        for (const failure of failures)
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "with() asks for two different relations named 'author', and the property they fill holds one set of rows. " +
                `The repository's defaultWith names one of them, which every load includes. ${SAMENESS_RULE}`
            );
        }

        expect(database.statements()).toEqual([]);
    });

    test("load() refuses another repository's relation under the name of a defaultWith relation before any SQL, since the rows it is handed may hold the default already", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultedPostRepository();
        const editor = new EditedPostRepository().relations.author;

        // load() runs no defaults, but checks against them: the row it is
        // handed holds the default author already, ann, from its read.
        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);
            const statementsBefore = database.statements().length;
            const failure = await failureOf(repository.load(post, editor));

            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "load() asks for two different relations named 'author', and the property they fill holds one set of rows. " +
                "The repository's defaultWith names one of them, which every read loads, so the rows load() is handed may " +
                `hold it already. ${SAMENESS_RULE}`
            );
            expect(database.statements().length).toBe(statementsBefore);
            expect(Reflect.get(post, "author")).toEqual(expect.objectContaining({ name: "ann" }));
        });
    });

    test("a handle nested under another repository's relation is refused at the name the two share, through the call and against defaultWith", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const defaultedRepository = new DefaultedPostRepository();
        const editedRepository = new EditedPostRepository();

        const nestedInCall = await failureOfCall(() => repository.with(repository.relations.author.profile, editedRepository.relations.author));
        const nestedOtherInCall = await failureOfCall(() => repository.with(repository.relations.author, editedRepository.relations.author.profile));
        const nestedAgainstDefaults = await failureOfCall(() => defaultedRepository.with(editedRepository.relations.author.profile));

        expect(nestedInCall).toBeInstanceOf(QueryBuildError);
        expect((nestedInCall as Error).message).toContain("with() asks for two different relations named 'author', and the property they fill holds one set of rows.");
        expect(nestedOtherInCall).toBeInstanceOf(QueryBuildError);
        expect((nestedOtherInCall as Error).message).toContain("with() asks for two different relations named 'author', and the property they fill holds one set of rows.");
        expect(nestedAgainstDefaults).toBeInstanceOf(QueryBuildError);
        expect((nestedAgainstDefaults as Error).message).toContain("The repository's defaultWith names one of them, which every load includes.");
        expect(database.statements()).toEqual([]);
    });

    test("two different relations are refused as such before their narrowings or retired rows are compared, which only mentions of one relation can disagree on", async () => {
        bindStoredPosts();
        const repository = new PostRepository();
        const defaultedRepository = new DefaultedPostRepository();
        const editor = new EditedPostRepository().relations.author;

        const narrowedOther = await failureOfCall(() => repository.with(repository.relations.author, editor.where(users.name.eq("bob"))));
        const trashedOther = await failureOfCall(() => repository.with(repository.relations.author, editor.withTrashed()));
        const trashedAgainstDefaults = await failureOfCall(() => defaultedRepository.with(editor.withTrashed()));
        const narrowedAgainstDefaults = await failureOfCall(() => defaultedRepository.with(editor.where(users.name.eq("bob"))));

        for (const failure of [narrowedOther, trashedOther])
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain("with() asks for two different relations named 'author'");
            expect((failure as Error).message).not.toContain("narrowing");
            expect((failure as Error).message).not.toContain("retired rows");
        }

        for (const failure of [trashedAgainstDefaults, narrowedAgainstDefaults])
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain("with() asks for two different relations named 'author'");
            expect((failure as Error).message).toContain("The repository's defaultWith names one of them");
            expect((failure as Error).message).not.toContain("narrowed differently");
            expect((failure as Error).message).not.toContain("retired rows");
        }
    });

    test("names are matched exactly and held as plain names: prototype-named relations conflict and merge like any other, and a name differing only in case is a relation of its own", async () => {
        const database = bindStoredPosts();
        const repository = new PrototypeNamedPostRepository();
        const otherConstructor = new OtherPrototypeNamedPostRepository().relations.constructor;
        const { constructor: ownConstructor, toString: ownToString } = repository.relations;

        const conflict = await failureOfCall(() => repository.with(ownConstructor, otherConstructor));

        expect(conflict).toBeInstanceOf(QueryBuildError);
        expect((conflict as Error).message).toContain("with() asks for two different relations named 'constructor', and the property they fill holds one set of rows.");
        // The same relation twice merges: the view builds, and load() of
        // no rows sends nothing.
        expect(await failureOfCall(() => repository.with(ownConstructor, ownToString, ownConstructor, ownToString))).toBeNull();
        expect(await repository.load([], ownToString, ownToString)).toEqual([]);
        expect(database.statements()).toEqual([]);

        const postRepository = new PostRepository();
        const capitalisedAuthor = new CapitalisedPostRepository().relations.Author;
        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await postRepository.with(postRepository.relations.author, capitalisedAuthor).findOrFail(1);

            expect([post.author?.name, post.Author?.name]).toEqual(["ann", "bob"]);
        });

        expect(tables).toEqual(["posts", "users", "users"]);
    });
});

describe("the same relation, declared more than once", () => {
    test("Regression: another instance of the repository class declares the relation defaultWith loads again, so with() takes its handle as that relation and loads it once, with what is nested under the handle", async () => {
        const database = bindStoredPosts();
        const first = new ProfiledDefaultedPostRepository();
        const second = new ProfiledDefaultedPostRepository();

        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await first.with(second.relations.author.profile).findOrFail(1);

            expect([post.author?.name, post.author?.profile?.bio]).toEqual(["ann", "ann's profile"]);
        });

        expect(tables).toEqual(["posts", "users", "profiles"]);
        // The two instances do not share a declaration.
        expect(first.relations.author.$step.node).not.toBe(second.relations.author.$step.node);
    });

    test("Regression: load() takes another instance's handle, or another repository's, for a relation defaultWith loads, and loads it onto the rows", async () => {
        const database = bindStoredPosts();
        const first = new ProfiledDefaultedPostRepository();
        const second = new ProfiledDefaultedPostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await first.findOrFail(1);
            const statementsBefore = database.statements().length;
            const loaded = await first.load(post, second.relations.author.profile);
            const statementsAfterInstance = database.statements().length;
            const reloaded = await first.load(post, new PostRepository().relations.author);

            expect(loaded.author?.profile?.bio).toBe("ann's profile");
            expect(reloaded.author?.name).toBe("ann");
            expect(selectedTables(database.statements().slice(statementsBefore, statementsAfterInstance))).toEqual(["users", "profiles"]);
            expect(selectedTables(database.statements().slice(statementsAfterInstance))).toEqual(["users"]);
        });
    });

    test("Regression: a relations getter declares its relations anew on every access, and the handles of separate accesses are one relation", async () => {
        const database = bindStoredPosts();
        const repository = new GetterRelationsPostRepository();

        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(repository.relations.author, repository.relations.author.profile).findOrFail(1);

            expect([post.author?.name, post.author?.profile?.bio]).toEqual(["ann", "ann's profile"]);
        });

        expect(tables).toEqual(["posts", "users", "profiles"]);
        expect(repository.relations.author.$step.node).not.toBe(repository.relations.author.$step.node);
    });

    test("two instances of one repository class declare one relation, so their handles under one name load it once", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const sameClass = new PostRepository();

        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(repository.relations.author, sameClass.relations.author).findOrFail(1);

            expect(post.author?.name).toBe("ann");
        });

        expect(tables).toEqual(["posts", "users"]);
        expect(repository.relations.author.$step.node).not.toBe(sameClass.relations.author.$step.node);
    });

    test("two repositories that declare a relation alike declare one relation, so naming both loads it once, with what is nested under either", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        // Both are hasMany(comments) over comments.postId; PostRepository's
        // also declares the comments' authors under it.
        const otherComments = new DefaultedPostRepository().relations.comments;

        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(repository.relations.comments.author, otherComments).findOrFail(1);

            expect(post.comments.map((comment) => comment.author?.name)).toEqual(["ann", "bob"]);
        });

        expect(tables).toEqual(["posts", "comments", "users"]);
    });

    test("one declaration placed by two relations() calls is one relation, so naming both placements loads it once", async () => {
        const database = bindStoredPosts();
        const repository = new SharedDeclarationPostRepository();
        const otherPlacement = new SharedDeclarationPostRepository().relations.author;

        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(repository.relations.author, otherPlacement).findOrFail(1);

            expect(post.author?.name).toBe("ann");
        });

        // Both handles' relations come from the one belongsTo() value.
        expect(repository.relations.author.$step.node.relation).toBe(otherPlacement.$step.node.relation);
        expect(repository.relations.author.$step.node).not.toBe(otherPlacement.$step.node);
        expect(tables).toEqual(["posts", "users"]);
    });

    test("handles of one relation declared twice still have to ask for the same rows: a narrowed one and a plain one are refused for their narrowing, a retired-rows one and a plain one for their retired rows", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const otherInstance = new PostRepository();
        const approved = repository.relations.comments.where(comments.approved.eq(true));

        const narrowedAgainstPlain = await failureOfCall(() => repository.with(approved, otherInstance.relations.comments));
        const plainAgainstNarrowed = await failureOfCall(() => repository.with(otherInstance.relations.comments, approved));
        const trashedAgainstPlain = await failureOfCall(() => repository.with(repository.relations.comments.withTrashed(), otherInstance.relations.comments));

        for (const failure of [narrowedAgainstPlain, plainAgainstNarrowed])
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain("with() asks for the relation 'comments' with two different narrowings");
            expect((failure as Error).message).not.toContain("two different relations");
        }

        expect(trashedAgainstPlain).toBeInstanceOf(QueryBuildError);
        expect((trashedAgainstPlain as Error).message).toContain("with() asks for the relation 'comments' both with and without its retired rows");
        expect((trashedAgainstPlain as Error).message).not.toContain("two different relations");
        expect(database.statements()).toEqual([]);
    });

    test("the same relation named more than once still loads once, never refused: one handle twice, a handle and one nested under it, a default named again, another repository's handle and its nested one, two withTrashed() handles of one relation, and chained with() calls", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const defaultedRepository = new DefaultedPostRepository();
        const editor = new EditedPostRepository().relations.author;
        const { author } = repository.relations;

        expect(await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(author, author).findOrFail(1);

            expect(post.author?.name).toBe("ann");
        })).toEqual(["posts", "users"]);

        expect(await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(author.profile, author).findOrFail(1);

            expect(post.author?.profile?.bio).toBe("ann's profile");
        })).toEqual(["posts", "users", "profiles"]);

        expect(await tablesSelectedBy(database, async () =>
        {
            const post = await defaultedRepository.with(defaultedRepository.relations.author, defaultedRepository.relations.comments).findOrFail(1);

            expect([post.author?.name, post.comments.length]).toEqual(["ann", 2]);
        })).toEqual(["posts", "users", "comments"]);

        expect(await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(editor, editor.profile).findOrFail(1);

            expect([post.author?.name, post.author?.profile]).toEqual(["bob", null]);
        })).toEqual(["posts", "users", "profiles"]);

        expect(await tablesSelectedBy(database, async () =>
        {
            // Each withTrashed() call makes a handle of its own; both ask
            // for the one relation's rows the same way.
            const post = await repository.with(author.withTrashed(), author.withTrashed().profile).findOrFail(1);

            expect(post.author.profile?.bio).toBe("ann's profile");
        })).toEqual(["posts", "users", "profiles"]);

        expect(await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(author).with(author.profile).query().with(author).firstOrFail();

            expect(post.author?.profile?.bio).toBe("ann's profile");
        })).toEqual(["posts", "users", "profiles"]);

        expect(await tablesSelectedBy(database, async () =>
        {
            const post = await defaultedRepository.findOrFail(1);
            const loaded = await defaultedRepository.load(post, defaultedRepository.relations.author, defaultedRepository.relations.author);

            expect(loaded.author?.name).toBe("ann");
        })).toEqual(["posts", "users", "users"]);
    });
});

describe("two different relations under one name in two places of a load", () => {
    test("a user reached as author and as editor is one object, so the author's posts and the editor's posts, two relations named alike on the rows of users, are refused before any SQL, in either order, by with(), query().with(), a with() view and load()", async () => {
        const database = bindStoredPosts();
        const repository = new AuthoredAndEditedPostRepository();
        const { author, editor } = repository.relations;

        const authorFirst = [
            await failureOfCall(() => repository.with(author.posts, editor.posts)),
            await failureOfCall(() => repository.query().with(author.posts, editor.posts)),
            await failureOfCall(() => repository.with(author.posts).with(editor.posts)),
            await failureOfCall(() => repository.with(author.posts).query().with(editor.posts)),
        ];
        const editorFirst = [
            await failureOfCall(() => repository.with(editor.posts, author.posts)),
            await failureOfCall(() => repository.with(editor.posts).with(author.posts)),
        ];

        for (const failure of authorFirst)
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "with() asks for two different relations named 'posts' on the rows of 'users' ('author.posts' and " +
                `'editor.posts'), and the property they fill holds one set of rows. ${SAMENESS_RULE}`
            );
        }

        for (const failure of editorFirst)
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "with() asks for two different relations named 'posts' on the rows of 'users' ('editor.posts' and 'author.posts')"
            );
        }

        expect(database.statements()).toEqual([]);

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);
            const statementsBefore = database.statements().length;
            const failure = await failureOf(repository.load(post, author.posts, editor.posts));

            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "load() asks for two different relations named 'posts' on the rows of 'users' ('author.posts' and 'editor.posts')"
            );
            expect(database.statements().length).toBe(statementsBefore);
            expect(Object.hasOwn(post, "author")).toBe(false);
        });
    });

    test("a nested relation that shares a name with a different relation on the same table is refused wherever it sits: the posts an author edited carry an author of their own beside the post's", async () => {
        const database = bindStoredPosts();
        const repository = new AuthoredAndEditedPostRepository();

        const failure = await failureOfCall(() => repository.with(repository.relations.author.edited.author));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain(
            "with() asks for two different relations named 'author' on the rows of 'posts' ('author' and " +
            `'author.edited.author'), and the property they fill holds one set of rows. ${SAMENESS_RULE}`
        );
        expect(database.statements()).toEqual([]);
    });

    test("a call's relation that shares a name on the same table with a different defaultWith relation is refused, naming defaultWith, by with() and load()", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultAuthoredPostsRepository();
        const editorPosts = repository.relations.editor.posts;

        const withFailure = await failureOfCall(() => repository.with(editorPosts));

        expect(withFailure).toBeInstanceOf(QueryBuildError);
        expect((withFailure as Error).message).toContain(
            "with() asks for two different relations named 'posts' on the rows of 'users' ('author.posts' and " +
            "'editor.posts'), and the property they fill holds one set of rows. The repository's defaultWith names one of " +
            `them, which every load includes. ${SAMENESS_RULE}`
        );
        expect(database.statements()).toEqual([]);

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);
            const statementsBefore = database.statements().length;
            const loadFailure = await failureOf(repository.load(post, editorPosts));

            expect(loadFailure).toBeInstanceOf(QueryBuildError);
            expect((loadFailure as Error).message).toContain(
                "load() asks for two different relations named 'posts' on the rows of 'users' ('editor.posts' and " +
                "'author.posts'), and the property they fill holds one set of rows. The repository's defaultWith names one " +
                "of them, which every read loads, so the rows load() is handed may hold it already."
            );
            expect(database.statements().length).toBe(statementsBefore);
        });
    });

    test("a defaultWith that lists two different relations named alike on one table is refused at every read, saying defaultWith names both", async () => {
        const database = bindStoredPosts();
        const repository = new ConflictingDefaultsPostRepository();

        const failures = [
            await failureOfCall(() => repository.find(1)),
            await failureOfCall(() => repository.with()),
        ];

        for (const failure of failures)
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "with() asks for two different relations named 'posts' on the rows of 'users' ('author.posts' and " +
                "'editor.posts'), and the property they fill holds one set of rows. The repository's defaultWith names " +
                `both of them. ${SAMENESS_RULE}`
            );
        }

        expect(database.statements()).toEqual([]);
    });

    test("relations declared alike under two parents are no conflict, and load once under each, nor is a relation of the same name on the rows of another table", async () => {
        const database = bindStoredPosts();
        const repository = new AuthoredAndEditedPostRepository();
        const { author, editor } = repository.relations;
        const postRepository = new PostRepository();

        const tables = await tablesSelectedBy(database, async () =>
        {
            const post = await repository.with(author.profile, editor.profile).findOrFail(1);

            // Post 1 is ann's, edited by bob, who has no profile.
            expect([post.author?.profile?.bio, post.editor?.profile]).toEqual(["ann's profile", null]);
        });

        expect(tables).toEqual(["posts", "users", "profiles", "users", "profiles"]);
        // The post's author and its comments' authors fill the properties of posts and of comments.
        expect(await failureOfCall(() => postRepository.with(postRepository.relations.author, postRepository.relations.comments.author))).toBeNull();
    });

    test("a relation declared alike under itself is no conflict, and loads at each depth, while a different relation under its name is refused", async () => {
        const database = bindStoredPosts().hold("categories", [
            { id: 1, name: "root", parent_id: null },
            { id: 2, name: "middle", parent_id: 1 },
            { id: 3, name: "leaf", parent_id: 2 },
        ]);
        const repository = new TreeCategoryRepository();
        const divergentRepository = new DivergentTreeCategoryRepository();

        const tables = await tablesSelectedBy(database, async () =>
        {
            const leaf = await repository.with(repository.relations.parent.parent).findOrFail(3);

            expect([leaf.parent?.name, leaf.parent?.parent?.name]).toEqual(["middle", "root"]);
        });
        const statementsBefore = database.statements().length;
        const failure = await failureOfCall(() => divergentRepository.with(divergentRepository.relations.parent.parent));

        expect(tables).toEqual(["categories", "categories", "categories"]);
        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain(
            "with() asks for two different relations named 'parent' on the rows of 'categories' ('parent' and 'parent.parent')"
        );
        expect(database.statements().length).toBe(statementsBefore);
    });

    test("a conflict names the first mention to take the name, however many alike mentions follow it", async () => {
        const database = bindStoredPosts();
        const repository = new AuthoredAndEditedPostRepository();
        const { author, editor, comments: commentsRelation } = repository.relations;

        const failure = await failureOfCall(() => repository.with(author.profile, editor.profile, commentsRelation.author.profile));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain(
            "with() asks for two different relations named 'profile' on the rows of 'users' ('author.profile' and " +
            "'comments.author.profile')"
        );
        expect(database.statements()).toEqual([]);
    });
});

describe("what makes two relations one", () => {
    type PostsHandle = RelationHandleFrom<"posts">;
    type HandlePair = readonly [description: string, first: () => PostsHandle, second: () => PostsHandle];

    // Each relation is named `linked` on the rows of posts, declared by a
    // relations() call of its own, as two repositories would declare it.
    const differingRelations: readonly HandlePair[] = [
        [
            "a hasOne() and a hasMany() to the same table",
            () => relations(posts, { linked: hasOne(comments) }).linked,
            () => relations(posts, { linked: hasMany(comments) }).linked,
        ],
        [
            "relations to two different tables",
            () => relations(posts, { linked: hasMany(comments) }).linked,
            () => relations(posts, { linked: hasMany(audits) }).linked,
        ],
        [
            "belongsTo() relations over two different key columns",
            () => relations(posts, { linked: belongsTo(users, posts.authorId) }).linked,
            () => relations(posts, { linked: belongsTo(users, posts.editorId) }).linked,
        ],
        [
            "a hasMany() that names its foreign key and one that leaves it to the schema",
            () => relations(posts, { linked: hasMany(comments, comments.postId) }).linked,
            () => relations(posts, { linked: hasMany(comments) }).linked,
        ],
        [
            "belongsToMany() relations through two different pivots",
            () => relations(posts, { linked: belongsToMany(tags, postTags) }).linked,
            () => relations(posts, { linked: belongsToMany(tags, archivedPostTags) }).linked,
        ],
        [
            "a belongsToMany() and a hasMany() to the same table",
            () => relations(posts, { linked: belongsToMany(tags, postTags) }).linked,
            () => relations(posts, { linked: hasMany(tags) }).linked,
        ],
    ];

    const alikeRelations: readonly HandlePair[] = [
        [
            "belongsTo() relations over one key column",
            () => relations(posts, { linked: belongsTo(users, posts.authorId) }).linked,
            () => relations(posts, { linked: belongsTo(users, posts.authorId) }).linked,
        ],
        [
            "hasMany() relations that both leave the foreign key to the schema",
            () => relations(posts, { linked: hasMany(comments) }).linked,
            () => relations(posts, { linked: hasMany(comments) }).linked,
        ],
        [
            "hasMany() relations that both name one foreign key",
            () => relations(posts, { linked: hasMany(comments, comments.postId) }).linked,
            () => relations(posts, { linked: hasMany(comments, comments.postId) }).linked,
        ],
        [
            "belongsToMany() relations through one pivot",
            () => relations(posts, { linked: belongsToMany(tags, postTags) }).linked,
            () => relations(posts, { linked: belongsToMany(tags, postTags) }).linked,
        ],
        [
            "relations that differ only in what is nested under them",
            () => relations(posts, { linked: belongsTo(users, posts.authorId, { profile: hasOne(profiles) }) }).linked,
            () => relations(posts, { linked: belongsTo(users, posts.authorId) }).linked,
        ],
    ];

    test.each(differingRelations)("%s are two relations, so naming both under one name is refused before any SQL, in either order", async (_description, makeFirst, makeSecond) => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const first = makeFirst();
        const second = makeSecond();

        const failures = [
            await failureOfCall(() => repository.with(first, second)),
            await failureOfCall(() => repository.with(second, first)),
        ];

        for (const failure of failures)
        {
            expect(failure).toBeInstanceOf(QueryBuildError);
            expect((failure as Error).message).toContain(
                "with() asks for two different relations named 'linked', and the property they fill holds one set of rows."
            );
        }

        expect(database.statements()).toEqual([]);
    });

    test.each(alikeRelations)("%s are one relation, so naming both under one name is no conflict, in either order", async (_description, makeFirst, makeSecond) => {
        bindStoredPosts();
        const repository = new PostRepository();
        const first = makeFirst();
        const second = makeSecond();

        expect(await failureOfCall(() => repository.with(first, second))).toBeNull();
        expect(await failureOfCall(() => repository.with(second, first))).toBeNull();
    });

    test("a relation of the same name, kind, related table and key on the rows of another table is another relation, so with() takes both", async () => {
        bindStoredPosts();
        const repository = new PostRepository();
        const { author, comments: commentsRelation } = repository.relations;
        const hangingFromPosts = relations(posts, { linked: hasMany(comments) }).linked;
        const hangingFromUsers = relations(users, { linked: hasMany(comments) }).linked;

        expect(hangingFromPosts.$step.node.isSameRelationAs(hangingFromUsers.$step.node)).toBe(false);
        // The post's author and its comments' author fill the properties of different rows.
        expect(await failureOfCall(() => repository.with(author, commentsRelation.author))).toBeNull();
    });

    test("a key column of another table is never the same column, even under the same property name", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        // @ts-expect-error — the types refuse a belongsTo() over a column of another table, and loading it is refused too
        const misplaced = relations(posts, { author: belongsTo(users, comments.authorId) }).author;

        const failure = await failureOfCall(() => repository.with(repository.relations.author, misplaced));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain("with() asks for two different relations named 'author'");
        expect(database.statements()).toEqual([]);
    });
});

describe("load() and query().with()", () => {
    test("load() attaches in place and hands back the same rows, or the same one row", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.query().get();
            const loaded = await repository.load(rows, repository.relations.comments);
            const [firstRow] = rows;
            const single = await repository.load(firstRow as NonNullable<typeof firstRow>, repository.relations.author);

            expect(loaded as object).toBe(rows as object);
            expect(loaded.map((post) => post.comments.length)).toEqual([2, 0]);
            expect(single as object).toBe(firstRow as object);
            expect(single.author?.name).toBe("ann");
        });
    });

    test("load() of a row another request's unit of work holds is refused before any SQL, and attaches nothing to it", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        // The row one request read and kept, as a singleton's cache would.
        const owningStore = new RequestScopedInstanceStore();
        const cachedPost = await runInTestRequestScope(async () => await repository.findOrFail(1), { store: owningStore });
        const statementCountBefore = database.statements().length;

        const failure = await runInTestRequestScope(async () => await failureOf(repository.load(cachedPost, repository.relations.comments)));

        expect(failure).toBeInstanceOf(RequestOwnedObjectError);
        expect([(failure as RequestOwnedObjectError).reason, (failure as RequestOwnedObjectError).tableName]).toEqual(["other-request", "posts"]);
        expect(database.statements().length).toBe(statementCountBefore);
        // Asked in the request that owns it, the row holds no comments.
        expect(runInTestRequestScope(() => "comments" in cachedPost, { store: owningStore })).toBe(false);
    });

    test("outside any request scope, load() refuses a row a request holds with the row's own refusal, and loads a row read outside any scope, untracked", async () => {
        bindStoredPosts();
        const repository = new PostRepository();
        const requestsPost = await runInTestRequestScope(async () => await repository.findOrFail(1));

        const refusal = await failureOf(repository.load(requestsPost, repository.relations.comments));

        expect(refusal).toBeInstanceOf(RequestOwnedObjectError);
        expect((refusal as RequestOwnedObjectError).reason).toBe("outside-request");

        // A row read outside any scope is plain, and stays so with its comments.
        const untrackedPost = await repository.findOrFail(1);
        const loaded = await repository.load(untrackedPost, repository.relations.comments);

        expect(loaded.comments.length).toBe(2);
    });

    test("load() loads only the relations it names, never the defaults", async () => {
        const database = bindStoredPosts();
        const repository = new DefaultedPostRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.query().get();
            const statementsBefore = database.statements().length;

            await repository.load(rows, repository.relations.comments);

            expect(selectedTables(database.statements().slice(statementsBefore))).toEqual(["comments"]);
        });
    });

    test("query().with() loads onto the query's rows, and chained with() calls merge", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const [first] = await repository.query().with(repository.relations.author).where(posts.id.eq(1)).with(repository.relations.tags).get();

            expect([first?.author?.name, first?.tags.map((tag) => tag.name)]).toEqual(["ann", ["red", "blue"]]);
            expect(selectedTables(database.statements())).toEqual(["posts", "users", "post_tags", "tags"]);
        });
    });

    test("a row the request already holds still loads its relations afresh, replacing what the property held", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.find(1);
            Reflect.set(held as object, "comments", []);
            const statementsBefore = database.statements().length;
            const loaded = await repository.with(repository.relations.comments).find(1);

            expect(loaded as object).toBe(held as object);
            expect(loaded?.comments.length).toBe(2);
            expect(selectedTables(database.statements().slice(statementsBefore))).toEqual(["comments"]);
        });
    });

    test("each load replaces the relation on a row the request holds: a narrowed load replaces a full one, and a full load a narrowed one", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const approvedComments = repository.relations.comments.where(comments.approved.eq(true));

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.comments).findOrFail(1);

            expect(post.comments.map((comment) => comment.id)).toEqual([12, 11]);

            // The fake evaluates no narrowing, so the answer the server
            // gives the narrowed select, comment 11 alone, is scripted.
            database.reshapeAnswerToNextStatementContaining('"comments"."approved" = $', (answer) => ({
                ...answer,
                rows: answer.rows.filter((row) => row["c0"] === 11),
            }));

            const narrowed = await repository.with(approvedComments).findOrFail(1);

            expect(narrowed).toBe(post);
            expect(post.comments.map((comment) => comment.id)).toEqual([11]);

            await repository.with(repository.relations.comments).findOrFail(1);

            expect(post.comments.map((comment) => comment.id)).toEqual([12, 11]);
        });
    });

    test("a loaded relation is defined as the row's own property, so an accessor the row inherits under its name never runs", async () => {
        bindStoredPosts();
        const repository = new PostRepository();
        const accessorCalls: string[] = [];
        const inheritedAccessors: object = {};

        Object.defineProperty(inheritedAccessors, "author", {
            get: function(): unknown
            {
                accessorCalls.push("get");

                return undefined;
            },
            set: function(): void
            {
                accessorCalls.push("set");
            },
        });

        await runInTestRequestScope(async () =>
        {
            const [storedRow] = await repository.query().where(posts.id.eq(1)).get() as readonly [MutableRow<typeof posts>];
            const inheritingRow = Object.assign(Object.create(inheritedAccessors) as object, storedRow) as MutableRow<typeof posts>;
            const loaded = await repository.load(inheritingRow, repository.relations.author);

            expect(Object.hasOwn(inheritingRow, "author")).toBe(true);
            expect(loaded.author?.name).toBe("ann");
        });

        expect(accessorCalls).toEqual([]);
    });

    test("an aggregate repository's query refuses with() at runtime too", () => {
        bindStoredPosts();
        const query = new OrderRepository().query();

        // @ts-expect-error — a tier-2 query has no with()
        expect(() => query.with()).toThrow("with() loads relations, which only a table repository declares");
    });

    test("a scope typed with the query's two-argument form leaves a table repository's query loading relations: with() after pipe() or when() loads onto the scoped rows", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const firstPostOnly = (query: RepositoryQuery<typeof posts, MutableRow<typeof posts>>): RepositoryQuery<typeof posts, MutableRow<typeof posts>> =>
            query.where(posts.id.eq(1));

        await runInTestRequestScope(async () =>
        {
            const piped = await repository.query().pipe(firstPostOnly).with(repository.relations.author).get();
            const conditional = await repository.query().when(true, firstPostOnly).with(repository.relations.tags).get();

            expect(piped.map((post) => [post.id, post.author?.name])).toEqual([[1, "ann"]]);
            expect(conditional.map((post) => [post.id, post.tags.map((tag) => tag.name)])).toEqual([[1, ["red", "blue"]]]);
        });

        const postReads = database.statements().filter((statement) => statement.text.startsWith('select "posts".'));

        // Both reads carry the scope's filter, then load the relation asked for.
        expect(postReads.map((statement) => statement.text.includes('where "posts"."id" = $1'))).toEqual([true, true]);
        expect(selectedTables(database.statements())).toEqual(["posts", "users", "posts", "post_tags", "tags"]);
    });

    test("a scope lends an aggregate repository's query no relations: with() and whereHas() after it are refused at runtime, with nothing sent", () => {
        const database = bindStoredPosts();
        const referenced = (query: RepositoryQuery<typeof orders, Order>): RepositoryQuery<typeof orders, Order> => query.where(orders.reference.eq("R"));
        const piped = new OrderRepository().query().pipe(referenced);
        const conditional = new OrderRepository().query().when(true, referenced);
        const statementCountBefore = database.statements().length;

        // @ts-expect-error — a tier-2 query has no with(), scoped or not
        const loadRefusal = FailureCapture.thrown(() => piped.with(), QueryBuildError);
        // @ts-expect-error — nor whereHas(); no repository here declares a relation of orders, so the call passes one of posts, which its type refuses too
        const filterRefusal = FailureCapture.thrown(() => conditional.whereHas(new PostRepository().relations.comments), QueryBuildError);

        expect(loadRefusal.message).toContain("with() loads relations, which only a table repository declares");
        expect(filterRefusal.message).toContain("whereHas() filters by a relation, which only a table repository declares");
        expect(database.statements().length).toBe(statementCountBefore);
    });
});

describe("an inverse relation loaded back onto its own row", () => {
    test("inside a request scope it is the row itself, so response.json() refuses the cycle, naming its path", async () => {
        bindStoredPosts();
        const repository = new InversePostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.author.posts).findOrFail(1);
            const refusal = FailureCapture.thrown(() => new HttpResponse().json(post), ResponseCycleError);

            expect(post.author?.posts[0]).toBe(post);
            expect([refusal.path, refusal.referencedPath]).toEqual(["$.author.posts[0]", "$"]);
        });
    });

    test("outside any request scope each row is built afresh, so the same load holds no cycle and serialises", async () => {
        bindStoredPosts();
        const repository = new InversePostRepository();

        const post = await repository.with(repository.relations.author.posts).findOrFail(1);

        expect(post.author?.posts[0]).not.toBe(post);
        expect(post.author?.posts[0]?.id).toBe(1);
        expect(() => new HttpResponse().json(post)).not.toThrow();
    });
});

describe("relation loads inside a transaction", () => {
    test("run on the transaction's own connection, once the read's rows are back", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            await database.manager.connection().transaction(async () =>
            {
                await repository.with(repository.relations.comments).findOrFail(1);
            });
        });

        expect(database.statements().map((statement) => /^select "([^"]+)"\./.exec(statement.text)?.[1] ?? statement.text)).toEqual([
            "begin",
            "posts",
            "comments",
            "commit",
        ]);
    });

    test("are refused while a stream holds the transaction's session, before their select is sent, and the rows keep no relation", async () => {
        // A transaction runs one statement at a time, and a stream's
        // cursor stays open until it is closed, so a load beside it is
        // refused rather than queued behind an iteration that may never
        // end.
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const connection = database.manager.connection();

        await runInTestRequestScope(async () =>
        {
            await connection.transaction(async () =>
            {
                const rows = await repository.query().get();
                const stream = connection.from(posts).select(posts.id).stream({ batchSize: 1 });

                await stream.next();
                await FailureCapture.rejection(async () => await repository.load(rows, repository.relations.comments), TransactionStreamOpenError);

                expect(rows.map((row) => Object.hasOwn(row, "comments"))).toEqual([false, false]);

                await stream.close();
            });
        });

        expect(selectedTables(database.statements())).toEqual(["posts"]);
    });
});

describe("relation-loaded rows and the unit of work", () => {
    // A row with no value in its key column means the table in the
    // database lacks the key its declaration names, however the row is
    // read, so a load refuses it as a repository's own read does.
    test("a related row with no value in its key column is refused, inside a request scope and outside one, naming the loading repository and the related table", async () => {
        const database = bindStoredPosts().hold("comments", [
            { id: null, post_id: 2, author_id: 1, body: "stored without its key", approved: true, deleted_at: null },
        ]);
        const repository = new PostRepository();
        const loadComments = async (): Promise<unknown> => await repository.with(repository.relations.comments).findOrFail(2);

        const refusals = [
            await failureOf(loadComments()),
            await runInTestRequestScope(async () => await failureOf(loadComments())),
        ];

        for (const refusal of refusals)
        {
            expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
            expect((refusal as RepositoryDefinitionError).repositoryName).toBe("PostRepository");
            expect((refusal as Error).message).toContain("a row read from table 'comments' has no value in its primary-key column 'id'");
        }

        expect(selectedTables(database.statements()).filter((tableName) => tableName === "comments")).toHaveLength(2);
    });

    test("outside any request scope relations load untracked", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        const post = await repository.with(repository.relations.author).findOrFail(1);

        expect(database.engine.isTracked(post.author as object)).toBe(false);
    });

    test("a relation-loaded row stages and commits through its own table's repository", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.comments).findOrFail(1);
            const [firstComment] = post.comments;

            (firstComment as NonNullable<typeof firstComment>).body = "edited";
            new CommentRepository().stage(firstComment as NonNullable<typeof firstComment>);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['update "comments" set "body" = $1 where "comments"."id" = $2']);
    });

    test("a relation-loaded row changed and never staged is reported at request end", async () => {
        const transport = captureLogs();
        log().setLevel(LogLevel.DEBUG);
        bindStoredPosts();
        const repository = new PostRepository();
        const store = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.author).findOrFail(1);
            (post.author as NonNullable<typeof post.author>).name = "changed, never staged";
        }, { store: store });
        store.dispose({ outcome: "completed" });
        await log().flush();

        const warnings = transport.records().filter((record) => record.level === LogLevel.WARN);

        expect(warnings.map((record) => Reflect.get(record.context ?? {}, "changedObjectsByTable"))).toEqual([{ users: 1 }]);
    });

    test("related rows are read on the side the repository reads from, and a with() view keeps its relations when pinned", async () => {
        const database = bindStoredPosts({ withReadReplica: true });
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.write.with(repository.relations.author).findOrFail(1);
            const writeSides = database.statements().map((statement) => statement.side);
            const pinnedAfter = await repository.with(repository.relations.author).read.findOrFail(2);
            const readSides = database.statements().slice(writeSides.length).map((statement) => statement.side);

            expect(writeSides).toEqual([ConnectionSide.Write, ConnectionSide.Write]);
            expect(readSides).toEqual([ConnectionSide.Read, ConnectionSide.Read]);
            expect(pinnedAfter.author?.name).toBe("bob");
        });
    });

    test("pinning a with() view never changes the repository's own pinned view, in either order", async () => {
        const database = bindStoredPosts({ withReadReplica: true });
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            // The repository's own read view is built first here, then a
            // with() view is pinned, then the own view is read again.
            const ownReadView = repository.read;
            const pinnedWithView = repository.with(repository.relations.author).read;
            const statementsBefore = database.statements().length;
            const plainRow = await repository.read.findOrFail(1);
            const plainSelects = selectedTables(database.statements().slice(statementsBefore));
            const loadedRow = await pinnedWithView.findOrFail(2);

            expect(repository.read).toBe(ownReadView);
            expect(plainSelects).toEqual(["posts"]);
            expect(Object.hasOwn(plainRow, "author")).toBe(false);
            expect(loadedRow.author?.name).toBe("bob");
        });

        const freshRepository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            // A with() view pinned before the repository's own read view
            // exists must not become that view.
            await freshRepository.with(freshRepository.relations.author).read.findOrFail(1);
            const statementsBefore = database.statements().length;
            await freshRepository.read.findOrFail(2);

            expect(selectedTables(database.statements().slice(statementsBefore))).toEqual(["posts"]);
        });
    });
});

describe("a related row the request holds, with an unsaved edit to a key the load matches it by", () => {
    // A load selects related rows by what the database stores, so it
    // places each one by what the database stores too, and the relations
    // nested under it ask with its stored keys: the request's own object
    // for a row it holds is attached, unsaved edits and all, under the
    // row the database names. The fake answers every select from the
    // rows it holds, which no edit made in memory changes, as a
    // request's unsaved edits do not reach the database before a commit.

    test("Regression: a belongsTo() finds a held related row by the primary key it is stored under, so an edit to that key is never taken for a key pointing at no row", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await new UserRepository().findOrFail(1);
            ann.id = 99;

            const post = await repository.with(repository.relations.author).findOrFail(1);

            expect(post.author).toBe(ann);
            expect(ann.id).toBe(99);
        });

        // The post's own key was asked for, and the database answered with ann's row.
        expect(database.statements().at(-1)?.parameters).toEqual([[1]]);
    });

    test("Regression: a belongsTo() over a unique() column finds a held related row by the value the database stores there", async () => {
        bindStoredPosts()
            .hold("accounts", [{ id: 1, code: "ACME", name: "Acme" }, { id: 2, code: "GLOBEX", name: "Globex" }])
            .hold("invoices", [{ id: 1, account_code: "ACME", reference: "INV-1" }, { id: 2, account_code: "GLOBEX", reference: "INV-2" }]);
        const repository = new InvoiceRepository();

        await runInTestRequestScope(async () =>
        {
            const acme = await new AccountRepository().findOrFail(1);
            acme.code = "ACME-RENAMED";

            const [first, second] = await repository.with(repository.relations.account).findMany([1, 2]);

            expect(first?.account).toBe(acme);
            expect(first?.account.code).toBe("ACME-RENAMED");
            expect(second?.account.name).toBe("Globex");
        });
    });

    test("Regression: a hasOne() places a held related row under the row its stored foreign key names, so an edit to that key neither moves the row nor makes another row look as if it had several", async () => {
        bindStoredPosts().hold("profiles", [{ id: 2, user_id: 2, bio: "bob's profile" }]);
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const bobsProfile = await new ProfileRepository().findOrFail(2);
            bobsProfile.userId = 1;

            const [ann, bob] = await repository.with(repository.relations.profile).findMany([1, 2]);

            expect(ann?.profile?.bio).toBe("ann's profile");
            expect(bob?.profile).toBe(bobsProfile);
            expect(bobsProfile.userId).toBe(1);
        });
    });

    test("Regression: a hasMany() lists a held related row under the row its stored foreign key names, never dropping it from there or moving it to the row the edit names, and loads the relations nested under it onto it", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const secondComment = await new CommentRepository().findOrFail(12);
            secondComment.postId = 2;

            const [first, second] = await repository.with(repository.relations.comments.author).findMany([1, 2]);

            expect(first?.comments.map((comment) => comment.id)).toEqual([12, 11]);
            expect(first?.comments[0] as object).toBe(secondComment as object);
            expect(first?.comments[0]?.author?.name).toBe("ann");
            expect(second?.comments).toEqual([]);
            expect(secondComment.postId).toBe(2);
        });
    });

    test("every way to load places a held related row by its stored key: a finder's with(), one the identity map answers, query().with() and load()", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const secondComment = await new CommentRepository().findOrFail(12);
            secondComment.postId = 2;

            // Each load fills the one tracked post afresh, so each is read
            // before the next.
            const commentIdsByWay: (readonly number[])[] = [];

            commentIdsByWay.push((await repository.with(repository.relations.comments).findOrFail(1)).comments.map((comment) => comment.id));

            const statementsBefore = database.statements().length;

            // Post 1 is held from here on, so this finder answers from the
            // identity map and loads onto the held post.
            commentIdsByWay.push((await repository.with(repository.relations.comments).findOrFail(1)).comments.map((comment) => comment.id));

            expect(selectedTables(database.statements().slice(statementsBefore))).toEqual(["comments"]);

            const [queried] = await repository.query().where(posts.id.eq(1)).with(repository.relations.comments).get();
            commentIdsByWay.push(queried?.comments.map((comment) => comment.id) ?? []);

            const loaded = await repository.load(await repository.findOrFail(1), repository.relations.comments);
            commentIdsByWay.push(loaded.comments.map((comment) => comment.id));

            expect(commentIdsByWay).toEqual([[12, 11], [12, 11], [12, 11], [12, 11]]);
        });
    });

    test("Regression: a belongsToMany() links a held related row by the primary key it is stored under, in its place in the key order", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const red = await new TagRepository().findOrFail(1);
            red.id = 99;

            const [first, second] = await repository.with(repository.relations.tags).findMany([1, 2]);

            expect(first?.tags.map((tag) => tag.name)).toEqual(["red", "blue"]);
            expect(first?.tags[0]).toBe(red);
            expect(second?.tags.length).toBe(1);
            expect(second?.tags[0]).toBe(red);
            expect(red.id).toBe(99);
        });
    });

    test("Regression: an edit that copies another related row's key never takes that row's place, in a narrowed belongsTo(), which checks no key, as in a plain one", async () => {
        bindStoredPosts();
        const repository = new PostRepository();
        // The fake evaluates no narrowing; both users match this one anyway.
        const namedAuthor = repository.relations.author.where(users.name.isNotNull());

        await runInTestRequestScope(async () =>
        {
            const ann = await new UserRepository().findOrFail(1);
            ann.id = 2;

            // Every load fills the one tracked post afresh, so each load's
            // authors are read before the next.
            const [narrowedFirst, narrowedSecond] = (await repository.with(namedAuthor).findMany([1, 2])).map((post) => post.author);

            expect(narrowedFirst).toBe(ann);
            expect(narrowedSecond?.name).toBe("bob");

            const [plainFirst, plainSecond] = (await repository.with(repository.relations.author).findMany([1, 2])).map((post) => post.author);

            expect(plainFirst).toBe(ann);
            expect(plainSecond?.name).toBe("bob");
        });
    });

    test("an edit of any kind to a held related row's key leaves it under its stored row: null, NaN, another key's text, or the key deleted", async () => {
        bindStoredPosts().hold("comments", [
            { id: 15, post_id: 1, author_id: 1, body: "third comment", approved: true, deleted_at: null },
            { id: 16, post_id: 1, author_id: 2, body: "fourth comment", approved: true, deleted_at: null },
        ]);
        const repository = new PostRepository();
        const commentRepository = new CommentRepository();

        await runInTestRequestScope(async () =>
        {
            const nulled = await commentRepository.findOrFail(12);
            const notANumber = await commentRepository.findOrFail(11);
            const otherKeysText = await commentRepository.findOrFail(15);
            const keyless = await commentRepository.findOrFail(16);
            const heldComments: readonly object[] = [nulled, notANumber, otherKeysText, keyless];

            // Forced past the row's type, as untyped input can be.
            Reflect.set(nulled, "postId", null);
            notANumber.postId = Number.NaN;
            Reflect.set(otherKeysText, "postId", "2");
            Reflect.deleteProperty(keyless, "postId");

            const [first, second] = await repository.with(repository.relations.comments).findMany([1, 2]);

            // The fake hands rows back as held: 12, 11, then 15 and 16.
            expect(first?.comments.map((comment) => heldComments.indexOf(comment))).toEqual([0, 1, 2, 3]);
            expect(second?.comments).toEqual([]);
            expect(Object.hasOwn(keyless, "postId")).toBe(false);
        });
    });

    test("a held related row is placed where the database stores it at the load, even when that has moved since the request read it", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const secondComment = await new CommentRepository().findOrFail(12);

            // A write outside the unit of work has moved comment 12 to post
            // 2 since the request read it. The fake keeps what it holds, so
            // the database's answer is scripted; c0 is the comment's key and
            // c1 its post's.
            database.reshapeAnswerToNextStatementContaining('"comments"."post_id" = any', (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => (row["c0"] === 12 ? { ...row, c1: 2 } : row)),
            }));

            const [first, second] = await repository.with(repository.relations.comments).findMany([1, 2]);

            // Placed by the row the select matched, as a load of either post
            // alone would place it, never by the key the request last read.
            expect(first?.comments.map((comment) => comment.id)).toEqual([11]);
            expect(second?.comments.length).toBe(1);
            expect(second?.comments[0]).toBe(secondComment);
            // A load attaches the held row as it is, never refreshing it.
            expect(secondComment.postId).toBe(1);
        });
    });

    test("a held pivot row's unsaved edit links nothing differently: a belongsToMany() reads its pivot rows from the database", async () => {
        bindStoredPosts();
        const repository = new PostRepository();
        const pivotRepository = new PostTagRepository();

        await runInTestRequestScope(async () =>
        {
            // Post 1's link to blue, pointed at red, and its link to red,
            // moved to post 2.
            const blueLink = await pivotRepository.findOrFail(1);
            const redLink = await pivotRepository.findOrFail(2);
            blueLink.tagId = 1;
            redLink.postId = 2;

            const [first, second] = await repository.with(repository.relations.tags).findMany([1, 2]);

            expect(first?.tags.map((tag) => tag.name)).toEqual(["red", "blue"]);
            expect(second?.tags.map((tag) => tag.name)).toEqual(["red"]);
        });
    });

    test("the relations nested under a held related row load onto the held row itself, edits kept, for a belongsTo() and a belongsToMany() as for a hasMany()", async () => {
        bindStoredPosts();
        const postRepository = new PostRepository();
        const taggedRepository = new TagLinkedPostRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await new UserRepository().findOrFail(1);
            const red = await new TagRepository().findOrFail(1);
            ann.name = "ann, renamed and not yet saved";

            const post = await postRepository.with(postRepository.relations.author.profile).findOrFail(1);
            const tagged = await taggedRepository.with(taggedRepository.relations.tags.posts).findOrFail(1);

            expect(post.author as object).toBe(ann as object);
            expect(post.author?.name).toBe("ann, renamed and not yet saved");
            expect(post.author?.profile?.bio).toBe("ann's profile");
            expect(tagged.tags[0] as object).toBe(red as object);
            expect(tagged.tags[0]?.posts.map((linkedPost) => linkedPost.id)).toEqual([1, 2]);
        });
    });

    test("Regression: a belongsTo() nested under a held related row asks with the foreign key the row is stored under, so a user's posts' author is that user again", async () => {
        bindStoredPosts();
        const repository = new AuthoredUserRepository();

        await runInTestRequestScope(async () =>
        {
            // Post 1 is ann's in the database; the edit names bob.
            const firstPost = await new PostRepository().findOrFail(1);
            firstPost.authorId = 2;

            const [ann, bob] = await repository.with(repository.relations.posts.author).findMany([1, 2]);

            expect(ann?.posts.map((post) => [post.id, post.author?.name])).toEqual([[1, "ann"]]);
            expect(bob?.posts.map((post) => [post.id, post.author?.name])).toEqual([[2, "bob"]]);
            expect(ann?.posts[0] as object).toBe(firstPost as object);
            expect(ann?.posts[0]?.author as object).toBe(ann as object);
            expect(bob?.posts[0]?.author as object).toBe(bob as object);
            expect(firstPost.authorId).toBe(2);
        });
    });

    test("Regression: a belongsTo() nested under a held related row asks with the foreign key the row is stored under, so a post's comments' post is that post again", async () => {
        bindStoredPosts();
        const repository = new CommentedPostRepository();

        await runInTestRequestScope(async () =>
        {
            // Comment 12 is on post 1 in the database; the edit names post 2.
            const secondComment = await new CommentRepository().findOrFail(12);
            secondComment.postId = 2;

            const [first, second] = await repository.with(repository.relations.comments.post).findMany([1, 2]);

            expect(first?.comments.map((comment) => [comment.id, comment.post?.id])).toEqual([[12, 1], [11, 1]]);
            expect(second?.comments).toEqual([]);
            expect(first?.comments[0] as object).toBe(secondComment as object);
            expect(first?.comments.every((comment) => comment.post as object === first as object)).toBe(true);
        });
    });

    test("Regression: a held related row's foreign key edited to name no row never makes the belongsTo() nested under it look dangling: it asks with the key the row is stored under", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        const failure = await runInTestRequestScope(async () => await failureOf((async () =>
        {
            const secondComment = await new CommentRepository().findOrFail(12);
            secondComment.authorId = 999;

            const post = await repository.with(repository.relations.comments.author).findOrFail(1);

            expect(post.comments[0] as object).toBe(secondComment as object);
            expect(post.comments.map((comment) => comment.author?.name)).toEqual(["ann", "bob"]);
        })()));

        expect(failure).toBeNull();
        // Comment 12's stored author, 1, was asked for, never the edit's 999.
        expect(selectOf(database, "users").parameters).toEqual([[1, 2]]);
    });

    test("a hasOne() and a hasMany() nested under a held related row ask with the primary key the row is stored under", async () => {
        const database = bindStoredPosts();
        const postRepository = new PostRepository();
        const inverseRepository = new InversePostRepository();

        await runInTestRequestScope(async () =>
        {
            // Ann is user 1 in the database; the edit gives her the key 99.
            const ann = await new UserRepository().findOrFail(1);
            ann.id = 99;

            const post = await postRepository.with(postRepository.relations.author.profile).findOrFail(1);

            expect(post.author?.profile?.bio).toBe("ann's profile");
            expect(selectOf(database, "profiles").parameters).toEqual([[1]]);
            expect(post.author as object).toBe(ann as object);

            const inversePost = await inverseRepository.with(inverseRepository.relations.author.posts).findOrFail(1);

            expect(inversePost.author?.posts.map((authoredPost) => authoredPost.id)).toEqual([1]);
            expect(database.statements().at(-1)?.parameters).toEqual([[1]]);
            expect(inversePost.author as object).toBe(ann as object);
            expect(inversePost.author?.posts[0] as object).toBe(inversePost as object);
        });
    });

    test("a belongsToMany() nested under a held related row asks with the primary key the row is stored under", async () => {
        bindStoredPosts();
        const repository = new TagLinkedPostRepository();

        await runInTestRequestScope(async () =>
        {
            // Red is tag 1 in the database; the edit gives it the key 99.
            const red = await new TagRepository().findOrFail(1);
            red.id = 99;

            const post = await repository.with(repository.relations.tags.posts).findOrFail(1);

            expect(post.tags.map((tag) => [tag.name, tag.posts.map((linkedPost) => linkedPost.id)])).toEqual([["red", [1, 2]], ["blue", [1]]]);
            expect(post.tags[0] as object).toBe(red as object);
        });
    });
});
