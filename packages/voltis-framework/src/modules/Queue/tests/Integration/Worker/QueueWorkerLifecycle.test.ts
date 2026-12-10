import { afterEach, describe, expect, jest, test } from "bun:test";
import { hostname } from "node:os";

import { DatabaseClosedError } from "@voltis/modules/Database/Errors/DatabaseClosedError";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LeaseThreadStartError } from "@voltis/modules/Queue/Errors/LeaseThreadStartError";
import { QueueStoreUnreachableError } from "@voltis/modules/Queue/Errors/QueueStoreUnreachableError";
import { TestTableInspections } from "@voltis/modules/Testing/Internal/Database/TestTableInspections";
import { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";
import { QueueTablesMissingError } from "@voltis/modules/Queue/Errors/QueueTablesMissingError";
import { FinishedJobPruning } from "@voltis/modules/Queue/History/FinishedJobPruning";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { ScheduleTaskKey } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleTaskKey";
import { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import { ScheduleRunner } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduleRunnerDependencies } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueWorker } from "@voltis/modules/Queue/Worker/QueueWorker";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { InMemoryQueueVerb } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { InMemoryQueueDriver } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { InProcessLeaseThreads } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import type { InProcessQueueWorkerOptions } from "@voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";
import { InProcessQueueWorker } from "@voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";
import type { ProbeNote } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import { RecordingScheduleTimers } from "@voltis/modules/Testing/Internal/Queue/RecordingScheduleTimers";
import { ScriptedLeaseRenewer } from "@voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

/**
 * A queue worker's life, from its start to every way it ends: the drain a
 * stop begins and the second press that cuts it short, recycling after a
 * number of jobs or a length of time, waiting out a store that cannot be
 * reached, the schedule it runs beside its jobs, and the rule that a worker
 * runs, or checks, once.
 *
 * Each case runs a real `QueueWorker` in-process through
 * `InProcessQueueWorker`: a memory store, a real job kernel over the
 * queue's live fixture, whose Probe jobs note what they did, and lease
 * threads run in-process on a clock the case moves. The worker's own
 * waits (the drain, its pauses) run on the system's timers, so each case
 * keeps them short; the outage cases fake the timers instead, since the
 * backoff they pin starts at a second and ends at thirty.
 *
 * What a drain does to each kind of job matters because a worker is
 * stopped on every deploy: a job it puts back runs again, which is right
 * for a job that may run more than once, while one that must not (a
 * started `runOnce` job, or a `LeaseLost.Fail` job whose code is still
 * running) fails as `outcome-unknown` instead, for someone to look at.
 *
 * A stop that a fatal failure in the worker's process started drains the
 * same way, with one difference that matters: a job the drain has to stop
 * keeps its attempt. Put back uncounted, a job that causes the failure
 * would be taken again for ever.
 *
 * Settling outcomes and the rows a lost worker left, lease loss and the
 * lease check before a `failed()` hook, and real processes and signals
 * are covered by their own suites.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const WORKER_ID = InProcessQueueWorker.WORKER_ID;

/** Longer than the cases that use it run: a drain timeout none of them lets expire, or a sleep only the job's signal ends. */
const LONGER_THAN_ANY_CASE_MS = 10_000;

/** A daily entry on the worker's connection: one timer, armed at the schedule's start. */
const DAILY_EXPRESSION = "0 9 * * *";

/** A store failure the worker waits out, as a database that cannot be reached. */
function outage(): Error
{
    return new Error("connect ECONNREFUSED 127.0.0.1:5432");
}

/**
 * The memory store, with a hook at each reservation: `beforeReserve` runs
 * as the worker asks, and `afterJobReserved` once a job has been handed
 * out, as a stop arriving just after the reservation would. Its renewal
 * plan is one for the in-process lease thread.
 */
class HookedQueueStore extends InMemoryQueueDriver
{
    public beforeReserve: (() => void) | null = null;
    public afterJobReserved: (() => void) | null = null;

    public constructor()
    {
        super({ leaseRenewalPlan: (workerId) => InProcessLeaseThreads.planFor(workerId) });
    }

    public override async reserve(selection: QueueSelection, workerId: string, lease: Duration): Promise<ReservationResult>
    {
        this.beforeReserve?.();

        const reservation = await super.reserve(selection, workerId, lease);

        if (reservation.outcome === "reserved")
        {
            this.afterJobReserved?.();
        }

        return reservation;
    }
}

/** What the worker had done when its schedule was started. */
type ScheduleStartSnapshot = {
    readonly readinessChecks: number;
    readonly threadsStarted: number;
    readonly threadReports: readonly string[];
    readonly reservations: number;
};

/** A real schedule runner that records what the worker had done when it was started. */
class ObservedScheduleRunner extends ScheduleRunner
{
    public readonly startSnapshots: ScheduleStartSnapshot[] = [];

    public constructor(dependencies: ScheduleRunnerDependencies, private readonly snapshot: () => ScheduleStartSnapshot)
    {
        super(dependencies);
    }

    public override async start(): Promise<void>
    {
        this.startSnapshots.push(this.snapshot());
        await super.start();
    }
}

/** A real schedule runner whose start arms its timers, then throws, as a broken start would. */
class FailingStartScheduleRunner extends ScheduleRunner
{
    public static readonly FAILURE_MESSAGE: string = "the schedule could not be started";

    public override async start(): Promise<void>
    {
        await super.start();

        throw new Error(FailingStartScheduleRunner.FAILURE_MESSAGE);
    }
}

/** One daily entry, on the worker's connection, of a job no worker here runs. */
function dailyEntry(): ScheduleEntry
{
    const work: QueueableWork = {
        kind: "job",
        classKey: "modules/Reports/Application/Jobs/CompileReportJob.ts#CompileReportJob",
        className: "CompileReportJob",
        encodedPayload: { label: "daily" },
        options: {
            connection: "database",
            queue: "default",
            delayMs: 0,
            maxAttempts: 3,
            timeoutMs: null,
            backoff: { kind: "fixed", everyMs: 1_000 },
            onLeaseLost: LeaseLost.Retry,
            runOnce: false,
        },
    };
    const occurrences = new ScheduleOccurrences(DAILY_EXPRESSION, "UTC");

    return {
        taskKey: ScheduleTaskKey.of(work, occurrences),
        work: work,
        occurrences: occurrences,
        declaredBy: "modules/Reports/ReportsModule.ts",
    };
}

/** A worker running a real schedule of one daily entry, whose timer the case can read. */
async function workerWithSchedule(
    options: InProcessQueueWorkerOptions = {}
): Promise<{ readonly harness: InProcessQueueWorker; readonly store: HookedQueueStore; readonly scheduleTimers: RecordingScheduleTimers }>
{
    const store = new HookedQueueStore();
    const scheduleTimers = new RecordingScheduleTimers();
    const scheduleRunner = new ScheduleRunner({
        workerId: WORKER_ID,
        entries: [dailyEntry()],
        driver: store,
        startTimer: scheduleTimers.startTimer,
    });
    const harness = await InProcessQueueWorker.create({ ...options, driver: store, scheduleRunner: scheduleRunner });

    return { harness: harness, store: store, scheduleTimers: scheduleTimers };
}

/** Whether every timer the schedule armed has been cancelled. */
function isScheduleStopped(scheduleTimers: RecordingScheduleTimers): boolean
{
    return scheduleTimers.armedCount > 0 && scheduleTimers.armed.every((armedTimer) => armedTimer.isCancelled());
}

/** Waits until the note file `noteName` holds a note `isWanted` accepts, and hands that note back. */
async function noteWhen(
    harness: InProcessQueueWorker,
    noteName: string,
    isWanted: (note: ProbeNote) => boolean,
    description: string,
    ceilingMs: number = 3_000
): Promise<ProbeNote>
{
    await waitUntil(() => harness.notes(noteName).some(isWanted), description, ceilingMs);

    return harness.notes(noteName).find(isWanted) as ProbeNote;
}

/** Waits until the job noted in `noteName` has started. */
async function startedNote(harness: InProcessQueueWorker, noteName: string): Promise<ProbeNote>
{
    return await noteWhen(harness, noteName, (note) => note["started"] === true, `the job in '${noteName}' started`);
}

/**
 * Lets the harness's capturing logger keep `debug` records, which it drops
 * by default, for a case that asserts on one.
 */
function keepDebugRecords(): void
{
    getGlobalLogger().setLevel(LogLevel.DEBUG);
}

/** The messages the worker logged on the `Queue` channel, at `level` when one is given. */
async function queueMessages(harness: InProcessQueueWorker, level: LogLevel | null = null): Promise<readonly string[]>
{
    return (await harness.queueRecords(level)).map((record) => record.message);
}

