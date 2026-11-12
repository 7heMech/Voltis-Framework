import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { JobPayloadCodec } from "@voltis/modules/Job/Payload/JobPayloadCodec";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { DatabaseQueueDriver } from "@voltis/modules/Queue/Drivers/Database/DatabaseQueueDriver";
import { JobEnvelopeFactory } from "@voltis/modules/Queue/Internal/JobEnvelopeFactory";
import { ScheduleTaskKey } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleTaskKey";
import { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import { ScheduleRunner } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduledRunClaim } from "@voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { ResolvedJobOptions } from "@voltis/modules/Queue/Types/ResolvedJobOptions";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LiveQueueStore } from "@voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { RecordingScheduleTimers } from "@voltis/modules/Testing/Internal/Queue/RecordingScheduleTimers";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * How one run of a schedule entry is queued exactly once on Postgres,
 * however many workers share a connection. Every worker arms its own
 * timer for each entry, so every worker claims every run, and only the
 * claim in `job_schedules` decides which of them queues its job: a
 * conditional upsert that moves the entry's last run forwards, heading
 * the insert of the job in one statement. A claim that lets two workers
 * win one run queues a job twice; one that lets a worker win an older
 * run than the last one queued queues a run that already ran.
 *
 * The cases drive real `ScheduleRunner`s through their timer seam, over
 * real `DatabaseQueueDriver`s sharing the file's tables, with the
 * framework clock frozen, so a fire happens when a case fires it and
 * reads the time the case set. The runners are never started for real
 * timers, and nothing here waits on a wall clock.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_schedule_claims" });

/** The class key every entry here queues. No worker runs these jobs, so no app needs the class. */
const REPORT_JOB_KEY: string = "modules/Reports/Application/Jobs/SendReportJob.ts#SendReportJob";

/** How many workers race one run in the cases that race them. */
const RACING_WORKER_COUNT: number = 8;

/** The message a runner logs, at info, when its start queues a run no worker had queued. */
const CAUGHT_UP_MESSAGE_FRAGMENT: string = "so it is queued now";

/** The messages a runner's fire logs, at debug, for the claim it won and the one it lost. */
const FIRE_QUEUED_MESSAGE: string = "A scheduled job's run came due, and this worker queued it.";
const FIRE_ALREADY_QUEUED_MESSAGE: string = "A scheduled job's run came due, and another worker had queued it.";

/** The longest delay one `setTimeout` can arm, which a monthly or yearly wait passes. */
const LONGEST_SINGLE_TIMER_DELAY_MS: number = 2 ** 31 - 1;

let store: LiveQueueStore | null = null;
let capturedLogs: CapturingTransport | null = null;
let restoreLogger: (() => void) | null = null;

/** Every runner a case started, stopped after it, so no case leaves a timer armed in the seam. */
const startedRunners: ScheduleRunner[] = [];

function openedStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened, so there are no tables to claim runs in.");
    }

    return store;
}

function capturingTransport(): CapturingTransport
{
    if (capturedLogs === null)
    {
        throw new Error("The capturing logger was not installed, so nothing the runners log can be read.");
    }

    return capturedLogs;
}

function at(iso: string): Instant
{
    return Instant.fromIso(iso);
}

/** Freezes the framework clock, which each runner and each envelope reads, at `iso`. */
function freezeClockAt(iso: string): Instant
{
    const instant = at(iso);

    Clock.bind(new FrozenClock(instant));

    return instant;
}

/** The options the queue would resolve for a report job: three attempts, a fixed backoff, no timeout. */
function reportOptions(overrides: Partial<ResolvedJobOptions> = {}): ResolvedJobOptions
{
    return {
        connection: "database",
        queue: "default",
        delayMs: 0,
        maxAttempts: 3,
        timeoutMs: null,
        backoff: { kind: "fixed", everyMs: 1_000 },
        onLeaseLost: LeaseLost.Retry,
        runOnce: false,
        ...overrides,
    };
}

/** Work the queue has checked, as `schedule.job()` hands an entry: the report job with `payload`. */
function reportWork(payload: unknown, optionOverrides: Partial<ResolvedJobOptions> = {}): QueueableWork
{
    return {
        kind: "job",
        classKey: REPORT_JOB_KEY,
        className: "SendReportJob",
        encodedPayload: JobPayloadCodec.encode(payload),
        options: reportOptions(optionOverrides),
    };
}

