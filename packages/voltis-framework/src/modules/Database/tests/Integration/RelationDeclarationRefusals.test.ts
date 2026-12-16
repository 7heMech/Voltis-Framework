import { afterEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "#voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "#voltis/modules/Database/Orm/Helpers/hasMany";
import { hasOne } from "#voltis/modules/Database/Orm/Helpers/hasOne";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { foreignKey } from "#voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * Which relation declarations a table repository refuses, and when. A
 * relation's foreign keys are worked out from the schema the first
 * time a read asks for it, and a declaration the schema does not
 * support is refused then, before any SQL, with
 * `RepositoryDefinitionError` naming the relation and the fix; the
 * names a relation may not take, and a `relations` field that is not
 * what `relations()` makes, are refused at the repository's first
 * read. `with()` and `load()` refuse what is not a handle of the
 * repository's table with `QueryBuildError`, before any SQL and
 * without echoing the value.
 */

let teamThunkCalls = 0;

const users = table("users", { id: idPrimaryKey(), name: text() });
const teams = table("teams", { id: idPrimaryKey(), name: text() });
const posts = table("posts", {
    id: idPrimaryKey(),
    title: text(),
    authorId: foreignId((): ReferencedColumn => users.id),
    editorId: foreignId((): ReferencedColumn => users.id).nullable(),
    teamId: foreignId((): ReferencedColumn =>
    {
        teamThunkCalls += 1;

        return teams.id;
    }),
    reviewerId: integer(),
});
const comments = table("comments", { id: idPrimaryKey(), postId: foreignId((): ReferencedColumn => posts.id), body: text() });
const keyless = table("keyless", { postId: foreignId((): ReferencedColumn => posts.id), note: text() });
const pairs = table("pairs", { left: integer(), right: integer(), label: text() }, { primaryKey: ["left", "right"] });
const pairNotes = table("pair_notes", {
    id: idPrimaryKey(),
    pairLeft: integer(),
    pairRight: integer(),
    note: text(),
}, { foreignKeys: (t) => [foreignKey(t.pairLeft, t.pairRight).references(() => [pairs.left, pairs.right])] });
const doubled = table("doubled", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
}, { foreignKeys: (t) => [foreignKey(t.postId).references(() => [posts.id]).name("doubled_post_again_fkey")] });
const follows = table("follows", {
    id: idPrimaryKey(),
    followerId: foreignId((): ReferencedColumn => users.id),
    followeeId: foreignId((): ReferencedColumn => users.id),
});
const tags = table("tags", { id: idPrimaryKey(), name: text() });
const loosePivot = table("loose_pivot", { id: idPrimaryKey(), postId: foreignId((): ReferencedColumn => posts.id), tagName: text() });
const doublePivot = table("double_pivot", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    originalPostId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
});

/**
 * A table repository over posts with the given relations, read once to
 * surface what they declare.
 */
function postRepositoryWith<Declared extends object>(declared: () => Declared): TableRepository<typeof posts> & { readonly relations: Declared }
{
    class DeclaredPostRepository extends TableRepository<typeof posts>
    {
        protected readonly table = posts;

        public readonly relations = declared();
    }

    return new DeclaredPostRepository();
}

/** What `work` throws or rejects with, or `null` when it succeeds. */
async function failureOf(work: () => Promise<unknown> | unknown): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (failure)
    {
        return failure;
    }

    return null;
}

/**
 * What asking for `relationName` through a fresh repository refuses, by
 * message: refused with `RepositoryDefinitionError` by `with()` itself,
 * before the read sends any SQL.
 */
async function refusalOfLoading(database: FakeOrmDatabase, declared: () => object, relationName: string): Promise<string>
{
    const repository = postRepositoryWith(declared);
    const handle: unknown = Reflect.get(repository.relations, relationName);
    const failure = await failureOf(() => repository.with(handle as never).find(1));

    expect(failure).toBeInstanceOf(RepositoryDefinitionError);
    expect(database.statements()).toEqual([]);

    return (failure as Error).message;
}

const boundDatabases: FakeOrmDatabase[] = [];

function bindPosts(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("posts", [{ id: 1, title: "first", author_id: 1, editor_id: null, team_id: 1, reviewer_id: 1 }])
        .hold("teams", [{ id: 1, name: "core" }]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    teamThunkCalls = 0;
});

