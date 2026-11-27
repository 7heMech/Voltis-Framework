import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";

import { DatabaseClosedError } from "@voltis/modules/Database/Errors/DatabaseClosedError";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { JobWorkerLostError } from "@voltis/modules/Job/Errors/JobWorkerLostError";
import type { WorkerLossReason } from "@voltis/modules/Job/Types/WorkerLossReason";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import { InvalidJobRowError } from "@voltis/modules/Queue/Errors/InvalidJobRowError";
import { TestTableInspections } from "@voltis/modules/Testing/Internal/Database/TestTableInspections";
import { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";
import { QueueTablesMissingError } from "@voltis/modules/Queue/Errors/QueueTablesMissingError";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import { QueueWorker } from "@voltis/modules/Queue/Worker/QueueWorker";
import type { QueueWorkerEnding } from "@voltis/modules/Queue/Worker/Types/QueueWorkerEnding";
import type { SettleThrownValueKind } from "@voltis/modules/Queue/tests/fixtures/queue-live-app/modules/Probe/Application/Jobs/SettleOpaqueThrowJob";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { InProcessLeaseThread } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessQueueWorker } from "@voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";
import type { InProcessQueueWorkerOptions } from "@voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * How a queue worker settles each job it holds, driven through a real
 * `QueueWorker` over a memory store and the queue's live fixture: every
 * attempt outcome reaching the driver verb that records it, a settlement
 * that finds its lease lost recording nothing, a database outage retried
 * within one lease and no longer, failures the worker cannot wait out
 * ending it, rows a lost worker left failed unrun, reclaims logged, and
 * what the worker's log lines carry about each job.
 *
 * The framework clock is frozen for every case, so a lease lapses only when
 * a case moves the clock, and each instant a case states is exact.
 */

/** Where the framework clock is frozen at the start of every case. */
const START: Instant = Instant.fromIso("2026-03-04T05:06:07.008Z");

/** The harness's lease, `worker.lease`, which the cases leave at its default. */
const WORKER_LEASE_MS: number = 60_000;

/** A worker that reserved a job and was then lost, its lease left to lapse. */
const LOST_WORKER_ID: string = "lost-host:1111:0197dead0001";
const LOST_WORKER_LEASE: Duration = Duration.ofSeconds(30);

/** A worker that reclaims a job once the lease on it has lapsed. */
const RESCUER_WORKER_ID: string = "rescuer-host:2222:0197beef0002";

/** A store failure that waiting can fix, as a dropped connection is. */
const OUTAGE_MESSAGE: string = "the database could not be reached";

/**
 * What `ThrownValueDescriber.messageOf()` gives for an object whose own text
 * cannot be read but whose built-in description can.
 */
const UNREADABLE_OBJECT_TEXT: string = "[object Object] (its own text could not be read)";

/** One kind of row a lost worker leaves, and how the worker that reclaims it fails it. */
type LostWorkerRow = {
    readonly reason: WorkerLossReason;
    readonly overrides: Partial<QueuedJobEnvelope>;
    readonly claimsStart: boolean;
    readonly failureKind: JobFailureKind;
    readonly situation: string;
};

/** One value with no ordinary text form that a job throws, and what the failed row records for it. */
type UnreadableThrownValue = {
    readonly thrownKind: SettleThrownValueKind;
    readonly errorClass: string;
    readonly errorMessage: string;
    readonly hasStack: boolean;
    readonly description: string;
};

/** Whether a running worker's `run()` has settled, as {@link watchForEnding} reports it. */
type EndingWatch = { hasEnded: boolean };

/** A failure that waiting cannot fix, which must end the worker rather than be retried. */
type UnrecoverableFailure = {
    readonly description: string;
    readonly error: Error;
};

beforeEach(() =>
{
    Clock.bind(new FrozenClock(START));
});

afterEach(async () =>
{
    jest.useRealTimers();
    mock.restore();
    await InProcessQueueWorker.removeAll();
    Clock.bind(new SystemClock());
});

/** A worker built as `options` says, its `Queue` channel captured at debug level so its started lines show. */
async function createWorker(options: InProcessQueueWorkerOptions = {}): Promise<InProcessQueueWorker>
{
    const harness = await InProcessQueueWorker.create(options);

    getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

    return harness;
}

/** The worker's `Queue` records whose message contains `fragment`, in the order they were logged. */
async function recordsMentioning(harness: InProcessQueueWorker, fragment: string): Promise<readonly LogRecord[]>
{
    return (await harness.queueRecords()).filter((record) => record.message.includes(fragment));
}

/** The notes a job's `failed()` hook wrote to the note file named `noteName`. */
function failedHookNotesOf(harness: InProcessQueueWorker, noteName: string): readonly Readonly<Record<string, unknown>>[]
{
    return harness.notes(noteName).filter((note) => note["hook"] === "failed");
}

/**
 * Records, as each `fail()` the worker sends begins, how many notes the
 * job's `failed()` hook had written by then, so a case sees whether the hook
 * ran before the failure was recorded.
 */
function countHookNotesAtEachFail(harness: InProcessQueueWorker, noteName: string): number[]
{
    const hookNotesAtFail: number[] = [];
    const recordFailure = harness.driver.fail.bind(harness.driver);

    spyOn(harness.driver, "fail").mockImplementation(async (lease, failure) =>
    {
        hookNotesAtFail.push(failedHookNotesOf(harness, noteName).length);

        return await recordFailure(lease, failure);
    });

    return hookNotesAtFail;
}

/**
 * Has another worker reclaim the worker's job, as a store lets one once the
 * lease on the job has lapsed: the framework clock moves on by one lease,
 * and the rescuer reserves the job, which the store answers as a
 * reservation, or as an invalid row for a row marked invalid.
 */
async function reclaimForRescuer(harness: InProcessQueueWorker): Promise<void>
{
    Clock.travel(Duration.ofMilliseconds(WORKER_LEASE_MS));

    const rescue = await harness.driver.reserve({ kind: "every-queue" }, RESCUER_WORKER_ID, Duration.ofMinutes(5));

    expect(rescue.outcome).not.toBe("none");
}

/** Has another worker reclaim the job, its lease lapsed, as its attempt ends and before the worker settles it. */
function reclaimAsAttemptEnds(harness: InProcessQueueWorker): void
{
    const runAttempt = harness.kernel.runAttempt.bind(harness.kernel);

    spyOn(harness.kernel, "runAttempt").mockImplementation(async (request) =>
    {
        const result = await runAttempt(request);

        await reclaimForRescuer(harness);

        return result;
    });
}

