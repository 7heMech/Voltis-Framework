import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { SavepointScopeConflictError } from "@voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { QueuePushInManualTransactionError } from "@voltis/modules/Queue/Errors/QueuePushInManualTransactionError";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { wireLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { WiredLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
    recordsCapturedOnChannel,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LiveQueueStore } from "@voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { RecordShipmentJob } from "../fixtures/placement-app/modules/Shipping/Application/Jobs/RecordShipmentJob";

/**
 * A job queued through `QueueManager` onto a database connection, against
 * real Postgres: the push is an INSERT, so where it is placed decides
 * whether that INSERT is a statement of a transaction around the call, or
 * runs once every transaction around the call has committed. Either way a
 * job exists only if every transaction around the call stands.
 *
 * The fake database shows which statements were sent and in what order
 * (`Integration/JobPlacement.test.ts`); this suite shows what Postgres then
 * holds: what a transaction's own session sees, what another connection
 * sees and when, and what a rollback leaves. Every count is read through
 * the harness's own connection, never through the manager under test,
 * unless a case reads what a transaction's session sees.
 *
 * The queue's database connection `database` writes through the database
 * connection `primary`, and `archived` through `archive`. Both database
 * connections reach the same database, under the test file's schema, so one
 * set of queue tables serves them.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_transactions" });

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/placement-app", import.meta.url));

const QUEUE_CONFIG: QueueConfigShape = {
    default: "database",
    connections: {
        database: { driver: "database", connection: "primary" },
        archived: { driver: "database", connection: "archive" },
    },
};

/** The application names the read and write sides of the split connection run as, so a read says which side it ran on. */
const READ_SIDE_APPLICATION_NAME = "voltis-live-queue-tx-read-side";
const WRITE_SIDE_APPLICATION_NAME = "voltis-live-queue-tx-write-side";

const APPLICATION_NAME_SQL = "select current_setting('application_name') as application_name";

/** A table the stream case reads from, so a stream holds the transaction's session open. */
const STREAMED_TABLE_NAME = "voltis_live_queue_tx_streamed";

const streamedNumbers = table(STREAMED_TABLE_NAME, {
    n: integer(),
});

/** When the clock is frozen, for the cases that bound a time. */
const NOW: Instant = Instant.fromIso("2026-11-11T12:00:00.000Z");

/** What a case throws from a transaction's callback to roll it back. */
class RollbackRequested extends Error
{
    public constructor()
    {
        super("The case asked for a rollback.");
        this.name = "RollbackRequested";
    }
}

let fixtureTree: ScannedFixtureTree | null = null;
let store: LiveQueueStore | null = null;
let twoConnections: WiredLiveManager | null = null;
let splitSides: WiredLiveManager | null = null;
let logTransport: CapturingTransport | null = null;
let restoreLogger: () => void = () => {};

function requireStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened: the gate is closed, or beforeAll() failed.");
    }

    return store;
}

function requireTwoConnections(): DatabaseManager
{
    if (twoConnections === null)
    {
        throw new Error("The two-connection database manager was not wired: the gate is closed, or beforeAll() failed.");
    }

    return twoConnections.manager;
}

function requireSplitSides(): DatabaseManager
{
    if (splitSides === null)
    {
        throw new Error("The split-sides database manager was not wired: the gate is closed, or beforeAll() failed.");
    }

    return splitSides.manager;
}

/**
 * A queue manager over a fresh container of the placement fixture, its
 * database connections on `databaseManager`, as a booted app's container
 * holds the Database module's manager.
 */
function queueManagerOver(databaseManager: DatabaseManager): QueueManager
{
    if (fixtureTree === null)
    {
        throw new Error("The placement fixture was not scanned: the gate is closed, or beforeAll() failed.");
    }

    const container = fixtureTree.createContainer();

    // The container only uses the class as a lookup token, as the
    // Database module's own registration does.
    container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        databaseManager,
        "DatabaseManager"
    );

    return new QueueManager(QueueSettings.fromConfig(QUEUE_CONFIG, false, null), container, new FrameworkJobRegistry());
}