describe("a belongsTo() the schema does not support", () => {
    test("over a column that is not the owner's own is refused, naming the column and the owner", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, {
            // A JavaScript caller's mistake, which the types refuse.
            author: belongsTo(users, comments.postId as unknown as typeof posts.authorId),
        }), "author");

        expect(message).toContain("the relation 'author' — its column 'comments.postId' is not a column of 'posts'");
    });

    test("over a column with no foreign key to the related table is refused", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { reviewer: belongsTo(users, posts.reviewerId) }), "reviewer");

        expect(message).toContain("its column 'reviewerId' has no foreign key to 'users'");
    });

    test("over a column whose foreign key points at another table is refused the same way", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { team: belongsTo(users, posts.teamId) }), "team");

        expect(message).toContain("its column 'teamId' has no foreign key to 'users'");
    });

    test("over a column with two foreign keys to the related table is refused", async () => {
        bindPosts();

        class DoubledRepository extends TableRepository<typeof doubled>
        {
            protected readonly table = doubled;

            public readonly relations = relations(doubled, { post: belongsTo(posts, doubled.postId) });
        }

        const repository = new DoubledRepository();
        const failure = await failureOf(() => repository.with(repository.relations.post).find(1));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain("its column 'postId' has several foreign keys to 'posts'");
    });
});

describe("a hasOne() or hasMany() the schema does not support", () => {
    test("whose related table has no foreign key to the owner is refused", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { tags: hasMany(tags) }), "tags");

        expect(message).toContain("'tags' has no foreign key to 'posts'");
    });

    test("whose related table has several foreign keys to the owner, none named, is refused, listing their columns", async () => {
        bindPosts();

        class UserRepository extends TableRepository<typeof users>
        {
            protected readonly table = users;

            public readonly relations = relations(users, { posts: hasMany(posts) });
        }

        const repository = new UserRepository();
        const failure = await failureOf(() => repository.with(repository.relations.posts).find(1));

        expect((failure as Error).message).toContain("'posts' has several foreign keys to 'users' ('authorId'; 'editorId'), and the relation names none of them");
        expect((failure as Error).message).toContain("passing its column to hasMany()");
    });

    test("naming a column of another table is refused", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, {
            // A JavaScript caller's mistake, which the types refuse.
            comments: hasMany(comments, posts.authorId as unknown as typeof comments.postId),
        }), "comments");

        expect(message).toContain("its column 'posts.authorId' is not a column of 'comments', the related table");
    });

    test("naming a column with no foreign key to the owner is refused", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { loose: hasOne(loosePivot, loosePivot.tagName) }), "loose");

        expect(message).toContain("its column 'tagName' has no foreign key to 'posts'");
    });
});

describe("a foreign key the relation cannot follow", () => {
    test("over several columns is refused, naming the constraint", async () => {
        bindPosts();

        class PairRepository extends TableRepository<typeof pairs>
        {
            protected readonly table = pairs;

            public readonly relations = relations(pairs, { notes: hasMany(pairNotes) });
        }

        const repository = new PairRepository();
        const failure = await failureOf(() => repository.with(repository.relations.notes).find({ left: 1, right: 2 }));

        expect((failure as Error).message).toContain("the foreign key it follows, 'pair_notes_pair_left_pair_right_fkey', spans several columns");
    });
});

describe("a belongsToMany() pivot the schema does not support", () => {
    test("without exactly one foreign key to each side is refused, counting each side's", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { tags: belongsToMany(tags, loosePivot) }), "tags");

        expect(message).toContain("its pivot 'loose_pivot' has 1 foreign key to 'posts' and 0 foreign keys to 'tags'");
    });

    test("with two foreign keys to one side is refused too", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { tags: belongsToMany(tags, doublePivot) }), "tags");

        expect(message).toContain("its pivot 'double_pivot' has 2 foreign keys to 'posts' and 1 foreign key to 'tags'");
    });

    test("joining a table to itself is refused", async () => {
        bindPosts();

        class UserRepository extends TableRepository<typeof users>
        {
            protected readonly table = users;

            public readonly relations = relations(users, { followers: belongsToMany(users, follows) });
        }

        const repository = new UserRepository();
        const failure = await failureOf(() => repository.with(repository.relations.followers).find(1));

        expect((failure as Error).message).toContain("its pivot 'follows' joins 'users' to itself");
    });
});

