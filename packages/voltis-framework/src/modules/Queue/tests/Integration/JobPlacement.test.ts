import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { ManualDatabaseTransaction } from "#voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import type { QueueDriver } from "#voltis/modules/Queue/Drivers/QueueDriver";
import { QueuePushInManualTransactionError } from "#voltis/modules/Queue/Errors/QueuePushInManualTransactionError";
import { JobPlacement } from "#voltis/modules/Queue/Internal/JobPlacement";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InMemoryQueueDriver } from "#voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { ShipmentRecordFailure } from "../fixtures/placement-app/modules/Shipping/Application/Exceptions/ShipmentRecordFailure";
import { RecordShipmentJob } from "../fixtures/placement-app/modules/Shipping/Application/Jobs/RecordShipmentJob";
import { ShipmentLedger } from "../fixtures/placement-app/modules/Shipping/Application/Services/ShipmentLedger";

/**
 * `JobPlacement` puts a job where every transaction around the call
 * decides its fate, by the answer `DatabaseManager.transactionPlacementFor()`
 * gives for the connection its driver can join:
 *
 * - `none` or `joinable`: pushed now, so a joined push is a statement of
 *   the transaction around it.
 * - `after-commit`: a hook on the innermost transaction places the job
 *   again when it runs, so the job hops to an outer transaction still
 *   open, and a rollback (a savepoint scope's, a retried attempt's) drops
 *   it with the hook.
 * - `settled` and `manual-handle-open`: refused, with
 *   `TransactionSettledError` (`queue push`) and
 *   `QueuePushInManualTransactionError`.
 *
 * A caller hears a failure as it was thrown, an `AlreadyReportedError`
 * unwrapped. A hook has no caller, so a failure there is logged once on
 * the `Queue` channel, by the hook, or, for a sync job, by the job's own
 * exception chain, which the hook does not repeat, and goes no further:
 * the transaction's `afterCommitHookFailure` never applies, and one job's
 * failure never stops another's hook.
 *
 * The first half drives `place()` over the in-memory driver, whose store
 * shows when a push reached it; the second drives `QueueManager.push()`
 * over the drivers it builds from config: a `database` connection on the
 * fake database, whose INSERT the fake records in its place among the
 * transaction's statements, and a `sync` connection, which runs the
 * job of the scanned `placement-app` tree on the job runtime.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/placement-app", import.meta.url));

/** What a hook logs when the job it holds could not be placed after the COMMIT. */
const UNPLACED_AFTER_COMMIT_MESSAGE = "Work queued inside a transaction could not be placed after its COMMIT, so it will not run.";

const QUEUE_CONFIG: QueueConfigShape = {
    default: "database",
    connections: {
        database: { driver: "database", connection: "primary" },
        archived: { driver: "database", connection: "archive" },
        sync: { driver: "sync" },
    },
};

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

const databasesToRelease: FakeDatabase[] = [];

function buildDatabase(): FakeDatabase
{
    const database = FakeDatabase.create({
        extraConnections: {
            archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "archive_user" },
        },
        defaultResult: { rows: [], affectedCount: 1, columnNames: [] },
    });

    databasesToRelease.push(database);

    return database;
}

function placementOver(database: FakeDatabase): JobPlacement
{
    return new JobPlacement(async (connectionName) => await database.manager.transactionPlacementFor(connectionName));
}

/** A job of the contract key, named `ContractJob`, with an id that sorts by `sequence`. */
function envelopeNumbered(sequence: number, overrides: Partial<QueuedJobEnvelope> = {}): QueuedJobEnvelope
{
    return TestJobEnvelopes.of({ ...overrides, id: TestJobEnvelopes.idAt(sequence) });
}

function idsHeldBy(driver: InMemoryQueueDriver): readonly string[]
{
    return driver.jobs().map((queuedJob) => queuedJob.envelope.id);
}

/** A driver joining no transaction whose every push throws `failure`, whatever kind of value it is. */
function driverThrowing(failure: unknown): QueueDriver
{
    return {
        transactionConnection: null,
        push: async function(): Promise<void>
        {
            throw failure;
        },
    };
}

