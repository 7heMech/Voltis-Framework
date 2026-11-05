import { afterEach, describe, expect, test } from "bun:test";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { FakeOrmDatabaseOptions, FakeOrmStatementHold } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { BasketRenamed, BasketReportedEvent, BasketRepository } from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A commit or `transactional()` call nothing awaited, whose request scope
 * ends while it runs.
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
 *
 * A `transactional()` call is refused the same way, with a warning: its
 * transaction, or a nested call's savepoint, rolls back when its work
 * would start in the ended scope or returns into it; its writes stand
 * when the scope ends while its COMMIT is in flight, and the unit of
 * work's hooks queued in the transaction are dropped, as they are for
 * any transaction whose COMMIT finds the scope settling it ended. A
 * scope ending inside the transaction, or while its hooks run, drops
 * nothing, and a failure of the transaction's own is not replaced.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });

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

class ArchivedNoteRepository extends TableRepository<typeof archivedNotes>
{
    protected readonly table = archivedNotes;
}

class EntryRepository extends TableRepository<typeof entries>
{
    protected readonly table = entries;
}

const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake holding entry 1 and basket 1, logging to a capture, bound with `options`. */
function bindDatabase(options: FakeOrmDatabaseOptions = {}): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind(options)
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

/** The refusal a commit, or a `transactional()` call, that outlived its request settles with. */
function expectScopeEndedRefusal(failure: unknown, operation: "commit()" | "transactional()" = "commit()"): void
{
    expect(failure).toBeInstanceOf(UnitOfWorkUnavailableError);
    expect((failure as UnitOfWorkUnavailableError).reason).toBe("scope-ended");
    expect((failure as UnitOfWorkUnavailableError).operation).toBe(operation);
    expect((failure as Error).message).toContain("or was still running when it ended");
}

/**
 * Starts `transactional()` in a request that ends once its work has run
 * `beforeTheScopeEnds`, as a handler that returns without awaiting it
 * would; then lets the work return. Resolves to how the call settled:
 * `null` when it resolved, its failure otherwise.
 */
async function transactionalReturningIntoAnEndedScope(
    database: FakeOrmDatabase,
    beforeTheScopeEnds: () => Promise<void>,
    options?: TransactionalOptions<string>
): Promise<unknown>
{
    const readyToEnd = Promise.withResolvers<void>();
    const workResumes = Promise.withResolvers<void>();
    const settlements: Promise<unknown>[] = [];

    await runInEndingTestRequestScope(async () =>
    {
        settlements.push(database.engine.transactional(async () =>
        {
            await beforeTheScopeEnds();
            readyToEnd.resolve();
            await workResumes.promise;

            return "the work's result";
        }, options).then(() => null, (failure: unknown) => failure));
        await readyToEnd.promise;
    });

    workResumes.resolve();

    return await settlements[0];
}

/** The warning a transaction's COMMIT gives for the hooks it dropped, on `primary`. */
function droppedHooksWarning(droppedHookCount: number, connectionName: string = "primary"): string
{
    return `A transaction on '${connectionName}' committed after the request scope settling it had ended. Its writes stand, but ` +
        `the unit of work's ${droppedHookCount} after-commit hook(s) queued in it, its afterCommit callbacks and events, were ` +
        "dropped. Await the transaction before the handler or command returns.";
}

