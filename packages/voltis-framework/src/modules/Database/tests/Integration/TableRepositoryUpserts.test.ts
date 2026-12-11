import { afterEach, describe, expect, test } from "bun:test";

import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { ManualTransactionOpenError } from "#voltis/modules/Database/Errors/ManualTransactionOpenError";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { UpsertRaceError } from "#voltis/modules/Database/Errors/UpsertRaceError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { duplicateOf } from "#voltis/modules/Database/Orm/Helpers/duplicateOf";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "#voltis/modules/Database/Schema/Helpers/index";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { uuidPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * How a table repository's upserts write at once and hand back a
 * tracked row: `firstOrCreate()` inserts unless a row matches, and
 * otherwise reads the matching one — retired or not — retrying once
 * before `UpsertRaceError`; `updateOrCreate()` inserts or updates in
 * one statement, stamping the update time and moving the version on,
 * unchecked; both match by exactly one declared unique key, refuse what
 * cannot match before any SQL, refresh the object the request holds for
 * the row, and put it back when a rollback undoes the upsert.
 *
 * The fake answers an `on conflict` INSERT by the conflict columns of
 * the rows it holds, so the cases pin both the statements and what the
 * request holds afterwards; the live smoke checks Postgres's answers.
 */

const tags = table("tags", { id: idPrimaryKey(), name: text().unique(), colour: text().nullable(), ...softDeletes() }, { softDeletes: true });
const subscribers = table("subscribers", {
    id: idPrimaryKey(),
    email: text().unique(),
    handle: text().unique(),
    name: text(),
    plan: text(),
    version: integer().default(1),
    ...timestamps(),
}, {
    timestamps: true,
    versionColumn: true,
    indexes: (subscribers) => [index(subscribers.name).unique().where(subscribers.plan.eq("vip"))],
});

const topics = table("topics", {
    id: idPrimaryKey(),
    slug: text().unique(),
    title: text().nullable(),
    nickname: text().collate("C").nullable(),
    secret: text().encrypted().nullable(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });

const members = table("members", { id: uuidPrimaryKey(), email: text().unique(), name: text().nullable() });
// Keyed by a defaulted text column the upserts never send, so the fake
// hands an upserted row back with no value in it.
const passes = table("passes", { code: text().default("pending").primaryKey(), holder: text().unique(), label: text().nullable() });

class HandleTakenError extends Error
{
    public static readonly displayName: string = "HandleTakenError";

    public constructor()
    {
        super("That handle is taken.");
        this.name = "HandleTakenError";
    }
}

class TagRepository extends TableRepository<typeof tags>
{
    protected readonly table = tags;
}

class SubscriberRepository extends TableRepository<typeof subscribers>
{
    protected readonly table = subscribers;
    protected override readonly duplicates = [duplicateOf(subscribers.handle, () => new HandleTakenError())];
}

class TopicRepository extends TableRepository<typeof topics>
{
    protected readonly table = topics;
}

class MemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
}

class PassRepository extends TableRepository<typeof passes>
{
    protected readonly table = passes;
}

/** The key the stored member holds; a new member's key is another. */
const STORED_MEMBER_KEY = "0192a3b4-0000-7000-8000-000000000001";
const NEW_MEMBER_KEY = "0192a3b4-0000-7000-8000-000000000002";

const COMMIT_TIME = Instant.fromIso("2026-10-15T12:00:00Z");
const RETIRED_AT = "2026-10-01 00:00:00+00";

const boundDatabases: FakeOrmDatabase[] = [];

