import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { LockOutsideTransactionError } from "@voltis/modules/Database/Errors/LockOutsideTransactionError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { RedactionSentinels } from "@voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * A table repository's narrowed query: each filter changes the
 * statement the query sends, and nothing else — every call returns a
 * new query — and each finishing call hands back the repository's
 * tracked rows, so a row read through a query is the object a finder
 * returns for it in the same request. `count()` and `exists()` hand
 * back a number and a boolean, and track nothing.
 *
 * The fake evaluates only a select's first key comparison and its
 * limit, so the filters are pinned by the statements sent, and what
 * Postgres makes of them is the live tier's.
 */

const articles = table(
    "articles",
    { id: idPrimaryKey(), title: text(), status: text(), ...timestamps(), ...softDeletes() },
    { softDeletes: true, timestamps: true }
);
const memos = table("memos", { id: idPrimaryKey(), body: text() });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
}

class MemoRepository extends TableRepository<typeof memos>
{
    protected readonly table = memos;
}

class ArticleMissingError extends Error
{
    public constructor()
    {
        super("No such article.");
        this.name = "ArticleMissingError";
    }
}

/** An article repository whose key finders throw the application's own error, counting each time it is asked for one. */
class OwnErrorArticleRepository extends ArticleRepository
{
    public notFoundErrorsBuilt: number = 0;

    protected override notFoundError(_key: RepositoryKey<typeof articles>, _statementText: string): Error
    {
        this.notFoundErrorsBuilt += 1;

        return new ArticleMissingError();
    }
}

/** The query an article repository hands out, which every filter takes and returns. */
type ArticleQuery = ReturnType<ArticleRepository["query"]>;

const boundDatabases: FakeOrmDatabase[] = [];

/** A fresh fake per case, holding three live articles, so every statement a case reads is its own. */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold("articles", [
        articleRow(1, "First", "published"),
        articleRow(2, "Second", "draft"),
        articleRow(3, "Third", "published"),
    ]);

    boundDatabases.push(database);

    return database;
}

function articleRow(id: number, title: string, status: string): DatabaseRow
{
    return { id: id, title: title, status: status, created_at: null, updated_at: null, deleted_at: null };
}

/** A statement a case sent, as text and parameters. */
type SentStatement = { readonly text: string; readonly parameters: readonly unknown[] };

/** The statements a case sent that read `tableName`. */
function readsOf(database: FakeOrmDatabase, tableName: string): readonly SentStatement[]
{
    return database.statements()
        .filter((statement) => statement.text.includes(`from "${tableName}"`))
        .map((statement) => ({ text: statement.text, parameters: statement.parameters }));
}

/** The one statement a case sent that read the articles table. */
function onlyArticleRead(database: FakeOrmDatabase): SentStatement
{
    const reads = readsOf(database, "articles");

    expect(reads).toHaveLength(1);

    return reads[0] as SentStatement;
}

