import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Job } from "#voltis/modules/Application/Job";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { InvalidJobClassError } from "#voltis/modules/Job/Errors/InvalidJobClassError";
import { JobPayloadError } from "#voltis/modules/Job/Errors/JobPayloadError";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { QueueSchemaSql } from "#voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTables } from "#voltis/modules/Queue/Drivers/Database/QueueTables";
import { PruneFinishedJobsJob } from "#voltis/modules/Queue/FrameworkJobs/PruneFinishedJobsJob";
import { Queue } from "#voltis/modules/Queue/Queue";
import { QueueClosedError } from "#voltis/modules/Queue/Errors/QueueClosedError";
import { QueueConfigInvalidError } from "#voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueDriverNotWorkableError } from "#voltis/modules/Queue/Errors/QueueDriverNotWorkableError";
import { QueueOptionInvalidError } from "#voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { QueueWiringError } from "#voltis/modules/Queue/Errors/QueueWiringError";
import { UnknownQueueConnectionError } from "#voltis/modules/Queue/Errors/UnknownQueueConnectionError";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { QueueGateway } from "#voltis/modules/Queue/QueueGateway";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    runInEndingTestRequestScope,
    runInTestRequestScope,
} from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { InvoiceIssuedEvent } from "../fixtures/queue-manager-app/modules/Billing/Application/Events/InvoiceIssuedEvent";
import { invoiceVoidedEventClass } from "../fixtures/queue-manager-app/modules/Billing/Application/Events/InvoiceVoidedEvent";
import { archiveInvoicesJobClass } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/ArchiveInvoicesJob";
import { ChargeCardJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/ChargeCardJob";
import { ExportStatementJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/ExportStatementJob";
import { NotifyJob as BillingNotifyJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/NotifyJob";
import { RebuildLedgerJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/RebuildLedgerJob";
import { SendInvoiceJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/SendInvoiceJob";
import { auditInvoicesListenerClass } from "../fixtures/queue-manager-app/modules/Billing/Application/Listeners/AuditInvoices";
import { NotifyAccountsTeam } from "../fixtures/queue-manager-app/modules/Billing/Application/Listeners/NotifyAccountsTeam";
import { QueuedWorkLog } from "../fixtures/queue-manager-app/modules/Billing/Application/Services/QueuedWorkLog";
import { LedgerClient } from "../fixtures/queue-manager-app/modules/Billing/Infrastructure/Services/LedgerClient";

/**
 * `QueueManager`, the one place work is queued from: `push()` for a job,
 * `pushListener()` for a delivery to a queued listener, and, through the
 * `FrameworkJobQueue` it hands out once, the framework's own jobs.
 *
 * Every push checks everything before anything is stored or run.
 * `push()` and `pushListener()` check in an order that names the most
 * useful problem: the classes first, so every later refusal can name
 * the work; then whether the queue is still open and the request around
 * the call still live; then the options, the payload and the
 * connection; and only then does a driver receive the envelope, placed
 * where the transactions around the call decide its fate.
 * `FrameworkJobQueue.push()` checks its job whole, options and payload
 * included, before the queue's state.
 *
 * The fixture is a committed userland tree the container scans: jobs
 * with and without payloads and queue statics, a `runOnce` job, a name
 * two modules share, classes with no export path, a queued listener
 * and the event it hears. A sync connection runs a job through a real
 * job kernel, which shows what reached the job; a database connection
 * over the fake database shows the stored envelope, column by column,
 * in the insert its driver sends.
 *
 * The rules each piece applies on its own (the option resolver's
 * order, the payload codec's refusals, the placement outcomes, the sync
 * driver's run) have suites of their own; this one pins what the
 * manager does with them. The VOLT-760 guard, a key that loads another
 * class, is pinned in `QueueManagerClassIdentity.test.ts`.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queue-manager-app", import.meta.url));

const NOW: Instant = Instant.fromIso("2026-11-11T10:30:00.000Z");

const QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        reports: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
    },
    jobs: {
        maxAttempts: 4,
        timeout: Duration.ofSeconds(90),
        backoff: Backoff.fixed(Duration.ofSeconds(45)),
        onLeaseLost: LeaseLost.Retry,
    },
};

const CONFIGURED_CONNECTION_NAMES: readonly string[] = ["sync", "reports", "database"];

const INVOICE = { invoiceId: "inv-1001", amountPence: 12_50 };

/**
 * One of the framework's own jobs, declared outside the scanned tree as
 * the framework's are, so the container knows it only through the
 * factory and the registry a case gives it.
 */
class PurgeExportsJob extends Job<{ readonly olderThanDays: number }>
{
    public static override readonly displayName: string = "PurgeExportsJob";

    public async handle(): Promise<void>
    {
        QueuedWorkLog.record("PurgeExportsJob", this.payload);
    }
}

/** A row the database driver inserted into the jobs table, read back by column. */
type StoredJobRow = {
    readonly id: string;
    readonly queue: string;
    readonly kind: string;
    readonly job: string;
    readonly payload: unknown;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly timeoutMs: number | null;
    readonly backoff: unknown;
    readonly onLeaseLost: string;
    readonly runOnce: boolean;
    readonly availableAt: Instant;
    readonly createdAt: Instant;
};

/** A manager over the fixture's scan, and the container it resolves through. */
type FixtureQueue = {
    readonly manager: QueueManager;
    readonly container: ServiceContainer;
    readonly frameworkJobs: FrameworkJobRegistry;

    /** The handle the manager hands out for the framework's own jobs, as the Queue module takes it. */
    readonly frameworkJobQueue: FrameworkJobQueue;
};

type FixtureQueueOptions = {
    /** The `queue.*` tree; `QUEUE_CONFIG` when absent. */
    readonly queueConfig?: QueueConfigShape;

    readonly isProductionEnvironment?: boolean;

    /** Whether the job runtime is connected, as the Queue module's boot() connects it; `true` when absent. */
    readonly connectsJobKernel?: boolean;
};

/** A queue whose database connection stores its jobs through the fake database. */
type FixtureQueueOverFakeDatabase = FixtureQueue & {
    readonly fakeDatabase: FakeDatabase;
};

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};
const fakeDatabases: FakeDatabase[] = [];

function fixtureQueue(options: FixtureQueueOptions = {}): FixtureQueue
{
    const container = fixtureTree.createContainer();
    const frameworkJobs = new FrameworkJobRegistry();
    const manager = new QueueManager(
        QueueSettings.fromConfig(options.queueConfig ?? QUEUE_CONFIG, options.isProductionEnvironment ?? false, null),
        container,
        frameworkJobs
    );

    if (options.connectsJobKernel !== false)
    {
        manager.connectJobKernel(JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }));
    }

    return {
        manager: manager,
        container: container,
        frameworkJobs: frameworkJobs,
        frameworkJobQueue: manager.connectFrameworkJobs(),
    };
}

/** A fixture queue whose container also holds a Database module's manager, over the fake database. */
function fixtureQueueOverFakeDatabase(options: FixtureQueueOptions = {}): FixtureQueueOverFakeDatabase
{
    const queue = fixtureQueue(options);
    const fakeDatabase = FakeDatabase.create();

    fakeDatabases.push(fakeDatabase);

    // The container only uses the class as a lookup token, as the
    // Database module's own registration does.
    queue.container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        fakeDatabase.manager,
        "DatabaseManager"
    );

    return { ...queue, fakeDatabase: fakeDatabase };
}

/** Registers `PurgeExportsJob` as one of the framework's own jobs, as a framework module does. */
function registerPurgeExportsJob(queue: FixtureQueue): string
{
    queue.container.registerFrameworkTransientFactory(PurgeExportsJob, () => new PurgeExportsJob(), "PurgeExportsJob");

    return queue.frameworkJobs.register(queue.container, PurgeExportsJob, "PurgeExportsJob");
}

/** Every row the fake database was asked to insert into the jobs table, in the order they were sent. */
function storedJobRows(fakeDatabase: FakeDatabase): readonly StoredJobRow[]
{
    return fakeDatabase.statements()
        .filter((statement) => statement.text.startsWith("insert into \"jobs\""))
        .map((statement) =>
        {
            const columnList = /^insert into "jobs" \(([^)]*)\) values/u.exec(statement.text)?.[1] ?? "";
            const columnNames = columnList.split(", ").map((quotedName) => quotedName.slice(1, -1));
            const cells = new Map(columnNames.map((columnName, index) => [columnName, statement.parameters[index]]));

            return {
                id: cells.get("id") as string,
                queue: cells.get("queue") as string,
                kind: cells.get("kind") as string,
                job: cells.get("job") as string,
                payload: JSON.parse(cells.get("payload") as string) as unknown,
                attempts: cells.get("attempts") as number,
                maxAttempts: cells.get("max_attempts") as number,
                timeoutMs: cells.get("timeout_ms") as number | null,
                backoff: JSON.parse(cells.get("backoff") as string) as unknown,
                onLeaseLost: cells.get("on_lease_lost") as string,
                runOnce: cells.get("run_once") as boolean,
                availableAt: cells.get("available_at") as Instant,
                createdAt: cells.get("created_at") as Instant,
            };
        });
}