/** The outage warnings the worker logged, oldest first. */
/** The one line the worker logged as it stopped, which every ending writes. */
async function stoppedLineOf(harness: InProcessQueueWorker): Promise<LogRecord>
{
    const stoppedLines = (await harness.queueRecords(LogLevel.INFO))
        .filter((record) => record.message.startsWith("The queue worker stopped: "));

    expect(stoppedLines).toHaveLength(1);

    return stoppedLines[0] as LogRecord;
}

async function outageWarnings(harness: InProcessQueueWorker): Promise<readonly LogRecord[]>
{
    return (await harness.queueRecords(LogLevel.WARN)).filter((record) => record.message.includes("takes no jobs until it can"));
}

/**
 * Lets the worker run on, with the timers faked, until the store has been
 * asked `verb` `count` times: every step between two calls is a promise
 * job, so no timer needs to fire.
 */
async function untilAsked(store: InMemoryQueueDriver, verb: InMemoryQueueVerb, count: number): Promise<void>
{
    for (let turn = 0; turn < 10_000; turn += 1)
    {
        if (store.callsOf(verb) >= count)
        {
            return;
        }

        await Promise.resolve();
    }

    throw new Error(`The worker asked the store '${verb}' ${store.callsOf(verb)} times, never ${count}.`);
}

/** Lets every promise job the worker has queued run, with the timers faked, so its next wait is armed. */
async function letPromiseJobsRun(): Promise<void>
{
    for (let turn = 0; turn < 500; turn += 1)
    {
        await Promise.resolve();
    }
}

/**
 * Pins one wait of the outage backoff, with the timers faked: one
 * millisecond short of `waitMs` the store is not asked again, and at
 * `waitMs` it is.
 */
async function expectWaitBeforeAsking(store: InMemoryQueueDriver, verb: InMemoryQueueVerb, waitMs: number): Promise<void>
{
    const askedSoFar = store.callsOf(verb);

    await letPromiseJobsRun();
    jest.advanceTimersByTime(waitMs - 1);
    await letPromiseJobsRun();

    expect(store.callsOf(verb)).toBe(askedSoFar);

    jest.advanceTimersByTime(1);
    await untilAsked(store, verb, askedSoFar + 1);
}

afterEach(async () =>
{
    jest.useRealTimers();
    await InProcessQueueWorker.removeAll();
});