/** Has another worker reclaim the job, its lease lapsed, just before the worker records the job's failure. */
function reclaimBeforeFail(harness: InProcessQueueWorker): void
{
    const recordFailure = harness.driver.fail.bind(harness.driver);

    spyOn(harness.driver, "fail").mockImplementation(async (lease, failure) =>
    {
        await reclaimForRescuer(harness);

        return await recordFailure(lease, failure);
    });
}

/**
 * Asks the worker to stop now as the attempt's result comes back, so the
 * attempt's own signal has fired by the time the worker settles a result
 * its exception chain had already decided.
 */
function stopNowAsAttemptEnds(harness: InProcessQueueWorker): void
{
    const runAttempt = harness.kernel.runAttempt.bind(harness.kernel);

    spyOn(harness.kernel, "runAttempt").mockImplementation(async (request) =>
    {
        const result = await runAttempt(request);

        harness.worker.stopNow();

        return result;
    });
}

/**
 * Queues `jobName` and has a worker that is then lost reserve it, claiming
 * its start too when `claimsStart`, then moves the framework clock past
 * that worker's lease, so the next reservation reclaims the job from it.
 */
async function leaveWithLostWorker(
    harness: InProcessQueueWorker,
    jobName: string,
    noteName: string,
    overrides: Partial<QueuedJobEnvelope>,
    options: { readonly claimsStart: boolean }
): Promise<QueuedJobEnvelope>
{
    const queued = await harness.push(jobName, noteName, {}, overrides);
    const lostReservation = TestJobEnvelopes.reservationOf(
        await harness.driver.reserve({ kind: "every-queue" }, LOST_WORKER_ID, LOST_WORKER_LEASE)
    );

    if (options.claimsStart)
    {
        expect(await harness.driver.claimStart(lostReservation.lease)).toBe("claimed");
    }

    Clock.travel(LOST_WORKER_LEASE);

    return queued;
}

/**
 * Lets every job the worker holds lapse just before its reservation number
 * `reserveCall` (counted from one), as a store lets a lease lapse once its
 * time is up, so the worker's next reservation reclaims the oldest of them.
 */
function lapseHeldLeasesBeforeReservation(harness: InProcessQueueWorker, reserveCall: number): void
{
    const reserve = harness.driver.reserve.bind(harness.driver);
    let reserveCalls = 0;

    spyOn(harness.driver, "reserve").mockImplementation(async (selection, workerId, lease) =>
    {
        reserveCalls += 1;

        if (reserveCalls === reserveCall)
        {
            Clock.travel(Duration.ofMilliseconds(WORKER_LEASE_MS));
        }

        return await reserve(selection, workerId, lease);
    });
}

/**
 * Yields to the event loop until `hasHappened` holds, failing after
 * `maximumTurns`. Under fake timers a wait paced by a timer, as
 * `waitUntil()` is, never wakes, while `setImmediate` is not faked, so
 * each turn lets the worker run on until it waits on a timer.
 */
async function untilAfterTurns(hasHappened: () => boolean, description: string, maximumTurns: number = 5_000): Promise<void>
{
    for (let turn = 0; turn < maximumTurns; turn += 1)
    {
        if (hasHappened())
        {
            return;
        }

        await new Promise<void>((resolve) => setImmediate(resolve));
    }

    throw new Error(`After ${maximumTurns} turns of the event loop, it was still not the case that ${description}.`);
}

/** Lets the worker run for `turns` turns of the event loop, under fake timers, without moving time. */
async function letTurnsPass(turns: number): Promise<void>
{
    for (let turn = 0; turn < turns; turn += 1)
    {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

/**
 * Whether a running worker has ended, read without awaiting it, for a case
 * that must see the worker end without moving fake time. The case awaits
 * the ending itself afterwards, so a rejection still fails it.
 */
function watchForEnding(ending: Promise<QueueWorkerEnding>): EndingWatch
{
    const watch: EndingWatch = { hasEnded: false };
    const markEnded = (): void =>
    {
        watch.hasEnded = true;
    };

    ending.then(markEnded, markEnded);

    return watch;
}

describe("QueueWorker settling: each attempt outcome reaches the driver verb that records it", () =>
{
    test("a finished attempt is recorded through finish(), with its duration, and the job leaves the queue", async () =>
    {
        // finish() is what moves a job into the finished history; without it
        // the job would be reserved again once its lease lapsed. The job
        // sleeps a little, so the duration it records is the attempt's own.
        const harness = await createWorker({ maxJobs: 1 });
        const queued = await harness.push("SleepJob", "finished", { sleepMs: 25 });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [finished] = harness.driver.finishedJobs();
        const [finishedRecord] = await recordsMentioning(harness, "Job 'SleepJob' finished.");

        expect(harness.driver.callsOf("finish")).toBe(1);
        expect(finished?.envelope.id).toBe(queued.id);
        expect(finished?.durationMs).toBeGreaterThanOrEqual(25);
        expect(harness.driver.jobs()).toEqual([]);
        expect(finishedRecord?.level).toBe(LogLevel.INFO);
        expect(finishedRecord?.context["durationMs"]).toBe(finished?.durationMs);
    });

    test("a retried attempt is released for now plus the delay its job's backoff gives, carrying the error as its last error and counting the attempt", async () =>
    {
        // The release's time is what keeps a failing job from being retried
        // at once in a tight loop, and its last error is what the next
        // attempt reads as previousErrorMessage.
        const harness = await createWorker({ maxJobs: 1 });

        await harness.push("FailTwiceJob", "retried", {}, { backoff: { kind: "fixed", everyMs: 750 } });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const retryAt = START.plus(Duration.ofMilliseconds(750));
        const [retryRecord] = await recordsMentioning(harness, "goes back on its queue to be retried.");

        expect(harness.driver.callsOf("release")).toBe(1);
        expect(harness.driver.jobs()).toMatchObject([{
            reservedBy: null,
            reservedUntil: null,
            lastError: "fails on attempt 1",
            envelope: { attempts: 1, availableAt: retryAt },
        }]);
        expect(retryRecord?.level).toBe(LogLevel.DEBUG);
        expect(retryRecord?.context["retryAt"]).toBe(retryAt.toIso());
    });

    test("a retry with no wait is released for this very moment, so the job is ready again at once", async () =>
    {
        // Zero is the lowest wait a backoff can give, and a release must
        // still record it as now rather than refuse it or push it later.
        const harness = await createWorker({ maxJobs: 1 });

        await harness.push("FailTwiceJob", "retried-at-once", {}, { backoff: { kind: "fixed", everyMs: 0 } });
        await harness.run();

        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: null, envelope: { attempts: 1, availableAt: START } }]);
    });

    test("a final failure runs the job's failed() hook first, then records the failure through fail() with the error's class, message and stack", async () =>
    {
        // The hook comes first so a crash between the two runs it again on
        // the worker that reclaims the job: recording first would lose it.
        const harness = await createWorker({ maxJobs: 1 });
        const hookNotesAtFail = countHookNotesAtEachFail(harness, "failed");

        await harness.push("AlwaysFailJob", "failed", {}, { maxAttempts: 1 });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [failed] = harness.driver.failedJobs();

        expect(hookNotesAtFail).toEqual([1]);
        expect(failedHookNotesOf(harness, "failed").map((note) => note["error"])).toEqual(["always fails"]);
        expect(failed?.failure).toMatchObject({
            kind: JobFailureKind.Failed,
            errorClass: "Error",
            errorMessage: "always fails",
        });
        expect(failed?.failure.errorStack).toContain("always fails");
        expect(harness.driver.jobs()).toEqual([]);
        expect(await recordsMentioning(harness, "failed and will not be retried")).toHaveLength(1);
    });

    test("a dropped attempt is removed through drop(), and kept in neither history", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        await harness.push("DropJob", "dropped");

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [droppedRecord] = await recordsMentioning(harness, "was dropped by its exception handler.");

        expect(harness.driver.callsOf("drop")).toBe(1);
        expect(harness.driver.callsOf("fail")).toBe(0);
        expect(harness.driver.jobs()).toEqual([]);
        expect(harness.driver.finishedJobs()).toEqual([]);
        expect(harness.driver.failedJobs()).toEqual([]);
        expect(droppedRecord?.level).toBe(LogLevel.INFO);
        expect(droppedRecord?.context["durationMs"]).toEqual(expect.any(Number));
    });

    test("an attempt interrupted by a stop is released for now, with no last error and without its attempt counted", async () =>
    {
        // An interruption is no failure of the job's own, so it must not use
        // up one of the job's attempts or leave an error for the next one.
        const harness = await createWorker();

        await harness.push("SleepJob", "interrupted", { sleepMs: 60_000 });

        const ending = harness.run();

        await waitUntil(() => harness.notes("interrupted").length > 0, "the sleeping job has started");
        harness.worker.stopNow();

        expect(await ending).toEqual({ reason: "stopped" });
        expect(harness.driver.jobs()).toMatchObject([{
            reservedBy: null,
            lastError: null,
            envelope: { attempts: 0, availableAt: START },
        }]);
        expect(await recordsMentioning(harness, "was stopped by the worker's drain")).toHaveLength(1);
    });

    test("a failed() hook still runs when the attempt's signal fired after its exception chain had failed the job, since the hook is given no stop signal", async () =>
    {
        // The kernel never starts a hook whose own signal has fired, so a
        // worker that handed the hook the attempt's signal would skip it on
        // every stop that arrives as a job fails.
        const harness = await createWorker();

        stopNowAsAttemptEnds(harness);
        await harness.push("AlwaysFailJob", "stopped-as-it-failed", {}, { maxAttempts: 1 });

        expect(await harness.run()).toEqual({ reason: "stopped" });
        expect(failedHookNotesOf(harness, "stopped-as-it-failed").map((note) => note["error"])).toEqual(["always fails"]);
        expect(harness.driver.failedJobs().map((failed) => failed.failure.errorMessage)).toEqual(["always fails"]);
        expect(await recordsMentioning(harness, "failed() hook was not run")).toEqual([]);
    });
});