/** The one row a case expects the fake database to have stored. */
function onlyStoredJobRow(fakeDatabase: FakeDatabase): StoredJobRow
{
    const rows = storedJobRows(fakeDatabase);

    if (rows.length !== 1)
    {
        throw new Error(`expected exactly one row inserted into the jobs table, but ${rows.length} were`);
    }

    return rows[0] as StoredJobRow;
}

/** A listener class erased to what the event dispatcher hands the queue. */
function asQueuedListener(listenerClass: object): ListenerConstructor
{
    return listenerClass as unknown as ListenerConstructor;
}

/**
 * Runs `push` from work a request started and left running, once that
 * request has ended and its store has been disposed, and hands back
 * what the push rejected with.
 */
async function rejectionOfPushAfterRequestEnded(push: () => Promise<void>): Promise<unknown>
{
    let releaseLeftoverWork: () => void = () => {};
    const leftoverWorkMayContinue = new Promise<void>((resolve) =>
    {
        releaseLeftoverWork = resolve;
    });
    let leftoverPush: Promise<unknown> = Promise.resolve(null);

    await runInEndingTestRequestScope(() =>
    {
        // Started inside the request and never awaited by it, as a
        // fire-and-forget task is.
        leftoverPush = leftoverWorkMayContinue.then(async () => await FailureCapture.rejection(push));
    });

    releaseLeftoverWork();

    return await leftoverPush;
}

/** The production warnings the sync driver logged, one per driver that ran its first job. */
async function syncProductionWarnings(): Promise<readonly string[]>
{
    const records = await recordsCapturedOnChannel(logTransport, "Queue");

    return records
        .map((record) => record.message)
        .filter((message) => message.includes("uses the sync driver, so in production"));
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
    Clock.bind(new FrozenClock(NOW));
    QueuedWorkLog.clear();
});

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }

    resetBoundClock();
    restoreLogger();
});

