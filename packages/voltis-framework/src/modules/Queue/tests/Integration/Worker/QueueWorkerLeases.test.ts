import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import type { JobAttemptRequest } from "#voltis/modules/Job/Types/JobAttemptRequest";
import type { JobAttemptResult } from "#voltis/modules/Job/Types/JobAttemptResult";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { JobFailureKind } from "#voltis/modules/Queue/Enums/JobFailureKind";
import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { QueueSelection } from "#voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "#voltis/modules/Queue/Types/ReservationResult";
import type { LeaseThreadInstruction, LeaseThreadReport } from "#voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import { QueueWorker } from "#voltis/modules/Queue/Worker/QueueWorker";
import type { QueueWorkerEnding } from "#voltis/modules/Queue/Worker/Types/QueueWorkerEnding";
import { waitUntil } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { InProcessLeaseThread } from "#voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessQueueWorker } from "#voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";
import type { ProbeNote } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * What a queue worker does with the lease on the job it runs, driven
 * in-process: a real worker over a memory store, a real job kernel over the
 * queue's live fixture, and a real lease thread whose renewals a case
 * scripts and whose clock it moves by hand. The store's leases follow the
 * framework clock, which every case freezes, so a lease lapses only when a
 * case moves the clock past it.
 *
 * A lease is the worker's only claim on a job. Once it is lost, the worker
 * that reclaims the job decides whether it runs again or fails, so this
 * worker must stop the job, settle nothing, and run no `failed()` hook for
 * a failure that may not be final. And a lease is kept only while its job
 * runs: renewals that went on after a job the worker gave up on would keep
 * its row from ever being reclaimed.
 */

const START = Instant.fromIso("2026-11-12T09:00:00.000Z");

const EVERY_QUEUE: QueueSelection = { kind: "every-queue" };

/** The id of a worker that reserved a job and was then lost, as a crashed process is. */
const LOST_WORKER_ID = "lost-host:7:0197deadbeef";

/** A store that cannot be reached for a while, which the worker waits out rather than ends on. */
class StoreUnreachableError extends Error
{
    public static readonly displayName: string = "StoreUnreachableError";

    public constructor()
    {
        super("the queue's store cannot be reached");
        this.name = "StoreUnreachableError";
    }
}

/** The worker held on an attempt whose outcome is decided, until the case lets it hear it. */
type AttemptResultHold = {
    readonly reached: Promise<void>;
    readonly release: () => void;
};

/** A close the worker sent its lease thread, held back until the case lets it through. */
type HeldBackClose = {
    readonly forward: () => Promise<void>;
};

/** A worker started with nothing queued, its lease thread's close held back. */
type StartedWorker = {
    readonly ending: Promise<QueueWorkerEnding>;
    readonly thread: InProcessLeaseThread;
    readonly close: HeldBackClose;
};

/** The interval a lease thread renews at, and the main thread too once the thread has died: a third of the lease. */
function renewalIntervalOf(harness: InProcessQueueWorker): number
{
    return Math.max(1, Math.floor(harness.settings.leaseMs / 3));
}

/**
 * Waits until a note in the file named `noteName` matches, then until the
 * instructions the worker sent meanwhile have reached its lease thread, and
 * hands the note back.
 */
async function noteMatching(
    harness: InProcessQueueWorker,
    noteName: string,
    isWanted: (note: ProbeNote) => boolean,
    description: string
): Promise<ProbeNote>
{
    await waitUntil(() => harness.notes(noteName).some(isWanted), description);
    await InProcessLeaseThread.afterPendingReports();

    return harness.notes(noteName).find(isWanted) as ProbeNote;
}

/** The `failed()` hooks a fixture job noted running, in order. */
function hookNotesOf(harness: InProcessQueueWorker, noteName: string): readonly ProbeNote[]
{
    return harness.notes(noteName).filter((note) => note["hook"] === "failed");
}

/** The messages the worker logged on the `Queue` channel at `level`. */
async function messagesAt(harness: InProcessQueueWorker, level: LogLevel): Promise<readonly string[]>
{
    return (await harness.queueRecords(level)).map((record) => record.message);
}

/**
 * Holds the worker on its next attempt's result: the attempt has ended and
 * its outcome is decided, but the worker has not yet heard it, as when the
 * job's exception chain waits on I/O of its own. Whatever reaches the worker
 * meanwhile, a report from the lease thread or the clock moving on, comes
 * between the attempt's end and the worker settling it.
 */
function holdNextAttemptResult(harness: InProcessQueueWorker): AttemptResultHold
{
    const runThroughKernel = harness.kernel.runAttempt.bind(harness.kernel);
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();

    spyOn(harness.kernel, "runAttempt").mockImplementationOnce(async (request: JobAttemptRequest): Promise<JobAttemptResult> =>
    {
        const result = await runThroughKernel(request);

        reached.resolve();
        await released.promise;

        return result;
    });

    return {
        reached: reached.promise,
        release: () =>
        {
            released.resolve();
        },
    };
}

/**
 * Holds back the close the worker sends its lease thread as it ends, so a
 * case reads the thread as the job's own ending left it, before the close
 * clears whatever is left.
 */
function holdBackClose(thread: InProcessLeaseThread): HeldBackClose
{
    const postToThread = thread.postMessage.bind(thread);
    const heldBack: LeaseThreadInstruction[] = [];
    const postSpy = spyOn(thread, "postMessage").mockImplementation((instruction: LeaseThreadInstruction): void =>
    {
        if (instruction.type === "close")
        {
            heldBack.push(instruction);

            return;
        }

        postToThread(instruction);
    });

    return {
        forward: async () =>
        {
            postSpy.mockRestore();

            for (const instruction of heldBack)
            {
                thread.postMessage(instruction);
            }

            await thread.exited;
        },
    };
}

/**
 * Starts the worker with nothing queued and holds back its lease thread's
 * close, so the job a case queues next is the first the worker takes.
 */
async function startHoldingClose(harness: InProcessQueueWorker): Promise<StartedWorker>
{
    const ending = harness.run();

    await harness.whenTakingJobs();

    const thread = harness.threads.latest();

    return { ending: ending, thread: thread, close: holdBackClose(thread) };
}