/** Queues the placement fixture's job, labelled so a case can tell its jobs apart. */
async function pushLabelled(queueManager: QueueManager, label: string, connection?: string): Promise<void>
{
    await queueManager.push(
        RecordShipmentJob,
        { label: label, fails: false },
        connection === undefined ? undefined : { connection: connection }
    );
}

/** The labels of every job the jobs table holds, as another connection sees it, sorted. */
async function storedLabels(): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        `select payload->>'label' as label from ${requireStore().qualifiedName("jobs")} order by label`
    );

    return result.rows.map((row) => String(row["label"]));
}

/** The labels a transaction's own session sees in the jobs table, sorted. */
async function labelsSeenBy(transaction: DatabaseTransaction): Promise<readonly string[]>
{
    const rows = await transaction.select(
        `select payload->>'label' as label from ${requireStore().qualifiedName("jobs")} order by label`
    );

    return rows.map((row) => String(row["label"]));
}

/** Runs `work` inside a transaction on `connectionName` that rolls back, and hands back what it saw first. */
async function inRolledBackTransaction<ResultType>(
    connectionName: string,
    work: (transaction: DatabaseTransaction) => Promise<ResultType>
): Promise<ResultType>
{
    const seen: ResultType[] = [];

    await FailureCapture.rejection(
        async () => await requireTwoConnections().connection(connectionName).transaction(async (transaction) =>
        {
            seen.push(await work(transaction));

            throw new RollbackRequested();
        }),
        RollbackRequested
    );

    if (seen.length !== 1)
    {
        throw new Error("The rolled-back transaction's work did not run to its end.");
    }

    return seen[0] as ResultType;
}

/**
 * Starts `leftOverWork` inside a transaction on 'primary' without
 * awaiting it, as fire-and-forget code does, lets that transaction settle
 * as `settlesAs` says, and only then lets the work go on. Hands back what
 * the work came to.
 */
async function workLeftRunningBy<ResultType>(
    settlesAs: "committed" | "rolled back",
    leftOverWork: () => Promise<ResultType>
): Promise<ResultType>
{
    const transactionSettled = Promise.withResolvers<void>();
    const leftOverRuns: Promise<ResultType>[] = [];
    const startLeftOverWork = async (): Promise<void> =>
    {
        leftOverRuns.push((async () =>
        {
            await transactionSettled.promise;

            return await leftOverWork();
        })());
    };

    if (settlesAs === "committed")
    {
        await requireTwoConnections().connection("primary").transaction(startLeftOverWork);
    }
    else
    {
        await inRolledBackTransaction("primary", startLeftOverWork);
    }

    transactionSettled.resolve();

    const [leftOverRun] = leftOverRuns;

    if (leftOverRun === undefined)
    {
        throw new Error("The transaction's work did not start the left-over work.");
    }

    return await leftOverRun;
}

function requireLogTransport(): CapturingTransport
{
    if (logTransport === null)
    {
        throw new Error("No capturing logger is installed: the gate is closed, or beforeEach() failed.");
    }

    return logTransport;
}