describe("QueueWorker settling: a settlement that finds its lease lost records nothing and warns", () =>
{
    const LEASE_LOST_SUFFIX = "Its lease had already been lost, so another worker holds it and nothing was recorded here.";

    test("a finish() answering lease-lost leaves the job with the worker that reclaimed it, kept in no history", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        reclaimAsAttemptEnds(harness);
        await harness.push("NoteJob", "finish-lost", { label: "finish-lost" });
        await harness.run();

        const [warning] = await recordsMentioning(harness, "Job 'NoteJob' finished.");

        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.message).toBe(`Job 'NoteJob' finished. ${LEASE_LOST_SUFFIX}`);
        expect(harness.driver.finishedJobs()).toEqual([]);
        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: RESCUER_WORKER_ID }]);
    });

    test("a retry's release() answering lease-lost changes neither the job's time nor its last error", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        reclaimAsAttemptEnds(harness);
        await harness.push("FailTwiceJob", "release-lost", {}, { backoff: { kind: "fixed", everyMs: 750 } });
        await harness.run();

        const [warning] = await recordsMentioning(harness, "goes back on its queue to be retried.");

        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.message).toEndWith(LEASE_LOST_SUFFIX);
        expect(harness.driver.jobs()).toMatchObject([{
            reservedBy: RESCUER_WORKER_ID,
            lastError: null,
            envelope: { availableAt: START, attempts: 2 },
        }]);
    });

    test("a drop() answering lease-lost leaves the job with the worker that reclaimed it", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        reclaimAsAttemptEnds(harness);
        await harness.push("DropJob", "drop-lost");
        await harness.run();

        const [warning] = await recordsMentioning(harness, "was dropped by its exception handler.");

        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.message).toEndWith(LEASE_LOST_SUFFIX);
        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: RESCUER_WORKER_ID }]);
    });

    test("a fail() answering lease-lost after the hook ran records no failure, and the job stays with the worker that reclaimed it", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        reclaimBeforeFail(harness);
        await harness.push("AlwaysFailJob", "fail-lost", {}, { maxAttempts: 1 });
        await harness.run();

        const [warning] = await recordsMentioning(harness, "failed and will not be retried");

        expect(failedHookNotesOf(harness, "fail-lost")).toHaveLength(1);
        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.message).toEndWith(LEASE_LOST_SUFFIX);
        expect(harness.driver.failedJobs()).toEqual([]);
        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: RESCUER_WORKER_ID }]);
    });

    test("an interrupted attempt's release() answering lease-lost gives back no attempt the reclaiming worker counted", async () =>
    {
        // The release would otherwise take one off the rescuer's attempt
        // count, letting the job run once more than its attempts allow.
        const harness = await createWorker();

        reclaimAsAttemptEnds(harness);
        await harness.push("SleepJob", "interrupted-lost", { sleepMs: 60_000 });

        const ending = harness.run();

        await waitUntil(() => harness.notes("interrupted-lost").length > 0, "the sleeping job has started");
        harness.worker.stopNow();
        await ending;

        const [warning] = await recordsMentioning(harness, "was stopped by the worker's drain");

        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.message).toEndWith(LEASE_LOST_SUFFIX);
        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: RESCUER_WORKER_ID, envelope: { attempts: 2 } }]);
    });
});