describe("push(): the class is judged first, before the queue's state, so every later refusal can name the job", () =>
{
    test.each([
        ["a scanned, exported class with no job brand", LedgerClient],
        ["a plain function", function sendInvoice(): void {}],
        ["an object carrying a job class as its prototype", Object.create(SendInvoiceJob) as unknown],
        ["a string naming a job class", "SendInvoiceJob"],
        ["null", null],
    ])("%s is refused as not a job, on a queue already closed", async (_description, candidate) =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await FailureCapture.rejection(
            async () => await manager.push(candidate as unknown as typeof RebuildLedgerJob),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ reason: "not-a-job", role: "job" });
        expect(failure.message).toContain("it does not extend Job.");
    });

    test("the refusal names the class it was given by the class's own name", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.push(LedgerClient as unknown as typeof RebuildLedgerJob),
            InvalidJobClassError
        );

        expect(failure.className).toBe("LedgerClient");
        expect(failure.message).toStartWith("'LedgerClient' cannot run as a job: it does not extend Job.");
    });

    test.each([
        ["a singleton", (container: ServiceContainer) => container.singleton(RebuildLedgerJob, RebuildLedgerJob)],
        ["request-scoped", (container: ServiceContainer) => container.requestScoped(RebuildLedgerJob, RebuildLedgerJob)],
    ])("a job class bound as %s is refused as not transient, on a queue already closed", async (_lifetime, bindJob) =>
    {
        const { manager, container } = fixtureQueue();

        bindJob(container);
        manager.close();

        const failure = await FailureCapture.rejection(async () => await manager.push(RebuildLedgerJob), InvalidJobClassError);

        expect(failure).toMatchObject({ className: "RebuildLedgerJob", reason: "not-transient", role: "job" });
        expect(failure.message).toContain("it is bound as a singleton or request-scoped");
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test("the brand and the lifetime are judged before the class is placed: a singleton-bound job whose name two classes share is refused as not transient", async () =>
    {
        const { manager, container } = fixtureQueue();

        container.singleton(BillingNotifyJob, BillingNotifyJob);

        const failure = await FailureCapture.rejection(async () => await manager.push(BillingNotifyJob), InvalidJobClassError);

        expect(failure.reason).toBe("not-transient");
    });

    test("a job bound transient is no refusal: it runs", async () =>
    {
        const { manager, container } = fixtureQueue();

        container.transient(RebuildLedgerJob, RebuildLedgerJob);

        await manager.push(RebuildLedgerJob);

        expect(QueuedWorkLog.runs.map((run) => run.workName)).toEqual(["RebuildLedgerJob"]);
    });

    test("a job whose name another scanned class shares is refused as ambiguous, on a queue already closed", async () =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await FailureCapture.rejection(async () => await manager.push(BillingNotifyJob), InvalidJobClassError);

        expect(failure).toMatchObject({ className: "NotifyJob", reason: "ambiguous", role: "job" });
        expect(failure.message).toContain("another class under modules/ or shared/ has the same name");
    });

    test("a job its file does not export is refused as unexported, named as the scan recorded it, on a queue already closed", async () =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await FailureCapture.rejection(async () => await manager.push(archiveInvoicesJobClass()), InvalidJobClassError);

        expect(failure).toMatchObject({ className: "ArchiveInvoicesJob", reason: "unexported", role: "job" });
        expect(failure.message).toContain("Declare it as `export class ArchiveInvoicesJob`.");
    });

    test("the abstract Job base carries the brand but was never scanned, so it is refused as unscanned", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.push(Job as unknown as typeof RebuildLedgerJob),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ reason: "unscanned", role: "job" });
        expect(failure.message).toContain("the container knows no such class among those scanned");
    });
});

describe("push(): then the queue's state, then the request around the call", () =>
{
    test("a closed queue refuses the push, naming the job, before its options or its payload are looked at", async () =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await FailureCapture.rejection(
            async () => await manager.push(SendInvoiceJob, { invoiceId: "inv-1", amountPence: Number.NaN }, { maxAttempts: 0 }),
            QueueClosedError
        );

        expect(failure).toMatchObject({ className: "SendInvoiceJob", kind: "job" });
        expect(failure.message).toStartWith("Job 'SendInvoiceJob' cannot be queued: the application has shut down its queue.");
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test("close() refuses every later push, and a push made before it has run", async () =>
    {
        const { manager } = fixtureQueue();

        await manager.push(SendInvoiceJob, INVOICE);
        manager.close();
        manager.close();

        await FailureCapture.rejection(async () => await manager.push(SendInvoiceJob, INVOICE), QueueClosedError);
        await FailureCapture.rejection(async () => await manager.push(RebuildLedgerJob), QueueClosedError);

        expect(QueuedWorkLog.runs.map((run) => run.workName)).toEqual(["SendInvoiceJob"]);
    });

    test("close() leaves a job already stored where it is: nothing is sent to its store after it", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase();

        await manager.push(SendInvoiceJob, INVOICE, { connection: "database" });

        const statementsBeforeClose = fakeDatabase.statements().length;

        manager.close();

        await FailureCapture.rejection(async () => await manager.push(SendInvoiceJob, INVOICE, { connection: "database" }), QueueClosedError);

        expect(storedJobRows(fakeDatabase)).toHaveLength(1);
        expect(fakeDatabase.statements()).toHaveLength(statementsBeforeClose);
    });

    test("work a request left running cannot push once the request has ended, and the refusal names the job", async () =>
    {
        const { manager } = fixtureQueue();

        const failure = await rejectionOfPushAfterRequestEnded(async () =>
            await manager.push(SendInvoiceJob, { invoiceId: "inv-1", amountPence: Number.NaN }, { maxAttempts: 0 })
        );

        expect(failure).toBeInstanceOf(RequestScopeEndedError);
        expect((failure as RequestScopeEndedError).serviceLabel).toBe("The push of job 'SendInvoiceJob'");
        expect((failure as Error).message).toStartWith("The push of job 'SendInvoiceJob' was refused: its request scope had already ended");
        expect((failure as Error).message).toContain("This call came from work that outlived the request");
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test("a push from a request still running goes ahead, and so does one from code no request runs", async () =>
    {
        const { manager } = fixtureQueue();

        await runInTestRequestScope(async () => await manager.push(SendInvoiceJob, INVOICE));
        await manager.push(RebuildLedgerJob);

        expect(QueuedWorkLog.runs.map((run) => run.workName)).toEqual(["SendInvoiceJob", "RebuildLedgerJob"]);
    });

    test("an ended request's store is what refuses: a frame whose store was disposed refuses however it was opened", async () =>
    {
        const { manager } = fixtureQueue();
        const disposedStore = new RequestScopedInstanceStore();

        disposedStore.dispose({ outcome: "completed" });

        const failure = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await manager.push(RebuildLedgerJob), RequestScopeEndedError),
            { store: disposedStore }
        );

        expect(failure.serviceLabel).toBe("The push of job 'RebuildLedgerJob'");
    });

    test("a closed queue is judged before the request: work left running after both have ended hears that the queue closed", async () =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await rejectionOfPushAfterRequestEnded(async () => await manager.push(RebuildLedgerJob));

        expect(failure).toBeInstanceOf(QueueClosedError);
    });
});

