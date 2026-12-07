import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { WorkableQueueDriver } from "@voltis/modules/Queue/Drivers/QueueDriver";
import { LeaseThreadBootRefusedError } from "@voltis/modules/Queue/Errors/LeaseThreadBootRefusedError";
import { LeaseThreadStartError } from "@voltis/modules/Queue/Errors/LeaseThreadStartError";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { DatabaseLeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import { LeaseKeeper } from "@voltis/modules/Queue/Worker/LeaseKeeper";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import { QueueWorker } from "@voltis/modules/Queue/Worker/QueueWorker";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "@voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendCount, waitForValue, waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { ProbeNote } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * A queue worker's lease thread, as real `queue:work` processes and real
 * threads meet it on Postgres. The thread is the part of a worker that a
 * blocked main thread cannot stop: it keeps the running job's lease while
 * the job's code blocks the main thread, and it is the only thing left to
 * kill the process when that code blocks past a deadline, or blocks the
 * worker's exit. None of that can be shown in-process, since a blocked
 * main thread would block the test runner too, and a kill would end it.
 *
 * What is pinned here:
 *
 * - **The lease survives a blocked main thread.** A job with no `await`
 *   that spins for several leases keeps its lease, which the thread keeps
 *   renewing, and no other worker reclaims it.
 * - **Each stretch of a job has its own deadline**, which the thread
 *   enforces and only a blocked main thread misses: a blocked attempt past
 *   its timeout plus the grace is killed with a line naming the attempt, and
 *   its lease lapses for another worker; a free main thread is never
 *   killed, not while it settles a job at its timeout, nor while it
 *   retries a settlement through an outage longer than the attempt's
 *   deadline; leftover code that blocks the thread after its attempt ended
 *   is killed with the `unsettled-work` line; and a timeout at the timer
 *   ceiling never kills a worker as its job starts.
 * - **The exit is watched** after leftover code: a main thread that blocks
 *   as the worker exits is killed, with the line saying so, while a worker
 *   whose exit nothing blocks exits 0.
 * - **The thread is handed over before anything boots**, from `main.ts`
 *   and from the `voltis` command's entry; a hand-written entry that boots
 *   without handing over is refused at once, booting no second app; a
 *   real thread reports each ending before it exits; a thread that cannot
 *   connect fails its keeper's start with `LeaseThreadStartError`; and a
 *   keeper's thread never holds its process open.
 *
 * The kill paths each wait out the grace the fixture gives a lease thread,
 * five seconds (`worker.blockedThreadGrace`) where a worker's default is
 * thirty, with timeouts to match.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_worker_thread" });

/** The committed fixture, whose root holds this file's entries and the sources of its overrides. */
const FIXTURE_ROOT: string = fileURLToPath(new URL("../fixtures/queue-live-app", import.meta.url));

/** The entry of a lease thread a case starts itself, with `new Worker()`. */
const LEASE_THREAD_ENTRY: string = joinPath(FIXTURE_ROOT, "thread-lease-thread-entry.ts");

/** The framework's own `bin/voltis.ts`, the entry `bun voltis` runs. */
const VOLTIS_COMMAND_ENTRY: string = fileURLToPath(new URL("../../../../../bin/voltis.ts", import.meta.url));

/** `worker.lease` in the fixture's `config/queue.ts`. */
const FIXTURE_LEASE_MS: number = 3_000;

/**
 * `worker.blockedThreadGrace` in the fixture's `config/queue.ts`, and in the
 * long-lease file a case composes over it: how far past a deadline a lease
 * thread kills a blocked worker.
 */
const FIXTURE_BLOCKED_THREAD_GRACE_MS: number = 5_000;

/** The longest wait one timer can arm, which is also the longest timeout a job may have. */
const TIMER_CEILING_MS: number = PromiseSettlement.MAX_WINDOW_MS;

/** A port nothing listens on, so a connection to it is refused at once. */
const REFUSED_PORT: number = 1;

/**
 * What an application logs as it begins to boot, once for each boot. It is
 * logged before the configuration loads, so on the bootstrap console
 * transport, as plain text, never as one of the fixture's JSON lines.
 */
const BOOT_NARRATIVE_MESSAGE: string = "Initialising application...";

/** What starts every line a lease thread writes to stderr just before it kills its process. */
const KILL_LINE_PREFIX: string = "[Voltis][Queue] ";

/** The worker id a case's own lease thread renews for. */
const CASE_WORKER_ID: string = "thread-case-host:4242:0197c0ffee42";

/** An app composed from the queue's live fixture and booted in this process, to queue jobs for spawned workers. */
type BootedQueueApp = {
    readonly composedRoot: string;
    readonly queues: QueueManager;
};

/**
 * A lease thread a case started itself on the fixture's thread entry, and
 * what it has said so far, in the order this thread heard it.
 */
type StartedLeaseThread = {
    readonly thread: Worker;

    /** Each report's type, `error: <message>` for a failure, and `exit <code>` for its exit. */
    readonly heard: string[];

    readonly reports: LeaseThreadReport[];
    readonly exited: Promise<number>;
    hasExited: boolean;
};

/** One sample of the spinning job's row, read while its worker's main thread was blocked. */
type LeaseSample = {
    readonly reservedBy: string | null;
    readonly reservedUntilMs: number;
    readonly sampledAtMs: number;
    readonly isLive: boolean;
};

let noteDirectory: string | null = null;

const startedLeaseThreads = new Set<StartedLeaseThread>();

function noteFileFor(caseName: string): string
{
    if (noteDirectory === null)
    {
        throw new Error("The note directory was not created: the gate is closed or beforeAll failed.");
    }

    return joinPath(noteDirectory, `${caseName}.jsonl`);
}

function fixtureFile(fileName: string): { readonly copyFrom: string }
{
    return { copyFrom: joinPath(FIXTURE_ROOT, fileName) };
}

/**
 * Composes and boots the fixture over this file's database, installs the
 * queue's tables (once, for every case after it) and empties them, so
 * each case starts with no job, no history and no schedule record.
 */
async function bootQueueApp(applicationName: string, overrides: FixtureOverrides = {}): Promise<BootedQueueApp>
{
    const composedRoot = await QueueLiveApp.compose(harness, applicationName, overrides);
    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    await (await queues.tableInstallerFor("database")).install();

    const tables = ["jobs", "failed_jobs", "finished_jobs", "job_schedules"].map((tableName) => harness.qualifiedName(tableName));

    await harness.adminExecuteRaw(`truncate ${tables.join(", ")}`);

    return { composedRoot: composedRoot, queues: queues };
}

/**
 * A queue table's rows for the application's own jobs, as a FROM source.
 * The rows on the framework's own queue are left out: a worker that is
 * running as an hour begins queues the hourly prune of finished jobs
 * there, and that job is not what any case in this file reads for.
 */
function applicationRowsIn(tableName: string): string
{
    const frameworkQueue = QueueValueDomain.INTERNAL_QUEUE_NAME;

    return `(select * from ${harness.qualifiedName(tableName)} where queue <> '${frameworkQueue}') as application_rows`;
}

async function rowsOf(
    sqlText: string,
    parameters: readonly DatabaseValue[] = []
): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(sqlText, parameters)).rows;
}