/** The ORDER BY clause of a statement, or `null` when it orders nothing. */
function orderingOf(statementText: string): string | null
{
    return / order by (.*?)(?: limit \$\d+| offset \$\d+| for .*)?$/.exec(statementText)?.[1] ?? null;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a repository query's filters, each pinned by the statement it sends", () => {
    test("every call returns a new query: a filter added to a derived query leaves the query it came from as it was", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const base = repository.query();
            const filtered = base.where(articles.status.eq("draft"));

            expect(filtered).not.toBe(base);

            await base.get();
        });

        expect(onlyArticleRead(database).text).not.toContain('"articles"."status" = $');
    });

    test("pipe() applies a reusable scope, and the query its function returns is the one the call hands back", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const published = (query: ArticleQuery): ArticleQuery => query.where(articles.status.eq("published"));

        await runInTestRequestScope(async () => await repository.query().pipe(published).get());

        const read = onlyArticleRead(database);

        expect(read.text).toContain('where "articles"."status" = $1');
        expect(read.parameters).toEqual(["published"]);

        const otherQuery = repository.query().limit(1);

        expect(repository.query().pipe(() => otherQuery)).toBe(otherQuery);
    });

    test("when() applies its callback for true, and for false skips it without calling it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        let callbackCalls = 0;
        const draftsOnly = (query: ArticleQuery): ArticleQuery =>
        {
            callbackCalls += 1;

            return query.where(articles.status.eq("draft"));
        };

        await runInTestRequestScope(async () =>
        {
            await repository.query().when(true, draftsOnly).get();
            await repository.query().when(false, draftsOnly).get();
        });

        const [applied, skipped] = readsOf(database, "articles");

        expect(callbackCalls).toBe(1);
        expect(applied?.text).toContain('"articles"."status" = $1');
        expect(skipped?.text).not.toContain('"articles"."status" = $');
    });

    test("unless() is when()'s mirror: it applies its callback for false, and for true skips it without calling it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        let callbackCalls = 0;
        const draftsOnly = (query: ArticleQuery): ArticleQuery =>
        {
            callbackCalls += 1;

            return query.where(articles.status.eq("draft"));
        };

        await runInTestRequestScope(async () =>
        {
            await repository.query().unless(false, draftsOnly).get();
            await repository.query().unless(true, draftsOnly).get();
        });

        const [applied, skipped] = readsOf(database, "articles");

        expect(callbackCalls).toBe(1);
        expect(applied?.text).toContain('"articles"."status" = $1');
        expect(skipped?.text).not.toContain('"articles"."status" = $');
    });

    // A condition is never a truthiness test: when(teamId, …) with a team
    // id of 0 would silently skip.
    test.each<[string, unknown, string]>([
        ["the number 0", 0, "number"],
        ["the number 1", 1, "number"],
        ["the string 'false', which is truthy", "false", "string"],
        ["null", null, "null"],
        ["undefined", undefined, "undefined"],
    ])("when() and unless() refuse %s with QueryBuildError, naming the kind and pointing at the presence forms, before any SQL", async (_description, condition, kindName) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const whenRefusal = FailureCapture.thrown(() => repository.query().when(condition as boolean, (query) => query), QueryBuildError);
        const unlessRefusal = FailureCapture.thrown(() => repository.query().unless(condition as boolean, (query) => query), QueryBuildError);

        expect(whenRefusal.message).toContain(`when() takes a boolean — received ${kindName}`);
        expect(unlessRefusal.message).toContain(`unless() takes a boolean — received ${kindName}`);
        expect(whenRefusal.message).toContain("whenPresent() / whenAbsent()");
        expect(database.statements()).toEqual([]);
    });

    test("a refused condition's message names its kind and never its value", () => {
        bindDatabase();
        const sentinels = new RedactionSentinels();
        const plantedCondition = sentinels.plant("a when() condition");

        const refusal = FailureCapture.thrown(() => new ArticleRepository().query().when(plantedCondition as unknown as boolean, (query) => query), QueryBuildError);

        sentinels.assertAbsentFromError(refusal);
    });

    test.each<[string, unknown]>([
        ["zero", 0],
        ["the empty string", ""],
        ["false", false],
        ["a word", "draft"],
    ])("whenPresent() runs its callback with %s, which is present, and whenAbsent() skips it", (_description, value) => {
        bindDatabase();
        const query = new ArticleRepository().query();
        const valuesSeen: unknown[] = [];
        let absentCalls = 0;

        query.whenPresent(value, (presentQuery, presentValue) =>
        {
            valuesSeen.push(presentValue);

            return presentQuery;
        });
        query.whenAbsent(value, (absentQuery) =>
        {
            absentCalls += 1;

            return absentQuery;
        });

        expect(valuesSeen).toEqual([value]);
        expect(absentCalls).toBe(0);
    });

    test.each<[string, unknown]>([
        ["null", null],
        ["undefined", undefined],
    ])("whenAbsent() runs its callback for %s, and whenPresent() skips it, handing back the same query", (_description, value) => {
        bindDatabase();
        const query = new ArticleRepository().query();
        let presentCalls = 0;
        let absentCalls = 0;

        const afterPresent = query.whenPresent(value, (presentQuery) =>
        {
            presentCalls += 1;

            return presentQuery;
        });
        query.whenAbsent(value, (absentQuery) =>
        {
            absentCalls += 1;

            return absentQuery;
        });

        expect([presentCalls, absentCalls]).toEqual([0, 1]);
        expect(afterPresent).toBe(query);
    });

    test("whenPresent() hands the value to its callback, and the callback's query is the one sent", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const status: string | null = "draft";

        await runInTestRequestScope(async () =>
            await repository.query().whenPresent(status, (query, presentStatus) => query.where(articles.status.eq(presentStatus))).get()
        );

        expect(onlyArticleRead(database).parameters).toEqual(["draft"]);
    });

    test("whenAbsent() runs its callback for an absent value, and the callback's query is the one sent", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const status: string | null = null;

        await runInTestRequestScope(async () =>
            await repository.query().whenAbsent(status, (query) => query.where(articles.status.eq("published"))).get()
        );

        expect(onlyArticleRead(database).parameters).toEqual(["published"]);
    });

    test("orderBy() appends to the ordering, and reorder() replaces all of it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.query().orderBy(articles.status.asc()).orderBy(articles.title.desc()).get();
            await repository.query().orderBy(articles.status.asc()).reorder(articles.id.desc()).get();
        });

        const [appended, replaced] = readsOf(database, "articles").map((read) => orderingOf(read.text));

        expect(appended).toBe('"articles"."status" asc, "articles"."title" desc');
        expect(replaced).toBe('"articles"."id" desc');
    });

    test("latest() and oldest() order by the table's declared createdAt, newest or oldest first, replacing any ordering before them", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.query().orderBy(articles.title.asc()).latest().get();
            await repository.query().orderBy(articles.title.asc()).oldest().get();
        });

        expect(readsOf(database, "articles").map((read) => orderingOf(read.text))).toEqual([
            '"articles"."created_at" desc',
            '"articles"."created_at" asc',
        ]);
    });

    test("latest() and oldest() given a column order by that column instead", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.query().latest(articles.id).get();
            await repository.query().oldest(articles.title).get();
        });

        expect(readsOf(database, "articles").map((read) => orderingOf(read.text))).toEqual([
            '"articles"."id" desc',
            '"articles"."title" asc',
        ]);
    });

    test("latest() and oldest() with no column, on a table declaring no createdAt property, are refused at the call, each naming itself", () => {
        const database = bindDatabase();
        const query = new MemoRepository().query();

        expect(FailureCapture.thrown(() => query.latest(), QueryBuildError).message).toContain(
            "latest() needs a column — the first source declares no createdAt property to infer one from"
        );
        expect(FailureCapture.thrown(() => query.oldest(), QueryBuildError).message).toContain("oldest() needs a column");
        expect(query.latest(memos.id)).not.toBe(query);
        expect(database.statements()).toEqual([]);
    });

    test("limit() and offset() send their counts as binds, zero included", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.query().limit(5).offset(2).get();
            await repository.query().limit(0).offset(0).get();
        });

        const [counted, zeroed] = readsOf(database, "articles");

        expect(counted?.text).toEndWith(" limit $1 offset $2");
        expect(counted?.parameters).toEqual([5, 2]);
        expect(zeroed?.parameters).toEqual([0, 0]);
    });

    test.each<[string, number]>([
        ["a negative count", -1],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["2 ** 53, past the safe integers", 2 ** 53],
    ])("limit() and offset() refuse %s with QueryBuildError naming the option, before any SQL", (_description, count) => {
        const database = bindDatabase();
        const query = new ArticleRepository().query();

        expect(FailureCapture.thrown(() => query.limit(count), QueryBuildError).message).toContain("limit takes a non-negative safe integer");
        expect(FailureCapture.thrown(() => query.offset(count), QueryBuildError).message).toContain("offset takes a non-negative safe integer");
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, (query: ArticleQuery) => ArticleQuery, string]>([
        ["lockForUpdate()", (query) => query.lockForUpdate(), " for update"],
        ["lockForNoKeyUpdate()", (query) => query.lockForNoKeyUpdate(), " for no key update"],
        ["lockForShare()", (query) => query.lockForShare(), " for share"],
        ["lockForKeyShare()", (query) => query.lockForKeyShare(), " for key share"],
        ["lockForUpdate({ noWait: true })", (query) => query.lockForUpdate({ noWait: true }), " for update nowait"],
        ["lockForShare({ skipLocked: true })", (query) => query.lockForShare({ skipLocked: true }), " for share skip locked"],
    ])("%s inside a transaction sends its locking clause, and its rows come back tracked", async (_description, lock, lockingClause) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const { locked, found } = await runInTestRequestScope(async () => await db().transaction(async () =>
        {
            const lockedRows = await lock(repository.query()).get();

            return { locked: lockedRows, found: await repository.find(1) };
        }));

        expect(onlyArticleRead(database).text).toEndWith(lockingClause);
        expect(found).toBe(locked[0] as typeof found);
    });

    test.each<[string, (query: ArticleQuery) => ArticleQuery, string]>([
        ["lockForUpdate()", (query) => query.lockForUpdate(), "for update"],
        ["lockForNoKeyUpdate()", (query) => query.lockForNoKeyUpdate(), "for no key update"],
        ["lockForShare()", (query) => query.lockForShare(), "for share"],
        ["lockForKeyShare()", (query) => query.lockForKeyShare(), "for key share"],
    ])("%s outside a transaction is refused with LockOutsideTransactionError naming its lock, with nothing sent, since the lock would protect nothing", async (_description, lock, lockName) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await lock(repository.query()).get(), LockOutsideTransactionError));

        expect(refusal.message).toContain(`A '${lockName}' row lock on connection 'primary' was requested outside a transaction`);
        expect(readsOf(database, "articles")).toEqual([]);
    });

    test("on a table with the softDeletes option a query leaves retired rows out, withTrashed() reads them too, and onlyTrashed() reads only them", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.query().get();
            await repository.query().withTrashed().get();
            await repository.query().onlyTrashed().get();
        });

        const [liveOnly, withRetired, retiredOnly] = readsOf(database, "articles").map((read) => read.text);

        expect(liveOnly).toEndWith('where "articles"."deleted_at" is null');
        expect(withRetired).not.toContain('deleted_at" is');
        expect(retiredOnly).toEndWith('where "articles"."deleted_at" is not null');
    });

    test("a repository view's retired rows carry into its query, and the query's own call after them wins", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.withTrashed().query().get();
            await repository.withTrashed().query().onlyTrashed().get();
            await repository.onlyTrashed().query().withTrashed().get();
        });

        const [viewIncluded, narrowedToRetired, widenedToAll] = readsOf(database, "articles").map((read) => read.text);

        expect(viewIncluded).not.toContain('deleted_at" is');
        expect(narrowedToRetired).toEndWith('where "articles"."deleted_at" is not null');
        expect(widenedToAll).not.toContain('deleted_at" is');
    });

    // Regression: with neither refusal, the query read every row of such
    // a table, the opposite of what was asked.
    test("onlyTrashed() on a table declared without the softDeletes option is refused with QueryBuildError naming the table, before any SQL, as the repository's own onlyTrashed() is", () => {
        const database = bindDatabase();
        const query = new MemoRepository().query();

        // @ts-expect-error — a compile error on a table declared without the option; the runtime refusal is what this case pins
        const refusal = FailureCapture.thrown(() => query.onlyTrashed(), QueryBuildError);

        expect(refusal.message).toContain(
            "onlyTrashed() works on retired rows, and table 'memos' declares no softDeletes option, so none of its rows is ever retired"
        );
        expect(database.statements()).toEqual([]);
    });

    test("withTrashed() on a table declared without the softDeletes option changes nothing, as the repository's own withTrashed() does", async () => {
        const database = FakeOrmDatabase.bind().hold("memos", [{ id: 1, body: "one" }]);

        boundDatabases.push(database);

        const rows = await runInTestRequestScope(async () => await new MemoRepository().query().withTrashed().get());

        expect(rows).toHaveLength(1);
        expect(readsOf(database, "memos")[0]?.text).toBe('select "memos"."id" as "c0", "memos"."body" as "c1" from "memos"');
    });
});