/** Freezes the framework clock at `instant`, which the queue stamps each job's times from. */
function freezeClockAt(instant: Instant): void
{
    Clock.bind(new FrozenClock(instant));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    ensureTestLoggerBootstrapped();

    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-tx-store" });
    twoConnections = wireLiveManager(harness, {
        applicationName: "voltis-live-queue-tx-primary",
        withEncryption: false,
        databaseConfig: {
            connections: {
                primary: harness.connectionConfigEntry({ applicationName: "voltis-live-queue-tx-primary" }),
                archive: harness.connectionConfigEntry({ applicationName: "voltis-live-queue-tx-archive" }),
            },
        },
    });
    splitSides = wireLiveManager(harness, {
        applicationName: "voltis-live-queue-tx-split",
        withEncryption: false,
        connectionOverrides: {
            read: { applicationName: READ_SIDE_APPLICATION_NAME },
            write: { applicationName: WRITE_SIDE_APPLICATION_NAME },
        },
    });

    await harness.adminExecuteRaw(
        `create table "${harness.schemaName}"."${STREAMED_TABLE_NAME}" (n integer not null);
        insert into "${harness.schemaName}"."${STREAMED_TABLE_NAME}" (n) select generate_series(1, 5);`
    );
});

afterAll(async () =>
{
    await splitSides?.manager.shutdown();
    await twoConnections?.manager.shutdown();
    await store?.close();
    await harness.stop();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;

    await requireStore().empty();
});

afterEach(() =>
{
    resetBoundClock();
    restoreLogger();
    restoreLogger = () => {};
});

describe("a job queued inside a transaction on the queue's own connection joins it", () =>
{
    liveTest("its INSERT is a statement of the transaction: the transaction's session sees the job, another connection does not until the COMMIT", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const seenInside = await requireTwoConnections().connection("primary").transaction(async (transaction) =>
        {
            await pushLabelled(queueManager, "joined");

            return { bySession: await labelsSeenBy(transaction), byAnotherConnection: await storedLabels() };
        });

        expect(seenInside).toEqual({ bySession: ["joined"], byAnotherConnection: [] });
        expect(await storedLabels()).toEqual(["joined"]);
    });

    liveTest("when the transaction rolls back the job never exists, though its INSERT had been sent", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const seenInside = await inRolledBackTransaction("primary", async (transaction) =>
        {
            await pushLabelled(queueManager, "rolled back");

            return await labelsSeenBy(transaction);
        });

        expect(seenInside).toEqual(["rolled back"]);
        expect(await storedLabels()).toEqual([]);
    });

    liveTest("a savepoint scope's rollback takes the job queued inside it, and the one queued beside it stands with the COMMIT", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        await requireTwoConnections().connection("primary").transaction(async (transaction) =>
        {
            await FailureCapture.rejection(async () => await transaction.savepoint(async () =>
            {
                await pushLabelled(queueManager, "inside the scope");

                throw new RollbackRequested();
            }), RollbackRequested);

            await pushLabelled(queueManager, "beside the scope");
        });

        expect(await storedLabels()).toEqual(["beside the scope"]);
    });

    liveTest("a retried attempt's rollback takes the job that attempt queued, so only the attempt that commits leaves one", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());
        let attempt = 0;

        await requireTwoConnections().connection("primary").transaction(async () =>
        {
            attempt += 1;
            await pushLabelled(queueManager, `attempt ${attempt}`);

            if (attempt === 1)
            {
                throw new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "insert", parameterCount: 0 });
            }
        }, { retries: 1 });

        expect(attempt).toBe(2);
        expect(await storedLabels()).toEqual(["attempt 2"]);
    });
});