/** The errors logged so far, by message. */
async function loggedErrors(transport: CapturingTransport): Promise<readonly string[]>
{
    await log().flush();

    return transport.records().filter((record) => record.level === LogLevel.ERROR).map((record) => record.message);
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

describe("a transactional() call whose request ended keeps a failure of the transaction's own", () => {
    test("a COMMIT sent and lost: ConnectionLostError, with only the lost COMMIT's warning, and nothing queued in it runs", async () => {
        const { database, transport } = bindDatabase();
        let callbackRan = false;

        database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "the connection dropped"));

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            database.engine.afterCommit(() =>
            {
                callbackRan = true;
            });
            await database.engine.commit();
        }));

        expect(failure).toBeInstanceOf(ConnectionLostError);
        expect(callbackRan).toBe(false);

        const warnings = await loggedWarnings(transport);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]!.message).toContain("COMMIT on 'primary' was interrupted by connection loss");
    });

    test("a Database-layer hook failing under the throw mode: AfterCommitHookError, numbered past the dropped hook before it, and the drop still warned of", async () => {
        const { database, transport } = bindDatabase({ transactions: { afterCommitHookFailure: "throw" } });
        let callbackRan = false;

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            database.engine.afterCommit(() =>
            {
                callbackRan = true;
            });
            await database.engine.commit();
            await db().transaction(async (transaction) =>
            {
                transaction.afterCommit(() =>
                {
                    throw new RangeError("the transaction's own hook fails");
                });
            });
        }));

        expect(failure).toBeInstanceOf(AfterCommitHookError);
        expect((failure as AfterCommitHookError).hookPosition).toBe(2);
        expect(((failure as Error).cause as Error).message).toBe("the transaction's own hook fails");
        expect(callbackRan).toBe(false);
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(1),
            context: { connection: "primary", droppedHookCount: 1 },
        }]);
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

describe("a transactional() call whose work returns into its ended request scope", () => {
    test("refused with scope-ended: its transaction rolls back, and neither its afterCommit option, nor its declared events, nor a callback queued inside it runs", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({ registerListeners: (events) => events.listen(BasketReportedEvent, recorder.listenerFor("reported")) });
        const calls: string[] = [];

        const failure = await transactionalReturningIntoAnEndedScope(database, async () =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "late" }));
            database.engine.afterCommit(() =>
            {
                calls.push("queued callback");
            });
            await database.engine.commit();
        }, {
            afterCommit: () =>
            {
                calls.push("afterCommit option");
            },
            events: () =>
            {
                calls.push("declared events");

                return [new BasketReportedEvent(1)];
            },
        });

        expectScopeEndedRefusal(failure, "transactional()");
        expect(statementsSentBy(database)).toEqual([
            "begin",
            "savepoint voltis_savepoint_1",
            "insert into notes",
            "release savepoint voltis_savepoint_1",
            "rollback",
        ]);
        expect(calls).toEqual([]);
        expect(recorder.deliveries()).toEqual([]);
        expect(await loggedWarnings(transport)).toEqual([{
            message: "transactional() on 'primary' was still running when its request scope ended. Its transaction was rolled " +
                "back, and nothing queued in it runs. Await transactional() before the handler or command returns.",
            context: { connection: "primary", transactionOutcome: "rolled back" },
        }]);
    });

    test("an aggregate's flush rolled back after the request ended: its events reach nobody, and undoing the flush fails nothing though its objects are no longer usable", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({ registerListeners: (events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")) });

        const failure = await transactionalReturningIntoAnEndedScope(database, async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(2);
            repository.stage(basket);
            await database.engine.commit();
        });

        expectScopeEndedRefusal(failure, "transactional()");
        expect(statementsSentBy(database).at(-1)).toBe("rollback");
        expect(recorder.deliveries()).toEqual([]);
        expect(await loggedErrors(transport)).toEqual([]);
        expect(await loggedWarnings(transport)).toHaveLength(1);
    });

    test("a nested call: refused with its savepoint rolled back, which fails the work around it, so the whole transaction rolls back, with one warning", async () => {
        const { database, transport } = bindDatabase();
        const readyToEnd = Promise.withResolvers<void>();
        const innerWorkResumes = Promise.withResolvers<void>();
        const settlements: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            settlements.push(database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    const repository = new NoteRepository();

                    repository.stage(repository.make({ body: "late" }));
                    await database.engine.commit();
                    readyToEnd.resolve();
                    await innerWorkResumes.promise;
                });
            }).then(() => null, (failure: unknown) => failure));
            await readyToEnd.promise;
        });

        innerWorkResumes.resolve();

        expectScopeEndedRefusal(await settlements[0], "transactional()");
        expect(statementsSentBy(database).at(-1)).toBe("rollback");
        expect(statementsSentBy(database)).toContain("rollback to savepoint");
        expect(await loggedWarnings(transport)).toEqual([{
            message: "transactional() on 'primary' was still running when its request scope ended. Its savepoint was rolled " +
                "back, and nothing queued in it runs. Await transactional() before the handler or command returns.",
            context: { connection: "primary", transactionOutcome: "savepoint rolled back" },
        }]);
    });
});