describe("a repository query's finishing calls hand back the repository's tracked rows", () => {
    test("get() hands back each row as the object a finder returns for it in the same request, with no second query", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const { rows, found } = await (async () =>
            {
                const readRows = await repository.query().get();

                return { rows: readRows, found: await repository.find(2) };
            })();

            expect(rows.map((row) => row.id)).toEqual([1, 2, 3]);
            expect(found).toBe(rows[1] as typeof found);
            expect(readsOf(database, "articles")).toHaveLength(1);
        });
    });

    test("get() hands back a row the request already holds as the object it holds, its edits kept", async () => {
        bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(2);

            held.title = "Edited in memory";

            const rows = await repository.query().get();

            expect(rows[1]).toBe(held);
            expect(rows[1]?.title).toBe("Edited in memory");
        });
    });

    test("first() hands back the first row tracked, reading one row, and null when none matches", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const first = await repository.query().where(articles.id.eq(3)).first();

            expect(first).toBe(await repository.find(3));
            expect(await repository.query().where(articles.id.eq(9)).first()).toBeNull();
        });

        const [firstRead, noneRead] = readsOf(database, "articles");

        expect(firstRead?.text).toEndWith(" limit $2");
        expect(firstRead?.parameters).toEqual([3, 1]);
        expect(noneRead?.parameters).toEqual([9, 1]);
    });

    test("firstOrFail() hands back the first row tracked", async () => {
        bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const first = await repository.query().where(articles.id.eq(1)).firstOrFail();

            expect(await repository.find(1)).toBe(first);
        });
    });

    test("firstOrFail() matching nothing throws EntityNotFoundError naming the table and the statement with its limit, never a bound value", async () => {
        bindDatabase();
        const sentinels = new RedactionSentinels();
        const plantedTitle = sentinels.plant("a firstOrFail() condition's value");

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await new ArticleRepository().query().where(articles.title.eq(plantedTitle)).firstOrFail(), EntityNotFoundError)
        );

        expect(refusal.code).toBe("database-entity-not-found");
        expect(refusal.tableName).toBe("articles");
        expect(refusal.sql).toContain('where "articles"."title" = $1 and "articles"."deleted_at" is null limit $2');
        expect(refusal.message).toContain("No row of table 'articles' matched");
        sentinels.assertAbsentFromError(refusal);
    });

    // Regression: the message advised find() and findOrFail()'s notFound,
    // the key finders' verbs, whichever call threw it.
    test("firstOrFail()'s EntityNotFoundError names it as its call and advises the query's own verbs, never the key finders'", async () => {
        bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await new ArticleRepository().query().where(articles.id.eq(9)).firstOrFail(), EntityNotFoundError)
        );

        expect(refusal.operation).toBe("firstOrFail()");
        expect(refusal.message).toEndWith(
            "Use first() for queries that may legitimately match nothing, or pass notFound to firstOrFail() to throw an error of your own."
        );
        expect(refusal.message).not.toContain("find()");
        expect(refusal.message).not.toContain("findOrFail()");
    });

    // A query has no key, so a repository's notFoundError(key), which the
    // key finders consult, plays no part in a query's firstOrFail().
    test("firstOrFail() never asks the repository's notFoundError(): it throws the call's notFound, and otherwise EntityNotFoundError", async () => {
        bindDatabase();
        const repository = new OwnErrorArticleRepository();
        const callError = new Error("The call's own error.");

        const withNotFound = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await repository.query().where(articles.id.eq(9)).firstOrFail({ notFound: () => callError }))
        );
        const withoutNotFound = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await repository.query().where(articles.id.eq(9)).firstOrFail(), EntityNotFoundError)
        );

        expect(withNotFound).toBe(callError);
        expect(withoutNotFound).not.toBeInstanceOf(ArticleMissingError);
        expect(repository.notFoundErrorsBuilt).toBe(0);

        // The key finders do consult it, so the override is live.
        await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await repository.findOrFail(9), ArticleMissingError));

        expect(repository.notFoundErrorsBuilt).toBe(1);
    });

    test("count() answers how many rows the query matches, through the repository's view of retired rows, and tracks nothing", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const { everyLive, oneByKey, found } = await (async () => ({
                everyLive: await repository.query().count(),
                oneByKey: await repository.query().where(articles.id.eq(2)).count(),
                found: await repository.find(2),
            }))();

            expect([everyLive, oneByKey]).toEqual([3, 1]);
            expect(readsOf(database, "articles").map((read) => read.text)).toEqual([
                'select count(*) as "c0" from "articles" where "articles"."deleted_at" is null',
                'select count(*) as "c0" from "articles" where "articles"."id" = $1 and "articles"."deleted_at" is null',
                // The count tracked nothing, so the finder had to read the row.
                expect.stringContaining('select "articles"."id" as "c0"'),
            ]);
            expect(found?.id).toBe(2);
        });
    });

    test("exists() answers whether any row matches, through the repository's view of retired rows, and tracks nothing", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const verdicts = await runInTestRequestScope(async () => [
            await repository.query().where(articles.id.eq(2)).exists(),
            await repository.query().where(articles.id.eq(9)).exists(),
        ]);

        await runInTestRequestScope(async () => await repository.onlyTrashed().query().where(articles.id.eq(2)).exists());

        const [liveTest, , retiredTest] = readsOf(database, "articles").map((read) => read.text);

        expect(verdicts).toEqual([true, false]);
        expect(liveTest).toStartWith("select exists (select ");
        expect(liveTest).toEndWith('where "articles"."id" = $1 and "articles"."deleted_at" is null) as "c0"');
        // The fake reads no soft-delete filter, so only the statement says
        // the retired-only view asked for retired rows.
        expect(retiredTest).toEndWith('where "articles"."id" = $1 and "articles"."deleted_at" is not null) as "c0"');
    });

    // Neither tracks what it reads, so neither has a scope to outlive.
    test("count() and exists() run outside any request scope, and after their scope has ended, sending their statement", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const endedStore = new RequestScopedInstanceStore();

        endedStore.dispose({ outcome: "completed" });

        expect(await repository.query().count()).toBe(3);
        expect(await repository.query().exists()).toBe(true);
        expect(await runInTestRequestScope(async () => [await repository.query().count(), await repository.query().exists()], { store: endedStore })).toEqual([3, true]);
        expect(readsOf(database, "articles")).toHaveLength(4);
    });

    test("paginate() hands back a keyset page of tracked rows, the query builder's page with the repository's objects in it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const { page, found } = await (async () =>
            {
                const firstPage = await repository.query().paginate({ size: 2 });

                return { page: firstPage, found: await repository.find(2) };
            })();

            expect(page.items.map((row) => row.id)).toEqual([1, 2]);
            expect(page.hasNext).toBe(true);
            expect(page.nextCursor).not.toBeNull();
            expect(found).toBe(page.items[1] as typeof found);
            // One page read, asking a row past the page to know there is a next.
            expect(readsOf(database, "articles").map((read) => read.parameters)).toEqual([[3]]);
        });
    });

    test("paginateByOffset() hands back a numbered page of tracked rows, with the total its count found", async () => {
        bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const { page, found } = await (async () =>
            {
                const firstPage = await repository.query().paginateByOffset({ page: 1, size: 2, withTotal: true });

                return { page: firstPage, found: await repository.find(1) };
            })();

            expect(page.items.map((row) => row.id)).toEqual([1, 2]);
            expect(page.total).toBe(3);
            expect(found).toBe(page.items[0] as typeof found);
        });
    });

    test("chunk() as a generator hands back each batch of tracked rows, a row the request held as the object it holds, walking the table by key", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const batches: (readonly number[])[] = [];

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(2);

            for await (const batch of repository.query().chunk(2))
            {
                batches.push(batch.map((row) => row.id));
                // The batch is still tracked while its consumer holds it.
                expect(await repository.find(batch[0]?.id as number)).toBe(batch[0] as Awaited<ReturnType<ArticleRepository["find"]>>);

                if (batches.length === 1)
                {
                    expect(batch[1]).toBe(held);
                }
            }
        });

        const batchReads = readsOf(database, "articles").filter((read) => read.text.includes('order by "articles"."id" asc limit $'));

        expect(batches).toEqual([[1, 2], [3]]);
        expect(batchReads.map((read) => read.text.includes('"articles"."id" > $'))).toEqual([false, true]);
    });

    test("chunk() with a callback hands it each batch of tracked rows, a row the request held as the object it holds, and a false from it stops the walk", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const batches: (readonly number[])[] = [];
        const heldInBatch: boolean[] = [];
        let handedTheHeldObject = false;

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(2);

            await repository.query().chunk(1, async (batch) =>
            {
                batches.push(batch.map((row) => row.id));
                heldInBatch.push(await repository.find(batch[0]?.id as number) === batch[0]);
                handedTheHeldObject ||= batch[0] === held;

                return batches.length < 2;
            });
        });

        expect(batches).toEqual([[1], [2]]);
        expect(heldInBatch).toEqual([true, true]);
        expect(handedTheHeldObject).toBe(true);
        // The walk stopped after its second batch, so it read no third.
        expect(readsOf(database, "articles").filter((read) => read.text.includes('order by "articles"."id" asc limit $'))).toHaveLength(2);
    });
});