/** A queue manager over the scanned tree, its database connections on `database`, its sync connection on the job runtime. */
function queueManagerOver(database: FakeDatabase): QueueManager
{
    const container = fixtureTree.createContainer();

    container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        database.manager,
        "DatabaseManager"
    );

    const manager = new QueueManager(QueueSettings.fromConfig(QUEUE_CONFIG, false, null), container, new FrameworkJobRegistry());

    manager.connectJobKernel(JobKernelHarness.kernelOver(container));

    return manager;
}

/** The text of every statement the fake ran on one database connection, in order. */
function textsOn(database: FakeDatabase, connectionName: string): readonly string[]
{
    return database.statements({ connectionName: connectionName }).map((statement) => statement.text);
}

/** The statements on one connection, an INSERT into the jobs table reduced to its first words. */
function statementsOn(database: FakeDatabase, connectionName: string): readonly string[]
{
    return textsOn(database, connectionName).map((text) => text.startsWith("insert into \"jobs\"") ? "insert into \"jobs\"" : text);
}

async function queueRecordsAt(level: LogLevel): Promise<readonly LogRecord[]>
{
    return (await recordsCapturedOnChannel(logTransport, "Queue")).filter((record) => record.level === level);
}

async function databaseErrorRecords(): Promise<readonly LogRecord[]>
{
    return (await recordsCapturedOnChannel(logTransport, "Database")).filter((record) => record.level === LogLevel.ERROR);
}

function serialisationFailure(): SerializationFailureError
{
    return new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "insert", parameterCount: 0 });
}

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
});

afterEach(async () =>
{
    for (const database of databasesToRelease.splice(0))
    {
        await database.release();
    }

    ShipmentLedger.reset();
    restoreLogger();
});

