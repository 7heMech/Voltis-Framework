import { afterEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "#voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "#voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How a table repository filters its rows by a relation: `whereHas()`,
 * `whereDoesntHave()`, and a handle's `exists()` and `count()` as
 * expressions. Each is a correlated subquery over the relation's
 * tables, read from the handle's last relation back to the row being
 * filtered, so `count()` counts the last relation's rows; a narrowing
 * runs inside its own level; every kind leaves retired rows out, as
 * its load does, unless the handle asks with `withTrashed()`; and a table
 * whose own name would hide a table the subquery must reach is read
 * under an alias. Filtering loads nothing.
 *
 * The fake does not evaluate subqueries, so these cases pin the
 * statement each filter sends; the live smoke checks what Postgres
 * makes of them.
 */

const users = table("users", { id: idPrimaryKey(), name: text(), ...softDeletes() }, { softDeletes: "deletedAt" });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });
const comments = table("comments", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    authorId: foreignId((): ReferencedColumn => users.id),
    parentId: foreignId((): ReferencedColumn => comments.id).nullable(),
    approved: boolean(),
    ...softDeletes(),
}, { softDeletes: "deletedAt" });
const likes = table("likes", { id: idPrimaryKey(), commentId: foreignId((): ReferencedColumn => comments.id) });
const tags = table("tags", { id: idPrimaryKey(), name: text() });
const postTags = table("post_tags", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
    ...softDeletes(),
}, { softDeletes: "deletedAt" });
const categories = table("categories", {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => categories.id).nullable(),
});
const remoteNotes = table("remote_notes", { id: idPrimaryKey(), postId: foreignId((): ReferencedColumn => posts.id) }, { connection: "archive" });
const archivedPostTags = table("archived_post_tags", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
}, { connection: "archive" });
// A pivot that is also its own related table: each link points at another link.
const links = table("links", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    linkedId: foreignId((): ReferencedColumn => links.id),
});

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
        remoteNotes: hasMany(remoteNotes),
        archivedTags: belongsToMany(tags, archivedPostTags),
        linkedLinks: belongsToMany(links, links),
        orphans: hasMany(categories),
    });
}

class CategoryRepository extends TableRepository<typeof categories>
{
    protected readonly table = categories;

    public readonly relations = relations(categories, {
        children: hasMany(categories, categories.parentId),
    });
}

class Order extends AggregateRoot<number>
{
    public static reconstitute(id: number): Order
    {
        return new Order(Identity.of(id));
    }
}

class OrderRepository extends AggregateRepository<typeof posts, Order>
{
    protected readonly table = posts;

    protected toDomain(row: InferRow<typeof posts>): Order
    {
        return Order.reconstitute(row.id);
    }

    protected toRow(_order: Order): InferInsert<typeof posts>
    {
        return { title: "T", authorId: 1 };
    }
}

const boundDatabases: FakeOrmDatabase[] = [];

function bindStoredPosts(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("posts", [{ id: 1, title: "first", author_id: 1 }, { id: 2, title: "second", author_id: 2 }])
        .hold("categories", [{ id: 1, name: "root", parent_id: null }]);

    boundDatabases.push(database);

    return database;
}