describe("a transaction that cannot take the INSERT is not joined, so the job waits for its COMMIT", () =>
{
    liveTest("inside a read-only transaction on the queue's connection, which would refuse the INSERT, nothing is stored until the COMMIT", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const seenInside = await requireTwoConnections().connection("primary").transaction(async (transaction) =>
        {
            await pushLabelled(queueManager, "after a read-only transaction");

            return { bySession: await labelsSeenBy(transaction), byAnotherConnection: await storedLabels() };
        }, { readOnly: true });

        expect(seenInside).toEqual({ bySession: [], byAnotherConnection: [] });
        expect(await storedLabels()).toEqual(["after a read-only transaction"]);
    });

    liveTest("a job queued while a stream holds the transaction's session waits for the COMMIT, even once the stream has closed", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const seenAfterStreamClosed = await requireTwoConnections().connection("primary").transaction(async (transaction) =>
        {
            const streamedRows = transaction.from(streamedNumbers).select(streamedNumbers.n).stream({ batchSize: 1 });

            await streamedRows.next();
            await pushLabelled(queueManager, "queued beside a stream");
            await streamedRows.close();

            return { bySession: await labelsSeenBy(transaction), byAnotherConnection: await storedLabels() };
        });

        expect(seenAfterStreamClosed).toEqual({ bySession: [], byAnotherConnection: [] });
        expect(await storedLabels()).toEqual(["queued beside a stream"]);
    });

    liveTest.each([
        ["commits", true, ["after the COMMIT"]],
        ["rolls back", false, []],
    ] as const)("a job for the 'archived' queue connection, which writes through 'archive', queued inside a transaction on 'primary', is stored only once that transaction commits, so none exists when it %s", async (_label, commits, expectedLabels) =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());
        const pushInside = async (): Promise<readonly string[]> =>
        {
            await pushLabelled(queueManager, "after the COMMIT", "archived");

            return await storedLabels();
        };

        const seenInside = commits
            ? await requireTwoConnections().connection("primary").transaction(async () => await pushInside())
            : await inRolledBackTransaction("primary", async () => await pushInside());

        expect(seenInside).toEqual([]);
        expect(await storedLabels()).toEqual(expectedLabels);
    });
});

describe("nested transactions on different connections: the job stands or falls with the outermost", () =>
{
    liveTest.each([
        ["commits", true, ["hopped"]],
        ["rolls back", false, []],
    ] as const)("a job queued in an inner transaction on another connection hops, at the inner COMMIT, into the outer transaction on the queue's connection, and stands or falls with it when it %s", async (_label, outerCommits, expectedLabels) =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());
        const outerWork = async (outer: DatabaseTransaction): Promise<{ readonly atInnerPush: readonly string[]; readonly afterInnerCommit: readonly string[]; readonly byAnotherConnection: readonly string[] }> =>
        {
            const atInnerPush = await requireTwoConnections().connection("archive").transaction(async () =>
            {
                await pushLabelled(queueManager, "hopped");

                return await labelsSeenBy(outer);
            });

            return { atInnerPush: atInnerPush, afterInnerCommit: await labelsSeenBy(outer), byAnotherConnection: await storedLabels() };
        };

        const seenInside = outerCommits
            ? await requireTwoConnections().connection("primary").transaction(outerWork)
            : await inRolledBackTransaction("primary", outerWork);

        // Still inside the outer transaction after the inner COMMIT, the
        // INSERT has joined it: its session sees the job, another
        // connection does not.
        expect(seenInside).toEqual({ atInnerPush: [], afterInnerCommit: ["hopped"], byAnotherConnection: [] });
        expect(await storedLabels()).toEqual(expectedLabels);
    });

    liveTest.each([
        ["commits", true, ["waited for the outermost"]],
        ["rolls back", false, []],
    ] as const)("a job queued in an inner transaction on the queue's own connection, inside one on another, waits past the inner COMMIT for the outermost, so none exists when the outermost %s", async (_label, outerCommits, expectedLabels) =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());
        const outerWork = async (): Promise<{ readonly byInnerSession: readonly string[]; readonly afterInnerCommit: readonly string[] }> =>
        {
            const byInnerSession = await requireTwoConnections().connection("primary").transaction(async (inner) =>
            {
                await pushLabelled(queueManager, "waited for the outermost");

                return await labelsSeenBy(inner);
            });

            return { byInnerSession: byInnerSession, afterInnerCommit: await storedLabels() };
        };

        const seenInside = outerCommits
            ? await requireTwoConnections().connection("archive").transaction(outerWork)
            : await inRolledBackTransaction("archive", outerWork);

        // The inner transaction on 'primary' committed with no job in it,
        // since two transactions were open when the job was queued.
        expect(seenInside).toEqual({ byInnerSession: [], afterInnerCommit: [] });
        expect(await storedLabels()).toEqual(expectedLabels);
    });
});