describe("JobPlacement.place(): where the job goes", () =>
{
    test("with no transaction around the call, the job is pushed before place() resolves", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver({ transactionConnection: "primary" });

        await placementOver(database).place(driver, envelopeNumbered(1));

        expect(idsHeldBy(driver)).toEqual([TestJobEnvelopes.idAt(1)]);
    });

    test("inside a transaction on the driver's own connection, the job joins it: pushed at once, while the transaction is still open", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver({ transactionConnection: "primary" });

        const heldInsideTransaction = await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driver, envelopeNumbered(1));

            return idsHeldBy(driver);
        });

        expect(heldInsideTransaction).toEqual([TestJobEnvelopes.idAt(1)]);
        expect(driver.callsOf("push")).toBe(1);
    });

    test.each([
        ["a driver that joins no transaction", null],
        ["a driver on another connection", "archive"],
    ])("inside a transaction on 'primary', %s waits for the COMMIT, and is pushed once it stands", async (_label, transactionConnection) =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver({ transactionConnection: transactionConnection });

        const heldInsideTransaction = await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driver, envelopeNumbered(1));

            return idsHeldBy(driver);
        });

        expect(heldInsideTransaction).toEqual([]);
        expect(idsHeldBy(driver)).toEqual([TestJobEnvelopes.idAt(1)]);
    });

    test("a read-only transaction on the driver's own connection cannot take the job, so it waits for the COMMIT", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver({ transactionConnection: "primary" });

        const heldInsideTransaction = await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driver, envelopeNumbered(1));

            return idsHeldBy(driver);
        }, { readOnly: true });

        expect(heldInsideTransaction).toEqual([]);
        expect(idsHeldBy(driver)).toEqual([TestJobEnvelopes.idAt(1)]);
    });

    test("a job waiting for a COMMIT is dropped when the transaction rolls back", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();

        await FailureCapture.rejection(async () => await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driver, envelopeNumbered(1));

            throw new Error("the work failed");
        }));

        expect(idsHeldBy(driver)).toEqual([]);
        expect(driver.callsOf("push")).toBe(0);
    });

    test("a savepoint scope's rollback drops the job queued inside it, and keeps the one queued beside it", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const placement = placementOver(database);

        await database.manager.connection("primary").transaction(async (transaction) =>
        {
            await placement.place(driver, envelopeNumbered(1));

            await FailureCapture.rejection(async () => await transaction.savepoint(async () =>
            {
                await placement.place(driver, envelopeNumbered(2));

                throw new Error("the scope's work failed");
            }));
        });

        expect(idsHeldBy(driver)).toEqual([TestJobEnvelopes.idAt(1)]);
    });

    test("a retried attempt's rollback drops the job it queued, so the job is pushed once, by the attempt that commits", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const placement = placementOver(database);
        let attemptNumber = 0;

        await database.manager.connection("primary").transaction(async () =>
        {
            attemptNumber += 1;

            await placement.place(driver, envelopeNumbered(attemptNumber));

            if (attemptNumber === 1)
            {
                throw serialisationFailure();
            }
        }, { retries: 1 });

        expect(idsHeldBy(driver)).toEqual([TestJobEnvelopes.idAt(2)]);
    });

    test("a job queued in an inner transaction on another connection hops, at the inner COMMIT, into the outer transaction on the driver's own connection", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver({ transactionConnection: "primary" });
        const observed: string[] = [];

        await database.manager.connection("primary").transaction(async () =>
        {
            await database.manager.connection("archive").transaction(async () =>
            {
                await placementOver(database).place(driver, envelopeNumbered(1));
                observed.push(`inside 'archive': ${idsHeldBy(driver).length} pushed`);
            });

            observed.push(`back in 'primary', still open: ${idsHeldBy(driver).length} pushed`);
        });

        expect(observed).toEqual(["inside 'archive': 0 pushed", "back in 'primary', still open: 1 pushed"]);
    });

    test("a job for the inner connection of nested transactions waits for the outermost COMMIT, and is dropped when it rolls back", async () =>
    {
        const database = buildDatabase();
        const committedDriver = new InMemoryQueueDriver({ transactionConnection: "archive" });
        const rolledBackDriver = new InMemoryQueueDriver({ transactionConnection: "archive" });
        const observed: string[] = [];

        await database.manager.connection("primary").transaction(async () =>
        {
            await database.manager.connection("archive").transaction(async () =>
            {
                await placementOver(database).place(committedDriver, envelopeNumbered(1));
            });

            observed.push(`after the COMMIT of 'archive': ${idsHeldBy(committedDriver).length} pushed`);
        });

        observed.push(`after the COMMIT of 'primary': ${idsHeldBy(committedDriver).length} pushed`);

        await FailureCapture.rejection(async () => await database.manager.connection("primary").transaction(async () =>
        {
            await database.manager.connection("archive").transaction(async () =>
            {
                await placementOver(database).place(rolledBackDriver, envelopeNumbered(2));
            });

            throw new Error("the outer work failed");
        }));

        expect(observed).toEqual(["after the COMMIT of 'archive': 0 pushed", "after the COMMIT of 'primary': 1 pushed"]);
        expect(idsHeldBy(rolledBackDriver)).toEqual([]);
    });
});