/** The one statement the fake ran, by its text. */
function onlyStatementText(database: FakeOrmDatabase): string
{
    const [statement, ...laterStatements] = database.statements();

    if (statement === undefined || laterStatements.length > 0)
    {
        throw new Error(`expected exactly one statement, saw ${database.statements().length}`);
    }

    return statement.text;
}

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

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("whereHas() and whereDoesntHave()", () => {
    test("whereHas() keeps the rows a related row exists for: one correlated EXISTS, the related table's retired rows left out, nothing loaded", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.query().whereHas(repository.relations.comments).get();
            const statementText = onlyStatementText(database);

            expect(statementText).toContain('from "posts" where exists (select ');
            expect(statementText).toContain('from "comments" where "comments"."post_id" = "posts"."id" and "comments"."deleted_at" is null)');
            expect(rows.map((row) => Object.hasOwn(row, "comments"))).toEqual([false, false]);
        });
    });

    test("whereDoesntHave() is the same subquery under NOT EXISTS", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () => await repository.query().whereDoesntHave(repository.relations.comments).get());

        expect(onlyStatementText(database)).toContain('from "posts" where not exists (select ');
    });

    test("a narrowing runs inside the relation's own subquery", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
            await repository.query().whereHas(repository.relations.comments.where(comments.approved.eq(true))).get());

        expect(onlyStatementText(database)).toContain('from "comments" where "comments"."approved" = $1 and "comments"."post_id" = "posts"."id"');
        expect(database.statements()[0]?.parameters).toEqual([true]);
    });

    test("a belongsTo() leaves its related table's retired rows out like every kind, as its load does, unless asked with withTrashed()", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const { author } = repository.relations;

        await runInTestRequestScope(async () =>
        {
            await repository.query().whereHas(author).get();
            await repository.query().whereHas(author.withTrashed()).get();
        });

        const [liveOnly, withRetired] = database.statements().map((statement) => statement.text);

        expect(liveOnly).toContain('from "users" where "users"."id" = "posts"."author_id" and "users"."deleted_at" is null)');
        expect(withRetired).toContain('from "users" where "users"."id" = "posts"."author_id")');
    });

    test("withTrashed() lets retired rows into its own level alone, and a pivot's retired rows still link nothing", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.query().where(repository.relations.comments.withTrashed().author.count().gte(2)).get();
            await repository.query().whereHas(repository.relations.tags.withTrashed()).get();
        });

        const [nestedCount, pivotFilter] = database.statements().map((statement) => statement.text);

        // The comments level takes retired comments; the users level
        // after it still counts live authors only.
        expect(nestedCount).toContain(
            'from "comments" where "comments"."post_id" = "posts"."id" and "users"."id" = "comments"."author_id") and ' +
            '"users"."deleted_at" is null) >= $1'
        );
        expect(pivotFilter).toContain('"post_tags"."post_id" = "posts"."id" and "post_tags"."deleted_at" is null)');
    });

    test("a belongsToMany() row counts when a live pivot row links it", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () => await repository.query().whereHas(repository.relations.tags).get());

        expect(onlyStatementText(database)).toContain(
            'from "tags" where exists (select ' +
            '"post_tags"."id" as "id", "post_tags"."post_id" as "postId", "post_tags"."tag_id" as "tagId", ' +
            '"post_tags"."deleted_at" as "deletedAt" from "post_tags" where "post_tags"."tag_id" = "tags"."id" and ' +
            '"post_tags"."post_id" = "posts"."id" and "post_tags"."deleted_at" is null)'
        );
    });

    test("anything but a handle of the query's table is refused before any SQL, never echoing the value", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const categoryRelations = new CategoryRepository().relations;

        const failures = [
            await failureOf(() => repository.query().whereHas("a secret-looking string" as never)),
            await failureOf(() => repository.query().whereDoesntHave(categoryRelations.children as never)),
        ];

        expect(failures.map((failure) => failure instanceof QueryBuildError)).toEqual([true, true]);
        expect((failures[0] as Error).message).toContain("whereHas() takes relation handles from a repository's relations");
        expect((failures[0] as Error).message).not.toContain("secret-looking");
        expect((failures[1] as Error).message).toContain("whereDoesntHave() on a repository of 'posts' takes relations that start from 'posts'");
        expect(database.statements()).toEqual([]);
    });

    test("an aggregate repository's query refuses them at runtime too", async () => {
        bindStoredPosts();
        const relationsOfPosts = new PostRepository().relations;

        const failure = await failureOf(() =>
            // @ts-expect-error — a tier-2 query has no whereHas()
            new OrderRepository().query().whereHas(relationsOfPosts.comments));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain("whereHas() filters by a relation, which only a table repository declares");
    });
});

describe("a handle's exists() and count()", () => {
    test("count() of a nested handle counts its last relation's rows: the outermost subquery reads the last table, and the levels before it nest inside", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
            await repository.query().where(repository.relations.comments.author.count().gte(2)).get());

        const statementText = onlyStatementText(database);

        expect(statementText).toContain('from "posts" where (select count(*) as "count" from "users" where exists (select ');
        expect(statementText).toContain(
            'from "comments" where "comments"."post_id" = "posts"."id" and "users"."id" = "comments"."author_id" and ' +
            '"comments"."deleted_at" is null) and "users"."deleted_at" is null) >= $1'
        );
    });

    test("a narrowing on an inner level stays on that level", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
            await repository.query().where(repository.relations.comments.where(comments.approved.eq(true)).likes.count().eq(3)).get());

        const statementText = onlyStatementText(database);

        expect(statementText).toContain('(select count(*) as "count" from "likes" where exists (select ');
        expect(statementText).toContain('from "comments" where "comments"."approved" = $1 and "comments"."post_id" = "posts"."id" and "likes"."comment_id" = "comments"."id"');
    });

    test("exists() is an expression: it takes or() beside a column condition", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
            await repository.query().where(repository.relations.comments.exists().or(posts.title.eq("fourth"))).get());

        expect(onlyStatementText(database)).toMatch(/ where exists \(select .*\) or "posts"\."title" = \$1$/);
    });

    test("count() is never null: it compares without a COALESCE", () => {
        bindStoredPosts();
        const repository = new PostRepository();

        expect(repository.relations.comments.count().isNeverNull).toBe(true);
        expect(repository.relations.comments.exists().isNeverNull).toBe(true);
    });
});