describe("QueueWorker", () =>
{
    describe("a stop drains the running job", () =>
    {
        test("a job that finishes within the drain timeout finishes, and the worker then ends as stopped", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: LONGER_THAN_ANY_CASE_MS });
            const queued = await harness.push("LifeSignalJob", "finishes", { sleepMs: 150 });
            const ending = harness.run();

            await startedNote(harness, "finishes");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.notes("finishes").at(-1)).toMatchObject({ woke: true, aborted: false });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);
            expect(harness.driver.jobs()).toEqual([]);
        });

        test("once the drain timeout expires, the job's signal aborts and the job goes back on its queue, its attempt not counted", async () =>
        {
            const drainTimeoutMs = 150;
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: drainTimeoutMs });
            const queued = await harness.push("LifeSignalJob", "drained", { sleepMs: LONGER_THAN_ANY_CASE_MS });
            const ending = harness.run();

            await startedNote(harness, "drained");

            const stoppedAtMs = Date.now();

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });

            const woke = harness.notes("drained").at(-1) as ProbeNote;
            const [givenBack] = harness.driver.jobs();

            expect(woke).toMatchObject({ woke: true, aborted: true });
            // Not before the drain timeout: the job was given its chance to finish.
            expect(woke["at"] as number).toBeGreaterThanOrEqual(stoppedAtMs + drainTimeoutMs - 5);
            expect(givenBack?.envelope.id).toBe(queued.id);
            expect(givenBack?.envelope.attempts).toBe(0);
            expect(givenBack?.reservedBy).toBe(null);
            expect(givenBack?.lastError).toBe(null);
            expect(givenBack?.envelope.availableAt.toEpochMilliseconds()).toBeLessThanOrEqual(Date.now());
            expect(harness.driver.failedJobs()).toEqual([]);
            expect(await queueMessages(harness, LogLevel.WARN)).toContain(
                "Job 'LifeSignalJob' was stopped by the worker's drain. It goes back on its queue, and this attempt " +
                "does not count against its attempts."
            );
        });

        test("the job a drain gave back runs again as its first attempt, on the next worker", async () =>
        {
            const first = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });

            await first.push("LifeSignalJob", "again", { sleepMs: LONGER_THAN_ANY_CASE_MS });

            const firstEnding = first.run();

            await startedNote(first, "again");
            first.worker.stop();
            await firstEnding;

            const second = await InProcessQueueWorker.create({ driver: first.driver, maxJobs: 1, drainTimeoutMs: 20 });
            const secondEnding = second.run();

            await waitUntil(() => first.notes("again").filter((note) => note["started"] === true).length === 2, "the job started again");
            second.worker.stop();
            await secondEnding;

            expect(first.notes("again").filter((note) => note["started"] === true).map((note) => note["attempt"])).toEqual([1, 1]);
        });

        test("stopNow() stops the running job at once, without waiting for the drain timeout, puts it back, and cancels the schedule's timers", async () =>
        {
            const { harness, scheduleTimers } = await workerWithSchedule({ drainTimeoutMs: LONGER_THAN_ANY_CASE_MS });

            await harness.push("LifeSignalJob", "now", { sleepMs: LONGER_THAN_ANY_CASE_MS });

            const ending = harness.run();

            await startedNote(harness, "now");

            const stoppedAtMs = Date.now();

            harness.worker.stopNow();

            expect(isScheduleStopped(scheduleTimers)).toBe(true);
            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.notes("now").at(-1)).toMatchObject({ woke: true, aborted: true });
            expect((harness.notes("now").at(-1) as ProbeNote)["at"] as number).toBeLessThan(stoppedAtMs + 1_000);
            expect(harness.driver.jobs().map((held) => held.envelope.attempts)).toEqual([0]);
        }, 5_000);

        test("a second press during the drain stops the job at once, and repeated calls of either act only once", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: LONGER_THAN_ANY_CASE_MS });

            await harness.push("LifeSignalJob", "second", { sleepMs: LONGER_THAN_ANY_CASE_MS });

            const ending = harness.run();

            await startedNote(harness, "second");
            harness.worker.stop();
            harness.worker.stop();
            await Bun.sleep(30);

            expect(harness.notes("second").some((note) => note["woke"] === true)).toBe(false);

            harness.worker.stopNow();
            harness.worker.stopNow();
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.notes("second").at(-1)).toMatchObject({ woke: true, aborted: true });

            const messages = await queueMessages(harness);

            expect(messages.filter((message) => message.startsWith("The queue worker is stopping: it takes no more jobs"))).toHaveLength(1);
            expect(messages.filter((message) => message.startsWith("The queue worker is stopping now"))).toHaveLength(1);
        }, 5_000);

        test("a stop while the worker waits for work ends the wait at once", async () =>
        {
            const harness = await InProcessQueueWorker.create({ pollIntervalMs: 60_000 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await waitUntil(() => harness.driver.callsOf("reserve") === 1, "the worker looked for a job and found none");

            const stoppedAtMs = performance.now();

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(performance.now() - stoppedAtMs).toBeLessThan(1_000);
            expect(harness.driver.callsOf("reserve")).toBe(1);
        }, 5_000);

        test("stopNow() while the worker waits for work ends the wait at once too", async () =>
        {
            const harness = await InProcessQueueWorker.create({ pollIntervalMs: 60_000 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await waitUntil(() => harness.driver.callsOf("reserve") === 1, "the worker looked for a job and found none");
            harness.worker.stopNow();

            expect(await ending).toEqual({ reason: "stopped" });
        }, 5_000);

        test("a job reserved as the stop arrives goes back unstarted: its code never runs, its attempt is not counted, and no lease is kept for it", async () =>
        {
            const store = new HookedQueueStore();
            const harness = await InProcessQueueWorker.create({ driver: store });
            const queued = await harness.push("NoteJob", "unstarted", { label: "never runs" });

            keepDebugRecords();

            store.afterJobReserved = () => harness.worker.stop();

            expect(await harness.run()).toEqual({ reason: "stopped" });
            expect(harness.notes("unstarted")).toEqual([]);
            expect(store.jobs().map((held) => [held.envelope.id, held.envelope.attempts, held.reservedBy, held.hasStarted]))
                .toEqual([[queued.id, 0, null, false]]);
            expect(harness.threads.latest().instructionsOf("renew")).toEqual([]);
            expect(await queueMessages(harness, LogLevel.DEBUG)).toContain(
                "Job 'NoteJob' was not started, because the worker is stopping."
            );
        });

        test("a started runOnce job stopped by the drain fails as outcome-unknown, its failed() hook told it may have done its work", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
            const queued = await harness.push("LifeSignalJob", "run-once", { sleepMs: LONGER_THAN_ANY_CASE_MS }, { runOnce: true });
            const ending = harness.run();

            await startedNote(harness, "run-once");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });

            const [failed] = harness.driver.failedJobs();

            expect(harness.driver.callsOf("claimStart")).toBe(1);
            expect(failed?.envelope.id).toBe(queued.id);
            expect(failed?.failure.kind).toBe("outcome-unknown");
            expect(failed?.failure.errorClass).toBe("JobWorkerLostError");
            expect(failed?.failure.errorMessage).toContain("It runs once, so it does not run again.");
            expect(harness.notes("run-once").filter((note) => note["hook"] === "failed")).toEqual([
                expect.objectContaining({ error: "JobWorkerLostError", reason: "run-once-started" }),
            ]);
            expect(harness.driver.jobs()).toEqual([]);
        });

        test("regression: a LeaseLost.Fail job that stops as soon as the drain aborts its signal goes back on its queue, its attempt not counted", async () =>
        {
            // Its code was still running at the moment the attempt ended,
            // since the abort wins the race before the job's continuation
            // runs, so the drain failed it as outcome-unknown though it had
            // stopped as asked.
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });

            await harness.push("LifeSignalJob", "prompt", { sleepMs: LONGER_THAN_ANY_CASE_MS }, { onLeaseLost: LeaseLost.Fail });

            const ending = harness.run();

            await startedNote(harness, "prompt");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.driver.failedJobs()).toEqual([]);
            expect(harness.driver.jobs().map((held) => [held.envelope.attempts, held.reservedBy])).toEqual([[0, null]]);
            expect(harness.notes("prompt").some((note) => note["hook"] === "failed")).toBe(false);
            expect(harness.notes("prompt").some((note) => note["woke"] === true && note["aborted"] === true)).toBe(true);
        });

        test("a LeaseLost.Fail job whose code stops within the wait goes back on its queue, the wait run while the job is still held, under a drain-wait deadline", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
            const queued = await harness.push("StubbornSleepJob", "stubborn", { sleepMs: 250 }, { onLeaseLost: LeaseLost.Fail });
            const ending = harness.run();

            await startedNote(harness, "stubborn");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.driver.failedJobs()).toEqual([]);
            expect(harness.driver.jobs().map((held) => [held.envelope.id, held.envelope.attempts, held.reservedBy]))
                .toEqual([[queued.id, 0, null]]);
            expect(harness.notes("stubborn").some((note) => note["finished"] === true)).toBe(true);
            expect(harness.notes("stubborn").some((note) => note["hook"] === "failed")).toBe(false);

            const thread = harness.threads.latest();
            const instructionTypes = thread.instructions.map((instruction) =>
                instruction.type === "replace-deadline" ? `replace-deadline ${instruction.deadline?.phase ?? "none"}` : instruction.type
            );

            // The wait comes between the settlement's deadline and the
            // next, and the lease is let go only once the job is back on
            // its queue; the code is not waited for a second time after.
            expect(instructionTypes).toEqual([
                "renew",
                // The job was queued with no timeout, so its attempt has no deadline.
                "replace-deadline none",
                "replace-deadline settlement",
                "replace-deadline drain-wait",
                "replace-deadline settlement",
                "stop",
                "close",
            ]);
            expect(thread.instructionsOf("replace-deadline").find((instruction) => instruction.deadline?.phase === "drain-wait"))
                .toEqual({
                    type: "replace-deadline",
                    jobId: queued.id,
                    deadline: { phase: "drain-wait", inMs: QueueWorker.UNSETTLED_WORK_GRACE_MS },
                });
            expect(thread.instructionsOf("arm-deadline")).toEqual([]);
        });

        test("a LeaseLost.Retry job whose code is still running when the drain stops it goes back instead, since it may run again", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });

            await harness.push("StubbornSleepJob", "retried", { sleepMs: 250 });

            const ending = harness.run();

            await startedNote(harness, "retried");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.driver.failedJobs()).toEqual([]);
            expect(harness.driver.jobs().map((held) => [held.envelope.attempts, held.reservedBy])).toEqual([[0, null]]);
            expect(harness.notes("retried").some((note) => note["hook"] === "failed")).toBe(false);
        });
    });

    describe("a stop after a fatal failure in the worker's process", () =>
    {
        test("a job that finishes within the drain timeout is settled as finished, and the worker ends as stopped after a fatal failure", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: LONGER_THAN_ANY_CASE_MS });
            const queued = await harness.push("LifeSignalJob", "finishes-after-failure", { sleepMs: 150 });
            const ending = harness.run();

            await startedNote(harness, "finishes-after-failure");
            harness.worker.stopAfterFatalFailure();

            expect(await ending).toEqual({ reason: "stopped-after-fatal-failure" });
            expect(harness.notes("finishes-after-failure").at(-1)).toMatchObject({ woke: true, aborted: false });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);
            expect(harness.driver.jobs()).toEqual([]);
        });

        test("once the drain timeout expires, the job is stopped and nothing is recorded for it: it stays reserved by this worker, its attempt counted", async () =>
        {
            // Putting the job back uncounted, as a stop that was asked for
            // does, would let a job that causes the failure be taken again
            // for ever. Left as it is, only its lease lapsing frees it, as
            // after a process that died while holding it.
            const drainTimeoutMs = 150;
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: drainTimeoutMs });
            const queued = await harness.push("LifeSignalJob", "left-held", { sleepMs: LONGER_THAN_ANY_CASE_MS });
            const ending = harness.run();

            await startedNote(harness, "left-held");

            const stoppedAtMs = Date.now();

            harness.worker.stopAfterFatalFailure();

            expect(await ending).toEqual({ reason: "stopped-after-fatal-failure" });

            const woke = harness.notes("left-held").at(-1) as ProbeNote;
            const [stillHeld] = harness.driver.jobs();

            expect(woke).toMatchObject({ woke: true, aborted: true });
            // Not before the drain timeout: the job was given its chance to finish.
            expect(woke["at"] as number).toBeGreaterThanOrEqual(stoppedAtMs + drainTimeoutMs - 5);
            expect(stillHeld?.envelope.id).toBe(queued.id);
            expect(stillHeld?.envelope.attempts).toBe(1);
            expect(stillHeld?.reservedBy).toBe(WORKER_ID);
            expect(harness.driver.callsOf("release")).toBe(0);
            expect(harness.driver.failedJobs()).toEqual([]);
            expect(harness.driver.finishedJobs()).toEqual([]);
            expect(await queueMessages(harness, LogLevel.WARN)).toContain(
                "Job 'LifeSignalJob' was stopped by the worker's drain after a fatal failure in the worker's " +
                "process. Nothing is recorded for it: its lease runs out, and the worker that reclaims it treats " +
                "it as a job whose worker was lost, so this attempt counts against its attempts."
            );
        });

        test("the job the drain stopped runs again as its second attempt, on the worker that reclaims it once its lease has lapsed", async () =>
        {
            const leaseMs = 40;
            const first = await InProcessQueueWorker.create({ drainTimeoutMs: 20, leaseMs: leaseMs });

            await first.push("LifeSignalJob", "second-attempt", { sleepMs: LONGER_THAN_ANY_CASE_MS });

            const firstEnding = first.run();

            await startedNote(first, "second-attempt");
            first.worker.stopAfterFatalFailure();
            await firstEnding;
            await Bun.sleep(leaseMs + 20);

            const second = await InProcessQueueWorker.create({
                driver: first.driver,
                workerId: "second-host:4343:0197c0ffee43",
                maxJobs: 1,
                drainTimeoutMs: 20,
            });
            const secondEnding = second.run();

            await waitUntil(
                () => first.notes("second-attempt").filter((note) => note["started"] === true).length === 2,
                "the job started again"
            );
            second.worker.stop();
            await secondEnding;

            expect(first.notes("second-attempt").filter((note) => note["started"] === true).map((note) => note["attempt"]))
                .toEqual([1, 2]);
        });

        test("a job stopped on its last attempt is failed by the worker that reclaims it, and never runs again", async () =>
        {
            const leaseMs = 40;
            const first = await InProcessQueueWorker.create({ drainTimeoutMs: 20, leaseMs: leaseMs });
            const queued = await first.push("LifeSignalJob", "last-attempt", { sleepMs: LONGER_THAN_ANY_CASE_MS }, { maxAttempts: 1 });
            const firstEnding = first.run();

            await startedNote(first, "last-attempt");
            first.worker.stopAfterFatalFailure();
            await firstEnding;
            await Bun.sleep(leaseMs + 20);

            const second = await InProcessQueueWorker.create({
                driver: first.driver,
                workerId: "second-host:4343:0197c0ffee43",
                drainTimeoutMs: 20,
            });
            const secondEnding = second.run();

            await waitUntil(() => first.driver.failedJobs().length === 1, "the reclaimed job was failed");
            second.worker.stop();
            await secondEnding;

            expect(first.driver.failedJobs().map((failed) => failed.envelope.id)).toEqual([queued.id]);
            expect(first.driver.jobs()).toEqual([]);
            expect(first.notes("last-attempt").filter((note) => note["started"] === true)).toHaveLength(1);
        });

        test("a fatal failure during a drain a signal began changes what happens to the job that drain stops: its attempt counts", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 150 });

            await harness.push("LifeSignalJob", "failure-mid-drain", { sleepMs: LONGER_THAN_ANY_CASE_MS });

            const ending = harness.run();

            await startedNote(harness, "failure-mid-drain");
            harness.worker.stop();
            harness.worker.stopAfterFatalFailure();
            harness.worker.stopAfterFatalFailure();

            expect(await ending).toEqual({ reason: "stopped-after-fatal-failure" });
            expect(harness.driver.jobs().map((held) => [held.envelope.attempts, held.reservedBy])).toEqual([[1, WORKER_ID]]);
            expect(harness.driver.callsOf("release")).toBe(0);

            const messages = await queueMessages(harness);

            expect(messages.filter((message) => message.startsWith("The queue worker is stopping after a fatal failure"))).toHaveLength(1);
        });

        test("a job reserved as the stop arrives never ran, so it goes back unstarted with its attempt not counted", async () =>
        {
            const store = new HookedQueueStore();
            const harness = await InProcessQueueWorker.create({ driver: store });
            const queued = await harness.push("NoteJob", "unstarted-after-failure", { label: "never runs" });

            store.afterJobReserved = () => harness.worker.stopAfterFatalFailure();

            expect(await harness.run()).toEqual({ reason: "stopped-after-fatal-failure" });
            expect(harness.notes("unstarted-after-failure")).toEqual([]);
            expect(store.jobs().map((held) => [held.envelope.id, held.envelope.attempts, held.reservedBy, held.hasStarted]))
                .toEqual([[queued.id, 0, null, false]]);
        });

        test("a started runOnce job the drain stops fails as outcome-unknown, as it does after a stop that was asked for", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
            const queued = await harness.push("LifeSignalJob", "run-once-after-failure", { sleepMs: LONGER_THAN_ANY_CASE_MS }, { runOnce: true });
            const ending = harness.run();

            await startedNote(harness, "run-once-after-failure");
            harness.worker.stopAfterFatalFailure();

            expect(await ending).toEqual({ reason: "stopped-after-fatal-failure" });
            expect(harness.driver.failedJobs().map((failed) => failed.envelope.id)).toEqual([queued.id]);
            expect(harness.driver.jobs()).toEqual([]);
        });

        test("the stop while the worker waits for work ends the wait at once", async () =>
        {
            const harness = await InProcessQueueWorker.create({ pollIntervalMs: 60_000 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await waitUntil(() => harness.driver.callsOf("reserve") === 1, "the worker looked for a job and found none");

            const stoppedAtMs = performance.now();

            harness.worker.stopAfterFatalFailure();

            expect(await ending).toEqual({ reason: "stopped-after-fatal-failure" });
            expect(performance.now() - stoppedAtMs).toBeLessThan(1_000);
            expect(harness.driver.callsOf("reserve")).toBe(1);
        }, 5_000);

        slowTest(
            "a stopped job whose code is still running 10 s later ends the worker as job-outlived-timeout, and the worker's ending line names the fatal failure too",
            async () =>
            {
                // That ending is given whatever stopped the worker, and on
                // its own it reads as a recycle that exits 0. The line must
                // also say a fatal failure stopped the worker, or the one
                // line an operator reads would hide why the process exits 1.
                const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
                const queued = await harness.push(
                    "StubbornSleepJob",
                    "outlives-after-failure",
                    { sleepMs: QueueWorker.UNSETTLED_WORK_GRACE_MS + 800 }
                );
                const ending = harness.run();

                await startedNote(harness, "outlives-after-failure");
                harness.worker.stopAfterFatalFailure();

                expect(await ending).toEqual({ reason: "job-outlived-timeout", jobId: queued.id, jobName: "StubbornSleepJob" });

                const stoppedLine = await stoppedLineOf(harness);

                expect(stoppedLine.message).toContain(
                    `the code of job 'StubbornSleepJob' (${queued.id}) kept running ${QueueWorker.UNSETTLED_WORK_GRACE_MS} ms after its attempt ended`
                );
                expect(stoppedLine.message).toEndWith(
                    " A fatal failure in the worker's process had already made it stop, so the process exits with code 1, " +
                    "and the fatal record in the log says what failed."
                );
                expect(stoppedLine.context).toMatchObject({ reason: "job-outlived-timeout", stoppedAfterFatalFailure: true });
                // Still held, its attempt counted: nothing was recorded for it.
                expect(harness.driver.jobs().map((held) => [held.envelope.attempts, held.reservedBy])).toEqual([[1, WORKER_ID]]);

                await noteWhen(harness, "outlives-after-failure", (note) => note["finished"] === true, "the leftover code finished", 3_000);
            },
            20_000
        );
    });

    describe("a drain never cuts a running failed() hook short", () =>
    {
        test("a stop and a second press while the hook runs leave it to finish, and the failure is recorded after it", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
            const queued = await harness.push("SlowFailedHookJob", "hook", { hookMs: 300 }, { maxAttempts: 1 });
            const ending = harness.run();

            await noteWhen(harness, "hook", (note) => note["hook"] === "started", "the failed() hook started");
            harness.worker.stop();
            await Bun.sleep(60);
            harness.worker.stopNow();

            expect(await ending).toEqual({ reason: "stopped" });

            const [failed] = harness.driver.failedJobs();

            expect(harness.notes("hook").map((note) => note["hook"] ?? null)).toEqual([null, "started", "finished"]);
            expect(failed?.envelope.id).toBe(queued.id);
            expect(failed?.failure.kind).toBe("failed");
            expect(failed?.failure.errorMessage).toBe("fails into a slow hook");
            // A job with no timeout gives its hook the default limit.
            expect(harness.threads.latest().instructionsOf("replace-deadline").map((instruction) => instruction.deadline))
                .toContainEqual({ phase: "failed-hook", inMs: 60_000 });
            expect(await queueMessages(harness, LogLevel.WARN)).not.toContain(
                "A failed job's failed() hook was interrupted. The job's failure stands."
            );
        });

        test("a hook whose attempt's signal fired while the exception chain decided still runs, with a signal of its own that has not fired", async () =>
        {
            // The drain's timer fires while the job's own handler takes its
            // time to fail the job: the attempt is over by then, but its
            // signal has fired, and a hook handed it would be skipped.
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 50 });
            const queued = await harness.push("LifeSlowChainJob", "chain", {}, { maxAttempts: 1 });
            const ending = harness.run();

            await startedNote(harness, "chain");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.notes("chain").filter((note) => note["hook"] === "failed")).toEqual([
                expect.objectContaining({ error: "fails into a slow exception handler", signalAborted: false }),
            ]);
            expect(harness.driver.failedJobs().map((failed) => [failed.envelope.id, failed.failure.kind])).toEqual([[queued.id, "failed"]]);
            expect(await queueMessages(harness, LogLevel.WARN)).not.toContain(
                "A failed job's failed() hook was not run: it was asked to stop before it started. The job's failure stands."
            );
        });

        test("a hook still running at its own deadline, the job's timeout, is ended there, and the failure is then recorded", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
            const queued = await harness.push("SlowFailedHookJob", "deadline", { hookMs: 300 }, { maxAttempts: 1, timeoutMs: 100 });
            const ending = harness.run();
            const hookStarted = await noteWhen(harness, "deadline", (note) => note["hook"] === "started", "the failed() hook started");

            harness.worker.stopNow();

            expect(await ending).toEqual({ reason: "stopped" });

            const [failed] = harness.driver.failedJobs();

            expect(failed?.envelope.id).toBe(queued.id);
            expect(failed?.failedAt.toEpochMilliseconds()).toBeGreaterThanOrEqual((hookStarted["at"] as number) + 100 - 5);
            expect(harness.threads.latest().instructionsOf("replace-deadline").map((instruction) => instruction.deadline))
                .toContainEqual({ phase: "failed-hook", inMs: 100 });
            expect(await queueMessages(harness, LogLevel.ERROR)).toContain(
                "A failed job's failed() hook passed its timeout. The job's failure stands."
            );

            // The hook's code runs on past its deadline; wait for it, so nothing outlives the case.
            await noteWhen(harness, "deadline", (note) => note["hook"] === "finished", "the hook's leftover code finished");
        });
    });

    describe("code still running after its attempt ended", () =>
    {
        test("code that settles within the wait lets the worker take its next job, the wait's deadline cancelled", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 2 });
            const lingering = await harness.push("StubbornSleepJob", "lingers", { sleepMs: 250 }, { maxAttempts: 1, timeoutMs: 50 });
            const next = await harness.push("NoteJob", "next", { label: "next" });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.notes("next").map((note) => note["label"])).toEqual(["next"]);
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([next.id]);
            expect(harness.threads.latest().instructionsOf("cancel-deadline")).toEqual([{ type: "cancel-deadline", jobId: lingering.id }]);
        });

        slowTest(
            "code still running 10 s after its attempt ended ends the worker as job-outlived-timeout, naming the job, its thread closed into a watch of the exit for the shutdown budget",
            async () =>
            {
                const harness = await InProcessQueueWorker.create({ shutdownTimeoutMs: 2_345 });
                const queued = await harness.push(
                    "StubbornSleepJob",
                    "outlives",
                    { sleepMs: QueueWorker.UNSETTLED_WORK_GRACE_MS + 800 },
                    { maxAttempts: 1, timeoutMs: 100 }
                );

                expect(await harness.run()).toEqual({ reason: "job-outlived-timeout", jobId: queued.id, jobName: "StubbornSleepJob" });

                const thread = harness.threads.latest();

                expect(thread.instructionsOf("close-watching-exit")).toEqual([{
                    type: "close-watching-exit",
                    jobId: queued.id,
                    jobName: "StubbornSleepJob",
                    exitBudgetMs: 2_345,
                }]);
                // The watch replaces the plain close, which would end the thread at once.
                expect(thread.instructionsOf("close")).toEqual([]);
                expect(harness.driver.failedJobs().map((failed) => failed.envelope.id)).toEqual([queued.id]);
                expect(await queueMessages(harness, LogLevel.WARN)).toContain(
                    `Job 'StubbornSleepJob' kept running ${QueueWorker.UNSETTLED_WORK_GRACE_MS}ms after its attempt ended, so ` +
                    "the worker exits for recycling."
                );

                await noteWhen(harness, "outlives", (note) => note["finished"] === true, "the leftover code finished", 3_000);
            },
            20_000
        );
    });

    describe("a stopped LeaseLost.Fail job whose code outlives the wait", () =>
    {
        slowTest(
            "fails as outcome-unknown once the wait is over, and the worker ends without waiting for that code a second time",
            async () =>
            {
                const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 20 });
                const queued = await harness.push(
                    "StubbornSleepJob",
                    "outlives-drain",
                    { sleepMs: QueueWorker.UNSETTLED_WORK_GRACE_MS + 800 },
                    { onLeaseLost: LeaseLost.Fail }
                );
                const ending = harness.run();

                await startedNote(harness, "outlives-drain");

                const stoppedAtMs = performance.now();

                harness.worker.stop();

                expect(await ending).toEqual({ reason: "job-outlived-timeout", jobId: queued.id, jobName: "StubbornSleepJob" });

                // One wait, not two: the worker ends at the end of the wait it held the job through.
                expect(performance.now() - stoppedAtMs).toBeLessThan(QueueWorker.UNSETTLED_WORK_GRACE_MS + 2_000);

                const [failed] = harness.driver.failedJobs();
                const thread = harness.threads.latest();

                expect(failed?.envelope.id).toBe(queued.id);
                expect(failed?.failure.kind).toBe("outcome-unknown");
                expect(failed?.failure.errorMessage).toContain("It declares LeaseLost.Fail, so it does not run again.");
                expect(harness.notes("outlives-drain").filter((note) => note["hook"] === "failed")).toEqual([
                    expect.objectContaining({ error: "JobWorkerLostError", reason: "lease-lost" }),
                ]);
                expect(thread.instructionsOf("arm-deadline")).toEqual([]);
                expect(await queueMessages(harness, LogLevel.WARN)).toContain(
                    `Job 'StubbornSleepJob' kept running ${QueueWorker.UNSETTLED_WORK_GRACE_MS}ms after its attempt ended, so ` +
                    "the worker exits for recycling."
                );

                await noteWhen(harness, "outlives-drain", (note) => note["finished"] === true, "the leftover code finished", 3_000);
            },
            20_000
        );
    });

    describe("the line the worker logs as it stops", () =>
    {
        test("a worker stopped by a signal names itself, its connection, the reason, the jobs it took and how long it ran", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();

            await harness.whenTakingJobs();
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });

            const stoppedLine = await stoppedLineOf(harness);

            expect(stoppedLine.message).toBe(
                "The queue worker stopped: it was asked to stop, by a signal or because its supervisor went away, after " +
                "taking 0 jobs."
            );
            expect(stoppedLine.context).toEqual({
                worker: WORKER_ID,
                connection: "database",
                reason: "stopped",
                jobsTaken: 0,
                frameworkJobsTaken: 0,
                runtimeMs: expect.any(Number),
            });
            expect(harness.worker.id).toBe(WORKER_ID);
        });

        test("a worker a fatal failure stopped says so, and that its process exits with code 1", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();

            await harness.whenTakingJobs();
            harness.worker.stopAfterFatalFailure();

            expect(await ending).toEqual({ reason: "stopped-after-fatal-failure" });

            const stoppedLine = await stoppedLineOf(harness);

            expect(stoppedLine.message).toBe(
                "The queue worker stopped: a fatal failure in its process made it stop, after taking 0 jobs. The " +
                "process exits with code 1, and the fatal record in the log says what failed."
            );
            expect(stoppedLine.context).toMatchObject({ worker: WORKER_ID, reason: "stopped-after-fatal-failure" });
        });

        test("a worker that took its --max-jobs says how many it took, and that whatever runs it can start a fresh one", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });

            await harness.push("NoteJob", "counted", { label: "counted" });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });

            const stoppedLine = await stoppedLineOf(harness);

            expect(stoppedLine.message).toBe(
                "The queue worker stopped: it took 1 job, the most it was started to take (--max-jobs), so whatever runs " +
                "it can start a fresh worker."
            );
            expect(stoppedLine.context).toMatchObject({ reason: "max-jobs", jobsTaken: 1, frameworkJobsTaken: 0 });
        });

        test("a worker that reached its --max-seconds says how long it ran, in milliseconds", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxRuntimeMs: 50 });

            expect(await harness.run()).toEqual({ reason: "max-runtime" });

            const stoppedLine = await stoppedLineOf(harness);
            const runtimeMs = stoppedLine.context["runtimeMs"] as number;

            expect(runtimeMs).toBeGreaterThanOrEqual(50);
            expect(stoppedLine.message).toBe(
                `The queue worker stopped: it ran for ${runtimeMs} ms, reaching the longest it was started to run ` +
                "(--max-seconds), so whatever runs it can start a fresh worker."
            );
        });

        test("a worker stopped before its queue's tables were ready still logs that it stopped, having taken no job", async () =>
        {
            const harness = await InProcessQueueWorker.create();

            harness.driver.setReadinessFailure(new Error("the database could not be reached"));

            const ending = harness.run();

            await waitUntil(() => harness.driver.callsOf("requireReady") >= 1, "the worker checked its tables");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect((await stoppedLineOf(harness)).context).toMatchObject({ reason: "stopped", jobsTaken: 0 });
        });
    });

    describe("recycling", () =>
    {
        test("max-jobs counts every row taken, an invalid one included, and the worker ends before taking another", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 2 });
            const invalid = await harness.push("NoteJob", "invalid", { label: "invalid" });
            const valid = await harness.push("NoteJob", "valid", { label: "valid" });
            const untaken = await harness.push("NoteJob", "untaken", { label: "untaken" });

            harness.driver.markInvalid(invalid.id, "Its attempts column is negative.");

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.driver.failedJobs().map((failed) => [failed.envelope.id, failed.failure.errorClass])).toEqual([
                [invalid.id, "InvalidJobRowError"],
            ]);
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([valid.id]);
            expect(harness.driver.jobs().map((held) => held.envelope.id)).toEqual([untaken.id]);
            expect(harness.driver.callsOf("reserve")).toBe(2);
        });

        test("a job on the framework's own queue is not counted: a worker of max-jobs 1 takes it and the application's job, then stops, logging one of each", async () =>
        {
            // An hourly prune lands on the framework's own queue as an hour
            // begins. A worker run with --max-jobs=1 to work one of the
            // application's jobs must still work that job. What decides is
            // the queue, so the job here is a fixture job placed on it.
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const housekeeping = await harness.push("NoteJob", "housekeeping", { label: "housekeeping" }, { queue: QueueValueDomain.INTERNAL_QUEUE_NAME });
            const application = await harness.push("NoteJob", "application", { label: "application" });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([housekeeping.id, application.id]);
            expect((await stoppedLineOf(harness)).context).toMatchObject({ reason: "max-jobs", jobsTaken: 1, frameworkJobsTaken: 1 });
        });

        test("a framework job on one of the application's queues counts, as a queued mail does, since the application asked for it", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const asked = await harness.push("NoteJob", "asked", { label: "asked" }, { kind: "framework", job: "voltis#NotRegisteredHereJob" });
            const untaken = await harness.push("NoteJob", "untaken", { label: "untaken" });

            // The framework job is one this harness has not registered, so
            // its attempt fails and it waits to be tried again: what counts
            // is that the worker took it, and stopped before the next.
            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.driver.jobs().find((held) => held.envelope.id === asked.id)?.envelope.attempts).toBe(1);
            expect(harness.driver.jobs().find((held) => held.envelope.id === untaken.id)?.envelope.attempts).toBe(0);
            expect(harness.notes("untaken")).toEqual([]);
            expect((await stoppedLineOf(harness)).context).toMatchObject({ jobsTaken: 1, frameworkJobsTaken: 0 });
        });

        test("a job retried counts once each time it is taken, not once for the job", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 2 });

            await harness.push("FailTwiceJob", "retried", {}, { backoff: { kind: "fixed", everyMs: 10 } });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.notes("retried").map((note) => note["attempt"])).toEqual([1, 2]);
            expect(harness.driver.jobs().map((held) => [held.envelope.attempts, held.lastError])).toEqual([[2, "fails on attempt 2"]]);
        });

        test("max-jobs of 1 takes exactly one job", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const first = await harness.push("NoteJob", "first", { label: "first" });
            const second = await harness.push("NoteJob", "second", { label: "second" });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([first.id]);
            expect(harness.driver.jobs().map((held) => held.envelope.id)).toEqual([second.id]);
        });

        test("max-jobs of 0 ends the worker before it reserves anything", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 0 });

            await harness.push("NoteJob", "zero", { label: "zero" });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(harness.driver.callsOf("reserve")).toBe(0);
            expect(harness.driver.jobs()).toHaveLength(1);
        });

        test("max-runtime ends the worker between jobs: a job running when it passes finishes first, and no other is taken", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxRuntimeMs: 100, drainTimeoutMs: 20 });
            const running = await harness.push("LifeSignalJob", "runtime", { sleepMs: 250 });
            const untaken = await harness.push("NoteJob", "untaken", { label: "untaken" });

            expect(await harness.run()).toEqual({ reason: "max-runtime" });
            expect(harness.notes("runtime").at(-1)).toMatchObject({ woke: true, aborted: false });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([running.id]);
            expect(harness.driver.jobs().map((held) => held.envelope.id)).toEqual([untaken.id]);
        });

        test("an idle worker's wait is cut to the runtime it has left, so it ends on time rather than a poll interval later", async () =>
        {
            const maxRuntimeMs = 200;
            const harness = await InProcessQueueWorker.create({ maxRuntimeMs: maxRuntimeMs, pollIntervalMs: 60_000 });
            const startedAtMs = performance.now();

            expect(await harness.run()).toEqual({ reason: "max-runtime" });

            const ranForMs = performance.now() - startedAtMs;

            expect(ranForMs).toBeGreaterThanOrEqual(maxRuntimeMs - 5);
            expect(ranForMs).toBeLessThan(maxRuntimeMs + 1_000);
        }, 5_000);

        test("max-runtime of 0 ends the worker before it reserves anything", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxRuntimeMs: 0 });

            await harness.push("NoteJob", "zero", { label: "zero" });

            expect(await harness.run()).toEqual({ reason: "max-runtime" });
            expect(harness.driver.callsOf("reserve")).toBe(0);
        });
    });

    describe("every way a worker ends lets go of its lease thread and its schedule", () =>
    {
        type Ending = {
            readonly reason: "stopped" | "max-jobs" | "max-runtime";
            readonly options: InProcessQueueWorkerOptions;
            readonly provoke: (harness: InProcessQueueWorker) => Promise<void>;
        };

        const endings: Ending[] = [
            {
                reason: "stopped",
                options: {},
                provoke: async (harness) =>
                {
                    await harness.whenTakingJobs();
                    harness.worker.stop();
                },
            },
            {
                reason: "stopped",
                options: {},
                provoke: async (harness) =>
                {
                    await harness.whenTakingJobs();
                    harness.worker.stopNow();
                },
            },
            {
                reason: "max-jobs",
                options: { maxJobs: 1 },
                provoke: async (harness) =>
                {
                    await harness.push("NoteJob", "ending", { label: "ending" });
                },
            },
            {
                reason: "max-runtime",
                options: { maxRuntimeMs: 50 },
                provoke: async () => {},
            },
        ];

        test.each(endings)("$reason: the schedule's timers are cancelled, and the thread is closed and ends", async ({ reason, options, provoke }: Ending) =>
        {
            const { harness, scheduleTimers } = await workerWithSchedule(options);
            const ending = harness.run();

            await provoke(harness);

            expect(await ending).toEqual({ reason: reason });

            const thread = harness.threads.latest();

            expect(isScheduleStopped(scheduleTimers)).toBe(true);
            expect(thread.instructions.at(-1)).toEqual({ type: "close" });
            expect(await thread.exited).toBe(0);
            expect(harness.threads.renewer.closes).toBe(1);
            expect(harness.threads.timers.active()).toEqual([]);
        });

        test("lease-thread-lost: a thread that dies while the worker waits for work ends the worker, its schedule's timers cancelled", async () =>
        {
            const { harness, scheduleTimers } = await workerWithSchedule();
            const ending = harness.run();

            await harness.whenTakingJobs();

            const thread = harness.threads.latest();

            thread.die({ kind: "exit", exitCode: 3 });

            expect(await ending).toEqual({ reason: "lease-thread-lost" });
            expect(isScheduleStopped(scheduleTimers)).toBe(true);
            // A dead thread is sent nothing more, not even a close.
            expect(thread.instructionsOf("close")).toEqual([]);
            expect(await queueMessages(harness, LogLevel.ERROR)).toContain(
                "The worker's lease thread died, so leases are renewed from the main thread until the running job " +
                "settles, and the worker then exits for recycling."
            );
        });
    });

    describe("a store that cannot be reached", () =>
    {
        test("while its tables cannot be checked, the worker waits 1 s, twice as long after each failure in a row up to 30 s, and starts once they can", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const queued = await harness.push("NoteJob", "after-outage", { label: "after the outage" });

            harness.driver.setReadinessFailure(outage());
            jest.useFakeTimers();

            const ending = harness.run();

            await untilAsked(harness.driver, "requireReady", 1);

            for (const waitMs of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
            {
                await expectWaitBeforeAsking(harness.driver, "requireReady", waitMs);
            }

            harness.driver.setReadinessFailure(null);
            await letPromiseJobsRun();
            jest.advanceTimersByTime(30_000);
            // The pause has ended; the thread starts, and the job runs, on the system's timers.
            jest.useRealTimers();

            expect(await ending).toEqual({ reason: "max-jobs" });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);

            const warnings = await outageWarnings(harness);

            expect(warnings.map((warning) => warning.context["retryInMs"])).toEqual([
                1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
            ]);
            expect(warnings.map((warning) => warning.context["consecutiveFailures"])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
            expect(warnings[0]?.message).toBe(
                "The queue worker could not check the queue's tables on queue connection 'database', and takes no jobs " +
                "until it can. It tries again in 1000 ms, waiting longer after each failure in a row, up to 30000 ms."
            );
            expect(warnings[0]?.context["reason"]).toBe("connect ECONNREFUSED 127.0.0.1:5432");
        });

        test("a failed reservation backs off the same way, and the worker then takes the job", async () =>
        {
            const store = new HookedQueueStore();
            const harness = await InProcessQueueWorker.create({ driver: store, maxJobs: 1 });
            const queued = await harness.push("NoteJob", "reserved", { label: "reserved after the outage" });

            store.failNext("reserve", outage(), 3);
            store.beforeReserve = () =>
            {
                jest.useFakeTimers();
                store.beforeReserve = null;
            };

            const ending = harness.run();

            await harness.whenTakingJobs();
            await untilAsked(store, "reserve", 1);
            await expectWaitBeforeAsking(store, "reserve", 1_000);
            await expectWaitBeforeAsking(store, "reserve", 2_000);
            await letPromiseJobsRun();
            jest.advanceTimersByTime(4_000);
            jest.useRealTimers();

            expect(await ending).toEqual({ reason: "max-jobs" });
            expect(store.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);
            expect((await outageWarnings(harness)).map((warning) => [warning.message.split(".")[0], warning.context["retryInMs"]])).toEqual([
                ["The queue worker could not reserve its next job on queue connection 'database', and takes no jobs until it can", 1_000],
                ["The queue worker could not reserve its next job on queue connection 'database', and takes no jobs until it can", 2_000],
                ["The queue worker could not reserve its next job on queue connection 'database', and takes no jobs until it can", 4_000],
            ]);
        });

        test("a reservation that answers starts the count of failures in a row again, so the next failed one waits 1 s again", async () =>
        {
            const store = new HookedQueueStore();
            const harness = await InProcessQueueWorker.create({ driver: store });

            store.failNext("reserve", outage(), 1);
            store.beforeReserve = () =>
            {
                jest.useFakeTimers();
                store.beforeReserve = null;
            };

            const ending = harness.run();

            await harness.whenTakingJobs();
            await untilAsked(store, "reserve", 1);
            // The second reservation answers that nothing is ready, and the worker waits its poll interval.
            await expectWaitBeforeAsking(store, "reserve", 1_000);
            store.failNext("reserve", outage(), 1);
            await expectWaitBeforeAsking(store, "reserve", 20);
            await letPromiseJobsRun();
            harness.worker.stop();
            jest.useRealTimers();

            expect(await ending).toEqual({ reason: "stopped" });
            expect((await outageWarnings(harness)).map((warning) => [warning.context["consecutiveFailures"], warning.context["retryInMs"]])).toEqual([
                [1, 1_000],
                [1, 1_000],
            ]);
        });

        test("the count of failures in a row starts again once the store's tables can be checked: a failed reservation after it waits 1 s again", async () =>
        {
            const harness = await InProcessQueueWorker.create();

            harness.driver.setReadinessFailure(outage());
            harness.driver.failNext("reserve", outage(), 1);
            jest.useFakeTimers();

            const ending = harness.run();

            await untilAsked(harness.driver, "requireReady", 1);
            await expectWaitBeforeAsking(harness.driver, "requireReady", 1_000);
            harness.driver.setReadinessFailure(null);
            await letPromiseJobsRun();
            jest.advanceTimersByTime(2_000);
            jest.useRealTimers();

            await waitUntil(async () => (await outageWarnings(harness)).length === 3, "the failed reservation was logged");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect((await outageWarnings(harness)).map((warning) => [warning.context["consecutiveFailures"], warning.context["retryInMs"]])).toEqual([
                [1, 1_000],
                [2, 2_000],
                [1, 1_000],
            ]);
        });

        test("a worker stopped while it waits for its store ends as stopped, never having started its lease thread or its schedule", async () =>
        {
            const store = new HookedQueueStore();
            let isTakingJobs = false;
            const scheduleRunner = new ObservedScheduleRunner(
                { workerId: WORKER_ID, entries: [], driver: store, startTimer: new RecordingScheduleTimers().startTimer },
                () => ({ readinessChecks: 0, threadsStarted: 0, threadReports: [], reservations: 0 })
            );
            const harness = await InProcessQueueWorker.create({ driver: store, scheduleRunner: scheduleRunner });

            store.setReadinessFailure(outage());

            const runListeners = {
                onTakingJobs: () =>
                {
                    isTakingJobs = true;
                },
            };
            const ending = harness.worker.run(runListeners);

            await waitUntil(async () => (await outageWarnings(harness)).length === 1, "the worker began waiting out the outage");
            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
            expect(isTakingJobs).toBe(false);
            expect(harness.threads.started).toEqual([]);
            expect(scheduleRunner.startSnapshots).toEqual([]);
            expect(store.callsOf("reserve")).toBe(0);
        }, 5_000);

        test("missing tables end the worker at once, with the error, before its lease thread starts", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const tablesMissing = new QueueTablesMissingError("database", ["jobs", "failed_jobs"]);

            harness.driver.setReadinessFailure(tablesMissing);

            const failure = await FailureCapture.rejection(async () => await harness.run(), QueueTablesMissingError);

            expect(failure).toBe(tablesMissing);
            expect(harness.driver.callsOf("requireReady")).toBe(1);
            expect(harness.threads.started).toEqual([]);
            expect(await outageWarnings(harness)).toEqual([]);
        });

        test("a mismatched table met while reserving ends the worker with the error, its thread closed and its schedule's timers cancelled", async () =>
        {
            const { harness, store, scheduleTimers } = await workerWithSchedule();
            const mismatch = new QueueTableMismatchError("database", "jobs", TestTableInspections.mismatched("jobs", ["reserved_by"]));

            store.failNext("reserve", mismatch, 1);

            const failure = await FailureCapture.rejection(async () => await harness.run(), QueueTableMismatchError);

            expect(failure).toBe(mismatch);
            expect(isScheduleStopped(scheduleTimers)).toBe(true);
            expect(harness.threads.latest().instructions.at(-1)).toEqual({ type: "close" });
            expect(await outageWarnings(harness)).toEqual([]);
        });

        test("a database the app has already closed ends the worker the same way, never waited out", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const closed = new DatabaseClosedError("primary");

            harness.driver.failNext("reserve", closed, 1);

            const failure = await FailureCapture.rejection(async () => await harness.run(), DatabaseClosedError);

            expect(failure).toBe(closed);
            expect(await outageWarnings(harness)).toEqual([]);
        });
    });

    describe("the schedule inside the worker", () =>
    {
        test("the schedule starts once the store is ready and the lease thread has reported ready, before the first reservation", async () =>
        {
            const store = new HookedQueueStore();
            const threads = new InProcessLeaseThreads();
            const scheduleRunner = new ObservedScheduleRunner(
                { workerId: WORKER_ID, entries: [dailyEntry()], driver: store, startTimer: new RecordingScheduleTimers().startTimer },
                () => ({
                    readinessChecks: store.callsOf("requireReady"),
                    threadsStarted: threads.started.length,
                    threadReports: threads.started.flatMap((thread) => thread.reports.map((report) => report.type)),
                    reservations: store.callsOf("reserve"),
                })
            );
            const harness = await InProcessQueueWorker.create({ driver: store, threads: threads, scheduleRunner: scheduleRunner });

            store.setReadinessFailure(outage());
            jest.useFakeTimers();

            const ending = harness.run();

            await untilAsked(store, "requireReady", 1);

            expect(scheduleRunner.startSnapshots).toEqual([]);

            store.setReadinessFailure(null);
            await letPromiseJobsRun();
            jest.advanceTimersByTime(1_000);
            jest.useRealTimers();
            await harness.whenTakingJobs();
            harness.worker.stop();
            await ending;

            expect(scheduleRunner.startSnapshots).toEqual([
                { readinessChecks: 2, threadsStarted: 1, threadReports: ["ready"], reservations: 0 },
            ]);

            const messages = await queueMessages(harness, LogLevel.INFO);

            expect(messages.indexOf("The queue worker is running the schedule.")).toBeGreaterThanOrEqual(0);
            expect(messages.indexOf("The queue worker is running the schedule.")).toBeLessThan(messages.indexOf("The queue worker is taking jobs."));
        });

        test("a schedule whose start throws still has its timers cancelled and the thread closed, and the worker takes no job", async () =>
        {
            const store = new HookedQueueStore();
            const scheduleTimers = new RecordingScheduleTimers();
            const scheduleRunner = new FailingStartScheduleRunner({
                workerId: WORKER_ID,
                entries: [dailyEntry()],
                driver: store,
                startTimer: scheduleTimers.startTimer,
            });
            const harness = await InProcessQueueWorker.create({ driver: store, scheduleRunner: scheduleRunner });
            let isTakingJobs = false;

            await harness.push("NoteJob", "never", { label: "never" });

            const runListeners = {
                onTakingJobs: () =>
                {
                    isTakingJobs = true;
                },
            };
            const failure = await FailureCapture.rejection(async () => await harness.worker.run(runListeners), Error);

            expect(failure.message).toBe(FailingStartScheduleRunner.FAILURE_MESSAGE);
            expect(scheduleTimers.armedCount).toBe(1);
            expect(isScheduleStopped(scheduleTimers)).toBe(true);
            expect(harness.threads.latest().instructions).toEqual([{ type: "close" }]);
            expect(await harness.threads.latest().exited).toBe(0);
            expect(isTakingJobs).toBe(false);
            expect(store.callsOf("reserve")).toBe(0);
        });

        test("a stop cancels the schedule's timers at once, while the running job still finishes", async () =>
        {
            const { harness, scheduleTimers } = await workerWithSchedule({ drainTimeoutMs: LONGER_THAN_ANY_CASE_MS });
            const queued = await harness.push("LifeSignalJob", "running", { sleepMs: 200 });
            const ending = harness.run();

            await startedNote(harness, "running");
            harness.worker.stop();

            expect(isScheduleStopped(scheduleTimers)).toBe(true);
            expect(harness.notes("running").some((note) => note["woke"] === true)).toBe(false);

            expect(await ending).toEqual({ reason: "stopped" });
            expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);
            expect(scheduleTimers.armedCount).toBe(1);
        });

        describe("the warning that pruning has fallen behind", () =>
        {
            const marginMs = QueueSettings.DEFAULT_FINISHED_JOB_RETENTION_MS + FinishedJobPruning.FALLEN_BEHIND_MARGIN_MS;

            async function fallenBehindWarnings(harness: InProcessQueueWorker): Promise<readonly LogRecord[]>
            {
                return (await harness.queueRecords(LogLevel.WARN))
                    .filter((record) => record.message === FinishedJobPruning.FALLEN_BEHIND_MESSAGE);
            }

            test("a worker whose oldest finished job is past the retention and its margin warns once, at its start, naming by how much", async () =>
            {
                const harness = await InProcessQueueWorker.create({ oldestFinishedJobAgeMs: async () => marginMs + 1 });
                const ending = harness.run();

                await harness.whenTakingJobs();
                harness.worker.stop();
                await ending;

                const warnings = await fallenBehindWarnings(harness);
                const messages = await queueMessages(harness);

                expect(warnings.map((warning) => warning.context)).toEqual([
                    { worker: WORKER_ID, connection: "database", oldestFinishedJobIsPastRetentionByMs: 1 },
                ]);
                expect(messages.indexOf(FinishedJobPruning.FALLEN_BEHIND_MESSAGE)).toBeLessThan(messages.indexOf("The queue worker is taking jobs."));
            });

            test.each([
                ["exactly at the retention and its margin", marginMs],
                ["well within the retention", 60_000],
                ["dated after now, by a clock set back", -1],
            ])("no warning when the oldest finished job is %s", async (_, ageMs) =>
            {
                const harness = await InProcessQueueWorker.create({ oldestFinishedJobAgeMs: async () => ageMs });
                const ending = harness.run();

                await harness.whenTakingJobs();
                harness.worker.stop();
                await ending;

                expect(await fallenBehindWarnings(harness)).toEqual([]);
            });

            test("no warning when no finished job is kept at all", async () =>
            {
                const harness = await InProcessQueueWorker.create({ oldestFinishedJobAgeMs: async () => null });
                const ending = harness.run();

                await harness.whenTakingJobs();
                harness.worker.stop();
                await ending;

                expect(await fallenBehindWarnings(harness)).toEqual([]);
            });

            test("a worker that keeps no finished jobs never reads their age, however old a leftover one is", async () =>
            {
                let reads = 0;
                const harness = await InProcessQueueWorker.create({
                    keepsFinishedJobs: false,
                    oldestFinishedJobAgeMs: async () =>
                    {
                        reads += 1;

                        return marginMs * 10;
                    },
                });
                const ending = harness.run();

                await harness.whenTakingJobs();
                harness.worker.stop();
                await ending;

                expect(reads).toBe(0);
                expect(await fallenBehindWarnings(harness)).toEqual([]);
            });

            test("an age that cannot be read is logged at debug, and the worker still takes jobs", async () =>
            {
                const harness = await InProcessQueueWorker.create({
                    maxJobs: 1,
                    oldestFinishedJobAgeMs: async () =>
                    {
                        throw new Error("relation \"finished_jobs\" does not exist");
                    },
                });
                const queued = await harness.push("NoteJob", "read-failed", { label: "still runs" });

                keepDebugRecords();

                expect(await harness.run()).toEqual({ reason: "max-jobs" });
                expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);
                expect((await harness.queueRecords(LogLevel.DEBUG)).filter((record) =>
                    record.message === "The age of the oldest finished job could not be read as the worker started."
                ).map((record) => record.context["reason"])).toEqual(["relation \"finished_jobs\" does not exist"]);
            });
        });
    });

    describe("a worker runs, or checks, once", () =>
    {
        test("run() a second time is refused while the first run goes on, which is left as it was", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();

            await harness.whenTakingJobs();

            const refusal = await FailureCapture.rejection(async () => await harness.worker.run(), Error);

            expect(refusal.message).toBe("A queue worker runs once.");
            expect(harness.threads.started).toHaveLength(1);

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
        });

        test("check() after run() is refused, naming that a worker checks or runs once", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();

            await harness.whenTakingJobs();

            const refusal = await FailureCapture.rejection(async () => await harness.worker.check(), Error);

            expect(refusal.message).toBe("A queue worker checks or runs once.");

            harness.worker.stop();
            await ending;
        });

        test("run() after check() is refused, and so is a second check()", async () =>
        {
            const harness = await InProcessQueueWorker.create();

            await harness.worker.check();

            const runRefusal = await FailureCapture.rejection(async () => await harness.worker.run(), Error);
            const checkRefusal = await FailureCapture.rejection(async () => await harness.worker.check(), Error);

            expect(runRefusal.message).toBe("A queue worker runs once.");
            expect(checkRefusal.message).toBe("A queue worker checks or runs once.");
            expect(harness.threads.started).toHaveLength(1);
        });

        test("check() checks the store is ready, starts the lease thread and closes it, and takes no job", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const queued = await harness.push("NoteJob", "checked", { label: "never taken" });

            await harness.worker.check();

            const thread = harness.threads.latest();

            expect(harness.driver.callsOf("requireReady")).toBe(1);
            expect(harness.threads.renewer.opens).toBe(1);
            expect(thread.isUnrefed).toBe(true);
            expect(thread.instructions).toEqual([{ type: "close" }]);
            expect(await thread.exited).toBe(0);
            expect(harness.threads.renewer.closes).toBe(1);
            expect(harness.driver.callsOf("reserve")).toBe(0);
            expect(harness.driver.jobs().map((held) => [held.envelope.id, held.reservedBy])).toEqual([[queued.id, null]]);
            expect(harness.notes("checked")).toEqual([]);
        });

        test("check() rejects at once, naming the queue connection and its database connection, for a store run() would wait out, and starts no thread", async () =>
        {
            const harness = await InProcessQueueWorker.create({
                driver: new InMemoryQueueDriver({
                    transactionConnection: "primary",
                    leaseRenewalPlan: (workerId) => InProcessLeaseThreads.planFor(workerId),
                }),
            });
            const unreachable = outage();
            const startedAtMs = performance.now();

            harness.driver.setReadinessFailure(unreachable);

            const failure = await FailureCapture.rejection(async () => await harness.worker.check(), QueueStoreUnreachableError);

            expect(failure.cause).toBe(unreachable);
            expect([failure.connectionName, failure.storeConnectionName, failure.reason])
                .toEqual(["database", "primary", "connect ECONNREFUSED 127.0.0.1:5432"]);
            expect(failure.message).toContain(
                "The check of queue connection 'database' could not reach database connection 'primary', where it keeps " +
                "its jobs, so it could not check the connection's tables: connect ECONNREFUSED 127.0.0.1:5432"
            );
            expect(performance.now() - startedAtMs).toBeLessThan(QueueWorker.OUTAGE_BACKOFF_FROM_MS);
            expect(harness.driver.callsOf("requireReady")).toBe(1);
            expect(harness.threads.started).toEqual([]);
            expect(await outageWarnings(harness)).toEqual([]);
        });

        test("check() passes missing tables on as they are, since their own error already names what to run", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const tablesMissing = new QueueTablesMissingError("database", ["jobs"]);

            harness.driver.setReadinessFailure(tablesMissing);

            expect(await FailureCapture.rejection(async () => await harness.worker.check(), QueueTablesMissingError)).toBe(tablesMissing);
            expect(harness.threads.started).toEqual([]);
        });

        test("check() rejects with LeaseThreadStartError, naming why, when the lease thread cannot open its connection", async () =>
        {
            const threads = new InProcessLeaseThreads({
                renewer: new ScriptedLeaseRenewer({ openFailure: new Error("password authentication failed") }),
            });
            const harness = await InProcessQueueWorker.create({ threads: threads });

            const failure = await FailureCapture.rejection(async () => await harness.worker.check(), LeaseThreadStartError);

            expect(failure.reason).toBe("password authentication failed");
            expect(failure.connectionName).toBe("database");
            expect(harness.driver.callsOf("reserve")).toBe(0);
        });
    });

    describe("QueueWorker.newWorkerId()", () =>
    {
        test("is the host, the process id and a random part, so a lease names where it is held and which run of a process holds it", () =>
        {
            const workerId = QueueWorker.newWorkerId();
            const prefix = `${hostname()}:${process.pid}:`;

            expect(workerId.startsWith(prefix)).toBe(true);
            expect(workerId.slice(prefix.length)).toMatch(/^[0-9a-f]{12}$/);
        });

        test("differs on every call, even many in the same millisecond", () =>
        {
            const workerIds = new Set(Array.from({ length: 200 }, () => QueueWorker.newWorkerId()));

            expect(workerIds.size).toBe(200);
        });
    });
});