describe("a transactional() call whose work would start in its ended request scope", () => {
    test("a BEGIN in flight as the scope ends: the work never starts, and the transaction rolls back", async () => {
        const { database, transport } = bindDatabase();
        let workStarted = false;

        const failure = await commitOutlivingItsRequest(database, "begin", async () => await database.engine.transactional(async () =>
        {
            workStarted = true;
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(workStarted).toBe(false);
        expect(statementsSentBy(database)).toEqual(["begin", "rollback"]);
        expect((await loggedWarnings(transport))[0]!.context).toEqual({ connection: "primary", transactionOutcome: "rolled back" });
    });

    test("a retry after the scope ended: the first attempt ran and failed in time, and the retried work never starts", async () => {
        const { database, transport } = bindDatabase();
        let attempts = 0;

        database.failNextStatementContaining("commit", new SerializationFailureError("could not serialize access", {
            sqlState: "40001",
            sql: "commit",
            parameterCount: 0,
        }));

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            attempts += 1;
        }, { retries: 1 }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(attempts).toBe(1);
        expect(statementsSentBy(database)).toEqual(["begin", "commit", "begin", "rollback"]);
        expect((await loggedWarnings(transport)).map((warning) => warning.message)).toEqual([
            expect.stringContaining("transactional() on 'primary' was still running when its request scope ended. Its transaction was rolled back"),
            expect.stringContaining("Retrying the transaction on 'primary' was abandoned"),
        ]);
    });
});

describe("a transaction whose COMMIT is in flight when the request scope settling it ends", () => {
    test("transactional(): the writes stand, every hook the unit of work queued in it is dropped and counted, and the call is refused with scope-ended", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({
            registerListeners: (events) =>
            {
                events.listen(BasketRenamed, recorder.listenerFor("renamed"));
                events.listen(BasketReportedEvent, recorder.listenerFor("reported"));
            },
        });
        const calls: string[] = [];

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            database.engine.afterCommit(() =>
            {
                calls.push("queued callback");
            });
            await database.engine.commit({ events: [new BasketReportedEvent(1)] });
        }, {
            afterCommit: () =>
            {
                calls.push("afterCommit option");
            },
            events: [new BasketReportedEvent(2)],
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(statementsSentBy(database)).toEqual([
            "begin",
            "savepoint voltis_savepoint_1",
            "update baskets set",
            "release savepoint voltis_savepoint_1",
            "commit",
        ]);
        expect(calls).toEqual([]);
        expect(recorder.deliveries()).toEqual([]);
        // The flush's callback, release and declared event, and the call's
        // own afterCommit option and declared event.
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(5),
            context: { connection: "primary", droppedHookCount: 5 },
        }]);
    });

    test("regression: a retried call is judged by the attempt that committed: refused, its hooks dropped and counted, the discarded attempt's not among them", async () => {
        const { database, transport } = bindDatabase();
        const calls: string[] = [];
        const lastCommitReached = Promise.withResolvers<void>();
        const holds: FakeOrmStatementHold[] = [];
        const settlements: Promise<unknown>[] = [];
        let attempts = 0;

        database.failNextStatementContaining("commit", new SerializationFailureError("could not serialize access", {
            sqlState: "40001",
            sql: "commit",
            parameterCount: 0,
        }));

        await runInEndingTestRequestScope(async () =>
        {
            settlements.push(database.engine.transactional(async () =>
            {
                const repository = new NoteRepository();

                attempts += 1;

                if (attempts === 2)
                {
                    const lastCommit = database.holdNextStatementContaining("commit");

                    holds.push(lastCommit);
                    void lastCommit.reached.then(() =>
                    {
                        lastCommitReached.resolve();
                    });
                }

                repository.stage(repository.make({ body: "late" }));
                database.engine.afterCommit(() =>
                {
                    calls.push("queued callback");
                });
                await database.engine.commit();
            }, {
                retries: 1,
                afterCommit: () =>
                {
                    calls.push("afterCommit option");
                },
            }).then(() => null, (failure: unknown) => failure));
            await lastCommitReached.promise;
        });

        holds[0]!.release();

        expectScopeEndedRefusal(await settlements[0], "transactional()");
        expect(attempts).toBe(2);
        expect(calls).toEqual([]);
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(2),
            context: { connection: "primary", droppedHookCount: 2 },
        }]);
    });

    test("regression: a hook a savepoint's rollback discarded is not counted among those dropped", async () => {
        const { database, transport } = bindDatabase();
        const calls: string[] = [];

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            const nestedFailure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    calls.push("discarded with the savepoint");
                });
                await database.engine.commit();

                throw new RangeError("the nested work fails");
            }), RangeError);

            expect(nestedFailure.message).toBe("the nested work fails");

            database.engine.afterCommit(() =>
            {
                calls.push("kept");
            });
            await database.engine.commit();
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(calls).toEqual([]);
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(1),
            context: { connection: "primary", droppedHookCount: 1 },
        }]);
    });

    test("under the throw failure mode a drop is no hook failure: the call is refused with scope-ended, not AfterCommitHookError", async () => {
        const { database, transport } = bindDatabase({ transactions: { afterCommitHookFailure: "throw" } });
        let callbackRan = false;

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            database.engine.afterCommit(() =>
            {
                callbackRan = true;
            });
            await database.engine.commit();
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(callbackRan).toBe(false);
        expect((await loggedWarnings(transport))[0]!.context).toEqual({ connection: "primary", droppedHookCount: 1 });
    });

    test("a commit from work the request ran outside its frame: the events declared on it are dropped and counted with the rest, never delivered", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({
            registerListeners: (events) => events.listen(BasketReportedEvent, recorder.listenerFor("reported")),
        });

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            await RequestScope.runOutside(async () =>
            {
                await database.engine.commit({ events: [new BasketReportedEvent(1)] });
            });
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(recorder.deliveries()).toEqual([]);
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(1),
            context: { connection: "primary", droppedHookCount: 1 },
        }]);
    });

    test("no hook queued: the call is still refused and warned of, its writes standing", async () => {
        const { database, transport } = bindDatabase();

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "late" }));
            await database.engine.commit();
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(statementsSentBy(database).at(-1)).toBe("commit");
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(0),
            context: { connection: "primary", droppedHookCount: 0 },
        }]);
    });

    test("a nested call on another connection opens a transaction of its own: its writes stand, its hooks are dropped, and the refusal rolls back the transaction around it", async () => {
        const { database, transport } = bindDatabase({
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        });
        let callbackRan = false;

        database.hold("archived_notes", []);

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await database.engine.transactional(async () =>
        {
            const notesRepository = new NoteRepository();

            notesRepository.stage(notesRepository.make({ body: "on primary" }));
            await database.engine.commit();
            await database.engine.transactional(async () =>
            {
                const archiveRepository = new ArchivedNoteRepository();

                archiveRepository.stage(archiveRepository.make({ body: "on archive" }));
                database.engine.afterCommit(() =>
                {
                    callbackRan = true;
                });
                await database.engine.commit();
            }, { connection: "archive" });
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(database.statementsOn("archive").at(-1)!.text).toStartWith("commit");
        expect(database.statementsOn("primary").at(-1)!.text).toStartWith("rollback");
        expect(callbackRan).toBe(false);
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(1, "archive"),
            context: { connection: "archive", droppedHookCount: 1 },
        }]);
    });

    test("a nested transactional() whose savepoint is released as the scope ends: refused, its writes left to the transaction around it, which the refusal rolls back", async () => {
        const { database, transport } = bindDatabase();
        let callbackRan = false;

        const failure = await commitOutlivingItsRequest(database, "release savepoint", async () => await database.engine.transactional(async () =>
        {
            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    callbackRan = true;
                });
                await database.engine.commit();
            });
        }));

        expectScopeEndedRefusal(failure, "transactional()");
        expect(statementsSentBy(database)).toEqual(["begin", "savepoint voltis_savepoint_1", "release savepoint voltis_savepoint_1", "rollback"]);
        expect(callbackRan).toBe(false);
        expect(await loggedWarnings(transport)).toEqual([{
            message: "transactional() on 'primary' was still running when its request scope ended. Its savepoint was released, " +
                "so its writes stand or fall with the transaction around it. Await transactional() before the handler or command returns.",
            context: { connection: "primary", transactionOutcome: "savepoint released" },
        }]);
    });

    test("a Database-layer transaction around a commit: its own hooks run and it resolves, while the unit of work's hooks in it — a flush's, and a commit's with nothing to write — are dropped, with a warning counting them", async () => {
        const { database, transport } = bindDatabase();
        const calls: string[] = [];

        const failure = await commitOutlivingItsRequest(database, "commit", async () => await db().transaction(async (transaction) =>
        {
            const repository = new NoteRepository();

            transaction.afterCommit(() =>
            {
                calls.push("the transaction's own hook");
            });
            repository.stage(repository.make({ body: "late" }));
            database.engine.afterCommit(() =>
            {
                calls.push("the flush's callback");
            });
            await database.engine.commit();
            database.engine.afterCommit(() =>
            {
                calls.push("the nothing-to-write commit's callback");
            });
            await database.engine.commit();
        }));

        expect(failure).toBeNull();
        expect(statementsSentBy(database)).toEqual(["begin", "savepoint voltis_savepoint_1", "insert into notes", "release savepoint voltis_savepoint_1", "commit"]);
        expect(calls).toEqual(["the transaction's own hook"]);
        expect(await loggedWarnings(transport)).toEqual([{
            message: droppedHooksWarning(2),
            context: { connection: "primary", droppedHookCount: 2 },
        }]);
    });
});