describe("QueueWorker settling: a database outage is retried with backoff, within one lease and no longer", () =>
{
    test("a settlement that fails once is tried again after the first backoff of a second, not before, and then stands", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        await harness.push("NoteJob", "recovers", { label: "recovers" });
        harness.driver.failNext("finish", new Error(OUTAGE_MESSAGE), 1);
        jest.useFakeTimers();

        const ending = harness.run();

        await harness.whenTakingJobs();
        await untilAfterTurns(() => harness.driver.callsOf("finish") === 1, "the first finish() has failed");
        jest.advanceTimersByTime(QueueWorker.OUTAGE_BACKOFF_FROM_MS - 1);
        await letTurnsPass(50);

        expect(harness.driver.callsOf("finish")).toBe(1);

        jest.advanceTimersByTime(1);
        await untilAfterTurns(() => harness.driver.callsOf("finish") === 2, "the finish() has been tried again");
        jest.useRealTimers();

        expect(await ending).toEqual({ reason: "max-jobs" });
        expect(harness.driver.finishedJobs()).toHaveLength(1);

        const [retryWarning] = await recordsMentioning(harness, "could not record in the queue that job 'NoteJob' finished. It tries again");

        expect(retryWarning?.context).toMatchObject({ retryInMs: 1_000, reason: OUTAGE_MESSAGE });
    });

    test("with a lease of three seconds, the second failure gives up rather than wait two seconds, since that wait would end just as the lease could lapse", async () =>
    {
        // First failure at 0 ms waits 1 s; the second, at 1 s, would wait
        // 2 s and end at 3 s, the lease's end: a try then could come after
        // another worker had reclaimed the job.
        const harness = await createWorker({ maxJobs: 1, leaseMs: 3_000 });
        const queued = await harness.push("NoteJob", "gives-up", { label: "gives-up" });

        harness.driver.failNext("finish", new Error(OUTAGE_MESSAGE), Infinity);
        jest.useFakeTimers();

        const ending = harness.run();
        const endingWatch = watchForEnding(ending);

        await harness.whenTakingJobs();
        await untilAfterTurns(() => harness.driver.callsOf("finish") === 1, "the first finish() has failed");
        jest.advanceTimersByTime(1_000);
        await untilAfterTurns(() => endingWatch.hasEnded, "the worker gave up on the settlement and ended, with no further wait");
        jest.useRealTimers();

        expect(await ending).toEqual({ reason: "max-jobs" });
        expect(harness.driver.callsOf("finish")).toBe(2);

        const [givingUp] = await recordsMentioning(harness, "so it gives up on the job");

        expect(givingUp?.level).toBe(LogLevel.ERROR);
        expect(givingUp?.message).toContain("within 3000 ms");
        expect(givingUp?.context).toMatchObject({ jobId: queued.id, reason: OUTAGE_MESSAGE });
        expect(harness.driver.finishedJobs()).toEqual([]);
        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: InProcessQueueWorker.WORKER_ID }]);

        // A settlement given up on reports nothing as settled.
        expect(await recordsMentioning(harness, "Job 'NoteJob' finished.")).toEqual([]);
    });

    test("with a lease one millisecond longer, the same outage is tried a third time, two seconds later, before the worker gives up", async () =>
    {
        const harness = await createWorker({ maxJobs: 1, leaseMs: 3_001 });

        await harness.push("NoteJob", "third-try", { label: "third-try" });
        harness.driver.failNext("finish", new Error(OUTAGE_MESSAGE), Infinity);
        jest.useFakeTimers();

        const ending = harness.run();
        const endingWatch = watchForEnding(ending);

        await harness.whenTakingJobs();
        await untilAfterTurns(() => harness.driver.callsOf("finish") === 1, "the first finish() has failed");
        jest.advanceTimersByTime(1_000);
        await untilAfterTurns(() => harness.driver.callsOf("finish") === 2, "the second finish() has failed");
        jest.advanceTimersByTime(1_999);
        await letTurnsPass(50);

        expect(harness.driver.callsOf("finish")).toBe(2);

        jest.advanceTimersByTime(1);
        await untilAfterTurns(() => endingWatch.hasEnded, "the worker gave up after its third try");
        jest.useRealTimers();

        expect(await ending).toEqual({ reason: "max-jobs" });
        expect(harness.driver.callsOf("finish")).toBe(3);
        expect(await recordsMentioning(harness, "so it gives up on the job")).toHaveLength(1);
    });

    test("with a lease no longer than the first backoff, the first failure gives up at once, with no wait at all", async () =>
    {
        const harness = await createWorker({ maxJobs: 1, leaseMs: QueueWorker.OUTAGE_BACKOFF_FROM_MS });

        await harness.push("NoteJob", "no-wait", { label: "no-wait" });
        harness.driver.failNext("finish", new Error(OUTAGE_MESSAGE), Infinity);
        jest.useFakeTimers();

        const ending = harness.run();
        const endingWatch = watchForEnding(ending);

        await harness.whenTakingJobs();
        await untilAfterTurns(() => endingWatch.hasEnded, "the worker gave up on the settlement without moving time");
        jest.useRealTimers();

        expect(harness.driver.callsOf("finish")).toBe(1);
        expect(await recordsMentioning(harness, "It tries again")).toEqual([]);
        expect(await recordsMentioning(harness, "so it gives up on the job")).toHaveLength(1);
    });

    const UNRECOVERABLE_FAILURES: readonly UnrecoverableFailure[] = [
        {
            description: "missing queue tables (QueueTablesMissingError)",
            error: new QueueTablesMissingError("database", ["jobs"]),
        },
        {
            description: "a queue table of another shape (QueueTableMismatchError)",
            error: new QueueTableMismatchError("database", "jobs", TestTableInspections.mismatched("jobs", ["reserved_by"])),
        },
        {
            description: "a database the app has already closed (DatabaseClosedError)",
            error: new DatabaseClosedError("primary"),
        },
    ];

    for (const unrecoverable of UNRECOVERABLE_FAILURES)
    {
        test(`a settlement failing with ${unrecoverable.description} ends the worker with that error, tried once and never waited out`, async () =>
        {
            // Only a deploy or a restart can fix these, so a worker that
            // retried them would hold its job, backing off, for nothing.
            const harness = await createWorker();

            await harness.push("NoteJob", "unrecoverable", { label: "unrecoverable" });
            harness.driver.failNext("finish", unrecoverable.error, 1);

            const failure = await FailureCapture.rejection(async () => await harness.run());

            expect(failure).toBe(unrecoverable.error);
            expect(harness.driver.callsOf("finish")).toBe(1);
            expect(harness.driver.jobs()).toMatchObject([{ reservedBy: InProcessQueueWorker.WORKER_ID }]);
            expect(await recordsMentioning(harness, "It tries again")).toEqual([]);
            expect(harness.threads.latest().instructionsOf("close")).toHaveLength(1);
        });
    }
});

