import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { JobKernel } from "@voltis/modules/Job/JobKernel";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { PruneFinishedJobsJob } from "@voltis/modules/Queue/FrameworkJobs/PruneFinishedJobsJob";
import { DatabaseJobHistory } from "@voltis/modules/Queue/History/DatabaseJobHistory";
import { FinishedJobPruning } from "@voltis/modules/Queue/History/FinishedJobPruning";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { ScheduleRunner } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendWaitingOnLock } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
// Read for its message alone: the class a spawned worker runs is the composed copy.
import { QueryFailureJobExceptionHandler } from "../fixtures/schedule-live-framework-jobs/overrides/modules/Probe/Application/Jobs/Exceptions/QueryFailureJobExceptionHandler";

/**
 * The framework's own jobs, with the first of them, the prune of finished
 * jobs, on real Postgres. The Queue module declares one hourly prune entry
 * on each database queue connection while finished jobs are kept, so one
 * worker of the connection prunes each hour however many are running, and
 * the prune runs as a job, on the framework's own queue, through the same
 * exception chain and history tables as an application's job.
 *
 * The prune job's own behaviour is driven through the job runtime in this
 * process, over an app booted from the queue's live fixture, with the
 * framework clock frozen, so its cut-off and its chunks are exact. What
 * only a worker shows — the failure flow into the failed jobs table, the
 * warning a starting worker logs, workers of one connection sharing one
 * prune — runs in real `queue:work` processes.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_framework_jobs" });

/** The name the composed app's pool connects as, so a case can find its backends in `pg_stat_activity`. */
const APPLICATION_NAME: string = "voltis-live-framework-jobs";

/** The committed override files the cases compose over `queue-live-app`. */
const OVERRIDES: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "schedule-live-framework-jobs",
};

/** The key the prune job is registered under, which its rows carry. */
const PRUNE_JOB_KEY: string = "voltis#PruneFinishedJobsJob";

/** `finishedJobs.retention` in the composed config files. */
const RETENTION: Duration = Duration.ofDays(7);

/** The table each database queue connection keeps its finished jobs in, by connection. */
const FINISHED_TABLE_OF: Readonly<Record<"database" | "reports", string>> = {
    database: "finished_jobs",
    reports: "reports_finished_jobs",
};

/** Every table the two database queue connections keep, emptied between cases. */
const QUEUE_TABLE_NAMES: readonly string[] = [
    "jobs",
    "failed_jobs",
    "finished_jobs",
    "job_schedules",
    "reports_jobs",
    "reports_failed_jobs",
    "reports_finished_jobs",
    "reports_job_schedules",
];

/** The job key the seeded finished rows carry: an application's job, finished long ago. */
const SEEDED_JOB_KEY: string = "modules/Probe/Application/Jobs/NoteJob.ts#NoteJob";

/** When the framework clock stands in the in-process cases. */
const NOW: Instant = Instant.fromIso("2026-11-11T10:30:00.000Z");

/** The prune's cut-off at {@link NOW}: a finished job older than this is removed. */
const CUT_OFF: Instant = NOW.minus(RETENTION);

/** What a refusing trigger makes the prune's delete fail with. */
const REFUSAL_TEXT: string = "pruning is refused while the case holds the finished jobs table";

/** The message a starting worker logs when it catches up a run no worker had queued. */
const CAUGHT_UP_MESSAGE_FRAGMENT: string = "so it is queued now";

/** One application booted from a composed root, with what the cases reach in it. */
type BootedApp = {
    readonly composedRoot: string;
    readonly application: Application;
    readonly queues: QueueManager;
    readonly frameworkJobs: FrameworkJobRegistry;
    readonly frameworkJobQueue: FrameworkJobQueue;
    readonly logs: CapturingTransport;
};

/** One JSON line a spawned worker logged. */
type WorkerLogLine = {
    readonly level: string;
    readonly channel: string;
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
};

function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: LiveApp.overridePath(relativePath, OVERRIDES) };
}

/** The two database queue connections, with finished jobs kept, in an app whose own zone is UTC. */
function keptFinishedJobsOverrides(): FixtureOverrides
{
    return { "config/queue.ts": overrideFile("config/queue-two-database-connections.ts") };
}