describe("JobPlacement.place(): the refusals", () =>
{
    test("a job queued by work a transaction left running, once it has settled, is refused as a late queue push and never pushed", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const transactionReturned = Promise.withResolvers<void>();
        const leftOverPush: Promise<unknown>[] = [];

        await database.manager.connection("primary").transaction(async () =>
        {
            leftOverPush.push((async () =>
            {
                await transactionReturned.promise;

                return await FailureCapture.rejection(
                    async () => await placementOver(database).place(driver, envelopeNumbered(1)),
                    TransactionSettledError
                );
            })());
        });

        transactionReturned.resolve();

        const refusal = await leftOverPush[0];

        expect(refusal).toMatchObject({ connectionName: "primary", settledOutcome: "committed", work: "queue push" });
        expect((refusal as Error).message).toContain("A job was queued by work the transaction on connection 'primary' started and did not await");
        expect(driver.callsOf("push")).toBe(0);
    });

    test.each([
        ["a job", "job", TestJobEnvelopes.JOB_KEY, "ContractJob", "Job 'ContractJob' cannot be queued"],
        ["one of the framework's own jobs", "framework", "voltis#PruneFinishedJobsJob", "PruneFinishedJobsJob", "Job 'PruneFinishedJobsJob' cannot be queued"],
        [
            "a delivery to a queued listener",
            "listener",
            "modules/Reports/Application/Listeners/NotifyAuditors.ts#NotifyAuditors",
            "NotifyAuditors",
            "A delivery to the queued listener 'NotifyAuditors' cannot be queued",
        ],
    ] as const)("%s queued while a beginTransaction() handle is open in the request is refused, named by its class and never pushed", async (_label, kind, classKey, className, phrase) =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();

        const refusal = await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection("archive").beginTransaction();

            try
            {
                return await FailureCapture.rejection(
                    async () => await placementOver(database).place(driver, envelopeNumbered(1, { kind: kind, job: classKey })),
                    QueuePushInManualTransactionError
                );
            }
            finally
            {
                await handle.rollback();
            }
        });

        expect(refusal).toMatchObject({ className: className, kind: kind });
        expect(refusal.message).toContain(`${phrase} while a beginTransaction() handle is open in the request`);
        expect(driver.callsOf("push")).toBe(0);
    });

    test("a job queued by work a rolled-back savepoint scope left running is refused, so it cannot outlive the rollback that undid the scope", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const scopeRolledBack = Promise.withResolvers<void>();
        const stragglerPush: Promise<unknown>[] = [];

        await database.manager.connection("primary").transaction(async (transaction) =>
        {
            await FailureCapture.rejection(async () => await transaction.savepoint(async () =>
            {
                stragglerPush.push((async () =>
                {
                    await scopeRolledBack.promise;

                    return await FailureCapture.rejection(
                        async () => await placementOver(database).place(driver, envelopeNumbered(1)),
                        SavepointScopeConflictError
                    );
                })());

                throw new Error("the scope's work failed");
            }));

            scopeRolledBack.resolve();
            await stragglerPush[0];
        });

        const refusal = await stragglerPush[0];

        expect(refusal).toMatchObject({ connectionName: "primary", conflict: "scope-ended" });
        expect((refusal as Error).message).toContain(
            "A job, or a delivery to a queued listener, was queued inside the transaction on connection 'primary' from " +
            "savepoint 'voltis_savepoint_1', which has already rolled back."
        );
        expect((refusal as Error).message).not.toContain("hook");
        expect(idsHeldBy(driver)).toEqual([]);
    });
});

