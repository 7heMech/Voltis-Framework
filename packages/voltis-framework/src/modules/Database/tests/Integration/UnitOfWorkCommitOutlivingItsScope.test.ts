import { afterEach, describe, expect, test } from "bun:test";

import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { BasketReportedEvent, BasketRepository } from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A commit nothing awaited, whose request scope ends while it runs.
 * The request's objects are no longer usable once it has ended, so the
 * commit applies nothing to them, and drops its callbacks and events,
 * which would run for a request that is over. It is refused as any
 * unit-of-work call after its scope has ended is
 * (`UnitOfWorkUnavailableError`, `scope-ended`) — before any SQL when
 * the scope ended before its statements were sent, once they are back
 * otherwise, by when its writes stand, or, inside a transaction, stand
 * or fall with it — with a warning counting what it sent and dropped.
 * A commit whose connection was lost, or whose lone statement's answer
 * did not match, keeps its own error. The request-end report leaves a
 * running commit's writes and callbacks to it.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

const entries = table("entries", {
    id: idPrimaryKey(),
    title: text(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class EntryRepository extends TableRepository<typeof entries>
{
    protected readonly table = entries;
}

const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake holding entry 1 and basket 1, logging to a capture. */
function bindDatabase(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind()
        .hold("notes", [])
        .hold("entries", [{ id: 1, title: "first", version: 3, created_at: STORED_TIME, updated_at: STORED_TIME }])
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }])
        .hold("basket_items", []);

    boundDatabases.push(database);

    return { database: database, transport: transport };
}

/**
 * Stages what `stageWork` stages and starts a commit — or other work
 * that commits — in a request that ends while the statement
 * `heldFragment` names is held, as a handler that returns without
 * awaiting it would; then lets the statement be answered. Resolves to
 * how the work settled: `null` when it resolved, its failure otherwise.
 */
async function commitOutlivingItsRequest(
    database: FakeOrmDatabase,
    heldFragment: string,
    stageAndCommit: () => Promise<unknown>
): Promise<unknown>
{
    const heldStatement = database.holdNextStatementContaining(heldFragment);
    const settlements: Promise<unknown>[] = [];

    await runInEndingTestRequestScope(async () =>
    {
        settlements.push(stageAndCommit().then(() => null, (failure: unknown) => failure));
        await heldStatement.reached;
    });

    heldStatement.release();

    return await settlements[0];
}

/** The warnings logged so far, by message and context. */
async function loggedWarnings(transport: CapturingTransport): Promise<readonly { readonly message: string; readonly context: unknown }[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN)
        .map((record) => ({ message: record.message, context: record.context }));
}

/** The statements the fake was sent, but its reads, by their leading words. */
function statementsSentBy(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text)
        .filter((statementText) => statementText.startsWith("select ") === false)
        .map((statementText) => statementText.split(" ").slice(0, 3).join(" ").replaceAll('"', ""));
}

/** The refusal a commit that outlived its request settles with. */
function expectScopeEndedRefusal(failure: unknown): void
{
    expect(failure).toBeInstanceOf(UnitOfWorkUnavailableError);
    expect((failure as UnitOfWorkUnavailableError).reason).toBe("scope-ended");
    expect((failure as UnitOfWorkUnavailableError).operation).toBe("commit()");
    expect((failure as Error).message).toContain("or was still running when it ended");
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }
});

describe("a commit whose request scope ends while its statements run", () => {
    test("a lone INSERT: the row is written, the commit refused with scope-ended, and a warning counts the write and the callback it dropped, which never runs", async () => {
        const { database, transport } = bindDatabase();
        let callbackRan = false;

        const failure = await commitOutlivingItsRequest(database, "insert", async () =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "late" }));
            database.engine.afterCommit(() =>
            {
                callbackRan = true;
            });
            await database.engine.commit();
        });

        expectScopeEndedRefusal(failure);
        expect(statementsSentBy(database)).toEqual(["insert into notes"]);
        expect(callbackRan).toBe(false);
        expect(await loggedWarnings(transport)).toEqual([{
            message: "commit() on 'primary' was still running when its request scope ended. Its 1 staged write(s) were sent and " +
                "stand, but nothing was applied to the request's objects, and its 1 afterCommit callback(s) and 0 event(s) were " +
                "dropped. Await commit() before the handler or command returns.",
            context: { connection: "primary", stagedWriteCount: 1, droppedCallbackCount: 1, droppedEventCount: 0 },
        }]);
    });

    test("an UPDATE whose answer moves managed columns: the version and times are not written back onto the row, and the commit is refused", async () => {
        const { database } = bindDatabase();

        // Named by its table: the select's projection holds "updated_at".
        const failure = await commitOutlivingItsRequest(database, 'update "entries"', async () =>
        {
            const repository = new EntryRepository();
            const entry = await repository.findOrFail(1);

            entry.title = "edited late";
            repository.stage(entry);
            await database.engine.commit();
        });

        expectScopeEndedRefusal(failure);
        expect(statementsSentBy(database)).toEqual(["update entries set"]);
    });

    test("an aggregate holding events: its domain events and the events declared on the commit are dropped, counted and never delivered", async () => {
        const { database, transport } = bindDatabase();

        const failure = await commitOutlivingItsRequest(database, "update", async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("first");
            basket.rename("second");
            repository.stage(basket);
            await database.engine.commit({ events: [new BasketReportedEvent(1)] });
        });

        expectScopeEndedRefusal(failure);
        expect((await loggedWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "primary", stagedWriteCount: 1, droppedCallbackCount: 0, droppedEventCount: 3 },
        ]);
    });

    test("a commit in its own transaction: refused once its COMMIT stands", async () => {
        const { database, transport } = bindDatabase();

        const failure = await commitOutlivingItsRequest(database, "commit", async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(2);
            repository.stage(basket);
            await database.engine.commit();
        });

        expectScopeEndedRefusal(failure);
        expect(statementsSentBy(database)).toEqual(["begin", "insert into basket_items", "update baskets set", "commit"]);
        expect((await loggedWarnings(transport))[0]!.message).toContain("Its 1 staged write(s) were sent and stand");
    });

    test("a flush inside a transaction: refused, which fails the transaction's work, so the transaction rolls back", async () => {
        const { database, transport } = bindDatabase();

        const failure = await commitOutlivingItsRequest(database, "insert", async () =>
        {
            await database.engine.transactional(async () =>
            {
                const repository = new NoteRepository();

                repository.stage(repository.make({ body: "late" }));
                await database.engine.commit();
            });
        });

        expectScopeEndedRefusal(failure);
        expect(statementsSentBy(database)).toEqual([
            "begin",
            "savepoint voltis_savepoint_1",
            "insert into notes",
            "release savepoint voltis_savepoint_1",
            "rollback",
        ]);
        expect((await loggedWarnings(transport))[0]!.message).toContain(
            "were sent inside the transaction around it, and stand or fall with it"
        );
    });
});