describe("push(): then its options, its payload and its connection, in that order", () =>
{
    test("an option outside its domain is refused, naming the job and the option, before the payload is looked at", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.push(SendInvoiceJob, { invoiceId: "inv-1", amountPence: Number.NaN }, { maxAttempts: 0 }),
            QueueOptionInvalidError
        );

        expect(failure).toMatchObject({ className: "SendInvoiceJob", kind: "job", option: "maxAttempts" });
        expect(failure.message).toStartWith("Job 'SendInvoiceJob' cannot be queued: its 'maxAttempts' option");
    });

    test("a payload the queue cannot carry is refused, naming where in it, before the connection is looked up", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.push(SendInvoiceJob, { invoiceId: "inv-1", amountPence: Number.NaN }, { connection: "nowhere" }),
            JobPayloadError
        );

        expect(failure).toMatchObject({ path: "payload.amountPence", reason: "not-finite", kind: "job" });
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test.each([
        ["a name no connection has", "nowhere"],
        ["a configured name spelt in another letter case", "Sync"],
        ["the empty string", ""],
        ["a name every object inherits", "constructor"],
        ["the prototype's own key", "__proto__"],
        ["an inherited method's name", "hasOwnProperty"],
    ])("%s is an unknown connection, refused with the configured names listed", async (_description, connectionName) =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.push(SendInvoiceJob, INVOICE, { connection: connectionName }),
            UnknownQueueConnectionError
        );

        expect(failure.connectionName).toBe(connectionName);
        expect(failure.configuredConnectionNames).toEqual(CONFIGURED_CONNECTION_NAMES);
        expect(failure.message).toBe(
            `No queue connection named '${connectionName}' is configured. Configured connections: sync, reports, database.`
        );
        expect(QueuedWorkLog.runs).toEqual([]);
    });
});

describe("push(): the payload and the connection the manager hands on", () =>
{
    test.each([
        ["no payload at all", async (manager: QueueManager) => await manager.push(RebuildLedgerJob)],
        ["an explicit null", async (manager: QueueManager) => await manager.push(RebuildLedgerJob, null)],
        ["a payload left out but options given", async (manager: QueueManager) => await manager.push(RebuildLedgerJob, undefined, { queue: "ledger" })],
    ])("a job pushed with %s reads its payload as null", async (_description, pushJob) =>
    {
        await pushJob(fixtureQueue().manager);

        expect(QueuedWorkLog.runs.map((run) => run.received)).toEqual([null]);
    });

    test("the connection a call names is the one its job runs on", async () =>
    {
        await fixtureQueue().manager.push(SendInvoiceJob, INVOICE, { connection: "reports" });

        expect(QueuedWorkLog.runs[0]?.context?.connection).toBe("reports");
    });

});