/** Waits until the worker, done with the jobs before, has looked for another `times` more times. */
async function untilWorkerLooksAgain(harness: InProcessQueueWorker, reservationsBefore: number, times: number = 1): Promise<void>
{
    await waitUntil(
        () => harness.driver.callsOf("reserve") >= reservationsBefore + times,
        "the worker looked for its next job"
    );
    await InProcessLeaseThread.afterPendingReports();
}

/**
 * The thread holds no timer for the job any more, neither its renewals nor
 * a deadline, and moving its clock on by three renewal intervals renews
 * nothing.
 */
async function expectNothingKeptOnThread(harness: InProcessQueueWorker): Promise<void>
{
    await InProcessLeaseThread.afterPendingReports();

    expect(harness.threads.timers.active()).toEqual([]);

    const renewalsBefore = harness.threads.renewer.renewals.length;

    for (let interval = 0; interval < 3; interval += 1)
    {
        await harness.threads.advance(renewalIntervalOf(harness));
    }

    expect(harness.threads.renewer.renewals.length).toBe(renewalsBefore);
}

/**
 * Moves the thread's clock on to its next renewal, once the instructions
 * the worker has sent have reached it: the worker's main thread can send
 * several between two turns of the event loop, while the job runs, and a
 * thread that has not yet heard the `renew` has no renewal to make.
 */
async function advanceToNextRenewal(harness: InProcessQueueWorker): Promise<void>
{
    await InProcessLeaseThread.afterPendingReports();
    await harness.threads.advance(renewalIntervalOf(harness));
}

/**
 * Makes the thread's next renewal answer `lease-lost`, as one finding the
 * job's lease lapsed or its row reclaimed does, and moves the thread's
 * clock to it.
 */
async function loseLeaseOnThread(harness: InProcessQueueWorker): Promise<void>
{
    harness.threads.renewer.answerNext("lease-lost");
    await advanceToNextRenewal(harness);
}

/** Moves the framework clock, which the store's leases follow, on by `milliseconds`. */
function travel(milliseconds: number): void
{
    Clock.travel(Duration.ofMilliseconds(milliseconds));
}

/** Reserves the oldest job as a worker that is then lost would, and lets its lease lapse. */
async function leaveReservedByLostWorker(harness: InProcessQueueWorker): Promise<void>
{
    const reservation = await harness.driver.reserve(EVERY_QUEUE, LOST_WORKER_ID, Duration.ofMilliseconds(harness.settings.leaseMs));

    expect(reservation.outcome).toBe("reserved");
    travel(harness.settings.leaseMs);
}

/** One job the store holds, as a case reads it: who holds it, its attempts and whether it started. */
type HeldJobView = {
    readonly reservedBy: string | null;
    readonly attempts: number;
    readonly hasStarted: boolean;
};

/** The jobs the store holds, oldest first. */
function heldJobsOf(harness: InProcessQueueWorker): readonly HeldJobView[]
{
    return harness.driver.jobs().map((held): HeldJobView => ({
        reservedBy: held.reservedBy,
        attempts: held.envelope.attempts,
        hasStarted: held.hasStarted,
    }));
}

/** How many times each of the verbs that settle a job was called. */
function settlementCallsOf(harness: InProcessQueueWorker): Readonly<Record<string, number>>
{
    return {
        finish: harness.driver.callsOf("finish"),
        release: harness.driver.callsOf("release"),
        fail: harness.driver.callsOf("fail"),
        drop: harness.driver.callsOf("drop"),
    };
}

const NOTHING_SETTLED = { finish: 0, release: 0, fail: 0, drop: 0 } as const;

/** A second worker over the same store, which takes one job and ends: the worker that reclaims a lost job. */
async function reclaimingWorkerOver(harness: InProcessQueueWorker): Promise<InProcessQueueWorker>
{
    return await InProcessQueueWorker.create({ leaseMs: harness.settings.leaseMs, driver: harness.driver, maxJobs: 1 });
}

/** Waits for `promise`, or answers `still-running` after `ceilingMs`, so a case that should end never hangs the file. */
async function settledWithin<ValueType>(promise: Promise<ValueType>, ceilingMs: number): Promise<ValueType | "still-running">
{
    return await Promise.race([promise, Bun.sleep(ceilingMs).then((): "still-running" => "still-running")]);
}

beforeEach(() =>
{
    Clock.bind(new FrozenClock(START));
});

afterEach(async () =>
{
    await InProcessQueueWorker.removeAll();
    mock.restore();
    Clock.bind(new SystemClock());
});