describe("a related table without a primary key", () => {
    test("is refused, since the rows a relation loads are tracked by their key, naming both ways to declare one", async () => {
        const database = bindPosts();

        const message = await refusalOfLoading(database, () => relations(posts, { notes: hasMany(keyless) }), "notes");

        expect(message).toContain("its related table 'keyless' declares no primary key");
        expect(message).toContain("Declare one with .primaryKey() on a column, or the table's primaryKey option for a composite key.");
    });
});

describe("working out a relation's foreign keys", () => {
    test("happens once per relation: a later load reads no foreign key again", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(posts, { team: belongsTo(teams, posts.teamId) }));

        await repository.with(repository.relations.team).find(1);
        const callsAfterFirstLoad = teamThunkCalls;
        await repository.with(repository.relations.team).find(1);

        expect(callsAfterFirstLoad).toBeGreaterThan(0);
        expect(teamThunkCalls).toBe(callsAfterFirstLoad);
    });

    test("is refused again on each load when it cannot stand, never remembered as resolved", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(posts, { tags: hasMany(tags) }));

        const first = await failureOf(() => repository.with(repository.relations.tags).find(1));
        const second = await failureOf(() => repository.with(repository.relations.tags).find(1));

        expect([first, second].map((failure) => failure instanceof RepositoryDefinitionError)).toEqual([true, true]);
    });
});

describe("names a relation may not take", () => {
    test.each([
        ["where", "a handle's method"],
        ["withTrashed", "a handle's method"],
        ["onlyTrashed", "kept for a handle's method"],
        ["exists", "a handle's method"],
        ["count", "a handle's method"],
        ["$author", "a $-prefixed name"],
        ["__proto__", "the prototype key"],
    ])("'%s' (%s) is refused at the repository's first read", async (relationName) => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(posts, { [relationName]: belongsTo(users, posts.authorId) } as never));

        const failure = await failureOf(() => repository.find(1));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain(`the relation '${relationName}' takes a name relation handles keep for themselves`);
    });

    test("the name of a column of the table it hangs from is refused, at any level", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(posts, {
            comments: hasMany(comments, { body: belongsTo(posts, comments.postId) } as never),
        }));

        const failure = await failureOf(() => repository.find(1));

        expect((failure as Error).message).toContain("the relation 'comments.body' takes the name of a column of 'comments'");
    });

    test("a value not declared with a relation helper is refused", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(posts, { author: "users" } as never));

        const failure = await failureOf(() => repository.find(1));

        expect((failure as Error).message).toContain("the relation 'author' is not declared with belongsTo(), hasOne(), hasMany() or belongsToMany()");
    });
});

describe("a relations field that is not what relations() makes", () => {
    test("is refused at the repository's first read", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => ({ author: belongsTo(users, posts.authorId) }));

        const failure = await failureOf(() => repository.find(1));

        expect((failure as Error).message).toContain("its relations field does not hold relations made with relations()");
    });

    test("declared over another table is refused", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(comments, { post: belongsTo(posts, comments.postId) }));

        const failure = await failureOf(() => repository.find(1));

        expect((failure as Error).message).toContain("its relations are declared for another table than its own");
    });
});

describe("what with() and load() take", () => {
    test("anything but a relation handle is refused before any SQL, naming its kind and never its value", async () => {
        const database = bindPosts();
        const repository = postRepositoryWith(() => relations(posts, { author: belongsTo(users, posts.authorId) }));

        const refusals = ["a secret-looking string", null, { relation: "author" }].map((value) =>
        {
            try
            {
                repository.with(value as never);
            }
            catch (failure)
            {
                expect(failure).toBeInstanceOf(QueryBuildError);

                return (failure as Error).message;
            }

            return null;
        });

        expect(refusals.map((message) => message?.split("was handed ")[1])).toEqual([
            "a value of type string",
            "null",
            "an object that is not a relation handle",
        ]);
        expect(refusals.some((message) => message?.includes("secret-looking") === true)).toBe(false);
        expect(database.statements()).toEqual([]);
    });

    test("a handle whose relations start from another table is refused, naming both tables", async () => {
        bindPosts();
        const repository = postRepositoryWith(() => relations(posts, { author: belongsTo(users, posts.authorId) }));
        const commentRelations = relations(comments, { post: belongsTo(posts, comments.postId) });

        const rows = await repository.query().get();

        await expect(repository.load(rows, commentRelations.post as never))
            .rejects.toThrow("load() on a repository of 'posts' takes relations that start from 'posts', and was handed the relation 'post', which starts from 'comments'");
    });
});