describe("a transaction whose hooks are not the ended request's to drop", () => {
    test("a scope ending while the hooks run, after the COMMIT stood: the hooks still run, one needing the request failing under the failure mode, and transactional() resolves", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({ registerListeners: (events) => events.listen(BasketReportedEvent, recorder.listenerFor("reported")) });
        const firstHookRunning = Promise.withResolvers<void>();
        const firstHookResumes = Promise.withResolvers<void>();
        const settlements: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            settlements.push(database.engine.transactional(async () =>
            {
                const repository = new NoteRepository();

                repository.stage(repository.make({ body: "in time" }));
                await database.engine.commit();
            }, {
                afterCommit: async () =>
                {
                    firstHookRunning.resolve();
                    await firstHookResumes.promise;
                },
                events: [new BasketReportedEvent(1)],
            }).then(() => null, (failure: unknown) => failure));
            await firstHookRunning.promise;
        });

        firstHookResumes.resolve();

        expect(await settlements[0]).toBeNull();
        expect(recorder.deliveries()).toEqual([]);
        expect(await loggedWarnings(transport)).toEqual([]);
        expect(await loggedErrors(transport)).toEqual([
            expect.stringContaining("An afterCommit hook (position 2) on 'primary' failed — the commit stood"),
        ]);
    });

    test("outside any request scope nothing has ended: the transaction's hooks run, frameless", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({ registerListeners: (events) => events.listen(BasketReportedEvent, recorder.listenerFor("reported")) });
        const calls: string[] = [];

        const result = await database.engine.transactional(async () =>
        {
            return "the work's result";
        }, {
            afterCommit: (workResult) =>
            {
                calls.push(`afterCommit option: ${workResult}`);
            },
            events: () => [new BasketReportedEvent(1)],
        });

        expect(result).toBe("the work's result");
        expect(calls).toEqual(["afterCommit option: the work's result"]);
        expect(recorder.timeline()).toEqual(["reported: BasketReportedEvent"]);
        expect(recorder.deliveries()[0]!.frame).toBeNull();
        expect(await loggedWarnings(transport)).toEqual([]);
    });

    test("outside any request scope, with runInScope() work inside: the hooks that scope queued run after the COMMIT, frameless, though that scope has ended", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindDatabase({ registerListeners: (events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")) });

        await database.engine.transactional(async () =>
        {
            await database.container.runInScope(async () =>
            {
                const repository = new BasketRepository();
                const basket = await repository.findOrFail(1);

                basket.rename("monthly");
                repository.stage(basket);
                await database.engine.commit();
            });

            recorder.note("runInScope() returned");
        });

        expect(recorder.timeline()).toEqual(["runInScope() returned", "renamed: BasketRenamed"]);
        expect(recorder.deliveries()[0]!.frame).toBeNull();
        expect(await loggedWarnings(transport)).toEqual([]);
    });
});