/** The fake for one case: a live tag `news`, a retired tag `old`, one subscriber and one topic. */
function bindStoredRows(options: { readonly withEncryption?: boolean } = {}): FakeOrmDatabase
{
    Clock.bind(new FrozenClock(COMMIT_TIME));

    const database = FakeOrmDatabase.bind(options.withEncryption === true ? { encryptionManager: makeEncryptionManager() } : {})
        .hold("tags", [{ id: 1, name: "news", colour: "red", deleted_at: null }, { id: 2, name: "old", colour: null, deleted_at: RETIRED_AT }])
        .hold("subscribers", [{
            id: 1,
            email: "ann@example.com",
            handle: "ann",
            name: "Ann",
            plan: "free",
            version: 4,
            created_at: COMMIT_TIME,
            updated_at: COMMIT_TIME,
        }])
        .hold("members", [{ id: STORED_MEMBER_KEY, email: "ann@example.com", name: "Ann" }])
        .hold("topics", [{
            id: 1,
            slug: "intro",
            title: "Intro",
            nickname: null,
            secret: null,
            version: 2,
            created_at: COMMIT_TIME,
            updated_at: COMMIT_TIME,
        }]);

    boundDatabases.push(database);

    return database;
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

    resetBoundClock();
});

describe("firstOrCreate()", () => {
    test("inserts the row when none matches, ON CONFLICT DO NOTHING, and hands it back tracked", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const tag = await repository.firstOrCreate({ name: "sport" }, { colour: "blue" });

            expect([tag.id, tag.name, tag.colour]).toEqual([101, "sport", "blue"]);
            expect(database.engine.isTracked(tag)).toBe(true);
        });

        expect(database.statements().map((statement) => statement.text)).toEqual([
            'insert into "tags" ("name", "colour") values ($1, $2) on conflict ("name") do nothing returning "tags"."id" as "c0", ' +
            '"tags"."name" as "c1", "tags"."colour" as "c2", "tags"."deleted_at" as "c3"',
        ]);
    });

    test("reads the row that matches when the INSERT skips it — retired or not — and writes nothing to it", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const tag = await repository.firstOrCreate({ name: "old" }, { colour: "blue" });

            expect([tag.id, tag.colour]).toEqual([2, null]);

            // Tracked as retired: a plain find() skips it.
            const statementsBefore = database.statements().length;

            await repository.find(2);
            expect(database.statements().length).toBe(statementsBefore + 1);
        });

        const reread = database.statements()[1]?.text ?? "";

        expect(reread).toContain('from "tags" where "tags"."name" = $1');
        expect(reread).not.toContain("deleted_at\" is");
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("tries once more when the matching row is gone before the read, then fails with UpsertRaceError", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        database.answerNoRowsToStatementsContaining('select "tags"');

        const failure = await runInTestRequestScope(async () => await failureOf(async () => await repository.firstOrCreate({ name: "news" })));

        expect(failure).toBeInstanceOf(UpsertRaceError);
        expect((failure as UpsertRaceError).operation).toBe("firstOrCreate()");
        expect(database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(["insert", "select", "insert", "select"]);
    });

    test("refreshes the object the request holds for the row, which then has nothing unsaved", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(1);

            held.colour = "edited in memory";

            const returned = await repository.firstOrCreate({ name: "news" });

            expect(returned).toBe(held);
            expect(held.colour).toBe("red");

            repository.stage(held);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
    });

    test("a rollback that undoes the upsert puts the held object back as it was", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(1);
            const rolledBack = new Error("the work after the upsert failed");

            held.colour = "edited in memory";

            const failure = await failureOf(async () => await database.engine.transactional(async () =>
            {
                await repository.firstOrCreate({ name: "news" });
                expect(held.colour).toBe("red");

                throw rolledBack;
            }));

            expect(failure).toBe(rolledBack);
            expect(held.colour).toBe("edited in memory");
        });
    });

    test("a rollback that undoes the upsert of a new row stops tracking the row", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            let insertedTag: object | null = null;
            const rolledBack = new Error("the work after the upsert failed");

            const failure = await failureOf(async () => await database.engine.transactional(async () =>
            {
                insertedTag = await repository.firstOrCreate({ name: "sport" }, { colour: "blue" });

                expect(database.engine.isTracked(insertedTag)).toBe(true);

                throw rolledBack;
            }));

            expect(failure).toBe(rolledBack);
            expect(database.engine.isTracked(insertedTag as unknown as object)).toBe(false);
        });
    });

    test("outside any request scope the row comes back untracked", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        const tag = await repository.firstOrCreate({ name: "sport" });

        expect(database.engine.isTracked(tag)).toBe(false);
    });
});