/** As {@link keptFinishedJobsOverrides}, with the application's job kernel handed to every spawned worker. */
function workerOverrides(): FixtureOverrides
{
    return {
        ...keptFinishedJobsOverrides(),
        "main.ts": overrideFile("main.ts"),
        "bootstrap/JobKernel.ts": overrideFile("bootstrap/JobKernel.ts"),
        "modules/Probe/Application/Jobs/Exceptions/QueryFailureJobExceptionHandler.ts":
            overrideFile("modules/Probe/Application/Jobs/Exceptions/QueryFailureJobExceptionHandler.ts"),
    };
}

function qualified(tableName: string): string
{
    return `"${harness.schemaName}"."${tableName}"`;
}

/**
 * Composes and boots the app in this process, installs both database
 * queue connections' tables in the file's schema, and empties them, so
 * every case starts from no jobs and no records.
 */
async function bootApp(overrides: FixtureOverrides): Promise<BootedApp>
{
    const composedRoot = await QueueLiveApp.compose(harness, APPLICATION_NAME, overrides);
    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    for (const connectionName of ["database", "reports"])
    {
        await (await queues.tableInstallerFor(connectionName)).install();
    }

    await harness.adminExecuteRaw(`truncate ${QUEUE_TABLE_NAMES.map((tableName) => qualified(tableName)).join(", ")}`);

    return {
        composedRoot: composedRoot,
        application: application,
        queues: queues,
        frameworkJobs: await application.container.resolve(FrameworkJobRegistry),
        frameworkJobQueue: await application.container.resolve(FrameworkJobQueue),
        logs: LiveApp.captureLogger(),
    };
}

/** The job runtime over the booted app, as the Queue module builds it for a worker. */
function jobKernelOf(app: BootedApp): JobKernel
{
    return JobKernelHarness.kernelOver(app.application.container, {
        exceptionHandlers: app.application.jobExceptionHandlerMappings,
        frameworkJobs: app.frameworkJobs,
    });
}

/** One attempt at the prune job, queued on `connectionName`, with the options its class declares. */
function pruneAttempt(connectionName: string, overrides: JobAttemptRequestOverrides = {}): JobAttemptRequest
{
    return JobKernelHarness.attemptAt(PRUNE_JOB_KEY, {
        kind: "framework",
        queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
        connection: connectionName,
        maxAttempts: 1,
        timeoutMs: Duration.ofMinutes(10).toMilliseconds(),
        ...overrides,
    });
}

function freezeClockAt(instant: Instant): void
{
    Clock.bind(new FrozenClock(instant));
}

/**
 * Adds `count` finished rows to `tableName`, the newest finished at
 * `newestFinishedAt` and each one a millisecond older than the last, so
 * the rows a prune takes first are known: the oldest.
 */
async function seedFinishedJobs(tableName: string, count: number, newestFinishedAt: Instant): Promise<void>
{
    await harness.adminExecute(
        `insert into ${qualified(tableName)} (id, queue, kind, job, payload, attempts, max_attempts, timeout_ms, backoff,
            on_lease_lost, run_once, available_at, wait_ms, created_at, duration_ms, finished_at)
        select gen_random_uuid(), 'default', 'job', $2, null, 1, 3, null, '{"kind":"fixed","everyMs":1000}'::jsonb,
            'retry', false, seeded.finished_at, 0, seeded.finished_at, 5, seeded.finished_at
        from generate_series(0, $3::int - 1) as position,
            lateral (select $1::timestamptz - position * interval '1 millisecond' as finished_at) as seeded`,
        [newestFinishedAt.toIso({ precision: "milliseconds" }), SEEDED_JOB_KEY, count]
    );
}

/** As {@link seedFinishedJobs}, timed by the server's clock, which a spawned worker reads: `age` before now. */
async function seedFinishedJobsAgo(tableName: string, count: number, age: string): Promise<void>
{
    await harness.adminExecute(
        `insert into ${qualified(tableName)} (id, queue, kind, job, payload, attempts, max_attempts, timeout_ms, backoff,
            on_lease_lost, run_once, available_at, wait_ms, created_at, duration_ms, finished_at)
        select gen_random_uuid(), 'default', 'job', $1, null, 1, 3, null, '{"kind":"fixed","everyMs":1000}'::jsonb,
            'retry', false, now(), 0, now(), 5, now() - $2::interval
        from generate_series(1, $3::int)`,
        [SEEDED_JOB_KEY, age, count]
    );
}

