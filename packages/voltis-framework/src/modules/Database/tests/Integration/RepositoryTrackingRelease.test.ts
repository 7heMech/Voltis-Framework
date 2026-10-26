import { afterEach, describe, expect, test } from "bun:test";

import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a request keeps what its unit of work tracks bounded: a `chunk()`
 * walk drops each batch from the identity map — its rows, and the rows
 * their relations loaded — before it reads the next, while an object
 * the request held before the walk, or one it staged, is kept, and an
 * object the app keeps from a released batch keeps its record, while a
 * released row the app does not keep can be collected; once a request
 * has ended, nothing the unit of work keeps holds what it tracked, since
 * the engine every request shares keeps each record weakly; and the
 * tracking warning fires once per scope, in every environment, when the
 * identity map passes its threshold.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const users = table("users", { id: idPrimaryKey(), name: text() });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;
}

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** Four users and four posts, held in key order: posts 1 and 3 by ann, 2 and 4 by bob. */
function bindStoredRows(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options)
        .hold("users", [{ id: 1, name: "ann" }, { id: 2, name: "bob" }, { id: 3, name: "cat" }, { id: 4, name: "dan" }])
        .hold("posts", [
            { id: 1, title: "one", author_id: 1 },
            { id: 2, title: "two", author_id: 2 },
            { id: 3, title: "three", author_id: 1 },
            { id: 4, title: "four", author_id: 2 },
        ]);

    boundDatabases.push(database);

    return database;
}

function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);
    log().setLevel(LogLevel.DEBUG);

    return transport;
}

/** The statements sent while `work` ran. */
async function statementsDuring(database: FakeOrmDatabase, work: () => Promise<unknown>): Promise<number>
{
    const statementsBefore = database.statements().length;

    await work();

    return database.statements().length - statementsBefore;
}

/**
 * Walks the users one at a time and hands back a weak reference to each
 * batch's row, keeping nothing else of the walk: once it returns, only
 * the unit of work, if anything, can hold those rows.
 */
async function walkKeepingEachRowWeakly(repository: UserRepository): Promise<readonly WeakRef<object>[]>
{
    const rowReferences: WeakRef<object>[] = [];

    for await (const batch of repository.query().chunk(1))
    {
        rowReferences.push(new WeakRef(batch[0] as object));
    }

    return rowReferences;
}

/**
 * Runs a request that renames ann, for the `run`th time, and commits it,
 * and hands back a weak reference to her row, keeping nothing else of
 * the request: once it returns, only the unit of work, if anything, can
 * hold the row.
 */
async function commitAnEditInAnEndedRequest(database: FakeOrmDatabase, repository: UserRepository, run: number): Promise<WeakRef<object>>
{
    return await runInEndingTestRequestScope(async () =>
    {
        const ann = await repository.findOrFail(1);

        ann.name = `anna ${run}`;
        repository.stage(ann);
        await database.engine.commit();

        return new WeakRef(ann);
    });
}

/** The tracking warnings logged so far. */
async function trackingWarnings(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN && record.message.includes("more than its warning threshold"))
        .map((record) => record.context);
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