describe("push(): the envelope its driver stores", () =>
{
    test("a job with nothing declared takes config/queue.ts's defaults, and its envelope is new: a UUIDv7, no attempts used, its times the framework clock's", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase();

        await manager.push(SendInvoiceJob, INVOICE, { connection: "database" });

        const row = onlyStoredJobRow(fakeDatabase);

        expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
        expect(row).toMatchObject({
            queue: "default",
            kind: "job",
            job: fixtureTree.classKeyOf("SendInvoiceJob"),
            payload: INVOICE,
            attempts: 0,
            maxAttempts: 4,
            timeoutMs: 90_000,
            backoff: Backoff.fixed(Duration.ofSeconds(45)).toPlainData(),
            onLeaseLost: "retry",
            runOnce: false,
        });
        expect(row.createdAt.equals(NOW)).toBe(true);
        expect(row.availableAt.equals(NOW)).toBe(true);
    });

    test("the class's statics go over config/queue.ts, and the call's options over both", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase();

        await manager.push(ExportStatementJob, null, { connection: "database" });
        await manager.push(ExportStatementJob, null, {
            connection: "database",
            queue: "priority",
            maxAttempts: 7,
            delay: Duration.ofMinutes(5),
        });

        const [fromClass, fromCall] = storedJobRows(fakeDatabase);

        expect(fromClass).toMatchObject({
            queue: "statements",
            maxAttempts: 5,
            timeoutMs: 120_000,
            backoff: Backoff.fixed(Duration.ofSeconds(10)).toPlainData(),
            onLeaseLost: "fail",
        });
        expect(fromCall).toMatchObject({
            queue: "priority",
            maxAttempts: 7,
            timeoutMs: 120_000,
            onLeaseLost: "fail",
        });
        expect(fromCall?.availableAt.equals(NOW.plus(Duration.ofMinutes(5)))).toBe(true);
        expect(fromCall?.createdAt.equals(NOW)).toBe(true);
    });

    test("a call's null timeout means no limit, over a class that declares one", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase();

        await manager.push(ExportStatementJob, null, { connection: "database", timeout: null });

        expect(onlyStoredJobRow(fakeDatabase).timeoutMs).toBeNull();
    });

    test("a runOnce job is stored for one attempt, never run again if its lease is lost, and marked to claim its one start", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase();

        await manager.push(ChargeCardJob, { chargeId: "ch-1" }, { connection: "database" });

        expect(onlyStoredJobRow(fakeDatabase)).toMatchObject({ maxAttempts: 1, onLeaseLost: "fail", runOnce: true });
    });

    test("a database push needs no job runtime: only a sync connection runs jobs in the process", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase({ connectsJobKernel: false });

        await manager.push(SendInvoiceJob, INVOICE, { connection: "database" });

        expect(storedJobRows(fakeDatabase)).toHaveLength(1);
    });
});

describe("push(): where the job is placed", () =>
{
    test("a container with no Database module has no transaction to wait for: the job reaches its driver at once, inside a request too", async () =>
    {
        const { manager, container } = fixtureQueue();

        expect(container.has(DatabaseManager)).toBe(false);

        await runInTestRequestScope(async () =>
        {
            await manager.push(SendInvoiceJob, INVOICE);

            // Placed behind a COMMIT, the job would not have run yet.
            expect(QueuedWorkLog.runs).toHaveLength(1);
        });
    });

    test("with a Database module, the manager asks it about the transaction on the driver's own connection", async () =>
    {
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase();
        const placementQuestions = spyOn(fakeDatabase.manager, "transactionPlacementFor");

        await manager.push(SendInvoiceJob, INVOICE, { connection: "database" });
        await manager.push(SendInvoiceJob, INVOICE, { connection: "sync" });

        // A database driver joins a transaction on its database
        // connection; a sync driver can join none.
        expect(placementQuestions.mock.calls).toEqual([["primary"], [null]]);
        expect(storedJobRows(fakeDatabase)).toHaveLength(1);
        expect(QueuedWorkLog.runs).toHaveLength(1);
    });
});

describe("drivers: built when first used, one per connection", () =>
{
    test("a database connection configured beside an app with no Database module costs nothing until a job names it", async () =>
    {
        const { manager } = fixtureQueue();

        await manager.push(SendInvoiceJob, INVOICE);

        const failure = await FailureCapture.rejection(
            async () => await manager.push(SendInvoiceJob, INVOICE, { connection: "database" }),
            QueueConfigInvalidError
        );

        expect(failure.configKeyPath).toBe("queue.connections.database.driver");
        expect(failure.message).toContain("uses the database driver, but this application has no Database module.");
        expect(QueuedWorkLog.runs).toHaveLength(1);
    });

    test("a connection's driver is built once: its later pushes reuse it, and another connection gets one of its own", async () =>
    {
        // Two queue connections over the one database connection: each
        // database driver asks the Database module for that connection
        // once, as it is built, and never again.
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase({
            queueConfig: {
                ...QUEUE_CONFIG,
                connections: { ...QUEUE_CONFIG.connections, bulk: { driver: "database", connection: "primary" } },
            },
        });
        const connectionLookups = spyOn(fakeDatabase.manager, "connection");

        await manager.push(SendInvoiceJob, INVOICE, { connection: "database" });
        await manager.push(RebuildLedgerJob, null, { connection: "database" });
        await manager.push(SendInvoiceJob, INVOICE, { connection: "database" });

        expect(connectionLookups).toHaveBeenCalledTimes(1);

        await manager.push(SendInvoiceJob, INVOICE, { connection: "bulk" });

        expect(connectionLookups.mock.calls).toEqual([["primary"], ["primary"]]);
        expect(storedJobRows(fakeDatabase)).toHaveLength(4);
    });

    test("pushes building one connection's driver at once all use the driver the first built", async () =>
    {
        // Each sync driver warns at its own first job in production, so
        // one warning means every push ran through one driver.
        const { manager } = fixtureQueue({ isProductionEnvironment: true });

        await Promise.all([
            manager.push(SendInvoiceJob, INVOICE),
            manager.push(SendInvoiceJob, INVOICE),
            manager.push(RebuildLedgerJob),
        ]);

        expect(await syncProductionWarnings()).toHaveLength(1);
        expect(QueuedWorkLog.runs).toHaveLength(3);
    });
});