describe("QueueWorker settling: a retry whose wait would end after the latest storable time fails the job instead", () =>
{
    test("HugeRetryJob's handler asks for a wait no queue can store, so the job fails with a warning naming the wait, its failed() hook given the job's own error, and the failed row recording it", async () =>
    {
        // A handler's JobOutcome.retry() can name any wait. Released as it
        // is, the retry's time could not be stored, and the worker would
        // give up on a job it could have failed cleanly.
        const harness = await createWorker({ maxJobs: 1 });
        const hookNotesAtFail = countHookNotesAtEachFail(harness, "huge-retry");

        await harness.push("HugeRetryJob", "huge-retry");

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [warning] = await recordsMentioning(harness, "cannot be retried");
        const [failed] = harness.driver.failedJobs();

        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.message).toContain("its wait of 8640000000000000 ms before the retry would end after 13 September 275760");
        expect(harness.notes("huge-retry").filter((note) => note["attempt"] !== undefined)).toHaveLength(1);
        expect(harness.driver.callsOf("release")).toBe(0);
        expect(harness.driver.jobs()).toEqual([]);
        expect(hookNotesAtFail).toEqual([1]);
        expect(failedHookNotesOf(harness, "huge-retry").map((note) => note["error"])).toEqual([
            "fails so its handler can ask for a retry",
        ]);
        expect(failed?.failure).toMatchObject({
            kind: JobFailureKind.Failed,
            errorClass: "Error",
            errorMessage: "fails so its handler can ask for a retry",
        });
    });

    test("the same wait asked for at the epoch ends exactly at the latest storable time, and is released for then", async () =>
    {
        // HugeRetryJob's wait is the epoch's distance from Instant.LATEST,
        // so from the epoch it ends on the last storable millisecond: the
        // bound is inclusive.
        Clock.bind(new FrozenClock(Instant.fromEpochMilliseconds(0)));

        const harness = await createWorker({ maxJobs: 1 });

        await harness.push("HugeRetryJob", "latest");
        await harness.run();

        expect(harness.driver.failedJobs()).toEqual([]);
        expect(harness.driver.jobs()).toMatchObject([{
            reservedBy: null,
            lastError: "fails so its handler can ask for a retry",
            envelope: { availableAt: Instant.LATEST },
        }]);
        expect(await recordsMentioning(harness, "cannot be retried")).toEqual([]);
    });

    test("one millisecond after the epoch, the same wait ends past the latest storable time, and fails the job", async () =>
    {
        Clock.bind(new FrozenClock(Instant.fromEpochMilliseconds(1)));

        const harness = await createWorker({ maxJobs: 1 });

        await harness.push("HugeRetryJob", "past-latest");
        await harness.run();

        expect(harness.driver.callsOf("release")).toBe(0);
        expect(harness.driver.failedJobs()).toHaveLength(1);
        expect(await recordsMentioning(harness, "cannot be retried")).toHaveLength(1);
    });
});

describe("QueueWorker settling: a thrown value with no ordinary text form is still recorded", () =>
{
    const UNREADABLE_THROWN_VALUES: readonly UnreadableThrownValue[] = [
        {
            thrownKind: "null-prototype",
            errorClass: "object",
            errorMessage: UNREADABLE_OBJECT_TEXT,
            hasStack: false,
            description: "an object with no prototype, which has no constructor and which String() refuses",
        },
        {
            thrownKind: "throwing-to-string",
            errorClass: "Object",
            errorMessage: UNREADABLE_OBJECT_TEXT,
            hasStack: false,
            description: "an object whose toString() throws",
        },
        {
            thrownKind: "revoked-proxy",
            errorClass: "object",
            errorMessage: ThrownValueDescriber.UNDESCRIBABLE_VALUE,
            hasStack: false,
            description: "a revoked proxy, which throws on every read, its built-in description included",
        },
        {
            thrownKind: "declared-error",
            errorClass: "SettleDeclaredError",
            errorMessage: "thrown as a class the app declared",
            hasStack: true,
            description: "an error class whose displayName differs from its declared name, named through the container's metadata",
        },
        // Regression: the container's metadata lookup reads a constructor's
        // name in development, which these make throw; the throw came from
        // inside the settlement, so the worker took it for a database outage,
        // waited out its lease, recorded nothing, and the job's own error
        // was lost when another worker failed it unrun.
        {
            thrownKind: "revoked-constructor",
            errorClass: "<anonymous>",
            errorMessage: "[object Object]",
            hasStack: false,
            description: "an object whose constructor is a revoked proxy of a function",
        },
        {
            thrownKind: "throwing-name-constructor",
            errorClass: "<anonymous>",
            errorMessage: "[object Object]",
            hasStack: false,
            description: "an object whose constructor's name getter throws",
        },
    ];

    for (const thrownValue of UNREADABLE_THROWN_VALUES)
    {
        test(`${thrownValue.description}: the failed row names it '${thrownValue.errorClass}' with the describer's message, and the worker takes its next job`, async () =>
        {
            // Describing the failure is the worker's own work: a value it
            // could not describe would crash it, and every worker after it
            // that reserved the same job.
            const harness = await createWorker({ maxJobs: 2 });

            await harness.push("SettleOpaqueThrowJob", "thrown", { thrownKind: thrownValue.thrownKind }, { maxAttempts: 1 });
            await harness.push("NoteJob", "after", { label: "after" });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });

            const [failed] = harness.driver.failedJobs();

            expect(failed?.failure).toEqual({
                kind: JobFailureKind.Failed,
                errorClass: thrownValue.errorClass,
                errorMessage: thrownValue.errorMessage,
                errorStack: thrownValue.hasStack ? expect.stringContaining(thrownValue.errorMessage) : null,
                countAttempt: true,
            });
            expect(harness.notes("after").map((note) => note["label"])).toEqual(["after"]);
            expect(harness.driver.finishedJobs()).toHaveLength(1);
        });
    }

    test("with attempts left, the release carries the describer's text of such a value as its last error", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        await harness.push(
            "SettleOpaqueThrowJob",
            "thrown-retried",
            { thrownKind: "throwing-to-string" },
            { maxAttempts: 2, backoff: { kind: "fixed", everyMs: 0 } }
        );

        expect(await harness.run()).toEqual({ reason: "max-jobs" });
        expect(harness.driver.jobs()).toMatchObject([{ reservedBy: null, lastError: UNREADABLE_OBJECT_TEXT }]);
    });
});