/** How many rows of `tableName` match `condition`. */
async function countOf(tableName: string, condition: string = "true"): Promise<number>
{
    const result = await harness.adminExecute(`select count(*)::int as row_count from ${qualified(tableName)} where ${condition}`);

    return Number(result.rows[0]?.["row_count"]);
}

async function rowsOf(tableName: string, condition: string = "true"): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(`select * from ${qualified(tableName)} where ${condition} order by id`)).rows;
}

/**
 * Records how many rows each DELETE statement on `tableName` removed, in
 * the order the statements ran, through a statement-level trigger: the
 * honest count of the chunks a prune deleted in. Starts empty.
 */
async function recordDeleteStatementsOn(tableName: string): Promise<void>
{
    await harness.adminExecuteRaw(`
        create table if not exists ${qualified("prune_statement_log")} (
            position bigserial primary key,
            table_name text not null,
            deleted_count integer not null
        );
        truncate ${qualified("prune_statement_log")};
        create or replace function ${qualified("log_prune_statement")}() returns trigger language plpgsql as $$
        begin
            insert into ${qualified("prune_statement_log")} (table_name, deleted_count)
            select tg_table_name, count(*) from removed_rows;
            return null;
        end
        $$;
        drop trigger if exists log_prune_statement on ${qualified(tableName)};
        create trigger log_prune_statement after delete on ${qualified(tableName)}
            referencing old table as removed_rows for each statement execute function ${qualified("log_prune_statement")}();
    `);
}

async function stopRecordingDeleteStatementsOn(tableName: string): Promise<void>
{
    await harness.adminExecuteRaw(`drop trigger if exists log_prune_statement on ${qualified(tableName)}`);
}

/** The rows each recorded DELETE statement removed, in order. */
async function deleteStatementCounts(): Promise<readonly number[]>
{
    const result = await harness.adminExecute(`select deleted_count from ${qualified("prune_statement_log")} order by position`);

    return result.rows.map((row) => Number(row["deleted_count"]));
}

/** Makes every DELETE on the database connection's finished jobs table fail, as a database that refuses the prune would. */
async function refusePruning(): Promise<void>
{
    await harness.adminExecuteRaw(`
        create or replace function ${qualified("refuse_prune")}() returns trigger language plpgsql as $$
        begin
            raise exception '${REFUSAL_TEXT}';
        end
        $$;
        drop trigger if exists refuse_prune on ${qualified("finished_jobs")};
        create trigger refuse_prune before delete on ${qualified("finished_jobs")}
            for each statement execute function ${qualified("refuse_prune")}();
    `);
}

async function allowPruning(): Promise<void>
{
    await harness.adminExecuteRaw(`drop trigger if exists refuse_prune on ${qualified("finished_jobs")}`);
}

/** The warnings the booted app logged on the `Queue` channel that say pruning has fallen behind. */
async function fallenBehindWarningsOf(app: BootedApp): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await recordsCapturedOnChannel(app.logs, "Queue"))
        .filter((record) => record.message === FinishedJobPruning.FALLEN_BEHIND_MESSAGE)
        .map((record) => record.context);
}

/**
 * Every JSON line a spawned worker logged. The console transport writes
 * warnings and errors to standard error and the rest to standard output,
 * so both are read.
 */
function logLinesOf(worker: SubprocessApp): readonly WorkerLogLine[]
{
    return `${worker.standardOutput}\n${worker.standardError}`
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as WorkerLogLine);
}

/**
 * Waits out the turn of the hour when it is close. A spawned worker arms
 * the prune's hourly entry on the wall clock, so a case that ran across
 * the turn would see a second prune queued by the timer, beside the one
 * the case is about. Only a case starting within the margin waits.
 */
async function startingClearOfTheHourTurn(): Promise<void>
{
    const millisecondsPerHour = Duration.ofHours(1).toMilliseconds();
    const millisecondsToTheTurn = millisecondsPerHour - (Date.now() % millisecondsPerHour);

    if (millisecondsToTheTurn < Duration.ofSeconds(20).toMilliseconds())
    {
        await Bun.sleep(millisecondsToTheTurn + Duration.ofSeconds(1).toMilliseconds());
    }
}