describe.each(["firstOrCreate", "updateOrCreate"] as const)("%s() beside a manual transaction", (operation) => {
    test.each(["commit", "rollback"] as const)("refuses before any SQL while the handle is open, then writes once it settles through %s()", async (settlement) => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            try
            {
                const statementsBefore = database.statements();
                const refusal = await FailureCapture.rejection(
                    async () => await repository[operation]({ name: "sport" }, { colour: "blue" }),
                    ManualTransactionOpenError
                );

                expect(refusal.connectionName).toBe("primary");
                expect(database.statements()).toEqual(statementsBefore);
                expect(handle.isSettled).toBe(false);

                await handle[settlement]();

                const tag = await repository[operation]({ name: "sport" }, { colour: "blue" });

                expect([tag.name, tag.colour]).toEqual(["sport", "blue"]);
                expect(database.engine.isTracked(tag)).toBe(true);
                expect(database.writeStatements()).toHaveLength(1);
            }
            finally
            {
                if (handle.isSettled === false)
                {
                    await handle.rollback();
                }
            }
        });
    });

    test("a linked command frame counts its caller's handle even for an existing row through a read-pinned repository", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            try
            {
                const statementsBefore = database.statements();

                await runInTestRequestScope(async () =>
                {
                    const refusal = await FailureCapture.rejection(
                        async () => await repository.read[operation]({ name: "news" }, { colour: "red" }),
                        ManualTransactionOpenError
                    );

                    expect(refusal.connectionName).toBe("primary");
                }, { parentFrame: RequestScope.currentFrame() });

                expect(database.statements()).toEqual(statementsBefore);
            }
            finally
            {
                await handle.rollback();
            }
        });
    });

    test("joining a callback transaction does not bypass the open-handle refusal or abort that transaction", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            try
            {
                await db().transaction(async (transaction) =>
                {
                    const statementsBefore = database.statements();

                    await FailureCapture.rejection(
                        async () => await repository[operation]({ name: "sport" }, { colour: "blue" }),
                        ManualTransactionOpenError
                    );

                    expect(database.statements()).toEqual(statementsBefore);
                    await transaction.statement("select 1");
                });
            }
            finally
            {
                await handle.rollback();
            }
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("an unlinked request does not count another request's handle", async () => {
        const database = bindStoredRows();
        const repository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            try
            {
                await runInTestRequestScope(async () =>
                {
                    const tag = await repository[operation]({ name: "sport" }, { colour: "blue" });

                    expect(tag.name).toBe("sport");
                });

                expect(handle.isSettled).toBe(false);
                expect(database.writeStatements()).toHaveLength(1);
            }
            finally
            {
                await handle.rollback();
            }
        });
    });

    test("a handle open on another connection leaves the upsert's connection free to write", async () => {
        const database = FakeOrmDatabase.bind({
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        });
        const repository = new TagRepository();

        boundDatabases.push(database);

        await runInTestRequestScope(async () =>
        {
            const handle = await db("archive").beginTransaction();

            try
            {
                const tag = await repository[operation]({ name: "sport" }, { colour: "blue" });

                expect(tag.name).toBe("sport");
                expect(database.statementsOn("primary")).toHaveLength(1);
                expect(database.statementsOn("archive").map((statement) => statement.text)).toEqual(["begin"]);
            }
            finally
            {
                await handle.rollback();
            }
        });
    });
});