describe("QueueWorker settling: rows a lost worker left", () =>
{
    const LOST_WORKER_ROWS: readonly LostWorkerRow[] = [
        {
            reason: "attempts-used",
            overrides: { attempts: 2, maxAttempts: 3 },
            claimsStart: false,
            failureKind: JobFailureKind.OutcomeUnknown,
            situation: "the lost worker was running the job's last attempt",
        },
        {
            reason: "lease-lost",
            overrides: { onLeaseLost: LeaseLost.Fail },
            claimsStart: false,
            failureKind: JobFailureKind.OutcomeUnknown,
            situation: "the job declares LeaseLost.Fail",
        },
        {
            reason: "run-once-started",
            overrides: { runOnce: true },
            claimsStart: true,
            failureKind: JobFailureKind.OutcomeUnknown,
            situation: "the runOnce job had started on the lost worker",
        },
        {
            reason: "run-once-reclaims-used",
            overrides: { runOnce: true, attempts: 5 },
            claimsStart: false,
            failureKind: JobFailureKind.Failed,
            situation: "the runOnce job never started, and has been reclaimed as often as it may be",
        },
    ];

    for (const lostWorkerRow of LOST_WORKER_ROWS)
    {
        test(`'${lostWorkerRow.reason}' (${lostWorkerRow.situation}): the job fails unrun with JobWorkerLostError, recorded as '${lostWorkerRow.failureKind}', its failed() hook run first`, async () =>
        {
            // Only a runOnce job that never started is known not to have done
            // its work; every other loss may have, which the failure kind
            // tells an operator deciding whether to retry it.
            const harness = await createWorker({ maxJobs: 1 });
            const hookNotesAtFail = countHookNotesAtEachFail(harness, "lost");

            const queued = await leaveWithLostWorker(harness, "LastAttemptJob", "lost", lostWorkerRow.overrides, {
                claimsStart: lostWorkerRow.claimsStart,
            });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });

            const lossMessage = new JobWorkerLostError("LastAttemptJob", lostWorkerRow.reason).message;
            const [failed] = harness.driver.failedJobs();
            const [lossWarning] = await recordsMentioning(harness, lossMessage);

            expect(harness.notes("lost").filter((note) => note["started"] === true)).toEqual([]);
            expect(hookNotesAtFail).toEqual([1]);
            expect(failedHookNotesOf(harness, "lost")).toMatchObject([{
                error: "JobWorkerLostError",
                reason: lostWorkerRow.reason,
                message: lossMessage,
            }]);
            expect(failed?.failure).toEqual({
                kind: lostWorkerRow.failureKind,
                errorClass: "JobWorkerLostError",
                errorMessage: lossMessage,
                errorStack: expect.any(String),
                countAttempt: false,
            });
            // The lost worker's reservation counts; this worker's, which
            // found the job left and never ran it, does not, in the failed
            // row or in the attempt failed() is told of.
            expect(failed?.envelope.attempts).toBe(queued.attempts + 1);
            expect(failedHookNotesOf(harness, "lost").map((note) => note["attempt"])).toEqual([
                lostWorkerRow.overrides.runOnce === true ? 1 : queued.attempts + 1,
            ]);
            expect(lossWarning?.level).toBe(LogLevel.WARN);
            expect(lossWarning?.context["failureKind"]).toBe(lostWorkerRow.failureKind);

            // A reclaimed job that is failed rather than run again is
            // reported once, by its failure, never also as a reclaim.
            expect(await recordsMentioning(harness, "was reclaimed from worker '")).toEqual([]);
        });
    }

    test("a row a lost worker left is still failed when a stop arrives as it is reserved, since putting it back would hide the loss", async () =>
    {
        const harness = await createWorker();
        const hookNotesAtFail = countHookNotesAtEachFail(harness, "lost-at-stop");

        await leaveWithLostWorker(harness, "LastAttemptJob", "lost-at-stop", { attempts: 2, maxAttempts: 3 }, {
            claimsStart: false,
        });

        const reserve = harness.driver.reserve.bind(harness.driver);

        spyOn(harness.driver, "reserve").mockImplementation(async (selection, workerId, lease) =>
        {
            const reservation = await reserve(selection, workerId, lease);

            harness.worker.stop();

            return reservation;
        });

        expect(await harness.run()).toEqual({ reason: "stopped" });
        expect(harness.driver.callsOf("release")).toBe(0);
        expect(hookNotesAtFail).toEqual([1]);
        expect(harness.driver.failedJobs().map((failed) => failed.failure.errorMessage)).toEqual([
            new JobWorkerLostError("LastAttemptJob", "attempts-used").message,
        ]);
    });

    test("an invalid row fails with InvalidJobRowError, runs no failed() hook, and counts toward max-jobs", async () =>
    {
        // Nothing in a row edited out of its domains can be trusted, the
        // payload a hook would read included; and a worker that did not count
        // it could run past --max-jobs on a table full of them.
        const harness = await createWorker({ maxJobs: 1 });
        const invalid = await harness.push("AlwaysFailJob", "invalid");
        const problem = "Its attempts column is outside its domain.";

        harness.driver.markInvalid(invalid.id, problem);

        const next = await harness.push("NoteJob", "next", { label: "next" });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [failed] = harness.driver.failedJobs();
        const expectedMessage = new InvalidJobRowError("database", invalid.id, problem).message;
        const [errorRecord] = await recordsMentioning(harness, expectedMessage);

        expect(failed?.envelope.id).toBe(invalid.id);
        expect(failed?.failure).toEqual({
            kind: JobFailureKind.Failed,
            errorClass: "InvalidJobRowError",
            errorMessage: `Job '${invalid.id}' on queue connection 'database' cannot run. ${problem}`,
            errorStack: null,
            countAttempt: false,
        });
        expect(harness.notes("invalid")).toEqual([]);
        expect(harness.driver.callsOf("renewLease")).toBe(0);
        expect(errorRecord?.level).toBe(LogLevel.ERROR);
        expect(errorRecord?.context).toEqual({ worker: InProcessQueueWorker.WORKER_ID, jobId: invalid.id });
        expect(harness.notes("next")).toEqual([]);
        expect(harness.driver.jobs()).toMatchObject([{ envelope: { id: next.id }, reservedBy: null }]);
    });

    test("an invalid row is failed while its lease is kept, under a settlement's deadline, and its lease is let go once it has moved", async () =>
    {
        // Moving the row can wait out a database outage for up to one
        // lease, so the lease must be renewed meanwhile, and a main thread
        // blocked through it caught by the deadline, as for every
        // settlement.
        const harness = await createWorker({ maxJobs: 1 });
        const invalid = await harness.push("AlwaysFailJob", "invalid-kept");
        const thread = (): ReturnType<typeof harness.threads.latest> => harness.threads.latest();
        let instructionsAtFail: readonly string[] = [];
        const recordFailure = harness.driver.fail.bind(harness.driver);

        harness.driver.markInvalid(invalid.id, "Its attempts column is outside its domain.");
        spyOn(harness.driver, "fail").mockImplementation(async (lease, failure) =>
        {
            await InProcessLeaseThread.afterPendingReports();
            instructionsAtFail = thread().instructions.map((instruction) => instruction.type);

            return await recordFailure(lease, failure);
        });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });
        expect(instructionsAtFail).toEqual(["renew"]);
        expect(thread().instructionsOf("renew")).toEqual([{
            type: "renew",
            lease: { jobId: invalid.id, workerId: InProcessQueueWorker.WORKER_ID },
            jobName: QueueWorker.UNRUNNABLE_ROW_JOB_NAME,
            deadline: { phase: "settlement", inMs: WORKER_LEASE_MS },
        }]);
        expect(thread().instructions.map((instruction) => instruction.type)).toEqual(["renew", "stop", "close"]);
        expect(harness.driver.failedJobs().map((failed) => failed.envelope.id)).toEqual([invalid.id]);
    });

    test("an invalid row whose fail() finds it reclaimed by another worker records nothing, and says so", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });
        const invalid = await harness.push("AlwaysFailJob", "invalid-lost");

        harness.driver.markInvalid(invalid.id, "Its attempts column is outside its domain.");
        reclaimBeforeFail(harness);

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [warning] = await recordsMentioning(harness, "An unrunnable job row was reclaimed by another worker");

        expect(warning?.level).toBe(LogLevel.WARN);
        expect(warning?.context).toEqual({ worker: InProcessQueueWorker.WORKER_ID, jobId: invalid.id });
        expect(harness.driver.failedJobs()).toEqual([]);
        expect(harness.driver.jobs()).toMatchObject([{ envelope: { id: invalid.id }, reservedBy: RESCUER_WORKER_ID }]);
    });
});