/** The prune entry the booted app declared on `connectionName`, failing when there is not exactly one. */
function pruneEntryOf(app: BootedApp, connectionName: string): ScheduleEntry
{
    const pruneEntries = app.queues.scheduleEntriesFor(connectionName).filter((entry) => entry.work.kind === "framework");

    if (pruneEntries.length !== 1)
    {
        throw new Error(`Expected one prune entry on '${connectionName}', but the app declared ${pruneEntries.length}.`);
    }

    return pruneEntries[0]!;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("FrameworkJobs", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    afterEach(() =>
    {
        Clock.bind(new SystemClock());
    });

    describe("the prune's schedule entries", () =>
    {
        liveTest("each database queue connection gets one hourly prune entry, in UTC whatever the app's zone, on the framework's queue, under a framework key", async () =>
        {
            const app = await bootApp({ ...keptFinishedJobsOverrides(), "config/app.ts": overrideFile("config/app-kolkata.ts") });
            const onDatabase = pruneEntryOf(app, "database");
            const onReports = pruneEntryOf(app, "reports");

            for (const [entry, connectionName] of [[onDatabase, "database"], [onReports, "reports"]] as const)
            {
                expect(entry.work).toEqual({
                    kind: "framework",
                    classKey: PRUNE_JOB_KEY,
                    className: "PruneFinishedJobsJob",
                    // It prunes the connection it is queued on, so it carries nothing.
                    encodedPayload: null,
                    options: expect.objectContaining({
                        connection: connectionName,
                        queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                        delayMs: 0,
                        maxAttempts: 1,
                        timeoutMs: Duration.ofMinutes(10).toMilliseconds(),
                        runOnce: false,
                    }),
                });
                // The app's zone is half an hour off UTC: an entry read in it
                // would come due at half past each UTC hour.
                expect(entry.occurrences.expression).toBe("0 * * * *");
                expect(entry.occurrences.timeZone).toBe("UTC");
                expect(entry.taskKey).toMatch(/^voltis:[0-9a-f]{64}$/u);
            }

            // Its connection is part of its key, so each connection's runs are claimed apart.
            expect(onDatabase.taskKey).not.toBe(onReports.taskKey);
            expect(app.queues.scheduleEntriesFor("database")).toHaveLength(1);
            expect(app.queues.scheduleEntriesFor("reports")).toHaveLength(1);
            // A sync connection has no finished jobs table and no worker.
            expect(app.queues.scheduleEntriesFor("sync")).toEqual([]);
            expect(app.queues.scheduleEntriesNoWorkerCanRun()).toEqual([]);
        });

        liveTest("with finished jobs not kept, no database queue connection gets a prune entry, and the prune job stays registered for a run queued before", async () =>
        {
            const app = await bootApp({ "config/queue.ts": overrideFile("config/queue-finished-jobs-off.ts") });

            expect(app.queues.scheduleEntriesFor("database")).toEqual([]);
            expect(app.queues.scheduleEntriesFor("reports")).toEqual([]);
            // A worker still finds the class of a prune queued while the setting was on.
            expect(app.frameworkJobs.findByKey(PRUNE_JOB_KEY)).toBe(PruneFinishedJobsJob);
            expect(app.frameworkJobs.keyOf(PruneFinishedJobsJob)).toBe(PRUNE_JOB_KEY);
        });
    });

    describe("one prune per run, however many workers", () =>
    {
        liveTest("a prune run missed while no worker ran is queued once by one of eight workers starting together, as the framework's job on its own queue", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());
            const pruneEntry = pruneEntryOf(app, "database");
            const driver = await app.queues.workableDriverFor("database");

            // The last prune any worker queued was at 07:00; every worker was
            // down through 08:00, 09:00 and 10:00, and they all start at 10:30.
            freezeClockAt(Instant.fromIso("2026-11-11T07:00:00.000Z"));
            expect(await driver.beginSchedule(TestJobEnvelopes.scheduledRunClaim({ taskKey: pruneEntry.taskKey, jobKey: PRUNE_JOB_KEY, dueAt: Clock.now() }))).toBe("begun");
            freezeClockAt(NOW);

            const runners = Array.from({ length: 8 }, (_, index) => new ScheduleRunner({
                workerId: `worker-${index + 1}`,
                entries: [pruneEntry],
                driver: driver,
                // No run comes due while the case looks: nothing need fire.
                startTimer: () => ({ cancel: () => undefined }),
            }));

            try
            {
                await Promise.all(runners.map(async (runner) => await runner.start()));
            }
            finally
            {
                for (const runner of runners)
                {
                    runner.stopAllTimers();
                }
            }

            const queuedPrunes = await harness.adminExecute(
                `select kind, queue, job, payload is null as payload_is_sql_null, attempts, max_attempts, timeout_ms
                from ${qualified("jobs")}`
            );
            const record = await harness.adminExecute(
                `select to_char(last_run_due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as due_at
                from ${qualified("job_schedules")} where task = $1`,
                [pruneEntry.taskKey]
            );

            expect(queuedPrunes.rows).toEqual([{
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                job: PRUNE_JOB_KEY,
                payload_is_sql_null: true,
                attempts: 0,
                max_attempts: 1,
                timeout_ms: Duration.ofMinutes(10).toMilliseconds(),
            }]);
            expect(record.rows).toEqual([{ due_at: "2026-11-11T10:00:00Z" }]);
            // The other connection's prune is another entry, with no record yet.
            expect(await countOf("reports_jobs")).toBe(0);
        });

        liveTest("two queue:work processes starting together after a missed prune queue it once, and the one that takes it prunes, though neither was started for the framework's queue", async () =>
        {
            const app = await bootApp(workerOverrides());
            const pruneEntry = pruneEntryOf(app, "database");

            await startingClearOfTheHourTurn();
            // The last prune queued was two hours before the hour just gone.
            await harness.adminExecute(
                `insert into ${qualified("job_schedules")} (task, job, last_run_due_at)
                values ($1, $2, date_trunc('hour', now()) - interval '2 hours')`,
                [pruneEntry.taskKey, PRUNE_JOB_KEY]
            );
            // Past retention, so due for pruning, but within the margin a
            // starting worker allows before it warns that pruning fell behind.
            await seedFinishedJobsAgo("finished_jobs", 3, "7 days 1 hour");
            await seedFinishedJobsAgo("finished_jobs", 2, "6 days");

            const workers = await Promise.all([1, 2].map(async () =>
                await QueueLiveApp.startWorker(app.composedRoot, ["--queue=mail", "--max-seconds=3"])
            ));

            for (const worker of workers)
            {
                expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            }

            const lines = workers.flatMap((worker) => logLinesOf(worker));

            expect(lines.filter((line) => line.message.includes(CAUGHT_UP_MESSAGE_FRAGMENT))).toHaveLength(1);
            // Ran once, by one worker, and kept as a finished framework job.
            expect(await countOf("finished_jobs", "kind = 'framework'")).toBe(1);
            expect(await countOf("finished_jobs", `kind = 'framework' and queue = '${QueueValueDomain.INTERNAL_QUEUE_NAME}' and job = '${PRUNE_JOB_KEY}'`)).toBe(1);
            expect(await countOf("jobs")).toBe(0);
            expect(await countOf("finished_jobs", `job = '${SEEDED_JOB_KEY}' and finished_at < now() - interval '7 days'`)).toBe(0);
            expect(await countOf("finished_jobs", `job = '${SEEDED_JOB_KEY}'`)).toBe(2);
            expect(lines.filter((line) => line.message === FinishedJobPruning.FALLEN_BEHIND_MESSAGE)).toEqual([]);
        }, 60_000);
    });

    describe("PruneFinishedJobsJob, run by the job runtime", () =>
    {
        liveTest("it prunes the finished jobs table of the connection it is queued on, which its context names, and leaves another connection's alone", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());

            for (const tableName of Object.values(FINISHED_TABLE_OF))
            {
                // Due: a millisecond past the cut-off, and three days past it.
                await seedFinishedJobs(tableName, 1, CUT_OFF.minus(Duration.ofMilliseconds(1)));
                await seedFinishedJobs(tableName, 1, CUT_OFF.minus(Duration.ofDays(3)));
                // Kept: exactly at the cut-off, and an hour old.
                await seedFinishedJobs(tableName, 1, CUT_OFF);
                await seedFinishedJobs(tableName, 1, NOW.minus(Duration.ofHours(1)));
            }

            freezeClockAt(NOW);

            const kernel = jobKernelOf(app);

            JobKernelHarness.requireOutcome(await kernel.runAttempt(pruneAttempt("reports")), "finished");

            expect(await countOf(FINISHED_TABLE_OF.reports)).toBe(2);
            expect(await countOf(FINISHED_TABLE_OF.reports, `finished_at < '${CUT_OFF.toIso({ precision: "milliseconds" })}'`)).toBe(0);
            expect(await countOf(FINISHED_TABLE_OF.database)).toBe(4);

            JobKernelHarness.requireOutcome(await kernel.runAttempt(pruneAttempt("database")), "finished");

            expect(await countOf(FINISHED_TABLE_OF.database)).toBe(2);
            expect(await countOf(FINISHED_TABLE_OF.database, `finished_at >= '${CUT_OFF.toIso({ precision: "milliseconds" })}'`)).toBe(2);
        });

        liveTest("a backlog of exactly two chunks is deleted in two full chunks of PRUNE_BATCH_SIZE, then an empty one that ends it", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());
            const batchSize = DatabaseJobHistory.PRUNE_BATCH_SIZE;

            await seedFinishedJobs("finished_jobs", 2 * batchSize, CUT_OFF.minus(Duration.ofHours(1)));
            await seedFinishedJobs("finished_jobs", 2, NOW.minus(Duration.ofHours(1)));
            await recordDeleteStatementsOn("finished_jobs");
            freezeClockAt(NOW);

            try
            {
                JobKernelHarness.requireOutcome(await jobKernelOf(app).runAttempt(pruneAttempt("database")), "finished");
                expect(await deleteStatementCounts()).toEqual([batchSize, batchSize, 0]);
            }
            finally
            {
                await stopRecordingDeleteStatementsOn("finished_jobs");
            }

            expect(await countOf("finished_jobs")).toBe(2);
        }, 30_000);

        liveTest("fewer jobs due than one chunk holds are deleted in one statement", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());

            await seedFinishedJobs("finished_jobs", 7, CUT_OFF.minus(Duration.ofHours(1)));
            await recordDeleteStatementsOn("finished_jobs");
            freezeClockAt(NOW);

            try
            {
                JobKernelHarness.requireOutcome(await jobKernelOf(app).runAttempt(pruneAttempt("database")), "finished");
                expect(await deleteStatementCounts()).toEqual([7]);
            }
            finally
            {
                await stopRecordingDeleteStatementsOn("finished_jobs");
            }
        });

        liveTest("its abort signal stops it between chunks, keeping the chunk under way, and the next run removes what it left", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());
            const batchSize = DatabaseJobHistory.PRUNE_BATCH_SIZE;
            const dueCount = 2 * batchSize + 3;

            await seedFinishedJobs("finished_jobs", dueCount, CUT_OFF.minus(Duration.ofHours(1)));
            await recordDeleteStatementsOn("finished_jobs");
            freezeClockAt(NOW);

            // Holds the oldest due row, which the first chunk deletes, so the
            // first chunk is still under way when the drain stops the job.
            const lockHolder = await harness.openConnection({ applicationName: "voltis-live-framework-jobs-lock" });

            try
            {
                await lockHolder.executeRaw("begin");
                await lockHolder.execute({
                    text: `select id from ${qualified("finished_jobs")} order by finished_at limit 1 for update`,
                    parameters: [],
                });

                const drain = new AbortController();
                const interruptedRun = jobKernelOf(app).runAttempt(pruneAttempt("database", { abortSignal: drain.signal }));

                await backendWaitingOnLock(harness, APPLICATION_NAME);
                drain.abort();

                const interrupted = JobKernelHarness.requireOutcome(await interruptedRun, "interrupted");

                await lockHolder.executeRaw("rollback");
                await interrupted.unsettledWork;

                expect(await deleteStatementCounts()).toEqual([batchSize]);
                expect(await countOf("finished_jobs")).toBe(dueCount - batchSize);

                // It stopped by returning, having counted its chunk, not by
                // failing on a statement after its attempt had ended.
                const messagesAfterStop = (await recordsCapturedOnChannel(app.logs, "Queue")).map((record) => record.message);

                expect(messagesAfterStop).toContain(`Pruned ${batchSize} finished job(s) from the finished jobs table.`);
                expect(messagesAfterStop).not.toContain("A job's code failed after its attempt had already ended.");

                JobKernelHarness.requireOutcome(await jobKernelOf(app).runAttempt(pruneAttempt("database")), "finished");

                expect(await deleteStatementCounts()).toEqual([batchSize, batchSize, 3]);
                expect(await countOf("finished_jobs")).toBe(0);
            }
            finally
            {
                await lockHolder.close();
                await stopRecordingDeleteStatementsOn("finished_jobs");
            }
        }, 30_000);

        liveTest("it warns that pruning has fallen behind once the oldest finished job is past retention by more than the margin, and not at the margin", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());
            const margin = Duration.ofMilliseconds(FinishedJobPruning.FALLEN_BEHIND_MARGIN_MS);
            const kernel = jobKernelOf(app);

            freezeClockAt(NOW);

            // Exactly at the margin: one failed hourly run is not reported.
            await seedFinishedJobs("finished_jobs", 1, CUT_OFF.minus(margin));
            JobKernelHarness.requireOutcome(await kernel.runAttempt(pruneAttempt("database")), "finished");

            expect(await fallenBehindWarningsOf(app)).toEqual([]);
            expect(await countOf("finished_jobs")).toBe(0);

            // A millisecond past it.
            await seedFinishedJobs("finished_jobs", 1, CUT_OFF.minus(margin).minus(Duration.ofMilliseconds(1)));
            JobKernelHarness.requireOutcome(await kernel.runAttempt(pruneAttempt("database")), "finished");

            expect(await fallenBehindWarningsOf(app)).toEqual([{ connection: "database", oldestFinishedJobIsPastRetentionByMs: 1 }]);
            // It warns, and still prunes.
            expect(await countOf("finished_jobs")).toBe(0);
        });

        liveTest("a prune queued before finished jobs were turned off removes nothing, and finishes", async () =>
        {
            const app = await bootApp({ "config/queue.ts": overrideFile("config/queue-finished-jobs-off.ts") });

            await seedFinishedJobs("finished_jobs", 3, CUT_OFF.minus(Duration.ofDays(30)));
            freezeClockAt(NOW);

            JobKernelHarness.requireOutcome(await jobKernelOf(app).runAttempt(pruneAttempt("database")), "finished");

            expect(await countOf("finished_jobs")).toBe(3);
            expect(await fallenBehindWarningsOf(app)).toEqual([]);
            expect((await recordsCapturedOnChannel(app.logs, "Queue")).map((record) => record.message))
                .toContain("Finished jobs are no longer kept, so there is nothing to prune.");
        });

        liveTest("a framework key this process does not know is a failed attempt that retries, and fails only on the last attempt", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());
            const kernel = jobKernelOf(app);
            const retiredKey = "voltis#RetiredFrameworkJob";
            const unknownOnFirst = await kernel.runAttempt(JobKernelHarness.attemptAt(retiredKey, {
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                attempt: 1,
                maxAttempts: 3,
            }));

            // A worker on older code than the process that queued it: a newer
            // worker picks it up on a later attempt.
            JobKernelHarness.requireOutcome(unknownOnFirst, "retry");
            expect(JobKernelHarness.errorOf(unknownOnFirst, JobClassNotFoundError)).toMatchObject({
                code: "job-class-not-found",
                classKey: retiredKey,
                role: "job",
            });

            const unknownOnLast = await kernel.runAttempt(JobKernelHarness.attemptAt(retiredKey, {
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                attempt: 3,
                maxAttempts: 3,
            }));

            JobKernelHarness.requireOutcome(unknownOnLast, "failed");
            expect(JobKernelHarness.errorOf(unknownOnLast, JobClassNotFoundError).classKey).toBe(retiredKey);
        });

        liveTest("a row's kind decides where its class is looked for: a framework key on a job row, or a scanned key on a framework row, is a class not found", async () =>
        {
            const app = await bootApp(keptFinishedJobsOverrides());
            const kernel = jobKernelOf(app);
            const scannedJobKey = "modules/Probe/Application/Jobs/NoteJob.ts#NoteJob";
            const frameworkKeyOnJobRow = await kernel.runAttempt(JobKernelHarness.attemptAt(PRUNE_JOB_KEY, { kind: "job" }));
            const scannedKeyOnFrameworkRow = await kernel.runAttempt(JobKernelHarness.attemptAt(scannedJobKey, {
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
            }));

            expect(JobKernelHarness.errorOf(frameworkKeyOnJobRow, JobClassNotFoundError).classKey).toBe(PRUNE_JOB_KEY);
            expect(JobKernelHarness.errorOf(scannedKeyOnFrameworkRow, JobClassNotFoundError).classKey).toBe(scannedJobKey);
        });
    });

    describe("on a worker", () =>
    {
        liveTest("a failed prune goes through the app's job kernel handler, ends as a failed_jobs row of kind framework, and history.retry() brings it back to run", async () =>
        {
            const app = await bootApp(workerOverrides());

            await startingClearOfTheHourTurn();
            // Old enough that pruning counts as fallen behind.
            await seedFinishedJobsAgo("finished_jobs", 3, "8 days");
            await app.frameworkJobQueue.push(PruneFinishedJobsJob, null, { connection: "database" });

            const [queuedPrune] = await rowsOf("jobs");
            const pruneJobId = String(queuedPrune?.["id"]);

            expect(queuedPrune).toMatchObject({ kind: "framework", queue: QueueValueDomain.INTERNAL_QUEUE_NAME, job: PRUNE_JOB_KEY });

            await refusePruning();

            let failingWorker: SubprocessApp;

            try
            {
                failingWorker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);
                expect(await failingWorker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            }
            finally
            {
                await allowPruning();
            }

            const [failedPrune] = await rowsOf("failed_jobs");

            expect(await countOf("failed_jobs")).toBe(1);
            expect(failedPrune).toMatchObject({
                id: pruneJobId,
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                job: PRUNE_JOB_KEY,
                attempts: 1,
                max_attempts: 1,
                failure_kind: "failed",
                error_class: "QueryExecutionError",
            });
            expect(String(failedPrune?.["error_message"])).toContain(REFUSAL_TEXT);
            expect(await countOf("jobs")).toBe(0);
            expect(await countOf("finished_jobs")).toBe(3);

            const lines = logLinesOf(failingWorker);
            const handlerReports = lines.filter((line) => line.message === QueryFailureJobExceptionHandler.REPORT_MESSAGE);
            const fallenBehind = lines.filter((line) => line.message === FinishedJobPruning.FALLEN_BEHIND_MESSAGE);

            expect(handlerReports).toHaveLength(1);
            expect(handlerReports[0]?.context).toMatchObject({
                job: "PruneFinishedJobsJob",
                jobId: pruneJobId,
                jobQueue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                jobConnection: "database",
            });
            expect(String(handlerReports[0]?.context["refusal"])).toContain(REFUSAL_TEXT);
            // Once as the worker started, naming it, and once at the prune's own run.
            expect(fallenBehind).toHaveLength(2);
            expect(fallenBehind.filter((line) => typeof line.context["worker"] === "string")).toHaveLength(1);
            expect(fallenBehind.every((line) => line.level === "warn" && line.context["connection"] === "database")).toBe(true);

            const history = await app.queues.jobHistoryFor("database");

            expect(await history.retry([pruneJobId], { force: false })).toEqual({ retried: 1, skippedRunOnce: 0, notFound: [] });
            expect(await rowsOf("jobs")).toEqual([expect.objectContaining({
                id: pruneJobId,
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                job: PRUNE_JOB_KEY,
                attempts: 0,
                wait_ms: null,
                created_at: failedPrune?.["created_at"],
            })]);
            expect(await countOf("failed_jobs")).toBe(0);

            const retryingWorker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await retryingWorker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(await countOf("finished_jobs", `job = '${SEEDED_JOB_KEY}'`)).toBe(0);
            expect(await countOf("finished_jobs", `id = '${pruneJobId}' and kind = 'framework'`)).toBe(1);
            expect(await countOf("jobs")).toBe(0);
        }, 60_000);

        liveTest("a framework job this worker's code does not know goes back on its queue to retry, never to the failed jobs table", async () =>
        {
            const app = await bootApp(workerOverrides());
            const retiredJobId = TestJobEnvelopes.idAt(1);
            const driver = await app.queues.workableDriverFor("database");

            await startingClearOfTheHourTurn();
            await driver.push(TestJobEnvelopes.of({
                id: retiredJobId,
                kind: "framework",
                queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                job: "voltis#RetiredFrameworkJob",
                payload: null,
                // Long enough that the worker cannot take it a second time before it exits.
                backoff: { kind: "fixed", everyMs: Duration.ofMinutes(10).toMilliseconds() },
            }));

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const [retiredJob] = await rowsOf("jobs");

            expect(await countOf("failed_jobs")).toBe(0);
            expect(retiredJob).toMatchObject({
                id: retiredJobId,
                kind: "framework",
                attempts: 1,
                reserved_by: null,
                started_at: null,
            });
            expect(String(retiredJob?.["last_error"])).toContain("No job class is known for 'voltis#RetiredFrameworkJob'");
            expect(await countOf("jobs", "available_at > now() + interval '5 minutes'")).toBe(1);
        }, 60_000);
    });
});