describe("a table read under an alias", () => {
    test("a relation from a table to itself reads the related rows under an alias, and checks its narrowing by primary key under the table's own name", async () => {
        const database = bindStoredPosts();
        const repository = new CategoryRepository();

        await runInTestRequestScope(async () =>
            await repository.query().whereHas(repository.relations.children.where(categories.name.eq("leaf"))).get());

        expect(onlyStatementText(database)).toContain(
            'from "categories" as "voltis_relation_1" where exists (select "categories"."id" as "id", ' +
            '"categories"."name" as "name", "categories"."parent_id" as "parentId" from "categories" where ' +
            '"categories"."id" = "voltis_relation_1"."id" and "categories"."name" = $1) and ' +
            '"voltis_relation_1"."parent_id" = "categories"."id")'
        );
    });

    test("a path back to the filtered table reads that level under an alias, so the innermost level still reaches the filtered row", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () => await repository.query().whereHas(repository.relations.comments.post).get());

        const statementText = onlyStatementText(database);

        expect(statementText).toContain('from "posts" as "voltis_relation_2" where exists (select ');
        expect(statementText).toContain('from "comments" where "comments"."post_id" = "posts"."id" and "voltis_relation_2"."id" = "comments"."post_id"');
    });

    test("a level whose table is the next level's own reads under an alias, so the next level's rows stay reachable", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () => await repository.query().whereHas(repository.relations.comments.replies).get());

        const statementText = onlyStatementText(database);

        expect(statementText).toContain('from "comments" where exists (select ');
        expect(statementText).toContain(
            'from "comments" as "voltis_relation_1" where "voltis_relation_1"."post_id" = "posts"."id" and ' +
            '"comments"."parent_id" = "voltis_relation_1"."id"'
        );
        // The read filter follows the table under its alias.
        expect(statementText).toContain('"voltis_relation_1"."deleted_at" is null');
    });

    test("a level read under an alias and asked with withTrashed() keeps its retired rows, and judges its narrowing over every row it kept", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();
        const approvedWithRetired = repository.relations.comments.where(comments.approved.eq(true)).withTrashed();

        await runInTestRequestScope(async () => await repository.query().whereHas(approvedWithRetired.replies).get());

        const statementText = onlyStatementText(database);

        // The subquery checking the narrowing by primary key must not
        // drop the retired rows the level kept.
        expect(statementText).toContain('from "comments" where "comments"."id" = "voltis_relation_1"."id" and "comments"."approved" = $1)');
        expect(statementText).not.toContain('"voltis_relation_1"."deleted_at" is null');
        // The replies level, asked without withTrashed(), keeps its filter.
        expect(statementText).toMatch(/"comments"\."parent_id" = "voltis_relation_1"\."id"\) and "comments"\."deleted_at" is null/);
    });

    test("a pivot whose own name is a side's reads under an alias", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        await runInTestRequestScope(async () => await repository.query().whereHas(repository.relations.linkedLinks).get());

        expect(onlyStatementText(database)).toContain(
            'from "links" where exists (select "voltis_relation_pivot_1"."id" as "id", ' +
            '"voltis_relation_pivot_1"."post_id" as "postId", "voltis_relation_pivot_1"."linked_id" as "linkedId" ' +
            'from "links" as "voltis_relation_pivot_1" where "voltis_relation_pivot_1"."linked_id" = "links"."id" and ' +
            '"voltis_relation_pivot_1"."post_id" = "posts"."id")'
        );
    });
});

describe("relation filters the query cannot run", () => {
    test("a relation over a table on another connection is refused before any SQL, naming both connections", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        const failure = await failureOf(() => repository.query().whereHas(repository.relations.remoteNotes));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain(
            "whereHas() filters by the relation 'remoteNotes' inside the query over 'posts', on connection 'primary', and " +
            "its table 'remote_notes' is on 'archive'"
        );
        expect(database.statements()).toEqual([]);
    });

    test("a pivot on another connection is refused the same way", async () => {
        bindStoredPosts();
        const repository = new PostRepository();

        const failure = await failureOf(() => repository.query().whereHas(repository.relations.archivedTags));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain("its table 'archived_post_tags' is on 'archive'");
    });

    test("a relation the schema does not support is refused when the filter is built, naming the repository once it has been used", async () => {
        const database = bindStoredPosts();
        const repository = new PostRepository();

        const failure = await failureOf(() => repository.query().whereHas(repository.relations.orphans));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as RepositoryDefinitionError).repositoryName).toBe("PostRepository");
        expect((failure as Error).message).toContain("the relation 'orphans' — 'categories' has no foreign key to 'posts'");
        expect(database.statements()).toEqual([]);
    });

    test("built before its repository's first use, the refusal names the relations declaration instead", () => {
        bindStoredPosts();

        const failure = (() =>
        {
            try
            {
                new PostRepository().relations.orphans.exists();
            }
            catch (error)
            {
                return error;
            }

            return null;
        })();

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as RepositoryDefinitionError).repositoryName).toBe("relations(posts, …)");
    });
});