describe("an upserted row the database hands back", () => {
    // A row with no value in its key column means the table in the
    // database lacks the key its declaration names, so the upsert refuses
    // it as a repository's read does: once its rows are back, after its
    // write has run.
    test.each<[string, (passRows: PassRepository, holder: string) => Promise<unknown>]>([
        ["firstOrCreate()", async (passRows, holder) => await passRows.firstOrCreate({ holder: holder })],
        ["updateOrCreate()", async (passRows, holder) => await passRows.updateOrCreate({ holder: holder }, { label: "front row" })],
    ])("with no value in its key column is refused by %s, inside a request scope and outside one", async (_description, upsert) => {
        const database = bindStoredRows();
        const repository = new PassRepository();

        const refusals = [
            await failureOf(() => upsert(repository, "ann")),
            await runInTestRequestScope(async () => await failureOf(() => upsert(repository, "bob"))),
        ];

        for (const refusal of refusals)
        {
            expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
            expect((refusal as Error).message).toContain("a row read from table 'passes' has no value in its primary-key column 'code'");
        }

        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("holder"))).toEqual(["ann", "bob"]);
    });
});

describe("updateOrCreate()", () => {
    test("inserts the row, or updates the matching one when a value differs, in one statement: the values from excluded, the update time stamped, the version moved on unchecked", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.updateOrCreate({ email: "bob@example.com" }, { handle: "bob", name: "Bob", plan: "free" });
        });

        const [upsert] = database.statements();

        expect(upsert?.text).toStartWith(
            'insert into "subscribers" ("email", "handle", "name", "plan", "created_at", "updated_at") values ($1, $2, $3, $4, $5, $6) ' +
            'on conflict ("email") do update set "handle" = excluded."handle", "name" = excluded."name", "plan" = excluded."plan", ' +
            '"updated_at" = excluded."updated_at", "version" = "subscribers"."version" + $7 ' +
            'where "subscribers"."handle"::text is distinct from excluded."handle"::text ' +
            'or "subscribers"."name"::text is distinct from excluded."name"::text ' +
            'or "subscribers"."plan"::text is distinct from excluded."plan"::text returning'
        );
        expect(upsert?.parameters).toEqual(["bob@example.com", "bob", "Bob", "free", COMMIT_TIME, COMMIT_TIME, 1]);
    });

    test("a creation time the values set is sent as given, and only the update time is stamped", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();
        const importedAt = Instant.fromIso("2020-05-01T00:00:00Z");

        await runInTestRequestScope(async () =>
        {
            await repository.updateOrCreate({ email: "bob@example.com" }, { handle: "bob", name: "Bob", plan: "free", createdAt: importedAt });
        });

        const [upsert] = database.statements();

        expect(upsert?.text).toStartWith('insert into "subscribers" ("email", "handle", "name", "plan", "created_at", "updated_at")');
        expect(upsert?.parameters?.slice(0, 6)).toEqual(["bob@example.com", "bob", "Bob", "free", importedAt, COMMIT_TIME]);
    });

    test("hands back the updated row tracked, refreshing the object the request holds for it", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(1);
            const returned = await repository.updateOrCreate({ email: "ann@example.com" }, { handle: "ann", name: "Ann", plan: "pro" });

            expect(returned).toBe(held);
            expect(database.engine.isTracked(returned)).toBe(true);
        });
    });

    test("a violation of another unique key becomes the repository's own translation", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();

        database.failNextStatementContaining('insert into "subscribers"', new UniqueViolationError(
            'duplicate key value violates unique constraint "subscribers_handle_key"',
            { sqlState: "23505", sql: "insert into …", parameterCount: 7, constraintName: "subscribers_handle_key" }
        ));

        const failure = await runInTestRequestScope(async () =>
            await failureOf(async () => await repository.updateOrCreate({ email: "bob@example.com" }, { handle: "ann", name: "Bob", plan: "free" })));

        expect(failure).toBeInstanceOf(HandleTakenError);
        expect((failure as Error).cause).toBeInstanceOf(UniqueViolationError);
    });

    test("a row already holding every value is left alone — neither stamped nor its version moved — and read back as it is", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();

        // Postgres's answer when the guarded update finds nothing to change:
        // the conflict, and no row back.
        database.answerNoRowsToNextStatementContaining("on conflict");

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(1);
            const returned = await repository.updateOrCreate({ email: "ann@example.com" }, { handle: "ann", name: "Ann", plan: "free" });

            expect(returned).toBe(held);
            expect([held.version, held.updatedAt]).toEqual([4, COMMIT_TIME]);
        });

        expect(database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(["select", "insert", "select"]);
        expect(database.statements()[2]?.text).toContain('from "subscribers" where "subscribers"."email" = $1');
    });

    test("with no values it is firstOrCreate(): it inserts a missing row stamped, and reads an existing one back untouched", async () => {
        const database = bindStoredRows();
        const repository = new TopicRepository();

        await runInTestRequestScope(async () =>
        {
            const inserted = await repository.updateOrCreate({ slug: "news" }, {});
            const existing = await repository.updateOrCreate({ slug: "intro" }, {});

            expect([inserted.slug, existing.title, existing.version]).toEqual(["news", "Intro", 2]);
        });

        const texts = database.statements().map((statement) => statement.text);

        expect(texts).toHaveLength(3);
        expect(texts[0]).toStartWith('insert into "topics" ("slug", "created_at", "updated_at") values ($1, $2, $3) on conflict ("slug") do nothing returning');
        expect(database.statements()[0]?.parameters).toEqual(["news", COMMIT_TIME, COMMIT_TIME]);
        expect(texts[1]).toContain('on conflict ("slug") do nothing returning');
        expect(texts[2]).toStartWith('select "topics".');
        expect(texts.some((text) => text.includes("do update"))).toBe(false);
    });

    test.each([
        ["a column declaring a collation, which may compare unequal strings as equal", { nickname: "intro" }, false],
        ["an encrypted column, whose stored ciphertext never matches a fresh one", { secret: "s3cret" }, true],
        ["one such column beside comparable ones", { title: "Intro", nickname: "intro" }, false],
    ] as const)("a value of %s cannot be compared, so the matching row is always updated", async (_case, values, withEncryption) => {
        const database = bindStoredRows({ withEncryption: withEncryption });
        const repository = new TopicRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.updateOrCreate({ slug: "intro" }, values);
        });

        const [upsert] = database.statements();

        expect(upsert?.text).toContain('on conflict ("slug") do update set');
        expect(upsert?.text).not.toContain(" where ");
    });

    test("a primary key in the values is the new row's: the INSERT sends it, and the update never moves the matching row's key", async () => {
        const database = bindStoredRows();
        const repository = new MemberRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(STORED_MEMBER_KEY);
            const returned = await repository.updateOrCreate({ email: "ann@example.com" }, { id: NEW_MEMBER_KEY, name: "Ann B" });

            expect(returned).toBe(held);
            expect(held.id).toBe(STORED_MEMBER_KEY);
        });

        const upsert = database.statements()[1]?.text ?? "";

        expect(upsert).toStartWith('insert into "members" ("email", "id", "name") values ($1, $2, $3) on conflict ("email") do update set "name" = excluded."name" where');
        // Regression: the update once set "id" = excluded."id", moving the
        // stored row's key, and compared the key in its guard.
        expect(upsert).not.toContain('"id" = excluded');
        expect(upsert).not.toContain('"members"."id"::text');
    });

    test("with a primary key the only value, an existing row has nothing to update: it is firstOrCreate()", async () => {
        const database = bindStoredRows();
        const repository = new MemberRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.updateOrCreate({ email: "ann@example.com" }, { id: NEW_MEMBER_KEY });
        });

        expect(database.statements()[0]?.text).toContain('on conflict ("email") do nothing returning');
    });

    test("tries once more when the matching row is gone before the read, then fails with UpsertRaceError naming updateOrCreate()", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();

        database.answerNoRowsToStatementsContaining('insert into "subscribers"').answerNoRowsToStatementsContaining('select "subscribers"');

        const failure = await runInTestRequestScope(async () =>
            await failureOf(async () => await repository.updateOrCreate({ email: "ann@example.com" }, { handle: "ann", name: "Ann", plan: "free" })));

        expect(failure).toBeInstanceOf(UpsertRaceError);
        expect((failure as UpsertRaceError).operation).toBe("updateOrCreate()");
        expect((failure as Error).message).toContain("updateOrCreate() on table 'subscribers' settled on no row, after one retry");
        expect(database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(["insert", "select", "insert", "select"]);
    });
});