/** One entry, keyed as the registry keys it, so a changed expression, zone or payload is a new entry. */
function entryOf(work: QueueableWork, expression: string, timeZone: string = "UTC"): ScheduleEntry
{
    const occurrences = new ScheduleOccurrences(expression, timeZone);

    return {
        taskKey: ScheduleTaskKey.of(work, occurrences),
        work: work,
        occurrences: occurrences,
        declaredBy: "modules/Reports/ReportsModule.ts",
    };
}

function claimOf(entry: ScheduleEntry, dueAt: Instant): ScheduledRunClaim
{
    return TestJobEnvelopes.scheduledRunClaim({ taskKey: entry.taskKey, jobKey: entry.work.classKey, dueAt: dueAt });
}

/** `count` drivers over the file's tables, as `count` workers of one connection hold them. */
function workerDrivers(count: number): readonly DatabaseQueueDriver[]
{
    const liveStore = openedStore();

    return Array.from({ length: count }, (_, index) => (index === 0 ? liveStore.driver : liveStore.anotherDriver()));
}

/** A worker's share of the schedule: its runner, over its own driver, and the waits it arms. */
type ScheduleWorker = {
    readonly runner: ScheduleRunner;
    readonly timers: RecordingScheduleTimers;
};

function scheduleWorker(entries: readonly ScheduleEntry[], driver: DatabaseQueueDriver, workerId: string): ScheduleWorker
{
    const timers = new RecordingScheduleTimers();
    const runner = new ScheduleRunner({
        workerId: workerId,
        entries: entries,
        driver: driver,
        startTimer: timers.startTimer,
    });

    startedRunners.push(runner);

    return { runner: runner, timers: timers };
}

/** `count` workers of one connection, each over its own driver, each running `entries`. */
function scheduleWorkers(count: number, entries: readonly ScheduleEntry[]): readonly ScheduleWorker[]
{
    return workerDrivers(count).map((driver, index) => scheduleWorker(entries, driver, `worker-${index + 1}`));
}

/** When the entry's last queued run was due, as ISO text, or `null` when it has no record. */
async function recordedRunOf(entry: ScheduleEntry): Promise<string | null>
{
    const result = await harness.adminExecute(
        `select to_char(last_run_due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as due_at
        from ${openedStore().qualifiedName("schedules")} where task = $1`,
        [entry.taskKey]
    );
    const dueAt: unknown = result.rows[0]?.["due_at"];

    return typeof dueAt === "string" ? dueAt : null;
}

/** The ids of the jobs waiting in the jobs table, in id order. */
async function queuedJobIds(): Promise<readonly string[]>
{
    return (await openedStore().rowsOf("jobs", "id")).map((row) => String(row["id"]));
}

/** How many jobs in the jobs table carry `payload`, so a case counts the jobs of one entry only. */
async function jobsWithPayload(payload: JobPayloadValue): Promise<number>
{
    const result = await harness.adminExecute(
        `select count(*)::int as job_count from ${openedStore().qualifiedName("jobs")} where payload = $1::jsonb`,
        [JSON.stringify(payload)]
    );

    return Number(result.rows[0]?.["job_count"]);
}

/** The messages the runners logged on the `Queue` channel, oldest first. */
async function queueChannelMessages(): Promise<readonly string[]>
{
    return (await recordsCapturedOnChannel(capturingTransport(), "Queue")).map((record) => record.message);
}

/**
 * One job row as text and numbers, so two rows compare exactly: its times
 * as epoch milliseconds, and the JSON types of its payload and backoff.
 */
async function storedJobRow(jobId: string): Promise<Readonly<Record<string, unknown>>>
{
    const result = await harness.adminExecute(
        `select queue, kind, job, payload, payload is null as payload_is_sql_null, jsonb_typeof(payload) as payload_type,
            attempts, max_attempts, timeout_ms, backoff, jsonb_typeof(backoff) as backoff_type, on_lease_lost, run_once,
            (extract(epoch from available_at) * 1000)::bigint::text as available_at_ms,
            (extract(epoch from created_at) * 1000)::bigint::text as created_at_ms,
            reserved_at, reserved_until, reserved_by, started_at, wait_ms, last_error
        from ${openedStore().qualifiedName("jobs")} where id = $1`,
        [jobId]
    );
    const row = result.rows[0];

    if (row === undefined)
    {
        throw new Error(`No job ${jobId} is in the jobs table.`);
    }

    return row;
}