describe("JobPlacement.place(): a failure, to a caller and in a hook", () =>
{
    test("a push that fails with no transaction around it is thrown to the caller as itself, and logged by nothing", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const storeFailure = new Error("the queue store is unreachable");

        driver.failNext("push", storeFailure);

        const failure = await FailureCapture.rejection(async () => await placementOver(database).place(driver, envelopeNumbered(1)));

        expect(failure).toBe(storeFailure);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test.each([
        ["an error", new ShipmentRecordFailure("unwrapped")],
        ["a value that is not an error", "a thrown string"],
    ])("a caller hears the original failure an AlreadyReportedError wraps, when it is %s", async (_label, original) =>
    {
        const database = buildDatabase();

        const failure = await FailureCapture.rejection(
            async () => await placementOver(database).place(driverThrowing(new AlreadyReportedError(original)), envelopeNumbered(1))
        );

        expect(failure).toBe(original);
    });

    test("a push that fails in a hook is logged once on the Queue channel, naming the job's class and id, and the transaction resolves", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();

        driver.failNext("push", new Error("the queue store is unreachable"));

        await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driver, envelopeNumbered(1));
        });

        const errors = await queueRecordsAt(LogLevel.ERROR);

        expect(errors).toHaveLength(1);
        expect(errors[0]?.message).toBe(UNPLACED_AFTER_COMMIT_MESSAGE);
        expect(errors[0]?.context).toEqual({
            kind: "job",
            job: "ContractJob",
            jobId: TestJobEnvelopes.idAt(1),
            error: "the queue store is unreachable",
        });
        expect(await databaseErrorRecords()).toEqual([]);
    });

    test("a hook's failure goes no further even when the transaction asks for afterCommit failures to throw", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const hookRuns: string[] = [];

        driver.failNext("push", new Error("the queue store is unreachable"));

        const transactionResult = await database.manager.connection("primary").transaction(async (transaction) =>
        {
            await placementOver(database).place(driver, envelopeNumbered(1));
            transaction.afterCommit(() =>
            {
                hookRuns.push("the transaction's own hook");
            });

            return "committed";
        }, { afterCommitHookFailure: "throw" });

        expect(transactionResult).toBe("committed");
        expect(hookRuns).toEqual(["the transaction's own hook"]);
        expect(await queueRecordsAt(LogLevel.ERROR)).toHaveLength(1);
    });

    test("one job's failed push never stops another job's hook", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();
        const placement = placementOver(database);

        driver.failNext("push", new Error("the queue store is unreachable"));

        await database.manager.connection("primary").transaction(async () =>
        {
            await placement.place(driver, envelopeNumbered(1));
            await placement.place(driver, envelopeNumbered(2));
        });

        expect(idsHeldBy(driver)).toEqual([TestJobEnvelopes.idAt(2)]);
        expect((await queueRecordsAt(LogLevel.ERROR)).map((record) => record.context["jobId"])).toEqual([TestJobEnvelopes.idAt(1)]);
    });

    test("a failure the hook meets already reported, as an AlreadyReportedError, is logged by the hook no further", async () =>
    {
        const database = buildDatabase();

        await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driverThrowing(new AlreadyReportedError(new Error("reported upstream"))), envelopeNumbered(1));
        });

        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
        expect(await databaseErrorRecords()).toEqual([]);
    });

    test("a thrown value nothing can turn into text is still reported by the hook, by its built-in description", async () =>
    {
        const database = buildDatabase();

        await database.manager.connection("primary").transaction(async () =>
        {
            await placementOver(database).place(driverThrowing(Object.create(null)), envelopeNumbered(1));
        });

        const errors = await queueRecordsAt(LogLevel.ERROR);

        expect(errors).toHaveLength(1);
        expect(errors[0]?.context).toMatchObject({ jobId: TestJobEnvelopes.idAt(1), error: "[object Object] (its own text could not be read)" });
    });

    test("the hook places the job again, so a beginTransaction() handle opened before the COMMIT refuses it then, and the refusal is logged, not thrown", async () =>
    {
        const database = buildDatabase();
        const driver = new InMemoryQueueDriver();

        await runInTestRequestScope(async () =>
        {
            const handlesOpened: ManualDatabaseTransaction[] = [];

            try
            {
                await database.manager.connection("primary").transaction(async () =>
                {
                    await placementOver(database).place(driver, envelopeNumbered(1));
                    handlesOpened.push(await database.manager.connection("archive").beginTransaction());
                });
            }
            finally
            {
                for (const handle of handlesOpened)
                {
                    await handle.rollback();
                }
            }
        });

        const errors = await queueRecordsAt(LogLevel.ERROR);

        expect(driver.callsOf("push")).toBe(0);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.message).toBe(UNPLACED_AFTER_COMMIT_MESSAGE);
        expect(String(errors[0]?.context["error"])).toContain("Job 'ContractJob' cannot be queued while a beginTransaction() handle is open in the request");
    });
});