describe("the job runtime a sync connection runs its jobs through", () =>
{
    test("a sync push before the job runtime is connected is refused as a wiring error", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue({ connectsJobKernel: false }).manager.push(SendInvoiceJob, INVOICE),
            QueueWiringError
        );

        expect(failure.reason).toBe("job-kernel-not-connected");
        expect(failure.message).toContain("before the job runtime was connected");
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test("that refusal leaves no driver behind: once the runtime is connected, the next push on the connection runs", async () =>
    {
        const { manager, container } = fixtureQueue({ connectsJobKernel: false });

        await FailureCapture.rejection(async () => await manager.push(SendInvoiceJob, INVOICE), QueueWiringError);

        manager.connectJobKernel(JobKernelHarness.kernelOver(container));

        await manager.push(SendInvoiceJob, INVOICE);

        expect(QueuedWorkLog.runs).toHaveLength(1);
    });

    test("connecting a second runtime is refused, and the first stays the one jobs run through", async () =>
    {
        const { manager, container } = fixtureQueue({ connectsJobKernel: false });
        const firstKernel = JobKernelHarness.kernelOver(container);
        const secondKernel = JobKernelHarness.kernelOver(container);
        const firstKernelAttempts = spyOn(firstKernel, "runAttempt");
        const secondKernelAttempts = spyOn(secondKernel, "runAttempt");

        manager.connectJobKernel(firstKernel);

        const failure = FailureCapture.thrown(() => manager.connectJobKernel(secondKernel), QueueWiringError);

        expect(failure.reason).toBe("job-kernel-already-connected");
        expect(failure.message).toContain("connected to the job runtime twice");

        await manager.push(SendInvoiceJob, INVOICE);

        expect(firstKernelAttempts).toHaveBeenCalledTimes(1);
        expect(secondKernelAttempts).not.toHaveBeenCalled();
    });
});

describe("pushListener(): one delivery to a queued listener", () =>
{
    test("the delivery carries the listener's options, from its class and config/queue.ts, and its event as its class key and fields", async () =>
    {
        // The listener names no connection, so its delivery goes on the
        // default one; a database default shows the stored envelope.
        const { manager, fakeDatabase } = fixtureQueueOverFakeDatabase({ queueConfig: { ...QUEUE_CONFIG, default: "database" } });

        await manager.pushListener(asQueuedListener(NotifyAccountsTeam), new InvoiceIssuedEvent("inv-1001", 12_50));

        const row = onlyStoredJobRow(fakeDatabase);

        expect(row).toMatchObject({
            kind: "listener",
            job: fixtureTree.classKeyOf("NotifyAccountsTeam"),
            queue: "notifications",
            maxAttempts: 4,
            timeoutMs: 90_000,
            runOnce: false,
            payload: {
                event: fixtureTree.classKeyOf("InvoiceIssuedEvent"),
                fields: { invoiceId: "inv-1001", amountPence: 12_50 },
            },
        });
    });

    test("a listener a worker could not load again is refused as a listener, on a queue already closed", async () =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await FailureCapture.rejection(
            async () => await manager.pushListener(asQueuedListener(auditInvoicesListenerClass()), new InvoiceIssuedEvent("inv-1", 1)),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ className: "AuditInvoices", reason: "unexported", role: "listener" });
        expect(failure.message).toStartWith("'AuditInvoices' cannot run as a queued listener:");
    });

    test("an event a worker could not rebuild is refused as an event, on a queue already closed", async () =>
    {
        const { manager } = fixtureQueue();
        const InvoiceVoidedEvent = invoiceVoidedEventClass();

        manager.close();

        const failure = await FailureCapture.rejection(
            async () => await manager.pushListener(asQueuedListener(NotifyAccountsTeam), new InvoiceVoidedEvent("inv-1")),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ className: "InvoiceVoidedEvent", reason: "unexported", role: "event" });
        expect(failure.message).toStartWith("'InvoiceVoidedEvent' cannot be queued for a listener:");
    });

    test("with both classes unplaceable, the listener is the one named", async () =>
    {
        const InvoiceVoidedEvent = invoiceVoidedEventClass();

        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.pushListener(asQueuedListener(auditInvoicesListenerClass()), new InvoiceVoidedEvent("inv-1")),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ className: "AuditInvoices", role: "listener" });
    });

    test("a closed queue refuses the delivery, naming the listener", async () =>
    {
        const { manager } = fixtureQueue();

        manager.close();

        const failure = await FailureCapture.rejection(
            async () => await manager.pushListener(asQueuedListener(NotifyAccountsTeam), new InvoiceIssuedEvent("inv-1", 1)),
            QueueClosedError
        );

        expect(failure).toMatchObject({ className: "NotifyAccountsTeam", kind: "listener" });
        expect(failure.message).toStartWith("A delivery to the queued listener 'NotifyAccountsTeam' cannot be queued:");
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test("work a request left running cannot queue a delivery once the request has ended, and the refusal names the listener", async () =>
    {
        const { manager } = fixtureQueue();

        const failure = await rejectionOfPushAfterRequestEnded(async () =>
            await manager.pushListener(asQueuedListener(NotifyAccountsTeam), new InvoiceIssuedEvent("inv-1", 1))
        );

        expect(failure).toBeInstanceOf(RequestScopeEndedError);
        expect((failure as RequestScopeEndedError).serviceLabel).toBe("The push of a delivery to the queued listener 'NotifyAccountsTeam'");
    });

    test("an event holding a value the queue cannot carry is refused, naming the event's field, before anything runs", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().manager.pushListener(asQueuedListener(NotifyAccountsTeam), new InvoiceIssuedEvent("inv-1", Number.POSITIVE_INFINITY)),
            JobPayloadError
        );

        expect(failure).toMatchObject({ path: "InvoiceIssuedEvent.amountPence", reason: "not-finite", kind: "listener" });
        expect(failure.message).toStartWith("An event queued for a listener cannot carry InvoiceIssuedEvent.amountPence:");
        expect(QueuedWorkLog.runs).toEqual([]);
    });
});