/** The envelope each of `count` racing workers would queue for one run of `entry`: the same work, its own id. */
function racingEnvelopes(entry: ScheduleEntry, count: number): readonly QueuedJobEnvelope[]
{
    return Array.from({ length: count }, () => JobEnvelopeFactory.envelopeFor(entry.work));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();

    // Installed before the store opens, so the store's manager and every
    // runner log here, at debug, where a fire says whether it won its claim.
    const capturing = installCapturingLogger();

    capturedLogs = capturing.transport;
    restoreLogger = capturing.restore;
    getGlobalLogger().setLevel(LogLevel.DEBUG);

    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-schedule-claims" });
});

afterAll(async () =>
{
    await store?.close();
    restoreLogger?.();
    await harness.stop();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await openedStore().empty();
    capturingTransport().clear();
});

afterEach(() =>
{
    for (const runner of startedRunners.splice(0))
    {
        runner.stopAllTimers();
    }

    Clock.bind(new SystemClock());
});

describe("ScheduleClaims — one run raced by several workers' drivers", () =>
{
    liveTest("eight workers claiming one run together queue its job once, and the job queued is the winner's", async () =>
    {
        const entry = entryOf(reportWork({ report: "daily-sales" }), "0 9 * * *");
        const drivers = workerDrivers(RACING_WORKER_COUNT);
        const previousRun = freezeClockAt("2026-11-01T09:00:00.000Z");

        expect(await drivers[0]!.beginSchedule(claimOf(entry, previousRun))).toBe("begun");

        const run = freezeClockAt("2026-11-02T09:00:00.000Z");
        const envelopes = racingEnvelopes(entry, RACING_WORKER_COUNT);
        const outcomes = await Promise.all(
            drivers.map(async (driver, index) => await driver.pushForScheduledRun(claimOf(entry, run), envelopes[index]!))
        );
        const winnerIndex = outcomes.indexOf("queued");

        expect(outcomes.filter((outcome) => outcome === "queued")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome === "already-queued")).toHaveLength(RACING_WORKER_COUNT - 1);
        // The job is the one the winning claim headed, never a loser's.
        expect(await queuedJobIds()).toEqual([envelopes[winnerIndex]!.id]);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
    });

    liveTest("each later run is claimed once too, so every run of the entry has exactly one job", async () =>
    {
        const entry = entryOf(reportWork({ report: "hourly-stock" }), "0 * * * *");
        const drivers = workerDrivers(RACING_WORKER_COUNT);

        expect(await drivers[0]!.beginSchedule(claimOf(entry, at("2026-11-02T08:00:00.000Z")))).toBe("begun");

        const winningIds: string[] = [];

        // Five runs in a row, each raced by every worker: a claim that let a
        // second worker through on any one of them would leave six or more.
        for (let hour = 9; hour <= 13; hour += 1)
        {
            const run = freezeClockAt(`2026-11-02T${String(hour).padStart(2, "0")}:00:00.000Z`);
            const envelopes = racingEnvelopes(entry, RACING_WORKER_COUNT);
            const outcomes = await Promise.all(
                drivers.map(async (driver, index) => await driver.pushForScheduledRun(claimOf(entry, run), envelopes[index]!))
            );

            expect(outcomes.filter((outcome) => outcome === "queued")).toHaveLength(1);
            winningIds.push(envelopes[outcomes.indexOf("queued")]!.id);
            expect(await recordedRunOf(entry)).toBe(run.toIso({ precision: "milliseconds" }));
        }

        expect([...await queuedJobIds()].sort()).toEqual([...winningIds].sort());
    });

    liveTest("eight workers racing the first run of an entry no worker has recorded give it one record and one job", async () =>
    {
        const entry = entryOf(reportWork({ report: "first-run" }), "*/5 * * * *");
        const drivers = workerDrivers(RACING_WORKER_COUNT);
        const run = freezeClockAt("2026-11-02T09:05:00.000Z");
        const envelopes = racingEnvelopes(entry, RACING_WORKER_COUNT);
        const outcomes = await Promise.all(
            drivers.map(async (driver, index) => await driver.pushForScheduledRun(claimOf(entry, run), envelopes[index]!))
        );

        expect(outcomes.filter((outcome) => outcome === "queued")).toHaveLength(1);
        expect(await openedStore().countOf("schedules")).toBe(1);
        expect(await queuedJobIds()).toEqual([envelopes[outcomes.indexOf("queued")]!.id]);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:05:00.000Z");
    });

    liveTest("a claim of the run already recorded, or of an earlier one, queues nothing and never moves the record back", async () =>
    {
        const entry = entryOf(reportWork({ report: "monthly-close" }), "0 3 1 * *");
        const driver = openedStore().driver;
        const recordedRun = freezeClockAt("2026-11-01T03:00:00.000Z");

        expect(await driver.pushForScheduledRun(claimOf(entry, recordedRun), JobEnvelopeFactory.envelopeFor(entry.work))).toBe("queued");

        const jobsAfterRecordedRun = await queuedJobIds();

        // A worker still on the earlier run, the one a month before, or on
        // the same run again: neither may queue it, nor wind the record back,
        // or a later worker would queue the November run a second time.
        expect(await driver.pushForScheduledRun(claimOf(entry, recordedRun), JobEnvelopeFactory.envelopeFor(entry.work))).toBe("already-queued");
        expect(await driver.pushForScheduledRun(
            claimOf(entry, at("2026-10-01T03:00:00.000Z")),
            JobEnvelopeFactory.envelopeFor(entry.work)
        )).toBe("already-queued");
        expect(await queuedJobIds()).toEqual(jobsAfterRecordedRun);
        expect(await recordedRunOf(entry)).toBe("2026-11-01T03:00:00.000Z");

        // One millisecond later than the recorded run is later, and is claimed.
        expect(await driver.pushForScheduledRun(
            claimOf(entry, recordedRun.plus(Duration.ofMilliseconds(1))),
            JobEnvelopeFactory.envelopeFor(entry.work)
        )).toBe("queued");
        expect(await queuedJobIds()).toHaveLength(2);
    });

    liveTest("a record dated more than the margin ahead is stale: of eight workers claiming the run due now, one replaces it and queues its job", async () =>
    {
        const entry = entryOf(reportWork({ report: "ahead-of-time" }), "0 9 * * *");
        const drivers = workerDrivers(RACING_WORKER_COUNT);

        // A worker whose clock ran a week fast recorded a run due then.
        expect(await drivers[0]!.beginSchedule(claimOf(entry, at("2026-11-09T09:00:00.000Z")))).toBe("begun");

        const run = freezeClockAt("2026-11-02T09:00:00.000Z");
        const envelopes = racingEnvelopes(entry, RACING_WORKER_COUNT);
        const outcomes = await Promise.all(
            drivers.map(async (driver, index) => await driver.pushForScheduledRun(claimOf(entry, run), envelopes[index]!))
        );

        expect(outcomes.filter((outcome) => outcome === "queued-over-later-record")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome === "already-queued")).toHaveLength(RACING_WORKER_COUNT - 1);
        expect(await queuedJobIds()).toEqual([envelopes[outcomes.indexOf("queued-over-later-record")]!.id]);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
    });

    liveTest("a record edited by hand to infinity is stale too, and replaced by the run due now", async () =>
    {
        const entry = entryOf(reportWork({ report: "edited-to-infinity" }), "0 9 * * *");
        const driver = openedStore().driver;

        expect(await driver.beginSchedule(claimOf(entry, at("2026-11-01T09:00:00.000Z")))).toBe("begun");
        await harness.adminExecute(
            `update ${openedStore().qualifiedName("schedules")} set last_run_due_at = 'infinity' where task = $1`,
            [entry.taskKey]
        );

        const run = freezeClockAt("2026-11-02T09:00:00.000Z");

        expect(await driver.pushForScheduledRun(claimOf(entry, run), JobEnvelopeFactory.envelopeFor(entry.work))).toBe("queued-over-later-record");
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect(await queuedJobIds()).toHaveLength(1);
    });

    liveTest("a record ahead by the margin or less still holds: no worker queues the run due now, and the record stands", async () =>
    {
        const entry = entryOf(reportWork({ report: "slightly-ahead" }), "* * * * *");
        const driver = openedStore().driver;
        const run = freezeClockAt("2026-11-02T09:00:00.000Z");
        const atTheMargin = run.plus(Duration.ofMilliseconds(ScheduleRunner.STALE_RECORD_MARGIN_MS));

        expect(await driver.beginSchedule(claimOf(entry, atTheMargin))).toBe("begun");
        expect(await driver.pushForScheduledRun(claimOf(entry, run), JobEnvelopeFactory.envelopeFor(entry.work))).toBe("already-queued");
        expect(await recordedRunOf(entry)).toBe(atTheMargin.toIso({ precision: "milliseconds" }));
        expect(await queuedJobIds()).toEqual([]);
    });

    liveTest("a record begun for an entry already recorded is left as it is, a later run included", async () =>
    {
        const entry = entryOf(reportWork({ report: "weekly-digest" }), "0 9 * * 1");
        const driver = openedStore().driver;

        expect(await driver.beginSchedule(claimOf(entry, at("2026-11-02T09:00:00.000Z")))).toBe("begun");
        // A second worker beginning the entry later, with a later run: it
        // must not mark that run as queued, or a worker that missed it could
        // never catch it up.
        expect(await driver.beginSchedule(claimOf(entry, at("2026-11-09T09:00:00.000Z")))).toBe("already-known");
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect(await queuedJobIds()).toEqual([]);
    });
});