describe("a push the placement refuses, and nothing is inserted", () =>
{
    liveTest("a Promise.all sibling of an open savepoint scope is refused with SavepointScopeConflictError, since its INSERT would run inside that savepoint and be undone with it", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());
        const scopeOpened = Promise.withResolvers<void>();
        const siblingSettled = Promise.withResolvers<void>();

        const [, refusal] = await requireTwoConnections().connection("primary").transaction(async (transaction) =>
            await Promise.all([
                transaction.savepoint(async () =>
                {
                    scopeOpened.resolve();
                    await siblingSettled.promise;
                }),
                (async () =>
                {
                    await scopeOpened.promise;

                    try
                    {
                        return await FailureCapture.rejection(
                            async () => await pushLabelled(queueManager, "from the sibling"),
                            SavepointScopeConflictError
                        );
                    }
                    finally
                    {
                        siblingSettled.resolve();
                    }
                })(),
            ])
        );

        expect(refusal).toMatchObject({ connectionName: "primary", conflict: "outside-open-scope" });
        expect(refusal.message).toContain(
            "A statement was issued on connection 'primary' from outside the open savepoint scope (savepoint 'voltis_savepoint_1')"
        );
        expect(await storedLabels()).toEqual([]);
    });

    liveTest("a push while a beginTransaction() handle is open anywhere in the request is refused, whatever connection the handle is on", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const refusal = await runInTestRequestScope(async () =>
        {
            const handle = await requireTwoConnections().connection("archive").beginTransaction();

            try
            {
                return await FailureCapture.rejection(
                    async () => await pushLabelled(queueManager, "beside a handle"),
                    QueuePushInManualTransactionError
                );
            }
            finally
            {
                await handle.rollback();
            }
        });

        expect(refusal).toMatchObject({ className: "RecordShipmentJob", kind: "job" });
        expect(refusal.message).toContain("Job 'RecordShipmentJob' cannot be queued while a beginTransaction() handle is open in the request");
        expect(await storedLabels()).toEqual([]);
    });

    liveTest("work a committed transaction left running is refused when it queues a job once the transaction has settled", async () =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const refusal = await workLeftRunningBy("committed", async () =>
            await FailureCapture.rejection(
                async () => await pushLabelled(queueManager, "too late"),
                TransactionSettledError
            )
        );

        expect(refusal).toMatchObject({ connectionName: "primary", settledOutcome: "committed", work: "queue push" });
        expect(await storedLabels()).toEqual([]);
    });

    // Regression: inside a transaction of its own on the queue's connection
    // such a push joined it and stood, even after the transaction that left
    // the work running rolled back, while inside one on another connection
    // it waited for that COMMIT and was dropped there, logged.
    liveTest.each([
        ["on the queue's own connection, which it would otherwise join", "primary"],
        ["on another connection, whose COMMIT it would otherwise wait for", "archive"],
    ] as const)("work a rolled-back transaction left running is refused at the call inside a transaction of its own %s, and nothing is inserted", async (_label, ownConnection) =>
    {
        const queueManager = queueManagerOver(requireTwoConnections());

        const refusal = await workLeftRunningBy("rolled back", async () =>
            await requireTwoConnections().connection(ownConnection).transaction(async () =>
                await FailureCapture.rejection(
                    async () => await pushLabelled(queueManager, "too late, in a transaction of its own"),
                    TransactionSettledError
                )
            )
        );

        expect(refusal).toMatchObject({ connectionName: "primary", settledOutcome: "rolled back", work: "queue push" });
        expect(refusal.message).toContain("so that work cannot queue one, even inside a transaction it opens itself");
        expect(await storedLabels()).toEqual([]);
        expect(await recordsCapturedOnChannel(requireLogTransport(), "Queue")).toEqual([]);
    });
});