describe("an upsert's values", () => {
    test.each([
        ["firstOrCreate()", (repository: SubscriberRepository) => repository.firstOrCreate({ email: "bob@example.com" }, { handle: "bob", name: "Bob", plan: "free", version: 9 })],
        ["updateOrCreate()", (repository: SubscriberRepository) => repository.updateOrCreate({ email: "ann@example.com" }, { handle: "ann", name: "Ann", plan: "free", version: 9 })],
    ] as const)("%s refuses a versioned repository's version, which only its commits move, before any SQL", async (call, upsert) => {
        const database = bindStoredRows();

        const failure = await runInTestRequestScope(async () => await failureOf(async () => await upsert(new SubscriberRepository())));

        // Regression: the INSERT once sent it, and the update silently
        // replaced it with version + 1, comparing it in its guard.
        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain(`${call} names the version column 'version' in its values`);
        expect(database.statements()).toEqual([]);
    });
});

describe("an upsert's match", () => {
    test("must be exactly one declared unique key — refused otherwise, before any SQL, listing the keys it may use", async () => {
        const database = bindStoredRows();
        const repository = new SubscriberRepository();

        const failure = await failureOf(async () => await repository.firstOrCreate({ email: "a@example.com", handle: "a" }, { name: "A", plan: "free" }));

        expect(failure).toBeInstanceOf(QueryBuildError);
        expect((failure as Error).message).toContain(
            "firstOrCreate() matches by 'email', 'handle', which is not one unique key table 'subscribers' declares: match by " +
            "exactly the columns of one of ('email'), ('handle'), ('id')"
        );
        expect(database.statements()).toEqual([]);
    });

    test("cannot be a partial unique index, which no conflict target can name without its predicate", async () => {
        bindStoredRows();
        const repository = new SubscriberRepository();

        const failure = await failureOf(async () => await repository.firstOrCreate({ name: "Vip" }, { email: "v@example.com", handle: "v", plan: "vip" }));

        expect((failure as Error).message).toContain("A partial unique index does not count: an upsert's conflict target names columns, never the index's predicate.");
    });

    test("refuses a NULL cell, which never conflicts, so the row would always be inserted", async () => {
        bindStoredRows();
        const repository = new TagRepository();

        const failure = await failureOf(async () => await repository.firstOrCreate({ name: null as never }));

        expect((failure as Error).message).toContain("firstOrCreate() matches column 'name' against no value");
    });

    test("refuses a column named in both the match and the values", async () => {
        bindStoredRows();
        const repository = new TagRepository();

        const failure = await failureOf(async () => await repository.firstOrCreate({ name: "news" }, { name: "other" } as never));

        expect((failure as Error).message).toContain("firstOrCreate() names column 'name' in both its match and its values");
    });

    test("refuses an undefined value, which is never one", async () => {
        bindStoredRows();
        const repository = new TagRepository();

        // @ts-expect-error — undefined is never a value, and the type says so; the runtime refusal is what this case pins
        const failure = await failureOf(async () => await repository.firstOrCreate({ name: "sport" }, { colour: undefined }));

        expect((failure as Error).message).toContain("firstOrCreate() found column 'colour' undefined");
    });
});