describe("ScheduleClaims — what a scheduled run's job holds", () =>
{
    liveTest("a scheduled run's job row holds exactly what push() stores for the same work, its payload as JSON rather than text", async () =>
    {
        freezeClockAt("2026-11-02T09:00:00.123Z");

        // Every option away from its default, and a payload whose strings
        // carry JSON's own escapes, SQL-looking text, astral characters, a
        // combining mark and a line separator, and an Instant the codec tags.
        const entry = entryOf(reportWork(
            {
                title: "Ventes \u{1F642} Café \"quoted\" \\back\\slash $1 '; drop table jobs; --",
                separators: "line\u2028paragraph\u2029end",
                nested: { zeta: [1.5, -2, 0, 9_007_199_254_740_991], alpha: { deeper: [true, false, null] } },
                emptyText: "",
                cutOff: at("2026-11-01T23:59:59.999Z"),
            },
            {
                delayMs: 90_000,
                maxAttempts: 5,
                timeoutMs: 30_000,
                backoff: { kind: "exponential", fromMs: 250, upToMs: 60_000 },
                onLeaseLost: LeaseLost.Fail,
                runOnce: true,
            }
        ), "0 9 * * *");
        const pushedEnvelope = JobEnvelopeFactory.envelopeFor(entry.work);
        const scheduledEnvelope = JobEnvelopeFactory.envelopeFor(entry.work);

        await openedStore().driver.push(pushedEnvelope);
        expect(await openedStore().driver.pushForScheduledRun(claimOf(entry, Clock.now()), scheduledEnvelope)).toBe("queued");

        const pushedRow = await storedJobRow(pushedEnvelope.id);
        const scheduledRow = await storedJobRow(scheduledEnvelope.id);

        expect(scheduledRow).toEqual(pushedRow);
        expect(scheduledRow).toMatchObject({
            kind: "job",
            job: REPORT_JOB_KEY,
            payload_is_sql_null: false,
            payload_type: "object",
            backoff_type: "object",
            max_attempts: 5,
            timeout_ms: 30_000,
            on_lease_lost: "fail",
            run_once: true,
            attempts: 0,
            // Its delay runs from when it was queued, as a pushed job's does.
            available_at_ms: String(at("2026-11-02T09:01:30.123Z").toEpochMilliseconds()),
            created_at_ms: String(at("2026-11-02T09:00:00.123Z").toEpochMilliseconds()),
        });
        expect(JobPayloadCodec.decode(scheduledRow["payload"])).toEqual(JobPayloadCodec.decode(entry.work.encodedPayload));
    });

    liveTest("a scheduled job with no payload is stored with SQL NULL, as a pushed one is, never the JSON value null", async () =>
    {
        freezeClockAt("2026-11-02T09:00:00.000Z");

        // As the queue encodes a job queued with no payload.
        const entry = entryOf(reportWork(null), "0 9 * * *");
        const pushedEnvelope = JobEnvelopeFactory.envelopeFor(entry.work);
        const scheduledEnvelope = JobEnvelopeFactory.envelopeFor(entry.work);

        expect(entry.work.encodedPayload).toBeNull();

        await openedStore().driver.push(pushedEnvelope);
        expect(await openedStore().driver.pushForScheduledRun(claimOf(entry, Clock.now()), scheduledEnvelope)).toBe("queued");

        expect(await storedJobRow(scheduledEnvelope.id)).toMatchObject({ payload: null, payload_is_sql_null: true, payload_type: null });
        expect(await storedJobRow(scheduledEnvelope.id)).toEqual(await storedJobRow(pushedEnvelope.id));
    });
});