describe("QueueWorker settling: reclaims are logged", () =>
{
    test("a job reclaimed under LeaseLost.Retry logs one warning naming its attempt and the worker that lost it, before it runs again", async () =>
    {
        // Under the default LeaseLost.Retry a reclaim would otherwise leave no
        // trace, though the earlier attempt may have done part of its work.
        const harness = await createWorker({ maxJobs: 1 });
        const queued = await leaveWithLostWorker(harness, "NoteJob", "reclaimed", {}, { claimsStart: false });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const records = await harness.queueRecords();
        const reclaimWarnings = records.filter((record) => record.message.includes("was reclaimed from worker '"));
        const reclaimIndex = records.findIndex((record) => record.message.includes("was reclaimed from worker '"));
        const startedIndex = records.findIndex((record) => record.message === "Job 'NoteJob' started.");

        expect(reclaimWarnings).toHaveLength(1);
        expect(reclaimWarnings[0]?.level).toBe(LogLevel.WARN);
        expect(reclaimWarnings[0]?.message).toContain("the job runs again as attempt 2 of 3.");
        expect(reclaimWarnings[0]?.context).toMatchObject({
            jobId: queued.id,
            attempt: 2,
            previousOwner: LOST_WORKER_ID,
        });
        expect(reclaimIndex).toBeGreaterThanOrEqual(0);
        expect(startedIndex).toBeGreaterThan(reclaimIndex);
        expect(harness.notes("reclaimed").map((note) => note["attempt"])).toEqual([2]);
    });

    test("a reclaimed runOnce job that never started says so, and runs as its one run", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        await leaveWithLostWorker(harness, "NoteJob", "reclaimed-once", { runOnce: true }, { claimsStart: false });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const reclaimWarnings = await recordsMentioning(harness, "was reclaimed from worker '");

        expect(reclaimWarnings).toHaveLength(1);
        expect(reclaimWarnings[0]?.message).toContain("It had not started there, so this is its one run.");
        expect(reclaimWarnings[0]?.message).not.toContain("runs again as attempt");
        expect(reclaimWarnings[0]?.context).toMatchObject({ attempt: 1, previousOwner: LOST_WORKER_ID });
        expect(harness.notes("reclaimed-once").map((note) => note["attempt"])).toEqual([1]);
        expect(harness.driver.finishedJobs()).toHaveLength(1);
    });
});