describe("FrameworkJobQueue.push(): one of the framework's own jobs", () =>
{
    test("it goes on the framework's own queue, under the key it is registered by, as framework work", async () =>
    {
        const queue = fixtureQueueOverFakeDatabase();
        const registeredKey = registerPurgeExportsJob(queue);

        await queue.frameworkJobQueue.push(PurgeExportsJob, { olderThanDays: 30 }, { connection: "database" });

        expect(registeredKey).toBe("voltis#PurgeExportsJob");
        expect(onlyStoredJobRow(queue.fakeDatabase)).toMatchObject({
            queue: "voltis",
            kind: "framework",
            job: "voltis#PurgeExportsJob",
            payload: { olderThanDays: 30 },
            maxAttempts: 4,
        });
    });

    test.each([
        ["a scanned userland job", SendInvoiceJob],
        ["a framework job class whose module never registered it", PruneFinishedJobsJob],
    ])("%s is refused as not one of the framework's jobs", async (_description, jobClass) =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().frameworkJobQueue.push(jobClass as unknown as typeof RebuildLedgerJob),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ reason: "not-a-framework-job", role: "job" });
        expect(failure.message).toContain("it was queued as one of the framework's own jobs, and it is not registered as one.");
    });

    test("a class with no job brand is refused as not a job, before the registry is asked", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().frameworkJobQueue.push(LedgerClient as unknown as typeof RebuildLedgerJob),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ className: "LedgerClient", reason: "not-a-job" });
    });

    test.each([
        ["an app's queue", "exports"],
        ["the framework's own queue by name", "voltis"],
    ])("a call naming a queue, even %s, is refused: push() puts a framework job on the framework's queue", async (_description, queueName) =>
    {
        const queue = fixtureQueue();

        registerPurgeExportsJob(queue);

        const failure = await FailureCapture.rejection(
            async () => await queue.frameworkJobQueue.push(PurgeExportsJob, { olderThanDays: 30 }, { queue: queueName }),
            QueueOptionInvalidError
        );

        expect(failure).toMatchObject({ className: "PurgeExportsJob", kind: "framework", option: "queue" });
        expect(failure.message).toContain("cannot be set on one of the framework's own jobs");
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test("a closed queue refuses it, naming it as it is registered; its own checks come first, so a bad option on a closed queue is refused for the option", async () =>
    {
        const queue = fixtureQueue();

        registerPurgeExportsJob(queue);
        queue.manager.close();

        const closedFailure = await FailureCapture.rejection(
            async () => await queue.frameworkJobQueue.push(PurgeExportsJob, { olderThanDays: 30 }),
            QueueClosedError
        );

        expect(closedFailure).toMatchObject({ className: "PurgeExportsJob", kind: "framework" });
        expect(closedFailure.message).toStartWith("Job 'PurgeExportsJob' cannot be queued: the application has shut down its queue.");

        await FailureCapture.rejection(
            async () => await queue.frameworkJobQueue.push(PurgeExportsJob, { olderThanDays: 30 }, { queue: "exports" }),
            QueueOptionInvalidError
        );
    });

    test("work a request left running cannot queue it once the request has ended", async () =>
    {
        const queue = fixtureQueue();

        registerPurgeExportsJob(queue);

        const failure = await rejectionOfPushAfterRequestEnded(async () =>
            await queue.frameworkJobQueue.push(PurgeExportsJob, { olderThanDays: 30 })
        );

        expect(failure).toBeInstanceOf(RequestScopeEndedError);
        expect((failure as RequestScopeEndedError).serviceLabel).toBe("The push of job 'PurgeExportsJob'");
    });

    test("the userland push() refuses a framework job as unscanned, registered or not: the container's scan never sees the framework's classes", async () =>
    {
        const queue = fixtureQueue();

        registerPurgeExportsJob(queue);

        for (const frameworkJob of [PurgeExportsJob, PruneFinishedJobsJob] as unknown as (typeof RebuildLedgerJob)[])
        {
            const failure = await FailureCapture.rejection(async () => await queue.manager.push(frameworkJob), InvalidJobClassError);

            expect(failure).toMatchObject({ reason: "unscanned", role: "job" });
        }

        expect(QueuedWorkLog.runs).toEqual([]);
    });

    // Regression: the manager itself offered pushFrameworkJob(), so the
    // queue() helper, Queue.current() and an injected QueueManager all
    // handed it to an application.
    test("nothing an application reaches the queue through offers it: the Queue facade, the bases' gateway, or the manager the helper returns and the container injects", () =>
    {
        const { manager } = fixtureQueue();

        for (const surface of [Queue, QueueGateway, manager, QueueManager.prototype])
        {
            expect("pushFrameworkJob" in surface).toBe(false);
            expect("frameworkSchedule" in surface).toBe(false);
        }

        expect(Object.getOwnPropertyNames(Queue).filter((name) => name.startsWith("push"))).toEqual(["push"]);
        expect(Object.getOwnPropertyNames(QueueGateway).filter((name) => name.startsWith("push"))).toEqual(["push"]);
    });

    test("the handle is handed out once per manager: the Queue module takes it at register(), so a later request, an application's included, is refused", () =>
    {
        const { manager } = fixtureQueue();
        const failure = FailureCapture.thrown(() => manager.connectFrameworkJobs(), QueueWiringError);

        expect(failure.reason).toBe("framework-jobs-already-connected");
        expect(failure.message).toBe(
            "The queue was asked twice for the handle that queues and schedules the framework's own jobs. The Queue " +
            "module takes it once per boot, so nothing an application runs can queue one of them."
        );
    });

    test("the manager's public type has no way to queue one: a call to the old method does not compile", () =>
    {
        const { manager } = fixtureQueue();

        // @ts-expect-error -- the framework's own jobs are queued through FrameworkJobQueue, never the manager.
        expect(manager.pushFrameworkJob).toBeUndefined();
    });
});