describe("what a push leaves behind it", () =>
{
    liveTest("a push flags the request sticky, so its later reads go to the write side, while another request's reads stay on the read side", async () =>
    {
        const queueManager = queueManagerOver(requireSplitSides());
        const connection = requireSplitSides().connection("primary");

        const sidesInRequest = await runInTestRequestScope(async () =>
        {
            const beforePush = await connection.scalar(APPLICATION_NAME_SQL);

            await pushLabelled(queueManager, "sticky");

            return { beforePush: beforePush, afterPush: await connection.scalar(APPLICATION_NAME_SQL) };
        });
        const inNextRequest = await runInTestRequestScope(async () => await connection.scalar(APPLICATION_NAME_SQL));

        expect(sidesInRequest).toEqual({ beforePush: READ_SIDE_APPLICATION_NAME, afterPush: WRITE_SIDE_APPLICATION_NAME });
        expect(inNextRequest).toBe(READ_SIDE_APPLICATION_NAME);
        expect(await storedLabels()).toEqual(["sticky"]);
    });

    // Postgres stores times far past what an `Instant` reaches, so the
    // queue's own bound is the latest an `Instant` holds: a job delayed to
    // that end is stored as an ordinary job, its time bound as a year with
    // six digits, and read back to the millisecond. A job that can be
    // retried needs room for its retries' waits before that end too, so
    // only a job of one attempt can be delayed to the very end.
    liveTest.each([
        ["an hour before Instant.LATEST, for a job the default backoff retries", 3_600_000, undefined],
        ["exactly at Instant.LATEST, for a job of one attempt, which no retry can take past it", 0, 1],
    ] as const)("a delay ending %s is stored, and read back as that very instant", async (_label, millisecondsBeforeLatest, maxAttempts) =>
    {
        freezeClockAt(NOW);

        const availableAt = Instant.fromEpochMilliseconds(Instant.LATEST.toEpochMilliseconds() - millisecondsBeforeLatest);
        const delay = Duration.ofMilliseconds(availableAt.toEpochMilliseconds() - NOW.toEpochMilliseconds());

        await queueManagerOver(requireTwoConnections()).push(
            RecordShipmentJob,
            { label: "delayed to the end", fails: false },
            maxAttempts === undefined ? { delay: delay } : { delay: delay, maxAttempts: maxAttempts }
        );

        const result = await harness.adminExecute(
            `select available_at, created_at,
                round(extract(epoch from available_at) * 1000)::bigint::text as available_at_ms
            from ${requireStore().qualifiedName("jobs")}`
        );
        const storedRow = result.rows[0] ?? {};

        expect(result.rows).toHaveLength(1);
        expect(storedRow["available_at_ms"]).toBe(String(availableAt.toEpochMilliseconds()));
        expect((storedRow["available_at"] as Instant).equals(availableAt)).toBe(true);
        expect((storedRow["created_at"] as Instant).equals(NOW)).toBe(true);
    });

    liveTest("a delay ending one millisecond past Instant.LATEST is refused as the delay option, before any INSERT, even for a job of one attempt", async () =>
    {
        freezeClockAt(NOW);

        const delay = Duration.ofMilliseconds(Instant.LATEST.toEpochMilliseconds() - NOW.toEpochMilliseconds() + 1);

        const refusal = await FailureCapture.rejection(
            async () => await queueManagerOver(requireTwoConnections()).push(
                RecordShipmentJob,
                { label: "past the end", fails: false },
                { delay: delay, maxAttempts: 1 }
            ),
            QueueOptionInvalidError
        );

        expect([refusal.option, refusal.className]).toEqual(["delay", "RecordShipmentJob"]);
        expect(refusal.message).toContain("it would end after 13 September 275760, the latest time the queue can store");
        expect(await storedLabels()).toEqual([]);
    });
});