describe("QueueManager.push() on a database connection: the job's INSERT stands or falls with the transactions around it", () =>
{
    test("inside a transaction on the queue's own database connection, the INSERT is a statement of that transaction, before its COMMIT", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        await database.manager.connection("primary").transaction(async () =>
        {
            await manager.push(RecordShipmentJob, { label: "joined", fails: false });
        });

        expect(statementsOn(database, "primary")).toEqual(["begin", "insert into \"jobs\"", "commit"]);
    });

    test("inside a transaction on another database connection, the INSERT waits for the COMMIT, then runs on the queue's own connection", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        const archiveStatementsInsideTransaction = await database.manager.connection("primary").transaction(async () =>
        {
            await manager.push(RecordShipmentJob, { label: "waiting", fails: false }, { connection: "archived" });

            return statementsOn(database, "archive");
        });

        expect(archiveStatementsInsideTransaction).toEqual([]);
        expect(statementsOn(database, "archive")).toEqual(["insert into \"jobs\""]);
        expect(statementsOn(database, "primary")).toEqual(["begin", "commit"]);
    });

    test.each([
        ["commits", "commit"],
        ["rolls back", "rollback"],
    ])("a job pushed in an inner transaction hops into the outer one on the queue's connection, and its INSERT stands or falls with it when it %s", async (_label, lastStatement) =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);
        const primaryStatementsAtInnerPush: (readonly string[])[] = [];

        const outerRun = database.manager.connection("primary").transaction(async () =>
        {
            await database.manager.connection("archive").transaction(async () =>
            {
                await manager.push(RecordShipmentJob, { label: "hopping", fails: false });
                primaryStatementsAtInnerPush.push(statementsOn(database, "primary"));
            });

            if (lastStatement === "rollback")
            {
                throw new Error("the outer work failed");
            }
        });

        expect(await outerRun.then(() => "commit", () => "rollback")).toBe(lastStatement);
        expect(primaryStatementsAtInnerPush).toEqual([["begin"]]);
        expect(statementsOn(database, "primary")).toEqual(["begin", "insert into \"jobs\"", lastStatement]);
        expect(statementsOn(database, "archive")).toEqual(["begin", "commit"]);
    });

    test("a push refused for an open beginTransaction() handle names the job's class and sends no INSERT", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        const refusal = await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection("archive").beginTransaction();

            try
            {
                return await FailureCapture.rejection(
                    async () => await manager.push(RecordShipmentJob, { label: "refused", fails: false }),
                    QueuePushInManualTransactionError
                );
            }
            finally
            {
                await handle.rollback();
            }
        });

        expect(refusal).toMatchObject({ className: "RecordShipmentJob", kind: "job" });
        expect(textsOn(database, "primary")).toEqual([]);
    });

    test("a push from work a transaction left running is refused once it has settled, and sends no INSERT", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);
        const transactionReturned = Promise.withResolvers<void>();
        const leftOverPush: Promise<TransactionSettledError>[] = [];

        await database.manager.connection("primary").transaction(async () =>
        {
            leftOverPush.push((async () =>
            {
                await transactionReturned.promise;

                return await FailureCapture.rejection(
                    async () => await manager.push(RecordShipmentJob, { label: "too late", fails: false }),
                    TransactionSettledError
                );
            })());
        });

        transactionReturned.resolve();

        expect(await leftOverPush[0]).toMatchObject({ work: "queue push", settledOutcome: "committed" });
        expect(statementsOn(database, "primary")).toEqual(["begin", "commit"]);
    });

    // Regression: inside a transaction of its own on the queue's connection
    // such a push joined it and stood, even after the transaction that left
    // the work running rolled back, while inside one on another connection
    // it waited for that COMMIT and was dropped there, logged.
    test.each([
        ["on the queue's connection, which it would otherwise join", "primary", ["begin", "rollback", "begin", "commit"], []],
        ["on another connection, whose COMMIT it would otherwise wait for", "archive", ["begin", "rollback"], ["begin", "commit"]],
    ] as const)("a push from work a rolled-back transaction left running is refused at the call inside a transaction of its own %s", async (_, ownConnection, primaryStatements, archiveStatements) =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);
        const transactionReturned = Promise.withResolvers<void>();
        const leftOverPush: Promise<TransactionSettledError>[] = [];

        await FailureCapture.rejection(async () => await database.manager.connection("primary").transaction(async () =>
        {
            leftOverPush.push((async () =>
            {
                await transactionReturned.promise;

                return await database.manager.connection(ownConnection).transaction(async () =>
                    await FailureCapture.rejection(
                        async () => await manager.push(RecordShipmentJob, { label: "too late", fails: false }),
                        TransactionSettledError
                    )
                );
            })());

            throw new Error("the work failed");
        }));

        transactionReturned.resolve();

        expect(await leftOverPush[0]).toMatchObject({ work: "queue push", connectionName: "primary", settledOutcome: "rolled back" });
        expect(statementsOn(database, "primary")).toEqual(primaryStatements);
        expect(statementsOn(database, "archive")).toEqual(archiveStatements);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });
});