describe("QueueWorker settling: a job this worker left unsettled and reclaims itself", () =>
{
    test("the reclaim warning says it was this worker, how long ago it left the job, and why, rather than blame a crashed worker", async () =>
    {
        // A lease no longer than the first backoff gives up at the first
        // failure, so the job is left reserved by this worker until its
        // lease lapses, and this same worker is the one that reclaims it.
        const harness = await createWorker({ maxJobs: 2, leaseMs: QueueWorker.OUTAGE_BACKOFF_FROM_MS });
        const queued = await harness.push("NoteJob", "self-reclaimed", { label: "self-reclaimed" });

        harness.driver.failNext("finish", new Error(OUTAGE_MESSAGE), 1);
        lapseHeldLeasesBeforeReservation(harness, 2);

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [reclaim] = await recordsMentioning(harness, "was reclaimed by this worker, which held it before");

        expect(reclaim?.level).toBe(LogLevel.WARN);
        expect(reclaim?.message).toMatch(new RegExp(
            "^Job 'NoteJob' was reclaimed by this worker, which held it before and left it unsettled until its lease " +
            "lapsed\\. This worker left the job \\d+ ms ago, because it could not record in the " +
            "queue that job 'NoteJob' finished within 1000 ms, and gave up after 1 failed try: " +
            "the database could not be reached\\. Its earlier attempt may have done some of its work, and the job " +
            "runs again as attempt 2 of 3\\.$"
        ));
        expect(reclaim?.context).toMatchObject({
            jobId: queued.id,
            attempt: 2,
            maxAttempts: 3,
            previousOwner: InProcessQueueWorker.WORKER_ID,
            leftUnsettledMsAgo: expect.any(Number),
        });
        expect(await recordsMentioning(harness, "was reclaimed from worker '")).toEqual([]);
        expect(await recordsMentioning(harness, "usually because that worker crashed")).toEqual([]);
        expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);
    });

    test("a job a renewal reported lost while it ran, then reclaimed by this worker, names that as the reason", async () =>
    {
        // Its first run is stopped by the lost lease long before its sleep
        // ends; its second, the reclaim, sleeps the whole of it.
        const harness = await createWorker({ maxJobs: 2 });
        const queued = await harness.push("LifeSignalJob", "lost-then-own", { sleepMs: 300 });

        lapseHeldLeasesBeforeReservation(harness, 2);

        const ending = harness.run();

        await waitUntil(
            () => harness.notes("lost-then-own").some((note) => note["started"] === true),
            "the job started"
        );
        await InProcessLeaseThread.afterPendingReports();
        harness.threads.renewer.answerNext("lease-lost");
        await harness.threads.advance(Math.max(1, Math.floor(harness.settings.leaseMs / 3)));

        expect(await ending).toEqual({ reason: "max-jobs" });

        const [reclaim] = await recordsMentioning(harness, "was reclaimed by this worker, which held it before");

        expect(reclaim?.message).toContain(
            "because a renewal of its lease changed nothing while the job ran, since the lease had lapsed or another " +
            "worker held the job, so the worker stopped the job and recorded nothing for it."
        );
        expect(reclaim?.context).toMatchObject({ jobId: queued.id, previousOwner: InProcessQueueWorker.WORKER_ID });
    });

    test(`the worker remembers why it left only its last ${QueueWorker.REMEMBERED_UNSETTLED_JOBS} jobs: the one before them is reclaimed with no reason, the next with its own`, async () =>
    {
        const leftCount = QueueWorker.REMEMBERED_UNSETTLED_JOBS + 1;
        const harness = await createWorker({ maxJobs: leftCount + 2, leaseMs: QueueWorker.OUTAGE_BACKOFF_FROM_MS });
        const queued: QueuedJobEnvelope[] = [];

        for (let jobIndex = 0; jobIndex < leftCount; jobIndex += 1)
        {
            queued.push(await harness.push("NoteJob", `left-${jobIndex}`, { label: `left-${jobIndex}` }));
        }

        harness.driver.failNext("finish", new Error(OUTAGE_MESSAGE), leftCount);
        lapseHeldLeasesBeforeReservation(harness, leftCount + 1);

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const reclaims = await recordsMentioning(harness, "was reclaimed by this worker, which held it before");

        expect(reclaims.map((record) => record.context["jobId"])).toEqual([queued[0]?.id, queued[1]?.id]);
        expect(reclaims[0]?.message).toContain(
            "This worker no longer has a record of why it left the job, since it keeps the reasons for only the last " +
            `${QueueWorker.REMEMBERED_UNSETTLED_JOBS} jobs it left.`
        );
        expect(reclaims[0]?.context["leftUnsettledBecause"]).toBeUndefined();
        expect(reclaims[1]?.message).toContain("because it could not record in the queue that job 'NoteJob' finished");
        expect(reclaims[1]?.context["leftUnsettledBecause"]).toEqual(expect.any(String));
    });

    test("a reclaim by another worker names that worker, and says nothing about this worker leaving the job", async () =>
    {
        const harness = await createWorker({ maxJobs: 1 });

        await leaveWithLostWorker(harness, "NoteJob", "other-worker", {}, { claimsStart: false });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [reclaim] = await recordsMentioning(harness, "was reclaimed from worker '");

        expect(reclaim?.message).toContain(
            `was reclaimed from worker '${LOST_WORKER_ID}', whose lease on it lapsed before the job settled, usually ` +
            "because that worker crashed or was killed."
        );
        expect(reclaim?.context).toMatchObject({ previousOwner: LOST_WORKER_ID, maxAttempts: 3, previousError: null });
        expect(await recordsMentioning(harness, "was reclaimed by this worker")).toEqual([]);
    });
});

describe("QueueWorker settling: what the Queue channel's lines say about each job", () =>
{
    test("the job runtime's failure reports name the worker running the attempt, beside the job, its attempt, queue and connection", async () =>
    {
        // Several workers share one log file, so a report that named no
        // worker could not be traced to the process that ran the job.
        const harness = await createWorker({ maxJobs: 1 });
        const queued = await harness.push("FailTwiceJob", "reported", {}, { backoff: { kind: "fixed", everyMs: 0 } });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const [report] = await recordsMentioning(harness, "Job 'FailTwiceJob' failed on attempt 1 of 3, so it will be retried");

        expect(report?.level).toBe(LogLevel.WARN);
        expect(report?.context).toMatchObject({
            job: "FailTwiceJob",
            jobId: queued.id,
            attempt: 1,
            maxAttempts: 3,
            queue: "default",
            connection: "database",
            worker: InProcessQueueWorker.WORKER_ID,
        });
    });

    test("each attempt's started line is at debug and its finished line at info, both naming the job, its id, attempt and the same wait, and none carrying the payload", async () =>
    {
        // waitMs is how long the job waited for its first worker, the same on
        // every attempt: a worker that measured it again from the retry's
        // time would report a retried job as having barely waited. Payloads
        // can hold personal data, so no line carries one.
        const harness = await createWorker({ maxJobs: 3 });
        const payloadText = "payload-text-no-log-line-carries";
        const queued = await harness.push(
            "FailTwiceJob",
            "logged",
            { secret: payloadText },
            { backoff: { kind: "fixed", everyMs: 0 } }
        );

        Clock.travel(Duration.ofMilliseconds(2_500));

        expect(await harness.run()).toEqual({ reason: "max-jobs" });

        const records = await harness.queueRecords();
        const startedRecords = records.filter((record) => record.message === "Job 'FailTwiceJob' started.");
        const finishedRecords = records.filter((record) => record.message === "Job 'FailTwiceJob' finished.");
        const jobFields = {
            worker: InProcessQueueWorker.WORKER_ID,
            job: "FailTwiceJob",
            jobId: queued.id,
            queue: "default",
            waitMs: 2_500,
        };

        expect(startedRecords.map((record) => record.level)).toEqual([LogLevel.DEBUG, LogLevel.DEBUG, LogLevel.DEBUG]);
        expect(startedRecords.map((record) => record.context)).toEqual([
            { ...jobFields, attempt: 1 },
            { ...jobFields, attempt: 2 },
            { ...jobFields, attempt: 3 },
        ]);
        expect(finishedRecords).toHaveLength(1);
        expect(finishedRecords[0]?.level).toBe(LogLevel.INFO);
        expect(finishedRecords[0]?.context).toEqual({ ...jobFields, attempt: 3, durationMs: expect.any(Number) });
        expect(finishedRecords[0]?.context["durationMs"]).toBeGreaterThanOrEqual(0);

        // A job reserved for the first time was reclaimed from no one.
        expect(records.filter((record) => record.message.includes("was reclaimed from worker '"))).toEqual([]);

        for (const record of records)
        {
            const recorded = JSON.stringify({ message: record.message, context: record.context, extra: record.extra });

            expect(recorded).not.toContain(payloadText);
            expect(recorded).not.toContain(harness.noteFile("logged"));
        }
    });
});