/** The id of the one queued job of class `className`. */
async function jobIdOf(className: string): Promise<string>
{
    const rows = await rowsOf(`select id from ${harness.qualifiedName("jobs")} where job like $1`, [`%#${className}`]);
    const jobId = rows.length === 1 ? rows[0]?.["id"] : undefined;

    if (typeof jobId !== "string")
    {
        throw new Error(`Expected one queued '${className}' job, found ${rows.length}.`);
    }

    return jobId;
}

function messagesOf(worker: SubprocessApp): readonly string[]
{
    return QueueLiveApp.logLinesOf(worker).map((line) => line.message);
}

/** How many boots began in a spawned process, its threads included, which share its output. */
function bootsBegunIn(worker: SubprocessApp): number
{
    return `${worker.standardOutput}\n${worker.standardError}`
        .split("\n")
        .filter((line) => line.includes(BOOT_NARRATIVE_MESSAGE))
        .length;
}

/** The lines a worker's lease thread wrote to stderr before it killed the process. */
function killLinesOf(worker: SubprocessApp): readonly string[]
{
    return worker.standardError.split("\n").filter((line) => line.startsWith(KILL_LINE_PREFIX));
}

/** Waits until a note matching `isWanted` has been written to `noteFile`, and hands it back. */
async function waitForNote(
    noteFile: string,
    isWanted: (note: ProbeNote) => boolean,
    description: string,
    ceilingMs: number
): Promise<ProbeNote>
{
    const note = await waitForValue(
        () => QueueLiveApp.notesIn(noteFile).find((candidate) => isWanted(candidate)) ?? null,
        (candidate) => candidate !== null,
        description,
        ceilingMs
    );

    if (note === null)
    {
        throw new Error(`No note matched while waiting until ${description}.`);
    }

    return note;
}

/** The plan with its connection's target changed, as a case points its thread elsewhere. */
function withTarget(
    plan: DatabaseLeaseRenewalPlan,
    target: Partial<DatabaseLeaseRenewalPlan["connection"]["target"]>
): DatabaseLeaseRenewalPlan
{
    return { ...plan, connection: { ...plan.connection, target: { ...plan.connection.target, ...target } } };
}

/** Queues one job of a class key no app has, and reserves it for {@link CASE_WORKER_ID}. */
async function reservedLeaseOn(driver: WorkableQueueDriver): Promise<JobLease>
{
    await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

    const reservation = await driver.reserve(
        { kind: "every-queue" },
        CASE_WORKER_ID,
        Duration.ofMilliseconds(FIXTURE_LEASE_MS)
    );

    return TestJobEnvelopes.reservationOf(reservation).lease;
}

/** The expiry of a job's lease, in epoch milliseconds, as the server holds it. */
async function reservedUntilMsOf(jobId: string): Promise<number>
{
    const rows = await rowsOf(
        `select (extract(epoch from reserved_until) * 1000)::float8 as reserved_until_ms from ${harness.qualifiedName("jobs")} where id = $1`,
        [jobId]
    );
    const reservedUntilMs = rows[0]?.["reserved_until_ms"];

    if (typeof reservedUntilMs !== "number")
    {
        throw new Error(`Job ${jobId} holds no lease.`);
    }

    return reservedUntilMs;
}

/** Starts a lease thread on the fixture's thread entry, recording what it says, in order. */
function startLeaseThread(plan: DatabaseLeaseRenewalPlan): StartedLeaseThread
{
    const start: LeaseThreadStart = {
        kind: LeaseThread.WORKER_DATA_KIND,
        plan: plan,
        leaseMs: FIXTURE_LEASE_MS,
        blockedThreadGraceMs: FIXTURE_BLOCKED_THREAD_GRACE_MS,
    };
    const thread = new Worker(LEASE_THREAD_ENTRY, { workerData: start });
    const exited = Promise.withResolvers<number>();
    const startedLeaseThread: StartedLeaseThread = {
        thread: thread,
        heard: [],
        reports: [],
        exited: exited.promise,
        hasExited: false,
    };

    thread.on("message", (report: LeaseThreadReport) =>
    {
        startedLeaseThread.reports.push(report);
        startedLeaseThread.heard.push(report.type);
    });
    thread.on("error", (threadError: Error) =>
    {
        startedLeaseThread.heard.push(`error: ${threadError.message}`);
    });
    thread.on("exit", (exitCode: number) =>
    {
        startedLeaseThread.hasExited = true;
        startedLeaseThread.heard.push(`exit ${exitCode}`);
        exited.resolve(exitCode);
    });
    startedLeaseThreads.add(startedLeaseThread);

    return startedLeaseThread;
}