describe("QueueManager.push() on a sync connection: the job runs only once every transaction around the call stands", () =>
{
    test("inside a transaction, push() resolves before the job runs, and the job runs after the COMMIT", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);
        const lastStatementAtRun: (string | undefined)[] = [];

        ShipmentLedger.observeRuns(() =>
        {
            lastStatementAtRun.push(textsOn(database, "primary").at(-1));
        });

        const runsInsideTransaction = await database.manager.connection("primary").transaction(async () =>
        {
            await manager.push(RecordShipmentJob, { label: "after commit", fails: false }, { connection: "sync" });

            return ShipmentLedger.runs;
        });

        expect(runsInsideTransaction).toEqual([]);
        expect(ShipmentLedger.runs).toEqual(["after commit"]);
        expect(lastStatementAtRun).toEqual(["commit"]);
    });

    test("inside a transaction that rolls back, the job never runs", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        await FailureCapture.rejection(async () => await database.manager.connection("primary").transaction(async () =>
        {
            await manager.push(RecordShipmentJob, { label: "rolled back", fails: false }, { connection: "sync" });

            throw new Error("the work failed");
        }));

        expect(ShipmentLedger.runs).toEqual([]);
    });

    test("a savepoint scope's rollback drops the job queued inside it, and the one queued beside it runs after the COMMIT", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        await database.manager.connection("primary").transaction(async (transaction) =>
        {
            await manager.push(RecordShipmentJob, { label: "beside the scope", fails: false }, { connection: "sync" });

            await FailureCapture.rejection(async () => await transaction.savepoint(async () =>
            {
                await manager.push(RecordShipmentJob, { label: "inside the scope", fails: false }, { connection: "sync" });

                throw new Error("the scope's work failed");
            }));
        });

        expect(ShipmentLedger.runs).toEqual(["beside the scope"]);
    });

    test("a Promise.all sibling of an open savepoint scope queues its job with no conflict, since the job waits for the COMMIT rather than using the transaction", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);
        const scopeOpened = Promise.withResolvers<void>();
        const siblingPushed = Promise.withResolvers<void>();

        await database.manager.connection("primary").transaction(async (transaction) =>
        {
            await Promise.all([
                transaction.savepoint(async () =>
                {
                    scopeOpened.resolve();
                    await siblingPushed.promise;
                }),
                (async () =>
                {
                    await scopeOpened.promise;
                    await manager.push(RecordShipmentJob, { label: "from the sibling", fails: false }, { connection: "sync" });
                    siblingPushed.resolve();
                })(),
            ]);

            expect(ShipmentLedger.runs).toEqual([]);
        });

        expect(ShipmentLedger.runs).toEqual(["from the sibling"]);
    });

    test("with no transaction around it, a failed sync job throws its own error to the caller, not the already-reported wrapper, and is logged once", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        const failure = await FailureCapture.rejection(
            async () => await manager.push(RecordShipmentJob, { label: "failing", fails: true }, { connection: "sync" }),
            ShipmentRecordFailure
        );

        expect(failure.message).toBe("The shipment 'failing' could not be recorded.");
        expect(await queueRecordsAt(LogLevel.ERROR)).toHaveLength(1);
    });

    test("inside a transaction, a failed sync job is reported once, by its exception chain on the Queue channel naming its class and id, and goes no further", async () =>
    {
        const database = buildDatabase();
        const manager = queueManagerOver(database);

        const transactionResult = await database.manager.connection("primary").transaction(async () =>
        {
            await manager.push(RecordShipmentJob, { label: "failing at the COMMIT", fails: true }, { connection: "sync" });
            await manager.push(RecordShipmentJob, { label: "the next job", fails: false }, { connection: "sync" });

            return "committed";
        }, { afterCommitHookFailure: "throw" });

        const errors = await queueRecordsAt(LogLevel.ERROR);

        expect(transactionResult).toBe("committed");
        expect(ShipmentLedger.runs).toEqual(["failing at the COMMIT", "the next job"]);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.message).toBe(
            "Job 'RecordShipmentJob' failed on its last attempt, 1 of 1, so it will not be retried: The shipment " +
            "'failing at the COMMIT' could not be recorded."
        );
        expect(errors[0]?.context).toMatchObject({ job: "RecordShipmentJob", attempt: 1, maxAttempts: 1 });
        expect(String(errors[0]?.context["jobId"])).toMatch(UUID_V7_PATTERN);
        expect(await databaseErrorRecords()).toEqual([]);
    });
});