describe("FrameworkJobQueue.pushToApplicationQueue(): a framework job on a queue of the application's", () =>
{
    test("with no queue named it goes on the default queue, still under its registered key and still as framework work", async () =>
    {
        const queue = fixtureQueueOverFakeDatabase();
        const registeredKey = registerPurgeExportsJob(queue);

        await queue.frameworkJobQueue.pushToApplicationQueue(PurgeExportsJob, { olderThanDays: 30 }, { connection: "database" });

        expect(onlyStoredJobRow(queue.fakeDatabase)).toMatchObject({
            queue: QueueSettings.DEFAULT_QUEUE,
            kind: "framework",
            job: registeredKey,
            payload: { olderThanDays: 30 },
            maxAttempts: 4,
        });
    });

    test("a queue the call names is the queue its row goes on, so a worker started for that queue runs it", async () =>
    {
        const queue = fixtureQueueOverFakeDatabase();

        registerPurgeExportsJob(queue);

        await queue.frameworkJobQueue.pushToApplicationQueue(
            PurgeExportsJob,
            { olderThanDays: 30 },
            { connection: "database", queue: "exports" }
        );

        expect(onlyStoredJobRow(queue.fakeDatabase)).toMatchObject({ queue: "exports", kind: "framework" });
    });

    test("the framework's own queue is refused as a name, by the rule for an application's queue, and nothing is stored", async () =>
    {
        const queue = fixtureQueueOverFakeDatabase();

        registerPurgeExportsJob(queue);

        const failure = await FailureCapture.rejection(
            async () => await queue.frameworkJobQueue.pushToApplicationQueue(
                PurgeExportsJob,
                { olderThanDays: 30 },
                { connection: "database", queue: "voltis" }
            ),
            QueueOptionInvalidError
        );

        expect(failure).toMatchObject({ className: "PurgeExportsJob", kind: "framework", option: "queue" });
        expect(failure.message).toContain("not 'voltis', the queue the framework keeps for its own jobs.");
        expect(storedJobRows(queue.fakeDatabase)).toEqual([]);
    });

    test.each([
        ["a scanned userland job", SendInvoiceJob],
        ["a framework job class whose module never registered it", PruneFinishedJobsJob],
    ])("%s is refused as not one of the framework's jobs, as push() refuses it", async (_description, jobClass) =>
    {
        const failure = await FailureCapture.rejection(
            async () => await fixtureQueue().frameworkJobQueue.pushToApplicationQueue(jobClass as unknown as typeof RebuildLedgerJob),
            InvalidJobClassError
        );

        expect(failure).toMatchObject({ reason: "not-a-framework-job", role: "job" });
    });

    test("on a sync connection it runs at once, found again by its registered key", async () =>
    {
        const queue = fixtureQueue();

        registerPurgeExportsJob(queue);

        await queue.frameworkJobQueue.pushToApplicationQueue(PurgeExportsJob, { olderThanDays: 7 });

        expect(QueuedWorkLog.runs.map((run) => [run.workName, run.received])).toEqual([["PurgeExportsJob", { olderThanDays: 7 }]]);
    });

    test("a closed queue refuses it, naming it as it is registered", async () =>
    {
        const queue = fixtureQueue();

        registerPurgeExportsJob(queue);
        queue.manager.close();

        const closedFailure = await FailureCapture.rejection(
            async () => await queue.frameworkJobQueue.pushToApplicationQueue(PurgeExportsJob, { olderThanDays: 30 }),
            QueueClosedError
        );

        expect(closedFailure).toMatchObject({ className: "PurgeExportsJob", kind: "framework" });
        expect(QueuedWorkLog.runs).toEqual([]);
    });
});

describe("tableInstallerFor(): only a connection whose jobs wait for a worker has tables", () =>
{
    test("a sync connection is refused with QueueDriverNotWorkableError, naming the connections that have tables, before the Database module is looked for", async () =>
    {
        // No Database module is registered here, so looking for one would
        // be refused as QueueConfigInvalidError instead.
        const { manager } = fixtureQueue();
        const failure = await FailureCapture.rejection(async () => await manager.tableInstallerFor("sync"), QueueDriverNotWorkableError);

        expect(failure.code).toBe("queue-driver-not-workable");
        expect(failure.connectionName).toBe("sync");
        expect(failure.workableConnections).toEqual(["database"]);
    });

    test("a database connection's installer writes the SQL for the table names its config gives, the defaults filling the rest", async () =>
    {
        const { manager } = fixtureQueueOverFakeDatabase({
            queueConfig: {
                ...QUEUE_CONFIG,
                connections: {
                    ...QUEUE_CONFIG.connections,
                    database: { driver: "database", connection: "primary", tables: { jobs: "billing_jobs" } },
                },
            },
        });
        const installer = await manager.tableInstallerFor("database");

        expect(installer.schemaSql()).toBe(QueueSchemaSql.render({ ...QueueTables.DEFAULT_NAMES, jobs: "billing_jobs" }));
    });
});