describe("a chunk() walk", () => {
    test("drops each batch from the identity map before it reads the next: a later find() of an earlier batch's row reads it afresh, as a new object", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const batches: (readonly object[])[] = [];

            for await (const batch of repository.query().chunk(2))
            {
                batches.push(batch);
            }

            const [firstBatch] = batches;
            const ann = firstBatch?.[0];
            let found: object | null = null;

            expect(batches.map((batch) => batch.length)).toEqual([2, 2]);
            expect(await statementsDuring(database, async () => { found = await repository.find(1); })).toBe(1);
            expect(found).not.toBe(ann);
        });
    });

    test("keeps tracking an object the request held before the walk, though a batch reaches it again", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);

            for await (const batch of repository.query().chunk(2))
            {
                void batch;
            }

            expect(await statementsDuring(database, async () => expect(await repository.find(1)).toBe(ann))).toBe(0);
        });
    });

    test("an object staged from a released batch still commits", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            for await (const batch of repository.query().chunk(2))
            {
                const [firstUser] = batch;

                if (firstUser?.id === 1)
                {
                    firstUser.name = "anna";
                    repository.stage(firstUser);
                }
            }

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['update "users" set "name" = $1 where "users"."id" = $2']);
    });

    test("an object kept from a released batch keeps its record: changed and staged after the walk, it commits as an UPDATE", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const keptUsers: MutableRow<typeof users>[] = [];

            for await (const batch of repository.query().chunk(2))
            {
                keptUsers.push(...batch.filter((user) => user.id === 1));
            }

            const [keptUser] = keptUsers;

            if (keptUser === undefined)
            {
                throw new Error("The walk reads user 1 in its first batch.");
            }

            expect(database.engine.isTracked(keptUser)).toBe(true);

            keptUser.name = "anna";
            repository.stage(keptUser);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['update "users" set "name" = $1 where "users"."id" = $2']);
    });

    test("releases the rows a batch's relations loaded too, so a related row a later batch shares is read afresh for it", async () => {
        bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const authorsByBatch: (readonly object[])[] = [];

            for await (const batch of repository.query().with(repository.relations.author).chunk(2))
            {
                authorsByBatch.push(batch.map((post) => post.author));
            }

            const [firstBatchAuthors, secondBatchAuthors] = authorsByBatch;

            // ann wrote posts 1 and 3, one in each batch: two objects.
            expect(firstBatchAuthors?.[0]).not.toBe(secondBatchAuthors?.[0]);
        });
    });

    test("a walk stopped early keeps its last batch tracked", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            let ann: object | undefined;

            for await (const batch of repository.query().chunk(2))
            {
                ann = batch[0];
                break;
            }

            expect(await statementsDuring(database, async () => expect<object | null | undefined>(await repository.find(1)).toBe(ann))).toBe(0);
        });
    });

    // Behind the slow gate: in a run of the module's suites the JIT is
    // often still compiling code the walk ran when it ends, holding rows
    // it has seen, and the probe waits the compilation out, about two
    // seconds.
    slowTest("lets go of released rows the app does not keep: they are collectable before the request ends, so a long walk's memory stays flat", async () => {
        bindStoredRows();
        const repository = new UserRepository();

        // Releasing a batch drops it from the identity map; what lets its
        // rows be collected while the request still runs is that nothing
        // else the unit of work keeps holds them — the engine's registry
        // keys each record weakly. Were either to hold them, a walk over
        // a whole table would keep the whole table in memory. The last
        // batch is not asked about, since the runtime may still hold what
        // the most recent work touched.
        await runInTestRequestScope(async () =>
        {
            const rowReferences = await walkKeepingEachRowWeakly(repository);

            expect(rowReferences).toHaveLength(4);
            expect(await GarbageCollectionProbe.stillHeld(rowReferences.slice(0, -1))).toEqual([]);
        });
    }, 15_000);

    test("the callback form releases each batch once its callback returns", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const firstUsers: object[] = [];

            await repository.query().chunk(2, (batch) =>
            {
                firstUsers.push(batch[0] as object);
            });

            let found: object | null = null;

            expect(await statementsDuring(database, async () => { found = await repository.find(1); })).toBe(1);
            expect(found).not.toBe(firstUsers[0]);
        });
    });
});

describe("once a request has ended", () => {
    test("the unit of work holds nothing it tracked: committed rows the app lets go of are collectable, since the engine every request shares keeps each record weakly", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        // The engine is bound for the whole case, as an application binds
        // it for the life of the process, and every request shares it. Its
        // registry is a WeakMap so that a record lives only as long as its
        // object: a strong map would keep every row every request ever
        // read, with a copy of its cells, until the process exits — memory
        // that grows with traffic while everything else behaves the same.
        // The requests repeat, and the last is not asked about, since the
        // runtime may still hold what the most recent work touched.
        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld((run) => commitAnEditInAnEndedRequest(database, repository, run));

        expect(database.writeStatements()).toEqual(new Array(5).fill('update "users" set "name" = $1 where "users"."id" = $2'));
        expect(stillHeld).toEqual([]);
    }, 15_000);
});

describe("the tracking warning", () => {
    test("fires once per scope when the identity map passes its threshold, naming the counts", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: 2 } });
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.findMany([1, 2]);
            expect(await trackingWarnings(transport)).toEqual([]);

            await repository.findMany([3, 4]);
        });

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 3, threshold: 2 }]);
    });

    test("fires in production too, where a request's data is largest", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: 1 }, isProductionEnvironment: true });
        const repository = new UserRepository();

        await runInTestRequestScope(async () => await repository.all());

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 2, threshold: 1 }]);
    });

    test("stays quiet over a chunk() walk past its threshold, since each batch is released before the next is read, where reading the rows whole warns", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: 2 } });
        const repository = new UserRepository();
        const batchSizes: number[] = [];

        await runInTestRequestScope(async () =>
        {
            for await (const batch of repository.query().chunk(2))
            {
                batchSizes.push(batch.length);
            }
        });

        expect(batchSizes).toEqual([2, 2]);
        expect(await trackingWarnings(transport)).toEqual([]);

        await runInTestRequestScope(async () => await repository.all());

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 3, threshold: 2 }]);
    });

    test("stays quiet when the threshold is null", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: null } });
        const repository = new UserRepository();

        await runInTestRequestScope(async () => await repository.all());

        expect(await trackingWarnings(transport)).toEqual([]);
    });
});