describe("QueueWorker and the leases it keeps", () =>
{
    describe("the lease thread it starts", () =>
    {
        test("starts its lease thread with its own lease and its blockedThreadGrace, so the thread kills a blocked worker at the grace the app configured", async () =>
        {
            const harness = await InProcessQueueWorker.create({ leaseMs: 3_000, blockedThreadGraceMs: 7_000 });
            const ending = harness.run();

            await harness.whenTakingJobs();

            expect(harness.threads.latest().parts.start).toMatchObject({ leaseMs: 3_000, blockedThreadGraceMs: 7_000 });

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
        });
    });

    describe("losing a lease", () =>
    {
        test("a renewal answering lease-lost aborts the running job's signal, settles nothing, and does not give the attempt back as a drain would", async () =>
        {
            // Another worker may hold the job now. Putting it back on its
            // queue would let a third worker take it while that one runs it,
            // and giving the attempt back would hide an attempt that ran.
            const harness = await InProcessQueueWorker.create();
            const queued = await harness.push("SleepJob", "lost", { sleepMs: 2_000 });
            const ending = harness.run();

            await noteMatching(harness, "lost", (note) => note["started"] === true, "the job started");

            const reservationsBefore = harness.driver.callsOf("reserve");

            await loseLeaseOnThread(harness);

            const woken = await noteMatching(harness, "lost", (note) => note["aborted"] !== undefined, "the job woke");

            expect(woken["aborted"]).toBe(true);

            await untilWorkerLooksAgain(harness, reservationsBefore);

            expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
            expect(harness.driver.jobs().map((held) => held.envelope.id)).toEqual([queued.id]);
            expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);

            const warnings = await messagesAt(harness, LogLevel.WARN);

            expect(warnings).toContain("Job 'SleepJob' was stopped: its lease had lapsed or another worker holds it, so another worker may run it.");
            expect(warnings.some((message) => message.includes("was stopped by the worker's drain"))).toBe(false);

            // The renewal that found the lease lost let go of it on the thread.
            await expectNothingKeptOnThread(harness);

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
        });

        test("a loss heard just after the drain's abort leaves the drain's cause standing, so the job goes back with its attempt given back", async () =>
        {
            // The drain aborted first, so its decision stands: the attempt
            // was stopped by the drain, and the store still has the job
            // reserved by this worker, so the release goes through.
            const harness = await InProcessQueueWorker.create();

            await harness.push("SleepJob", "drained", { sleepMs: 2_000 });

            const ending = harness.run();

            await noteMatching(harness, "drained", (note) => note["started"] === true, "the job started");

            // This listener hears the report before the keeper does, in the
            // same turn of the event loop, so the drain's abort comes first
            // and the loss follows at once.
            harness.threads.latest().prependListener("message", (report: LeaseThreadReport) =>
            {
                if (report.type === "lease-lost")
                {
                    harness.worker.stopNow();
                }
            });

            await loseLeaseOnThread(harness);

            expect(await ending).toEqual({ reason: "stopped" });
            expect(settlementCallsOf(harness)).toEqual({ ...NOTHING_SETTLED, release: 1 });
            expect(heldJobsOf(harness)).toEqual([{ reservedBy: null, attempts: 0, hasStarted: false }]);

            const warnings = await messagesAt(harness, LogLevel.WARN);

            expect(warnings.some((message) => message.includes("was stopped by the worker's drain"))).toBe(true);
            expect(warnings.some((message) => message.includes("its lease had lapsed or another worker holds it, so another worker may run it"))).toBe(false);
        });

        describe("a failure after the lease was lost runs no failed() hook here", () =>
        {
            test("regression: a job its handler fails with attempts left, whose lease lapsed before the thread reported it, runs no hook and records nothing, and the reclaiming worker runs it again to the end", async () =>
            {
                // Only the fenced renewal before the hook can tell that the
                // lease has lapsed: the thread has reported no loss. Without
                // that renewal, failed() ran on this worker for a job the
                // reclaiming worker then finished.
                const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
                const hold = holdNextAttemptResult(harness);
                const started = await startHoldingClose(harness);

                await harness.push("FailsWhileLeaseLostJob", "lapsed", { spinMs: 0 });
                await hold.reached;
                travel(harness.settings.leaseMs);
                hold.release();

                expect(await started.ending).toEqual({ reason: "max-jobs" });
                expect(hookNotesOf(harness, "lapsed")).toEqual([]);
                expect(harness.driver.callsOf("renewLease")).toBe(1);
                expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
                expect(harness.driver.failedJobs()).toEqual([]);
                expect(harness.threads.latest().reports.some((report) => report.type === "lease-lost")).toBe(false);
                expect((await messagesAt(harness, LogLevel.WARN)).some((message) =>
                    message.startsWith("Job 'FailsWhileLeaseLostJob' was about to be failed, but its lease had been lost")
                )).toBe(true);
                await expectNothingKeptOnThread(harness);
                await started.close.forward();

                const rescuer = await reclaimingWorkerOver(harness);

                expect(await rescuer.run()).toEqual({ reason: "max-jobs" });
                expect(harness.notes("lapsed").filter((note) => note["finished"] === true).map((note) => note["attempt"])).toEqual([2]);
                expect(harness.driver.finishedJobs()).toHaveLength(1);
                expect(harness.driver.failedJobs()).toEqual([]);
                expect(hookNotesOf(harness, "lapsed")).toEqual([]);
            });

            test("a lease a millisecond short of its end is confirmed by the fenced renewal, and the hook runs and the failure is recorded", async () =>
            {
                // The control for the case above: the same set-up, the lease
                // still live, so what stops the hook there is the lapse.
                const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
                const hold = holdNextAttemptResult(harness);

                await harness.push("FailsWhileLeaseLostJob", "live", { spinMs: 0 });

                const ending = harness.run();

                await hold.reached;
                travel(harness.settings.leaseMs - 1);
                hold.release();

                expect(await ending).toEqual({ reason: "max-jobs" });
                expect(hookNotesOf(harness, "live").map((note) => note["error"])).toEqual(["fails on its first attempt"]);
                expect(harness.driver.callsOf("renewLease")).toBe(1);
                expect(harness.driver.failedJobs().map((failed) => failed.failure.kind)).toEqual([JobFailureKind.Failed]);
            });

            test("regression: once the thread has reported the lease lost, a failing job's hook is skipped without a renewal round trip", async () =>
            {
                // The report reached the worker while the attempt's outcome
                // was being decided. The store still has the job reserved by
                // this worker, so a round trip would confirm a lease the
                // thread has already found lost.
                const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
                const hold = holdNextAttemptResult(harness);
                const started = await startHoldingClose(harness);

                await harness.push("FailsWhileLeaseLostJob", "reported", { spinMs: 0 });
                await hold.reached;
                await loseLeaseOnThread(harness);
                hold.release();

                expect(await started.ending).toEqual({ reason: "max-jobs" });
                expect(harness.driver.callsOf("renewLease")).toBe(0);
                expect(hookNotesOf(harness, "reported")).toEqual([]);
                expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
                expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);
                expect((await messagesAt(harness, LogLevel.WARN)).some((message) =>
                    message.startsWith("Job 'FailsWhileLeaseLostJob' was about to be failed, but its lease had been lost")
                )).toBe(true);
                await expectNothingKeptOnThread(harness);
                await started.close.forward();
            });

            test("once the loss is known, a store that cannot be reached is not waited on before the hook is skipped", async () =>
            {
                // A round trip would back off through the outage for up to a
                // lease, holding the worker for a job it no longer holds.
                const harness = await InProcessQueueWorker.create({ maxJobs: 1, leaseMs: 3_000 });
                const hold = holdNextAttemptResult(harness);

                await harness.push("FailsWhileLeaseLostJob", "outage", { spinMs: 0 });

                const ending = harness.run();

                await hold.reached;
                await loseLeaseOnThread(harness);
                harness.driver.failNext("renewLease", new StoreUnreachableError(), Infinity);

                const releasedAtMs = performance.now();

                hold.release();

                expect(await ending).toEqual({ reason: "max-jobs" });
                expect(performance.now() - releasedAtMs).toBeLessThan(QueueWorker.OUTAGE_BACKOFF_FROM_MS);
                expect(harness.driver.callsOf("renewLease")).toBe(0);
                expect(hookNotesOf(harness, "outage")).toEqual([]);
                expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
                expect((await messagesAt(harness, LogLevel.WARN)).some((message) =>
                    message.includes("is still reserved by this worker before running its failed() hook. It tries again")
                )).toBe(false);
                expect((await messagesAt(harness, LogLevel.ERROR)).some((message) => message.includes("gives up on the job"))).toBe(false);
            });

            test("a lease check that gives up during an outage runs no hook and records nothing, leaving the job to the worker that reclaims it once its lease lapses", async () =>
            {
                // A lease of a second leaves no room for the outage backoff's
                // first wait, so the check gives up at its first failure.
                const harness = await InProcessQueueWorker.create({ maxJobs: 1, leaseMs: 1_000 });

                await harness.push("AlwaysFailJob", "gave-up", {}, { maxAttempts: 1 });
                harness.driver.failNext("renewLease", new StoreUnreachableError(), Infinity);

                expect(await harness.run()).toEqual({ reason: "max-jobs" });
                expect(harness.driver.callsOf("renewLease")).toBe(1);
                expect(hookNotesOf(harness, "gave-up")).toEqual([]);
                expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
                expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);
                expect((await messagesAt(harness, LogLevel.ERROR)).some((message) =>
                    message.includes(
                        "The worker could not confirm that job 'AlwaysFailJob' is still reserved by this worker before " +
                        "running its failed() hook within 1000 ms of its first try, after 1 failed try, so it gives up " +
                        "on the job and records nothing for it."
                    )
                )).toBe(true);

                harness.driver.stopFailing("renewLease");
                travel(harness.settings.leaseMs);

                const rescuer = await reclaimingWorkerOver(harness);

                expect(await rescuer.run()).toEqual({ reason: "max-jobs" });
                expect(hookNotesOf(harness, "gave-up").map((note) => note["error"])).toEqual([
                    "The worker running the last attempt of job 'AlwaysFailJob' was lost before the attempt finished, so " +
                    "the job may have done its work. It has no attempts left.",
                ]);
                expect(harness.driver.failedJobs().map((failed) => failed.failure.kind)).toEqual([JobFailureKind.OutcomeUnknown]);
            });
        });

        describe("the same check guards a job failed without running", () =>
        {
            test("a row a lost worker left, whose lease lapses before its fenced renewal, is not failed here, and its hook does not run", async () =>
            {
                const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
                const renewThroughStore = harness.driver.renewLease.bind(harness.driver);

                // This worker's own lease runs out just as the renewal reaches the store.
                spyOn(harness.driver, "renewLease").mockImplementationOnce(async (lease: JobLease, duration: Duration) =>
                {
                    travel(harness.settings.leaseMs);

                    return await renewThroughStore(lease, duration);
                });

                const started = await startHoldingClose(harness);

                // Both happen before the idle worker looks for a job again,
                // which only its poll timer makes it do.
                await harness.push("AlwaysFailJob", "left", {}, { maxAttempts: 1 });
                await leaveReservedByLostWorker(harness);

                expect(await started.ending).toEqual({ reason: "max-jobs" });
                expect(harness.driver.callsOf("renewLease")).toBe(1);
                expect(hookNotesOf(harness, "left")).toEqual([]);
                expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
                expect(harness.driver.failedJobs()).toEqual([]);
                expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 2, hasStarted: false }]);
                await expectNothingKeptOnThread(harness);
                await started.close.forward();
            });

            test("a started runOnce job stopped by a drain, its loss heard in the same turn, is not failed as outcome-unknown, and its hook does not run", async () =>
            {
                // A drain fails a started runOnce job, since its outcome is
                // unknown; but once its lease is lost, the worker that
                // reclaims the job decides whether it fails.
                const harness = await InProcessQueueWorker.create();

                await harness.push("StubbornSleepJob", "run-once", { sleepMs: 150 }, { runOnce: true });

                const ending = harness.run();

                await noteMatching(harness, "run-once", (note) => note["started"] === true, "the job started");
                harness.threads.latest().prependListener("message", (report: LeaseThreadReport) =>
                {
                    if (report.type === "lease-lost")
                    {
                        harness.worker.stopNow();
                    }
                });
                await loseLeaseOnThread(harness);

                expect(await ending).toEqual({ reason: "stopped" });
                expect(harness.driver.callsOf("claimStart")).toBe(1);
                expect(harness.driver.callsOf("renewLease")).toBe(0);
                expect(hookNotesOf(harness, "run-once")).toEqual([]);
                expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
                expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: true }]);
            });
        });

        describe("failed() runs at least once", () =>
        {
            test("when a failure cannot be recorded after its hook ran, the worker that reclaims the job fails it unrun and runs the hook again, with JobWorkerLostError", async () =>
            {
                // Recording the failure before the hook would lose the hook to
                // a crash between the two; this order can only run it twice.
                const harness = await InProcessQueueWorker.create({ maxJobs: 1, leaseMs: 1_000 });

                await harness.push("AlwaysFailJob", "twice", {}, { maxAttempts: 1 });
                harness.driver.failNext("fail", new StoreUnreachableError(), Infinity);

                expect(await harness.run()).toEqual({ reason: "max-jobs" });
                expect(hookNotesOf(harness, "twice").map((note) => note["error"])).toEqual(["always fails"]);
                expect(harness.driver.failedJobs()).toEqual([]);
                expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);

                harness.driver.stopFailing("fail");
                travel(harness.settings.leaseMs);

                const rescuer = await reclaimingWorkerOver(harness);

                expect(await rescuer.run()).toEqual({ reason: "max-jobs" });
                expect(hookNotesOf(harness, "twice").map((note) => note["error"])).toEqual([
                    "always fails",
                    "The worker running the last attempt of job 'AlwaysFailJob' was lost before the attempt finished, so " +
                    "the job may have done its work. It has no attempts left.",
                ]);
                expect(harness.driver.failedJobs().map((failed) => [failed.failure.kind, failed.failure.errorClass])).toEqual([
                    [JobFailureKind.OutcomeUnknown, "JobWorkerLostError"],
                ]);
            });

            test("when attempts remain, the worker that reclaims the job runs it again instead, so the hook ran once and the job finished", async () =>
            {
                const harness = await InProcessQueueWorker.create({ maxJobs: 1, leaseMs: 1_000 });

                await harness.push("FailsWhileLeaseLostJob", "again", { spinMs: 0 });
                harness.driver.failNext("fail", new StoreUnreachableError(), Infinity);

                expect(await harness.run()).toEqual({ reason: "max-jobs" });
                expect(hookNotesOf(harness, "again").map((note) => note["error"])).toEqual(["fails on its first attempt"]);

                harness.driver.stopFailing("fail");
                travel(harness.settings.leaseMs);

                const rescuer = await reclaimingWorkerOver(harness);

                expect(await rescuer.run()).toEqual({ reason: "max-jobs" });
                expect(harness.notes("again").filter((note) => note["finished"] === true).map((note) => note["attempt"])).toEqual([2]);
                expect(harness.driver.finishedJobs()).toHaveLength(1);
                expect(harness.driver.failedJobs()).toEqual([]);
                expect(hookNotesOf(harness, "again")).toHaveLength(1);
            });
        });
    });

    describe("timers never outlive their job", () =>
    {
        test("a worker idle after a finished job holds no timer on its thread, and sends no renewal while it waits", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();

            await harness.whenTakingJobs();

            const queued = await harness.push("NoteJob", "idle", { label: "idle" });

            await waitUntil(() => harness.driver.finishedJobs().length === 1, "the job finished");

            const reservationsBefore = harness.driver.callsOf("reserve");

            await untilWorkerLooksAgain(harness, reservationsBefore, 3);

            const thread = harness.threads.latest();

            expect(thread.instructionsOf("stop").map((instruction) => instruction.jobId)).toEqual([queued.id]);
            await expectNothingKeptOnThread(harness);

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
        });

        test("a job that goes back to be retried leaves no timer and no renewal behind", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const started = await startHoldingClose(harness);

            await harness.push("AlwaysFailJob", "retried", {}, { maxAttempts: 2 });

            expect(await started.ending).toEqual({ reason: "max-jobs" });
            expect(settlementCallsOf(harness)).toEqual({ ...NOTHING_SETTLED, release: 1 });
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });

        test("a job that fails, after its failed() hook's own deadline, leaves no timer and no renewal behind", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const started = await startHoldingClose(harness);
            const queued = await harness.push("AlwaysFailJob", "failed", {}, { maxAttempts: 1 });

            expect(await started.ending).toEqual({ reason: "max-jobs" });
            expect(hookNotesOf(harness, "failed")).toHaveLength(1);
            expect(started.thread.instructionsOf("replace-deadline").map((instruction) => instruction.deadline?.phase ?? null))
                .toContain("failed-hook");
            expect(started.thread.instructionsOf("stop").map((instruction) => instruction.jobId)).toEqual([queued.id]);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });

        test("a job its exception handler drops leaves no timer and no renewal behind", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const started = await startHoldingClose(harness);

            await harness.push("DropJob", "dropped");

            expect(await started.ending).toEqual({ reason: "max-jobs" });
            expect(settlementCallsOf(harness)).toEqual({ ...NOTHING_SETTLED, drop: 1 });
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });

        test("a job the drain stops leaves no timer and no renewal behind, the stop sent before the worker closes its thread", async () =>
        {
            const harness = await InProcessQueueWorker.create({ drainTimeoutMs: 10 });
            const started = await startHoldingClose(harness);
            const queued = await harness.push("SleepJob", "drain", { sleepMs: 2_000 });

            await noteMatching(harness, "drain", (note) => note["started"] === true, "the job started");
            harness.worker.stop();

            expect(await started.ending).toEqual({ reason: "stopped" });
            expect(settlementCallsOf(harness)).toEqual({ ...NOTHING_SETTLED, release: 1 });
            expect(started.thread.instructionsOf("stop").map((instruction) => instruction.jobId)).toEqual([queued.id]);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });

        test("a job a lost worker left, failed without running, leaves no timer and no renewal behind", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const started = await startHoldingClose(harness);

            // Both happen before the idle worker looks for a job again, which
            // only its poll timer makes it do.
            await harness.push("AlwaysFailJob", "unrun", {}, { maxAttempts: 1 });
            await leaveReservedByLostWorker(harness);

            expect(await started.ending).toEqual({ reason: "max-jobs" });
            expect(hookNotesOf(harness, "unrun")).toHaveLength(1);
            expect(harness.driver.failedJobs().map((failed) => failed.failure.errorClass)).toEqual(["JobWorkerLostError"]);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });

        test("a job put back unstarted because the stop came as it was reserved keeps no lease at all", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const reserveThroughStore = harness.driver.reserve.bind(harness.driver);
            const started = await startHoldingClose(harness);

            spyOn(harness.driver, "reserve").mockImplementation(async (
                selection: QueueSelection,
                workerId: string,
                lease: Duration
            ): Promise<ReservationResult> =>
            {
                const reservation = await reserveThroughStore(selection, workerId, lease);

                if (reservation.outcome === "reserved")
                {
                    harness.worker.stop();
                }

                return reservation;
            });
            await harness.push("NoteJob", "unstarted", { label: "unstarted" });

            expect(await started.ending).toEqual({ reason: "stopped" });
            expect(harness.notes("unstarted")).toEqual([]);
            expect(heldJobsOf(harness)).toEqual([{ reservedBy: null, attempts: 0, hasStarted: false }]);
            expect(started.thread.instructionsOf("renew")).toEqual([]);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });

        test("regression: a settlement that gives up during an outage stops the renewals, though the thread could renew the lease for ever, so the job's lease lapses for another worker", async () =>
        {
            // Only the main thread's store is out: the thread's own
            // connection works, and its renewals keep answering settled,
            // since the row is still reserved by this worker. So only the end
            // of the work the keeper ran can stop them.
            const harness = await InProcessQueueWorker.create({ leaseMs: 1_000 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            harness.driver.failNext("finish", new StoreUnreachableError(), Infinity);

            const queued = await harness.push("NoteJob", "outage", { label: "outage" });

            await waitUntil(() => harness.driver.callsOf("finish") === 1, "the worker tried to record the finish");

            const reservationsBefore = harness.driver.callsOf("reserve");

            await untilWorkerLooksAgain(harness, reservationsBefore);

            expect(harness.threads.latest().instructionsOf("stop").map((instruction) => instruction.jobId)).toEqual([queued.id]);
            await expectNothingKeptOnThread(harness);

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });

            harness.driver.stopFailing("finish");
            travel(harness.settings.leaseMs);

            const rescuer = await reclaimingWorkerOver(harness);

            expect(await rescuer.run()).toEqual({ reason: "max-jobs" });
            expect(harness.notes("outage").map((note) => note["attempt"])).toEqual([1, 2]);
            expect(harness.driver.finishedJobs()).toHaveLength(1);
        });
    });

    describe("a renewal still in flight when its job settles", () =>
    {
        test("answering lease-lost once its job has finished and the thread let the lease go, it reports nothing", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const hold = holdNextAttemptResult(harness);
            const ending = harness.run();

            await harness.whenTakingJobs();
            await harness.push("NoteJob", "first", { label: "first" });
            await hold.reached;
            harness.threads.renewer.answerNext("hang");
            await advanceToNextRenewal(harness);

            expect(harness.threads.renewer.hungCount).toBe(1);

            const reservationsBefore = harness.driver.callsOf("reserve");

            hold.release();
            await untilWorkerLooksAgain(harness, reservationsBefore);
            harness.threads.renewer.releaseHung("lease-lost");
            await InProcessLeaseThread.afterPendingReports();

            expect(harness.driver.finishedJobs()).toHaveLength(1);
            expect(harness.threads.latest().reports.some((report) => report.type === "lease-lost")).toBe(false);
            await expectNothingKeptOnThread(harness);

            harness.worker.stop();

            expect(await ending).toEqual({ reason: "stopped" });
        });

        test("answering lease-lost once the next job's lease is kept, it reports nothing, and the next job keeps its renewals", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const hold = holdNextAttemptResult(harness);
            const ending = harness.run();

            await harness.whenTakingJobs();
            await harness.push("NoteJob", "first", { label: "first" });

            const next = await harness.push("SleepJob", "next", { sleepMs: 2_000 });

            await hold.reached;
            harness.threads.renewer.answerNext("hang");
            await advanceToNextRenewal(harness);
            hold.release();
            await noteMatching(harness, "next", (note) => note["started"] === true, "the next job started");
            await InProcessLeaseThread.afterPendingReports();
            harness.threads.renewer.releaseHung("lease-lost");
            await InProcessLeaseThread.afterPendingReports();

            const thread = harness.threads.latest();

            expect(thread.reports.some((report) => report.type === "lease-lost")).toBe(false);
            expect(harness.notes("next").some((note) => note["aborted"] !== undefined)).toBe(false);

            const renewalsBefore = harness.threads.renewer.renewals.length;

            await harness.threads.advance(renewalIntervalOf(harness));

            expect(harness.threads.renewer.renewals.slice(renewalsBefore).map((lease) => lease.jobId)).toEqual([next.id]);

            harness.worker.stopNow();

            expect(await ending).toEqual({ reason: "stopped" });
        });

        test("a loss the thread reported for the job just settled, heard while the next job runs, neither stops the next job nor ends its lease", async () =>
        {
            // The messages cross: the hung renewal answers before the thread
            // has heard that its job settled, so the thread reports the loss,
            // and the worker hears it with the next job already running.
            const harness = await InProcessQueueWorker.create();
            const hold = holdNextAttemptResult(harness);
            const reserveThroughStore = harness.driver.reserve.bind(harness.driver);
            const started = await startHoldingClose(harness);
            const first = await harness.push("NoteJob", "first", { label: "first" });
            const next = await harness.push("SleepJob", "next", { sleepMs: 2_000 });

            await hold.reached;
            harness.threads.renewer.answerNext("hang");
            await advanceToNextRenewal(harness);
            spyOn(harness.driver, "reserve").mockImplementation(async (
                selection: QueueSelection,
                workerId: string,
                lease: Duration
            ): Promise<ReservationResult> =>
            {
                const reservation = await reserveThroughStore(selection, workerId, lease);

                if (reservation.outcome === "reserved" && harness.threads.renewer.hungCount === 1)
                {
                    harness.threads.renewer.releaseHung("lease-lost");
                }

                return reservation;
            });
            hold.release();
            await noteMatching(harness, "next", (note) => note["started"] === true, "the next job started");
            await InProcessLeaseThread.afterPendingReports();

            expect(started.thread.reports.filter((report) => report.type === "lease-lost")).toEqual([{ type: "lease-lost", jobId: first.id }]);
            expect(harness.notes("next").some((note) => note["aborted"] !== undefined)).toBe(false);

            const renewalsBefore = harness.threads.renewer.renewals.length;

            await harness.threads.advance(renewalIntervalOf(harness));

            expect(harness.threads.renewer.renewals.slice(renewalsBefore).map((lease) => lease.jobId)).toEqual([next.id]);

            harness.worker.stopNow();

            expect(await started.ending).toEqual({ reason: "stopped" });
            expect(started.thread.instructionsOf("stop").map((instruction) => instruction.jobId)).toEqual([first.id, next.id]);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });
    });

    describe("a renewal that fails is warned of, naming the job, the failures in a row and the lease's time left", () =>
    {
        /** The worker's warnings about failed renewals, oldest first. */
        async function renewalWarnings(harness: InProcessQueueWorker): Promise<readonly LogRecord[]>
        {
            return (await harness.queueRecords(LogLevel.WARN)).filter((record) => record.message.includes("could not be renewed"));
        }

        /** Starts a job that waits on its signal, and waits until it runs. */
        async function startWaitingJob(harness: InProcessQueueWorker, noteName: string): Promise<{ readonly jobId: string }>
        {
            const queued = await harness.push("LifeSignalJob", noteName, { sleepMs: 10_000 });

            await noteMatching(harness, noteName, (note) => note["started"] === true, "the job started");

            return { jobId: queued.id };
        }

        test("a first failure on the thread says how long the lease has left, and that another worker may reclaim the job after", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();

            await harness.whenTakingJobs();

            const { jobId } = await startWaitingJob(harness, "first-failure");

            harness.threads.renewer.answerNext(new Error("Connection terminated unexpectedly"));
            await advanceToNextRenewal(harness);

            const [warning] = await renewalWarnings(harness);
            const remainingMs = harness.settings.leaseMs - renewalIntervalOf(harness);

            expect(warning?.message).toBe(
                `The lease on job 'LifeSignalJob' (${jobId}) could not be renewed (the first to fail): Connection ` +
                `terminated unexpectedly Its lease runs out in about ${remainingMs} ms unless a renewal goes through ` +
                "first; after that, another worker may reclaim the job while it is still running here. The next renewal " +
                "tries again."
            );
            expect(warning?.context).toEqual({
                worker: InProcessQueueWorker.WORKER_ID,
                job: "LifeSignalJob",
                jobId: jobId,
                consecutiveFailures: 1,
                leaseRemainingMs: remainingMs,
                reason: "Connection terminated unexpectedly",
            });

            harness.worker.stopNow();
            await ending;
        });

        test("failures that outlast the lease say it may already have run out, counting them in a row", async () =>
        {
            const harness = await InProcessQueueWorker.create();
            const ending = harness.run();
            const failure = new Error("Connection terminated unexpectedly");

            await harness.whenTakingJobs();
            await startWaitingJob(harness, "outlasting");

            harness.threads.renewer.answerNext(failure, failure, failure);

            for (let renewal = 0; renewal < 3; renewal += 1)
            {
                await advanceToNextRenewal(harness);
            }

            const warnings = await renewalWarnings(harness);

            expect(warnings.map((record) => record.context["consecutiveFailures"])).toEqual([1, 2, 3]);
            expect(warnings[1]?.message).toContain("could not be renewed (2 failures in a row)");
            expect(warnings[2]?.context["leaseRemainingMs"]).toBe(0);
            expect(warnings[2]?.message).toContain(
                "Its lease may already have run out, so another worker may reclaim the job while it is still running here."
            );

            harness.worker.stopNow();
            await ending;
        });

        test("after the thread died, a main-thread failure says when the lease was last renewed is not known", async () =>
        {
            const harness = await InProcessQueueWorker.create({ leaseMs: 30 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await startWaitingJob(harness, "unknown-remaining");

            harness.driver.failNext("renewLease", new Error("Connection terminated unexpectedly"), 1);
            harness.threads.latest().die({ kind: "exit", exitCode: 1 });

            await waitUntil(async () => (await renewalWarnings(harness)).length >= 1, "the main thread's renewal failed");

            const [warning] = await renewalWarnings(harness);

            expect(warning?.context["leaseRemainingMs"]).toBeNull();
            expect(warning?.message).toContain(
                "When its lease was last renewed is not known, since the lease thread that renewed it has died."
            );

            harness.worker.stopNow();
            await ending;
        });
    });

    describe("a thread that dies mid-job", () =>
    {
        test("renewals move to the main thread, at the thread's cadence and through the store, until the job settles; then the worker ends with lease-thread-lost", async () =>
        {
            // A small lease, so the main thread's renewals come every ten
            // milliseconds; the frozen clock keeps the store's lease live
            // however late one comes.
            const harness = await InProcessQueueWorker.create({ leaseMs: 30 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await harness.push("SleepJob", "orphaned", { sleepMs: 150 });
            await noteMatching(harness, "orphaned", (note) => note["started"] === true, "the job started");

            const thread = harness.threads.latest();
            const threadCadence = harness.threads.timers.active().filter((timer) => timer.kind === "repeat").map((timer) => timer.periodMs);
            const intervalSpy = spyOn(globalThis, "setInterval");
            const clearSpy = spyOn(globalThis, "clearInterval");

            thread.die({ kind: "exit", exitCode: 1 });

            const fallbackCalls = intervalSpy.mock.calls.map((call) => call[1]);
            const fallbackTimer = intervalSpy.mock.results[0]?.value;

            intervalSpy.mockRestore();

            expect(threadCadence).toEqual([renewalIntervalOf(harness)]);
            expect(fallbackCalls).toEqual(threadCadence);

            await waitUntil(() => harness.driver.callsOf("renewLease") >= 2, "the main thread renewed the lease");

            expect(await settledWithin(ending, 2_000)).toEqual({ reason: "lease-thread-lost" });
            expect(harness.notes("orphaned").find((note) => note["aborted"] !== undefined)?.["aborted"]).toBe(false);
            expect(harness.driver.finishedJobs()).toHaveLength(1);
            expect(clearSpy.mock.calls.some((call) => call[0] === fallbackTimer)).toBe(true);

            clearSpy.mockRestore();

            const renewalsAfterSettling = harness.driver.callsOf("renewLease");

            await Bun.sleep(renewalIntervalOf(harness) * 4);

            expect(harness.driver.callsOf("renewLease")).toBe(renewalsAfterSettling);
            expect(await messagesAt(harness, LogLevel.ERROR)).toContain(
                "The worker's lease thread died, so leases are renewed from the main thread until the running job " +
                "settles, and the worker then exits for recycling."
            );
        });

        test("a thread that exits with code 0 mid-job, never asked to close, is a lost thread too", async () =>
        {
            // Only an exit after the worker closed the thread is the thread
            // ending as asked. Any other exit leaves the job with no
            // renewals from the thread, so the main thread takes them over.
            const harness = await InProcessQueueWorker.create({ leaseMs: 30 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await harness.push("SleepJob", "exit-zero", { sleepMs: 100 });
            await noteMatching(harness, "exit-zero", (note) => note["started"] === true, "the job started");
            harness.threads.latest().die({ kind: "exit", exitCode: 0 });
            await waitUntil(() => harness.driver.callsOf("renewLease") >= 1, "the main thread renewed the lease");

            expect(await settledWithin(ending, 2_000)).toEqual({ reason: "lease-thread-lost" });
            expect(harness.driver.finishedJobs()).toHaveLength(1);
        });

        test("a main-thread renewal that finds the lease lapsed, though no other worker has reclaimed the job, stops the job and settles nothing", async () =>
        {
            const harness = await InProcessQueueWorker.create({ leaseMs: 30 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await harness.push("SleepJob", "lapsed", { sleepMs: 2_000 });
            await noteMatching(harness, "lapsed", (note) => note["started"] === true, "the job started");
            harness.threads.latest().die({ kind: "error", message: "the lease thread ran out of memory" });
            travel(harness.settings.leaseMs);

            const woken = await noteMatching(harness, "lapsed", (note) => note["aborted"] !== undefined, "the job woke");

            expect(woken["aborted"]).toBe(true);
            expect(await settledWithin(ending, 2_000)).toEqual({ reason: "lease-thread-lost" });
            expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
            expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);

            const renewalsAfterLoss = harness.driver.callsOf("renewLease");

            await Bun.sleep(renewalIntervalOf(harness) * 4);

            expect(harness.driver.callsOf("renewLease")).toBe(renewalsAfterLoss);
        });

        test("a lease first kept after the thread died is renewed from the main thread, the dead thread told nothing", async () =>
        {
            // The thread dies while the worker reserves its job, after the
            // check that would have ended the worker first.
            const harness = await InProcessQueueWorker.create({ leaseMs: 30 });
            const reserveThroughStore = harness.driver.reserve.bind(harness.driver);
            const ending = harness.run();

            await harness.whenTakingJobs();

            const thread = harness.threads.latest();

            spyOn(harness.driver, "reserve").mockImplementation(async (
                selection: QueueSelection,
                workerId: string,
                lease: Duration
            ): Promise<ReservationResult> =>
            {
                const reservation = await reserveThroughStore(selection, workerId, lease);

                if (reservation.outcome === "reserved")
                {
                    thread.die({ kind: "exit", exitCode: 1 });
                }

                return reservation;
            });
            await harness.push("SleepJob", "after-death", { sleepMs: 150 });
            await noteMatching(harness, "after-death", (note) => note["started"] === true, "the job started");
            await waitUntil(() => harness.driver.callsOf("renewLease") >= 2, "the main thread renewed the lease");

            expect(await settledWithin(ending, 2_000)).toEqual({ reason: "lease-thread-lost" });
            expect(thread.instructionsOf("renew")).toEqual([]);
            expect(harness.driver.finishedJobs()).toHaveLength(1);
        });

        test("a lease shorter than three milliseconds is renewed every millisecond on both threads, never at an interval of zero", async () =>
        {
            const harness = await InProcessQueueWorker.create({ leaseMs: 2 });
            const ending = harness.run();

            await harness.whenTakingJobs();
            await harness.push("SleepJob", "tiny", { sleepMs: 60 });
            await noteMatching(harness, "tiny", (note) => note["started"] === true, "the job started");

            const threadCadence = harness.threads.timers.active().filter((timer) => timer.kind === "repeat").map((timer) => timer.periodMs);
            const intervalSpy = spyOn(globalThis, "setInterval");

            harness.threads.latest().die({ kind: "exit", exitCode: 1 });

            const fallbackCalls = intervalSpy.mock.calls.map((call) => call[1]);

            intervalSpy.mockRestore();

            expect(threadCadence).toEqual([1]);
            expect(fallbackCalls).toEqual([1]);
            expect(await settledWithin(ending, 2_000)).toEqual({ reason: "lease-thread-lost" });
        });
    });

    describe("runOnce", () =>
    {
        test("a runOnce job claims its one start before handle() runs", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const claimThroughStore = harness.driver.claimStart.bind(harness.driver);
            const notesAtClaim: number[] = [];

            spyOn(harness.driver, "claimStart").mockImplementation(async (lease: JobLease) =>
            {
                notesAtClaim.push(harness.notes("once").length);

                return await claimThroughStore(lease);
            });
            await harness.push("NoteJob", "once", { label: "once" }, { runOnce: true });

            expect(await harness.run()).toEqual({ reason: "max-jobs" });
            expect(notesAtClaim).toEqual([0]);
            expect(harness.notes("once").map((note) => note["label"])).toEqual(["once"]);
            expect(harness.driver.finishedJobs()).toHaveLength(1);
        });

        test("a claim made once the lease has lapsed, though no other worker has reclaimed the job, is lost, and the job does not run", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
            const claimThroughStore = harness.driver.claimStart.bind(harness.driver);
            const started = await startHoldingClose(harness);

            spyOn(harness.driver, "claimStart").mockImplementationOnce(async (lease: JobLease) =>
            {
                travel(harness.settings.leaseMs);

                return await claimThroughStore(lease);
            });
            await harness.push("NoteJob", "lapsed-claim", { label: "lapsed-claim" }, { runOnce: true });

            expect(await started.ending).toEqual({ reason: "max-jobs" });
            expect(harness.notes("lapsed-claim")).toEqual([]);
            expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
            expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);
            expect((await messagesAt(harness, LogLevel.WARN)).some((message) =>
                message.startsWith("Job 'NoteJob' was not started: its start could not be claimed")
            )).toBe(true);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();

            // Losing the claim did not use up the job's one start, so the
            // worker that reclaims it runs it, once.
            const rescuer = await reclaimingWorkerOver(harness);

            expect(await rescuer.run()).toEqual({ reason: "max-jobs" });
            expect(harness.notes("lapsed-claim").map((note) => note["attempt"])).toEqual([1]);
        });

        test("a claim the worker gives up on during an outage is abandoned, and the job does not run", async () =>
        {
            const harness = await InProcessQueueWorker.create({ maxJobs: 1, leaseMs: 1_000 });
            const started = await startHoldingClose(harness);

            harness.driver.failNext("claimStart", new StoreUnreachableError(), Infinity);
            await harness.push("NoteJob", "abandoned", { label: "abandoned" }, { runOnce: true });

            expect(await started.ending).toEqual({ reason: "max-jobs" });
            expect(harness.driver.callsOf("claimStart")).toBe(1);
            expect(harness.notes("abandoned")).toEqual([]);
            expect(settlementCallsOf(harness)).toEqual(NOTHING_SETTLED);
            expect(heldJobsOf(harness)).toEqual([{ reservedBy: InProcessQueueWorker.WORKER_ID, attempts: 1, hasStarted: false }]);
            expect((await messagesAt(harness, LogLevel.ERROR)).some((message) => message.includes("so it gives up on the job"))).toBe(true);
            await expectNothingKeptOnThread(harness);
            await started.close.forward();
        });
    });
});