function instruct(startedLeaseThread: StartedLeaseThread, instruction: LeaseThreadInstruction): void
{
    startedLeaseThread.thread.postMessage(instruction);
}

/**
 * Asks a thread a case left running to close, and unrefs it whatever it
 * does, so a failed case never holds the runner open; fails when the
 * thread is still running after the wait.
 */
async function endLeaseThread(startedLeaseThread: StartedLeaseThread): Promise<void>
{
    if (startedLeaseThread.hasExited === false)
    {
        instruct(startedLeaseThread, { type: "close" });
        await PromiseSettlement.settledWithin(startedLeaseThread.exited, 5_000);
    }

    startedLeaseThread.thread.unref();

    if (startedLeaseThread.hasExited === false)
    {
        throw new Error(`A lease thread a case started was still running 5000ms after it was asked to close; heard: ${startedLeaseThread.heard.join(", ")}.`);
    }
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    noteDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-worker-thread-notes-"));
});

afterAll(async () =>
{
    await harness.stop();

    if (noteDirectory !== null)
    {
        await rm(noteDirectory, { recursive: true, force: true });
    }
});

describe("WorkerLeaseThread", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    afterEach(async () =>
    {
        const leaseThreads = [...startedLeaseThreads];

        startedLeaseThreads.clear();

        for (const startedLeaseThread of leaseThreads)
        {
            await endLeaseThread(startedLeaseThread);
        }
    });

    describe("renewing the lease of a job that blocks the main thread", () =>
    {
        // Regression: a lease renewed by a timer on the main thread is not
        // renewed while a job with no `await` blocks that thread, so it
        // lapses, and another worker runs the job beside the first.
        liveTest("a job with no await that spins for four leases keeps its lease: the row stays reserved by its worker, its expiry keeps moving and is never passed, no other worker reclaims it, and it finishes as its one attempt", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-renewing");
            const noteFile = noteFileFor("renewing");
            const SpinJob = await QueueLiveApp.jobClass(composedRoot, "SpinJob");

            await queues.push(SpinJob, { noteFile: noteFile, spinMs: 4 * FIXTURE_LEASE_MS }, { connection: "database" });

            const holder = await QueueLiveApp.startWorker(composedRoot, ["--max-jobs=1"]);

            await waitForNote(noteFile, (note) => note["started"] === true, "the job has started spinning", 15_000);

            // A second worker, polling every 200 ms while the job spins: it
            // would take the job the moment its lease lapsed.
            const otherWorker = await QueueLiveApp.startWorker(composedRoot);
            const samples: LeaseSample[] = [];

            while (QueueLiveApp.notesIn(noteFile).some((note) => note["spun"] !== undefined) === false)
            {
                const rows = await rowsOf(
                    `select reserved_by,
                        (extract(epoch from reserved_until) * 1000)::float8 as reserved_until_ms,
                        (extract(epoch from clock_timestamp()) * 1000)::float8 as sampled_at_ms,
                        reserved_until > clock_timestamp() as is_live
                    from ${applicationRowsIn("jobs")}`
                );
                const row = rows[0];

                if (row === undefined)
                {
                    break;
                }

                samples.push({
                    reservedBy: row["reserved_by"] as string | null,
                    reservedUntilMs: row["reserved_until_ms"] as number,
                    sampledAtMs: row["sampled_at_ms"] as number,
                    isLive: row["is_live"] as boolean,
                });
                await Bun.sleep(200);
            }

            expect(await holder.waitForExit(30_000)).toEqual({ exitCode: 0, signalCode: null });

            const holderId = QueueLiveApp.workerIdOf(holder);
            const firstSample = samples[0];
            const lastSample = samples.at(-1);
            const distinctExpiries = new Set(samples.map((sample) => sample.reservedUntilMs));

            expect(samples.length).toBeGreaterThan(10);
            expect(samples.every((sample) => sample.reservedBy === holderId && sample.isLive)).toBe(true);
            // The lease, renewed every second, moved on at each renewal, and
            // was still live after the expiry it had when the spin began.
            expect(distinctExpiries.size).toBeGreaterThanOrEqual(5);
            expect(lastSample?.sampledAtMs).toBeGreaterThan(firstSample?.reservedUntilMs ?? Infinity);

            const notes = QueueLiveApp.notesIn(noteFile);

            expect(notes.map((note) => note.pid)).toEqual([holder.pid, holder.pid]);
            expect(notes[0]).toMatchObject({ started: true, attempt: 1 });
            expect(messagesOf(otherWorker).some((message) => message.startsWith("Job 'SpinJob'"))).toBe(false);
            expect(await rowsOf(`select attempts from ${applicationRowsIn("finished_jobs")}`)).toEqual([{ attempts: 1 }]);
            expect(await rowsOf(`select id from ${applicationRowsIn("jobs")}`)).toEqual([]);
        }, 60_000);
    });

    describe("the deadlines, as a worker process meets them", () =>
    {
        liveTest("past a two-second timeout, a worker whose main thread is blocked is killed after the timeout plus the grace, with the line naming the attempt, and its lease lapses for another worker, while a worker whose main thread was free settled its own job at its timeout and is never killed", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-deadline");
            const blockedNotes = noteFileFor("deadline-blocked");
            const freeNotes = noteFileFor("deadline-free");
            const BlocksFirstAttemptJob = await QueueLiveApp.jobClass(composedRoot, "ThreadBlocksFirstAttemptJob");
            const SleepJob = await QueueLiveApp.jobClass(composedRoot, "SleepJob");

            await queues.push(BlocksFirstAttemptJob, { noteFile: blockedNotes }, { connection: "database", queue: "blocking" });
            // Sleeps on its signal far past its timeout, so it ends at the
            // timeout, on a main thread that stays free.
            await queues.push(SleepJob, { noteFile: freeNotes, sleepMs: 600_000 }, {
                connection: "database",
                queue: "free",
                timeout: Duration.ofSeconds(2),
                maxAttempts: 1,
            });

            const blockedJobId = await jobIdOf("ThreadBlocksFirstAttemptJob");
            const [blockedWorker, freeWorker] = await Promise.all([
                QueueLiveApp.startWorker(composedRoot, ["--queue=blocking"]),
                // It ends itself after 15 seconds, past its own job's timeout
                // plus the grace, unless something kills it first.
                QueueLiveApp.startWorker(composedRoot, ["--queue=free", "--max-seconds=15"]),
            ]);

            await waitForNote(blockedNotes, (note) => note["started"] === true, "the blocking job has started", 15_000);

            const blockedAtMs = performance.now();
            const blockedExit = await blockedWorker.waitForExit(60_000);
            const killedAfterMs = performance.now() - blockedAtMs;

            expect(blockedExit).toEqual({ exitCode: null, signalCode: "SIGKILL" });
            expect(killedAfterMs).toBeGreaterThanOrEqual(2_000 + FIXTURE_BLOCKED_THREAD_GRACE_MS - 1_000);
            expect(killedAfterMs).toBeLessThan(2_000 + FIXTURE_BLOCKED_THREAD_GRACE_MS + 8_000);
            expect(killLinesOf(blockedWorker)).toEqual([
                `${KILL_LINE_PREFIX}Job 'ThreadBlocksFirstAttemptJob' (${blockedJobId}) is still running ` +
                `${FIXTURE_BLOCKED_THREAD_GRACE_MS}ms past its ` +
                "timeout, and the worker's main thread is not responding, so the worker process is being killed. The " +
                "job's lease will lapse, and another worker will reclaim it.",
            ]);

            // The killed worker's lease lapses within one lease, and another
            // worker takes the job as its second attempt.
            const rescuer = await QueueLiveApp.startWorker(composedRoot, ["--queue=blocking", "--max-jobs=1"]);

            expect(await rescuer.waitForExit(30_000)).toEqual({ exitCode: 0, signalCode: null });
            expect(QueueLiveApp.notesIn(blockedNotes).map((note) => [note.pid, note["attempt"]])).toEqual([
                [blockedWorker.pid, 1],
                [rescuer.pid, 2],
            ]);
            expect(await rowsOf(`select attempts from ${harness.qualifiedName("finished_jobs")} where id = $1`, [blockedJobId]))
                .toEqual([{ attempts: 2 }]);

            // The free worker ran out its 15 seconds and ended itself, never
            // killed: its job ended at its timeout and was settled as failed.
            expect(await freeWorker.waitForExit(30_000)).toEqual({ exitCode: 0, signalCode: null });
            expect(killLinesOf(freeWorker)).toEqual([]);
            expect(QueueLiveApp.logLinesOf(freeWorker).find((line) => line.message.startsWith("The queue worker stopped: "))?.context)
                .toMatchObject({ reason: "max-runtime" });
            expect(QueueLiveApp.notesIn(freeNotes)).toEqual([
                expect.objectContaining({ job: "SleepJob", started: true }),
                expect.objectContaining({ job: "SleepJob", aborted: true }),
            ]);
            expect(await rowsOf(`select failure_kind from ${harness.qualifiedName("failed_jobs")} where job like '%#SleepJob'`))
                .toEqual([{ failure_kind: "failed" }]);
        }, 120_000);

        // Regression: the attempt's deadline stayed armed over the
        // settlement, so a free worker still retrying a settlement through
        // an outage at the job's timeout plus the grace was SIGKILLed.
        liveTest("a free worker retrying a settlement through an outage that outlasts its job's timeout plus the grace is never killed: it settles once the outage ends, with no kill line", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-settlement", {
                "config/queue.ts": fixtureFile("thread-long-lease-queue-config.ts"),
            });
            const noteFile = noteFileFor("settlement");
            const QuickFinishJob = await QueueLiveApp.jobClass(composedRoot, "QuickFinishJob");
            const outageText = "the case refuses to settle jobs while its outage lasts";

            // Settling a finished job deletes its row from the jobs table,
            // which this trigger refuses while the outage lasts. The lease
            // thread's renewals update the row, so they still go through.
            await harness.adminExecuteRaw(`
                create table ${harness.qualifiedName("thread_settlement_outage")} (active boolean not null);
                insert into ${harness.qualifiedName("thread_settlement_outage")} values (true);
                create function ${harness.qualifiedName("thread_refuse_settlement")}() returns trigger language plpgsql as $refusal$
                begin
                    if (select active from ${harness.qualifiedName("thread_settlement_outage")}) then
                        raise exception '${outageText}';
                    end if;
                    return old;
                end
                $refusal$;
                create trigger thread_refuse_settlement before delete on ${harness.qualifiedName("jobs")}
                    for each row execute function ${harness.qualifiedName("thread_refuse_settlement")}();
            `);

            try
            {
                await queues.push(QuickFinishJob, { noteFile: noteFile }, { connection: "database" });

                const worker = await QueueLiveApp.startWorker(composedRoot, ["--max-jobs=1"]);

                await waitForNote(noteFile, (note) => note["returned"] === true, "the job has returned", 15_000);

                const returnedAtMs = performance.now();

                // The settlement backs off 1, 2 and 4 seconds, then 8: a try
                // is about to wait 8 seconds once 7 seconds of retries have
                // passed, beyond the attempt's one-second timeout plus the
                // grace, where the attempt's deadline would have killed it.
                await waitUntil(
                    () => QueueLiveApp.logLinesOf(worker).some((line) => line.context["retryInMs"] === 8_000),
                    "the settlement has been retried for 7 seconds and waits 8 more",
                    30_000
                );
                await harness.adminExecute(`update ${harness.qualifiedName("thread_settlement_outage")} set active = false`);

                expect(await worker.waitForExit(30_000)).toEqual({ exitCode: 0, signalCode: null });
                expect(performance.now() - returnedAtMs).toBeGreaterThan(1_000 + FIXTURE_BLOCKED_THREAD_GRACE_MS);
                expect(killLinesOf(worker)).toEqual([]);

                const retries = QueueLiveApp.logLinesOf(worker).filter((line) => line.context["retryInMs"] !== undefined);

                expect(retries.map((line) => line.context["retryInMs"])).toEqual([1_000, 2_000, 4_000, 8_000]);
                expect(retries.every((line) => String(line.context["reason"]).includes(outageText))).toBe(true);
                expect(messagesOf(worker)).toContain("Job 'QuickFinishJob' finished.");
                expect(await rowsOf(`select attempts from ${applicationRowsIn("finished_jobs")}`)).toEqual([{ attempts: 1 }]);
                expect(await rowsOf(`select id from ${applicationRowsIn("jobs")}`)).toEqual([]);
            }
            finally
            {
                await harness.adminExecuteRaw(`
                    drop trigger if exists thread_refuse_settlement on ${harness.qualifiedName("jobs")};
                    drop function if exists ${harness.qualifiedName("thread_refuse_settlement")}();
                    drop table if exists ${harness.qualifiedName("thread_settlement_outage")};
                `);
            }
        }, 150_000);

        // Regression: once the attempt had ended, the next renewal of the
        // settled row answered lease-lost and cleared the deadline, so code
        // that kept running and then blocked the thread hung the worker for
        // ever.
        liveTest("a job's code that keeps running after its attempt ended and then blocks the thread gets the process killed once the wait for that code and the grace have passed, with the unsettled-work line, the job already settled", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-unsettled");
            const noteFile = noteFileFor("unsettled");
            const LeftoverSpinJob = await QueueLiveApp.jobClass(composedRoot, "LeftoverSpinJob");

            await queues.push(LeftoverSpinJob, { noteFile: noteFile }, { connection: "database" });

            const jobId = await jobIdOf("LeftoverSpinJob");
            const worker = await QueueLiveApp.startWorker(composedRoot);

            await waitForNote(noteFile, (note) => note["started"] === true, "the job has started", 15_000);

            const startedAtMs = performance.now();

            await waitForNote(noteFile, (note) => note["spinning"] === true, "the leftover code has begun to spin", 10_000);

            const exit = await worker.waitForExit(70_000);
            const killedAfterMs = performance.now() - startedAtMs;
            const deadlineAfterStartMs = 1_000 + QueueWorker.UNSETTLED_WORK_GRACE_MS + FIXTURE_BLOCKED_THREAD_GRACE_MS;

            expect(exit).toEqual({ exitCode: null, signalCode: "SIGKILL" });
            // The one-second timeout, then the ten-second wait, then the grace.
            expect(killedAfterMs).toBeGreaterThanOrEqual(deadlineAfterStartMs - 1_000);
            expect(killedAfterMs).toBeLessThan(deadlineAfterStartMs + 8_000);
            expect(killLinesOf(worker)).toEqual([
                `${KILL_LINE_PREFIX}The worker's main thread is not responding ${FIXTURE_BLOCKED_THREAD_GRACE_MS}ms after it should have stopped ` +
                `waiting for the code of Job 'LeftoverSpinJob' (${jobId}), which kept running after its attempt ended, ` +
                "so the worker process is being killed. The job itself was already settled.",
            ]);
            expect(await rowsOf(`select id, failure_kind from ${applicationRowsIn("failed_jobs")}`))
                .toEqual([{ id: jobId, failure_kind: "failed" }]);
            expect(await rowsOf(`select id from ${applicationRowsIn("jobs")}`)).toEqual([]);
        }, 120_000);

        // Regression: the thread armed a deadline, the timeout plus the
        // grace, in one setTimeout, which past 2^31 - 1 ms fires after about
        // 1 ms, so the thread killed its worker as the job started.
        liveTest("a timeout within the grace of the timer ceiling never kills the worker as its job starts, for handle() and for the failed() hook's deadline: both run to their end", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-ceiling");
            const noteFile = noteFileFor("ceiling");
            const CeilingTimeoutJob = await QueueLiveApp.jobClass(composedRoot, "ThreadCeilingTimeoutJob");
            const smallestOverflowingTimeoutMs = TIMER_CEILING_MS - FIXTURE_BLOCKED_THREAD_GRACE_MS + 1;

            // The job's own timeout, the ceiling, the longest a job may
            // have; then the shortest whose deadline still passes the ceiling.
            await queues.push(CeilingTimeoutJob, { noteFile: noteFile, workMs: 1_500, failsIntoHook: false }, {
                connection: "database",
            });
            await queues.push(CeilingTimeoutJob, { noteFile: noteFile, workMs: 1_500, failsIntoHook: true }, {
                connection: "database",
                timeout: Duration.ofMilliseconds(smallestOverflowingTimeoutMs),
            });

            const worker = await QueueLiveApp.startWorker(composedRoot, ["--max-jobs=2"]);

            expect(await worker.waitForExit(30_000)).toEqual({ exitCode: 0, signalCode: null });
            expect(killLinesOf(worker)).toEqual([]);
            expect(QueueLiveApp.notesIn(noteFile).map(({ pid: _pid, at: _at, ...note }) => note)).toEqual([
                { job: "ThreadCeilingTimeoutJob", started: true, failsIntoHook: false },
                { job: "ThreadCeilingTimeoutJob", worked: true, failsIntoHook: false, aborted: false },
                { job: "ThreadCeilingTimeoutJob", started: true, failsIntoHook: true },
                { job: "ThreadCeilingTimeoutJob", worked: true, failsIntoHook: true, aborted: false },
                { job: "ThreadCeilingTimeoutJob", hook: "started" },
                { job: "ThreadCeilingTimeoutJob", hook: "finished" },
            ]);
            expect(await rowsOf(`select timeout_ms from ${applicationRowsIn("finished_jobs")}`))
                .toEqual([{ timeout_ms: TIMER_CEILING_MS }]);
            expect(await rowsOf(`select timeout_ms, error_message from ${applicationRowsIn("failed_jobs")}`))
                .toEqual([{ timeout_ms: smallestOverflowingTimeoutMs, error_message: "fails into its failed() hook" }]);
        }, 60_000);
    });

    describe("the watch of a worker's exit after a job's code outlived its wait", () =>
    {
        // Regression: a job's code that outlived the wait and then blocked
        // the thread as the worker shut down to recycle hung the process for
        // ever, since the lease thread had closed.
        liveTest("a main thread that blocks as the worker exits gets the process killed once it has not answered for the grace, with the line saying the worker was exiting and naming the job", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-exit-blocked");
            const noteFile = noteFileFor("exit-blocked");
            const BlocksAtExitJob = await QueueLiveApp.jobClass(composedRoot, "BlocksAtExitJob");

            await queues.push(BlocksAtExitJob, { noteFile: noteFile }, { connection: "database" });

            const jobId = await jobIdOf("BlocksAtExitJob");
            const worker = await QueueLiveApp.startWorker(composedRoot);

            await waitForNote(
                noteFile,
                (note) => note["blockingAtShutdown"] === true,
                "the main thread has blocked in the shutdown",
                30_000
            );

            const blockedAtMs = performance.now();
            const exit = await worker.waitForExit(60_000);
            const killedAfterMs = performance.now() - blockedAtMs;

            expect(exit).toEqual({ exitCode: null, signalCode: "SIGKILL" });
            // The thread pings every second, and kills once no answer has
            // come for the grace: so between one ping interval before the
            // grace and a few seconds after it.
            expect(killedAfterMs).toBeGreaterThanOrEqual(FIXTURE_BLOCKED_THREAD_GRACE_MS - 2 * LeaseThread.EXIT_WATCH_PING_INTERVAL_MS);
            expect(killedAfterMs).toBeLessThan(FIXTURE_BLOCKED_THREAD_GRACE_MS + 8_000);
            expect(killLinesOf(worker)).toEqual([
                `${KILL_LINE_PREFIX}The worker's main thread has not answered for ${FIXTURE_BLOCKED_THREAD_GRACE_MS}ms while the worker was exiting, ` +
                `after the code of job 'BlocksAtExitJob' (${jobId}) kept running past its attempt, so the worker ` +
                "process is being killed. The job itself was already settled.",
            ]);
            // What the worker logged just before its main thread blocked may
            // not have been written out before the kill, so only the
            // thread's own line, and the stored rows, are read.
            expect(await rowsOf(`select id from ${applicationRowsIn("failed_jobs")}`)).toEqual([{ id: jobId }]);
            expect(await rowsOf(`select id from ${applicationRowsIn("jobs")}`)).toEqual([]);
        }, 120_000);

        liveTest("a worker that ends after a job's code outlived its wait exits 0 when nothing blocks its exit, as soon as the wait is over, the watching thread holding nothing open", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-exit-clean");
            const noteFile = noteFileFor("exit-clean");
            const OutlivesWaitJob = await QueueLiveApp.jobClass(composedRoot, "OutlivesWaitJob");

            await queues.push(OutlivesWaitJob, { noteFile: noteFile }, { connection: "database" });

            const worker = await QueueLiveApp.startWorker(composedRoot);

            await waitForNote(noteFile, (note) => note["started"] === true, "the job has started", 15_000);

            const startedAtMs = performance.now();
            const exit = await worker.waitForExit(30_000);
            const exitedAfterMs = performance.now() - startedAtMs;

            expect(exit).toEqual({ exitCode: 0, signalCode: null });
            // The one-second timeout and the ten-second wait, then a prompt
            // exit, long before the watch's shortest length, the shutdown
            // budget plus the grace.
            expect(exitedAfterMs).toBeGreaterThanOrEqual(QueueWorker.UNSETTLED_WORK_GRACE_MS);
            expect(exitedAfterMs).toBeLessThan(1_000 + QueueWorker.UNSETTLED_WORK_GRACE_MS + 5_000);
            expect(killLinesOf(worker)).toEqual([]);
            expect(messagesOf(worker)).toContain(
                "Job 'OutlivesWaitJob' kept running 10000ms after its attempt ended, so the worker exits for recycling."
            );
            expect(QueueLiveApp.logLinesOf(worker).find((line) => line.message.startsWith("The queue worker stopped: "))?.context)
                .toMatchObject({ reason: "job-outlived-timeout", job: "OutlivesWaitJob" });
            // The leftover code was still sleeping when the process ended.
            expect(QueueLiveApp.notesIn(noteFile).some((note) => note["leftoverDone"] === true)).toBe(false);
        }, 60_000);
    });

    describe("starting and ending the thread", () =>
    {
        const handOverEntries: readonly {
            readonly entry: string;
            readonly noteName: string;
            readonly overrides: () => FixtureOverrides;
        }[] = [
            {
                entry: "main.ts, through Application.runFromCommandLine()",
                noteName: "hand-over-main",
                overrides: () => ({}),
            },
            {
                // The composed root has no node_modules, so `bun voltis`
                // cannot resolve there: its main.ts imports the framework's
                // own bin/voltis.ts instead, so the worker, and its thread
                // re-entering main.ts, run that file's code, which boots the
                // app through the fixture's bootstrap/App.ts.
                entry: "the voltis command's bin/voltis.ts, through ConsoleBootstrap.run()",
                noteName: "hand-over-voltis-command",
                overrides: () => ({
                    // Generated: it names this checkout's bin/voltis.ts by its absolute path.
                    "main.ts": { inlineSource: `await import(${JSON.stringify(VOLTIS_COMMAND_ENTRY)});\n` },
                }),
            },
        ];

        for (const { entry, noteName, overrides } of handOverEntries)
        {
            liveTest(`a worker started from ${entry} hands its lease thread over before anything boots: the worker takes a job, and the app boots once`, async () =>
            {
                const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-hand-over", overrides());
                const noteFile = noteFileFor(noteName);
                const NoteJob = await QueueLiveApp.jobClass(composedRoot, "NoteJob");

                await queues.push(NoteJob, { noteFile: noteFile, label: "hand-over" }, { connection: "database" });

                const worker = await QueueLiveApp.startWorker(composedRoot, ["--max-jobs=1"]);

                expect(await worker.waitForExit(30_000)).toEqual({ exitCode: 0, signalCode: null });
                expect(QueueLiveApp.notesIn(noteFile).map((note) => note.pid)).toEqual([worker.pid]);
                expect(bootsBegunIn(worker)).toBe(1);
                expect(worker.standardError).not.toContain("LeaseThreadBootRefusedError");
            }, 60_000);
        }

        // Regression: without the refusal, the thread booted a second copy
        // of the app, which then served HTTP, and the worker failed only
        // after LeaseKeeper.START_TIMEOUT_MS.
        liveTest("a hand-written entry that boots without handing over is refused by Application.boot() on the thread: queue:work fails at once, its message shown and logged, with no second app booted and no job taken", async () =>
        {
            const { composedRoot, queues } = await bootQueueApp("voltis-live-thread-custom-entry", {
                "main.ts": fixtureFile("thread-custom-entry.ts"),
            });
            const noteFile = noteFileFor("custom-entry");
            const NoteJob = await QueueLiveApp.jobClass(composedRoot, "NoteJob");

            await queues.push(NoteJob, { noteFile: noteFile, label: "custom-entry" }, { connection: "database" });

            const spawnedAtMs = performance.now();
            const worker = await SubprocessApp.start(composedRoot, {
                arguments: ["queue:work", "--connection=database"],
                env: QueueLiveApp.CONSOLE_LOGGING,
                readiness: { kind: "spawned" },
            });

            expect(await worker.waitForExit(LeaseKeeper.START_TIMEOUT_MS - 10_000)).toEqual({ exitCode: 1, signalCode: null });
            expect(performance.now() - spawnedAtMs).toBeLessThan(LeaseKeeper.START_TIMEOUT_MS - 10_000);

            // The thread's refusal, carried to the main thread as the reason its start failed.
            const startFailure = new LeaseThreadStartError("database", new LeaseThreadBootRefusedError().message).message;
            const errorLines = QueueLiveApp.logLinesOf(worker).filter((line) => line.level === "error");

            expect(worker.standardError.split("\n")).toContain(`LeaseThreadStartError: ${startFailure}`);
            expect(errorLines.map((line) => [line.channel, line.message])).toContainEqual(["Console", startFailure]);
            expect(bootsBegunIn(worker)).toBe(1);
            expect(`${worker.standardOutput}${worker.standardError}`).not.toContain("HTTP server started");
            expect(await rowsOf(`select reserved_by, attempts from ${applicationRowsIn("jobs")}`))
                .toEqual([{ reserved_by: null, attempts: 0 }]);
            expect(QueueLiveApp.notesIn(noteFile)).toEqual([]);
        }, 60_000);

        liveTest("LeaseThread.serve() on a real thread reports ready once its connection is open, renews a reserved row on the live database, and, closed by its worker, reports closed before it exits 0, its connection gone", async () =>
        {
            const { queues } = await bootQueueApp("voltis-live-thread-serve");
            const driver = await queues.workableDriverFor("database");
            const lease = await reservedLeaseOn(driver);
            const reservedUntilMs = await reservedUntilMsOf(lease.jobId);
            const threadApplicationName = "voltis-live-thread-serve-own";
            const leaseThread = startLeaseThread(withTarget(driver.leaseRenewalPlan(CASE_WORKER_ID), {
                applicationName: threadApplicationName,
            }));

            await waitUntil(() => leaseThread.heard.length > 0, "the thread has reported", 10_000);

            expect(leaseThread.heard).toEqual(["ready"]);
            expect(await waitForValue(
                async () => await backendCount(harness, threadApplicationName),
                (count) => count === 1,
                "the thread's connection is on the server"
            )).toBe(1);

            instruct(leaseThread, { type: "renew", lease: lease, jobName: "ContractJob", deadline: null });
            await waitForValue(
                async () => await reservedUntilMsOf(lease.jobId),
                (renewedUntilMs) => renewedUntilMs > reservedUntilMs,
                "the thread has renewed the lease",
                5_000
            );
            instruct(leaseThread, { type: "stop", jobId: lease.jobId });
            instruct(leaseThread, { type: "close" });

            expect(await PromiseSettlement.fulfilledWithin(leaseThread.exited, 10_000)).toBe(true);
            expect(leaseThread.heard).toEqual(["ready", "closed", "exit 0"]);
            expect(leaseThread.reports.at(-1)).toEqual({ type: "closed", closeFailure: null });
            expect(await waitForValue(
                async () => await backendCount(harness, threadApplicationName),
                (count) => count === 0,
                "the thread's connection has left the server"
            )).toBe(0);
        }, 30_000);

        liveTest("LeaseThread.serve() on a real thread that cannot reach the database reports start-failed, with the Database module's reason, before it exits 1", async () =>
        {
            const { queues } = await bootQueueApp("voltis-live-thread-serve-refused");
            const driver = await queues.workableDriverFor("database");
            const leaseThread = startLeaseThread(withTarget(driver.leaseRenewalPlan(CASE_WORKER_ID), { port: REFUSED_PORT }));

            expect(await PromiseSettlement.fulfilledWithin(leaseThread.exited, 10_000)).toBe(true);
            expect(leaseThread.heard).toEqual(["start-failed", "exit 1"]);

            const startReport = leaseThread.reports[0];
            const startFailureReason = startReport?.type === "start-failed" ? startReport.reason : null;

            expect(startFailureReason).toContain("Could not establish a database connection to ");
            expect(startFailureReason).toContain(`:${REFUSED_PORT}/`);
        }, 30_000);

        liveTest("a lease keeper whose real thread cannot reach the database fails its start with LeaseThreadStartError, naming the connection and the thread's reason, at once rather than at the start timeout, and hears no loss when the thread then exits", async () =>
        {
            const { queues } = await bootQueueApp("voltis-live-thread-keeper-refused");
            const driver = await queues.workableDriverFor("database");
            const keeperEvents: string[] = [];
            const threadExits: Promise<number>[] = [];
            const keeper = new LeaseKeeper({
                connectionName: "database",
                plan: withTarget(driver.leaseRenewalPlan(CASE_WORKER_ID), { port: REFUSED_PORT }),
                leaseMs: FIXTURE_LEASE_MS,
                blockedThreadGraceMs: FIXTURE_BLOCKED_THREAD_GRACE_MS,
                renewOnMainThread: async (lease) => await driver.renewLease(lease, Duration.ofMilliseconds(FIXTURE_LEASE_MS)),
                startThread: (start) =>
                {
                    const leaseThread = new Worker(LEASE_THREAD_ENTRY, { workerData: start });
                    const exited = Promise.withResolvers<number>();

                    leaseThread.on("exit", (exitCode: number) => exited.resolve(exitCode));
                    threadExits.push(exited.promise);

                    return leaseThread;
                },
                events: {
                    onLeaseLost: (jobId) =>
                    {
                        keeperEvents.push(`lease lost: ${jobId}`);
                    },
                    onRenewalFailed: (failure) =>
                    {
                        keeperEvents.push(`renewal failed: ${failure.jobId}: ${failure.reason}`);
                    },
                    onThreadLost: (reason) =>
                    {
                        keeperEvents.push(`thread lost: ${reason}`);
                    },
                    onThreadClosed: (closeFailure) =>
                    {
                        keeperEvents.push(`thread closed: ${String(closeFailure)}`);
                    },
                },
            });
            const startingAtMs = performance.now();

            const failure = await FailureCapture.rejection(async () => await keeper.start(), LeaseThreadStartError);

            expect(performance.now() - startingAtMs).toBeLessThan(LeaseKeeper.START_TIMEOUT_MS / 3);
            expect(failure.connectionName).toBe("database");
            expect(failure.reason).toContain("Could not establish a database connection to ");
            expect(failure.reason).toContain(`:${REFUSED_PORT}/`);
            expect(failure.message).toBe(
                "The worker for queue connection 'database' could not start the thread that keeps its jobs' leases, " +
                `so it takes no job: ${failure.reason}`
            );
            expect(threadExits).toHaveLength(1);

            const threadExit = threadExits[0];

            if (threadExit === undefined)
            {
                throw new Error("The keeper started no thread.");
            }

            expect(await PromiseSettlement.fulfilledWithin(threadExit, 10_000)).toBe(true);
            expect(await threadExit).toBe(1);
            expect(keeperEvents).toEqual([]);
        }, 30_000);

        liveTest("a thread a lease keeper started, left running and connected, never holds its process open: an entry whose main thread ends without closing the keeper exits 0 at once", async () =>
        {
            const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-thread-unclosed", {
                "main.ts": fixtureFile("thread-unclosed-keeper-entry.ts"),
            });
            const entry = await SubprocessApp.start(composedRoot, {
                readiness: { kind: "output", fragment: "The lease thread is ready, and this entry ends without closing it." },
            });

            // A thread that held the process open would keep it running for
            // as long as the thread runs, which is for ever here.
            expect(await entry.waitForExit(10_000)).toEqual({ exitCode: 0, signalCode: null });
            expect(entry.standardOutput).not.toContain("The lease thread died");
            expect(entry.standardOutput).not.toContain("The lease thread closed");
        }, 30_000);
    });
});