describe("a commit whose request scope ends before it sends anything", () => {
    test("left unawaited by work that returns at once: refused before any SQL, with a warning counting what it would have written", async () => {
        const { database, transport } = bindDatabase();
        const settlements: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(() =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "never sent" }));
            settlements.push(database.engine.commit().then(() => null, (failure: unknown) => failure));
        });

        expectScopeEndedRefusal(await settlements[0]);
        expect(database.statements()).toEqual([]);
        expect((await loggedWarnings(transport)).map((warning) => [warning.message.includes("1 staged write(s) were never sent"), warning.context])).toEqual([
            [true, { connection: "primary", stagedWriteCount: 1, droppedCallbackCount: 0, droppedEventCount: 0 }],
        ]);
    });

    test("waiting for its turn behind another commit of the request: refused before it plans, writing nothing of its own", async () => {
        const { database } = bindDatabase();
        const heldInsert = database.holdNextStatementContaining("insert");
        const settlements: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "first" }));
            settlements.push(database.engine.commit().then(() => null, (failure: unknown) => failure));
            await heldInsert.reached;
            repository.stage(repository.make({ body: "second" }));
            settlements.push(database.engine.commit().then(() => null, (failure: unknown) => failure));
        });

        heldInsert.release();

        const [first, second] = await Promise.all(settlements);

        expectScopeEndedRefusal(first);
        expectScopeEndedRefusal(second);
        expect(statementsSentBy(database)).toEqual(["insert into notes"]);
    });
});

describe("a commit whose request ended keeps its own error when its writes may stand without its knowing", () => {
    test("a COMMIT sent and lost: ConnectionLostError, its warning saying nothing was applied to the ended request's objects", async () => {
        const { database, transport } = bindDatabase();

        database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "the connection dropped"));

        const failure = await commitOutlivingItsRequest(database, "commit", async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(2);
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(failure).toBeInstanceOf(ConnectionLostError);

        const lostWarning = (await loggedWarnings(transport)).find((warning) => warning.message.startsWith("commit() lost its connection"));

        expect(lostWarning!.message).toContain("its request scope had ended, so nothing was applied to its objects");
        expect(lostWarning!.context).toEqual({
            connection: "primary",
            stagedWriteCount: 1,
            trackedInsertCount: 0,
            droppedCallbackCount: 0,
            droppedEventCount: 1,
        });
    });

    test("a lone statement lost: ConnectionLostError, its aggregate's events counted as dropped without touching it", async () => {
        const { database, transport } = bindDatabase();

        database.failNextStatementContaining("update", new ConnectionLostError("the fake database", "the connection dropped"));

        const failure = await commitOutlivingItsRequest(database, "update", async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(failure).toBeInstanceOf(ConnectionLostError);

        const lostWarning = (await loggedWarnings(transport)).find((warning) => warning.message.startsWith("commit() lost its connection"));

        expect(lostWarning!.context).toMatchObject({ trackedInsertCount: 0, droppedEventCount: 1 });
    });

    test("a lone statement whose answer does not match: CommitIntegrityError, its aggregate's events left alone", async () => {
        const { database } = bindDatabase();

        database.reshapeAnswerToNextStatementContaining("update", (answer) => ({ ...answer, affectedCount: 2 }));

        const failure = await commitOutlivingItsRequest(database, "update", async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(failure).toBeInstanceOf(CommitIntegrityError);
        expect((failure as CommitIntegrityError).rolledBack).toBe(false);
    });
});

describe("the request-end report beside a running commit", () => {
    test("leaves the running commit's writes and callbacks to it, and still reports a write staged and a callback queued after it planned", async () => {
        const { database, transport } = bindDatabase();
        const heldInsert = database.holdNextStatementContaining("insert");
        const settlements: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "in the commit" }));
            database.engine.afterCommit(() => undefined);
            settlements.push(database.engine.commit().then(() => null, (failure: unknown) => failure));
            await heldInsert.reached;
            repository.stage(repository.make({ body: "after it planned" }));
            database.engine.afterCommit(() => undefined);
        });

        heldInsert.release();
        expectScopeEndedRefusal(await settlements[0]);

        const warnings = await loggedWarnings(transport);

        expect(warnings.map((warning) => warning.context)).toEqual([
            { stagedWriteCount: 1, stagedWritesByTable: { notes: 1 } },
            { waitingCallbackCount: 1 },
            { connection: "primary", stagedWriteCount: 1, droppedCallbackCount: 1, droppedEventCount: 0 },
        ]);
    });
});