describe("ScheduleClaims — a worker's start: new entries and missed runs", () =>
{
    liveTest("a new entry gets its record, holding its most recent run as already queued, and queues nothing for the past", async () =>
    {
        freezeClockAt("2026-11-02T08:59:30.000Z");

        const entry = entryOf(reportWork({ report: "morning" }), "0 9 * * *");
        const worker = scheduleWorker([entry], openedStore().driver, "worker-1");

        await worker.runner.start();

        expect(await recordedRunOf(entry)).toBe("2026-11-01T09:00:00.000Z");
        expect(await queuedJobIds()).toEqual([]);
        // Its next run is armed, thirty seconds off.
        expect(worker.timers.armedCount).toBe(1);
        expect(worker.timers.latest().delayMs).toBe(30_000);
    });

    liveTest("a yearly entry added in March records January's run and waits for the next January, further off than one timer reaches", async () =>
    {
        const now = freezeClockAt("2026-03-10T12:00:00.000Z");
        const entry = entryOf(reportWork({ report: "year-end" }), "0 9 1 1 *");
        const worker = scheduleWorker([entry], openedStore().driver, "worker-1");

        await worker.runner.start();

        expect(await recordedRunOf(entry)).toBe("2026-01-01T09:00:00.000Z");
        expect(await queuedJobIds()).toEqual([]);
        expect(worker.timers.latest().delayMs).toBe(at("2027-01-01T09:00:00.000Z").toEpochMilliseconds() - now.toEpochMilliseconds());
        expect(worker.timers.latest().delayMs).toBeGreaterThan(LONGEST_SINGLE_TIMER_DELAY_MS);
    });

    liveTest("eight workers starting together on a new entry give it one record and queue nothing, whichever begins it", async () =>
    {
        freezeClockAt("2026-11-02T12:00:00.000Z");

        const entry = entryOf(reportWork({ report: "together" }), "0 9 * * *");
        const workers = scheduleWorkers(RACING_WORKER_COUNT, [entry]);

        await Promise.all(workers.map(async (worker) => await worker.runner.start()));

        // A worker that finds the record another just began claims the same
        // run, and finds it already queued: so the entry's first run is never
        // one from the past.
        expect(await openedStore().countOf("schedules")).toBe(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect(await queuedJobIds()).toEqual([]);
        expect(workers.every((worker) => worker.timers.armedCount === 1)).toBe(true);
    });

    liveTest("a run that came due while no worker ran is queued once, by one of eight workers starting together", async () =>
    {
        const entry = entryOf(reportWork({ report: "missed-morning" }), "0 9 * * *");
        const payload = entry.work.encodedPayload;

        freezeClockAt("2026-11-01T09:00:00.000Z");
        expect(await openedStore().driver.beginSchedule(claimOf(entry, Clock.now()))).toBe("begun");

        // Every worker was down at 09:00 on the 2nd; they all start at noon.
        const now = freezeClockAt("2026-11-02T12:00:00.000Z");
        const workers = scheduleWorkers(RACING_WORKER_COUNT, [entry]);

        await Promise.all(workers.map(async (worker) => await worker.runner.start()));

        expect(await jobsWithPayload(payload)).toBe(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect((await queueChannelMessages()).filter((message) => message.includes(CAUGHT_UP_MESSAGE_FRAGMENT))).toHaveLength(1);

        // The caught-up job is available at once: its lateness is the job's
        // to handle, not a reason to wait for the next run.
        const [jobId] = await queuedJobIds();

        expect(await storedJobRow(jobId!)).toMatchObject({ available_at_ms: String(now.toEpochMilliseconds()), queue: "default" });
    });

    liveTest("a daily entry that missed three days queues one job, for the most recent run, never a backlog", async () =>
    {
        const daily = entryOf(reportWork({ report: "three-days" }), "0 9 * * *");
        const everyMinute = entryOf(reportWork({ report: "every-minute" }), "* * * * *");

        freezeClockAt("2026-10-30T09:00:00.000Z");
        await openedStore().driver.beginSchedule(claimOf(daily, Clock.now()));
        await openedStore().driver.beginSchedule(claimOf(everyMinute, Clock.now()));

        freezeClockAt("2026-11-02T12:00:20.000Z");

        const worker = scheduleWorker([daily, everyMinute], openedStore().driver, "worker-1");

        await worker.runner.start();

        expect(await jobsWithPayload(daily.work.encodedPayload)).toBe(1);
        expect(await recordedRunOf(daily)).toBe("2026-11-02T09:00:00.000Z");
        // Over four thousand minutes went by: one job, for the last of them.
        expect(await jobsWithPayload(everyMinute.work.encodedPayload)).toBe(1);
        expect(await recordedRunOf(everyMinute)).toBe("2026-11-02T12:00:00.000Z");
    });

    liveTest("a run a worker queued on time is not queued again by a worker that starts after it", async () =>
    {
        const entry = entryOf(reportWork({ report: "restart" }), "0 9 * * *");

        freezeClockAt("2026-11-02T08:59:30.000Z");

        const onTime = scheduleWorker([entry], openedStore().driver, "worker-on-time");

        await onTime.runner.start();

        freezeClockAt("2026-11-02T09:00:00.050Z");
        await onTime.timers.fireLatest();
        expect(await queuedJobIds()).toHaveLength(1);

        // Workers restarting during a deploy, ten minutes on.
        freezeClockAt("2026-11-02T09:10:00.000Z");

        for (const workerId of ["worker-restarted-1", "worker-restarted-2", "worker-restarted-3"])
        {
            await scheduleWorker([entry], openedStore().anotherDriver(), workerId).runner.start();
        }

        expect(await queuedJobIds()).toHaveLength(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect((await queueChannelMessages()).filter((message) => message.includes(CAUGHT_UP_MESSAGE_FRAGMENT))).toEqual([]);
    });

    liveTest("an entry whose expression, zone or payload changed is a new entry: it gets a record of its own and queues nothing for the past", async () =>
    {
        const original = entryOf(reportWork({ report: "weekly-report" }), "0 9 * * *");
        const changedExpression = entryOf(reportWork({ report: "weekly-report" }), "0 8 * * *");
        const changedZone = entryOf(reportWork({ report: "weekly-report" }), "0 9 * * *", "America/New_York");
        const changedPayload = entryOf(reportWork({ report: "weekly-report", format: "pdf" }), "0 9 * * *");
        const changedEntries = [changedExpression, changedZone, changedPayload];

        expect(new Set([original, ...changedEntries].map((entry) => entry.taskKey)).size).toBe(4);

        // The original last ran on the 1st, so it has missed the 2nd's run.
        freezeClockAt("2026-11-01T09:00:00.000Z");
        await openedStore().driver.beginSchedule(claimOf(original, Clock.now()));

        // A deploy changes the entry; the first worker of the new code starts
        // at noon on the 2nd, running only the changed entry.
        freezeClockAt("2026-11-02T12:00:00.000Z");

        for (const changedEntry of changedEntries)
        {
            await scheduleWorker([changedEntry], openedStore().driver, "worker-1").runner.start();
        }

        expect(await queuedJobIds()).toEqual([]);
        expect(await recordedRunOf(changedExpression)).toBe("2026-11-02T08:00:00.000Z");
        // 09:00 in New York was 14:00 UTC on the 1st: the 2nd's is still to come.
        expect(await recordedRunOf(changedZone)).toBe("2026-11-01T14:00:00.000Z");
        expect(await recordedRunOf(changedPayload)).toBe("2026-11-02T09:00:00.000Z");
        // The old entry's record is left as it was.
        expect(await recordedRunOf(original)).toBe("2026-11-01T09:00:00.000Z");
        expect(await openedStore().countOf("schedules")).toBe(4);
    });
});

describe("ScheduleClaims — fires", () =>
{
    liveTest("one run fired by eight workers is queued once, each worker arms the next run, and the next run is queued once too", async () =>
    {
        const entry = entryOf(reportWork({ report: "eight-fires" }), "0 9 * * *");

        freezeClockAt("2026-11-02T08:59:30.000Z");

        const workers = scheduleWorkers(RACING_WORKER_COUNT, [entry]);

        await Promise.all(workers.map(async (worker) => await worker.runner.start()));
        capturingTransport().clear();

        freezeClockAt("2026-11-02T09:00:00.050Z");

        const nextWaits = await Promise.all(workers.map(async (worker) => await worker.timers.fireLatest()));

        expect(await queuedJobIds()).toHaveLength(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect(nextWaits.map((wait) => wait.delayMs)).toEqual(Array(RACING_WORKER_COUNT).fill(Duration.ofDays(1).toMilliseconds() - 50));

        const firstRunMessages = await queueChannelMessages();

        expect(firstRunMessages.filter((message) => message === FIRE_QUEUED_MESSAGE)).toHaveLength(1);
        expect(firstRunMessages.filter((message) => message === FIRE_ALREADY_QUEUED_MESSAGE)).toHaveLength(RACING_WORKER_COUNT - 1);

        freezeClockAt("2026-11-03T09:00:00.020Z");
        await Promise.all(workers.map(async (worker) => await worker.timers.fireLatest()));

        expect(await queuedJobIds()).toHaveLength(2);
        expect(await recordedRunOf(entry)).toBe("2026-11-03T09:00:00.000Z");
    });

    liveTest("a worker that fires five minutes late claims the run another worker queued on time, so queues nothing", async () =>
    {
        const entry = entryOf(reportWork({ report: "late-fire" }), "0 9 * * *");

        freezeClockAt("2026-11-02T08:59:30.000Z");

        const [onTime, late] = scheduleWorkers(2, [entry]);

        await onTime!.runner.start();
        await late!.runner.start();

        freezeClockAt("2026-11-02T09:00:00.050Z");
        await onTime!.timers.fireLatest();

        // Its thread was blocked: the run its timer was armed for is 09:00,
        // and 09:05 is no run of the entry at all.
        freezeClockAt("2026-11-02T09:05:00.000Z");

        const lateNextWait = await late!.timers.fireLatest();

        expect(await queuedJobIds()).toHaveLength(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T09:00:00.000Z");
        expect(lateNextWait.delayMs).toBe(Duration.ofDays(1).toMilliseconds() - Duration.ofMinutes(5).toMilliseconds());
    });

    liveTest("a fire so late that later runs have come due claims the most recent of them, once, and arms the run after now", async () =>
    {
        const entry = entryOf(reportWork({ report: "blocked-thread" }), "* * * * *");

        freezeClockAt("2026-11-02T10:00:30.000Z");

        const [blocked, alsoBlocked] = scheduleWorkers(2, [entry]);

        await blocked!.runner.start();
        await alsoBlocked!.runner.start();
        expect(blocked!.timers.latest().delayMs).toBe(30_000);

        // Armed for 10:01, fired at 10:03:20: 10:02 and 10:03 have come due.
        freezeClockAt("2026-11-02T10:03:20.000Z");

        const nextWait = await blocked!.timers.fireLatest();

        expect(await queuedJobIds()).toHaveLength(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T10:03:00.000Z");
        expect(nextWait.delayMs).toBe(40_000);

        // The other worker's 10:01 timer fires later still, and finds 10:03 queued.
        freezeClockAt("2026-11-02T10:03:40.000Z");
        await alsoBlocked!.timers.fireLatest();

        expect(await queuedJobIds()).toHaveLength(1);
        expect(await recordedRunOf(entry)).toBe("2026-11-02T10:03:00.000Z");
    });
});
