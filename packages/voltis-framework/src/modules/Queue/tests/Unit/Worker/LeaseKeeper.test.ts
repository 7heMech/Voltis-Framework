import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { EventEmitter } from "node:events";

import { LeaseKeeperMisuseError } from "#voltis/modules/Queue/Errors/LeaseKeeperMisuseError";
import { LeaseThreadStartError } from "#voltis/modules/Queue/Errors/LeaseThreadStartError";
import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "#voltis/modules/Queue/Types/JobSettlement";
import type { LeaseKeeperMisuseReason } from "#voltis/modules/Queue/Types/LeaseKeeperMisuse";
import type { DatabaseLeaseRenewalPlan } from "#voltis/modules/Queue/Types/LeaseRenewalPlan";
import type { LeaseKeeperEvents } from "#voltis/modules/Queue/Worker/LeaseKeeper";
import type { LeaseRenewalFailure } from "#voltis/modules/Queue/Worker/Types/LeaseRenewalFailure";
import { LeaseKeeper } from "#voltis/modules/Queue/Worker/LeaseKeeper";
import { LeaseThread } from "#voltis/modules/Queue/Worker/LeaseThread";
import type { LeaseThreadStarter } from "#voltis/modules/Queue/Worker/Types/LeaseThreadHandle";
import type { LeaseThreadInstruction, LeaseThreadReport } from "#voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import type { ThreadDeadline } from "#voltis/modules/Queue/Worker/Types/ThreadDeadline";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { waitUntil } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { InProcessThreadDeath } from "#voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessLeaseThread } from "#voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import type { InProcessLeaseThreadsOptions } from "#voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import { InProcessLeaseThreads } from "#voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import { ScriptedLeaseRenewer } from "#voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { TimerRecorder } from "#voltis/modules/Testing/Internal/Timers/TimerRecorder";

/**
 * `LeaseKeeper`, the main thread's side of a queue worker's lease thread:
 * it starts the thread and waits for it to be ready, keeps one job's lease
 * at a time for exactly as long as the job's work runs, moves a job from
 * one deadline to the next, hears the thread's reports, and, once the
 * thread has died, renews from the main thread until the job settles. A
 * keeper that left a lease renewed after its job settled, kept a lost
 * lease again, or reported a loss for the wrong job would let a job run
 * twice or never be reclaimed, so each of those is pinned here.
 *
 * Every thread is a real `LeaseThread` run in-process over a
 * `MessageChannel` (`InProcessLeaseThreads`), on a scripted renewer and a
 * clock the case moves, so a case sees each instruction the keeper sends
 * and each renewal it causes. The main thread's renewals run on the global
 * `setInterval`, which the cases that need them watch through spies, with
 * a lease so long that the interval never comes due on its own: each
 * renewal then happens when the case fires one. What the thread does with
 * an instruction is `LeaseThread.test.ts`'s; how the worker reacts to the
 * keeper's events is the worker's suites'.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

/** A lease whose renewal interval on the thread, a third of it, is 10 ms on the manual clock. */
const LEASE_MS = 30;

/** A third of {@link LEASE_MS}: how far the manual clock moves for one renewal on the thread. */
const RENEWAL_INTERVAL_MS = 10;

/**
 * The grace period every keeper here passes its thread
 * (`worker.blockedThreadGrace`): not the 30-second default, so a keeper that
 * dropped it on the way to the thread would be seen.
 */
const GRACE_MS = 7_000;

/**
 * A lease so long that the main thread's renewal interval, a third of it
 * (about 17 minutes), never comes due during a case, so a case renewing
 * from the main thread fires each renewal by hand.
 */
const UNREACHED_LEASE_MS = 3_000_000;

/** A connection name no default could stand in for, so the start error is seen to carry the keeper's own. */
const CONNECTION_NAME = "jobs-primary";

const WORKER_ID = "worker-a";

const LEASE: JobLease = { jobId: "0197c0de-0000-7000-8000-00000000000a", workerId: WORKER_ID };

const OTHER_LEASE: JobLease = { jobId: "0197c0de-0000-7000-8000-00000000000b", workerId: WORKER_ID };

const ATTEMPT_DEADLINE: ThreadDeadline = { phase: "attempt", inMs: 5_000 };

const SETTLEMENT_DEADLINE: ThreadDeadline = { phase: "settlement", inMs: 30 };

const UNSETTLED_WORK_DEADLINE: ThreadDeadline = { phase: "unsettled-work", inMs: 10_000 };

/** The app's shutdown budget a worker passes to `closeWatchingExit()`. */
const EXIT_BUDGET_MS = 2_000;

/** How every `LeaseKeeperMisuseError` message ends, since only the framework's own worker drives the keeper. */
const REPORT_REQUEST =
    "This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. " +
    "Please report it to the Voltis maintainers, with this message.";

/** Undoes what a case installed over a global, after the case, whether it passed or failed. */
const restoreAfterCase: (() => void)[] = [];

/** Every keeper a case built, closed after the case, so no thread or interval outlives it. */
const keepersToClose: LeaseKeeper[] = [];

afterEach(() =>
{
    for (const restoreGlobal of restoreAfterCase.splice(0))
    {
        restoreGlobal();
    }

    for (const keeper of keepersToClose.splice(0))
    {
        keeper.close();
    }
});

/** What the keeper told its worker, in order. */
class RecordedKeeperEvents
{
    public readonly lostLeases: string[] = [];
    public readonly renewalFailures: LeaseRenewalFailure[] = [];
    public readonly threadLosses: string[] = [];
    public readonly threadClosings: (string | null)[] = [];

    public readonly events: LeaseKeeperEvents = {
        onLeaseLost: (jobId) =>
        {
            this.lostLeases.push(jobId);
        },
        onRenewalFailed: (failure) =>
        {
            this.renewalFailures.push(failure);
        },
        onThreadLost: (reason) =>
        {
            this.threadLosses.push(reason);
        },
        onThreadClosed: (closeFailure) =>
        {
            this.threadClosings.push(closeFailure);
        },
    };
}

type KeeperOptions = {
    readonly threads?: InProcessLeaseThreads;
    readonly leaseMs?: number;

    /** The main thread's renewal; the keeper's own `mainThreadRenewer` when absent. */
    readonly renewOnMainThread?: (lease: JobLease) => Promise<LeaseSettlement>;

    /** How the thread starts; `threads.starter` when absent. */
    readonly startThread?: LeaseThreadStarter;
};

/** A keeper, with the threads it starts, what it told its worker, and the renewer it renews through once its thread has died. */
type KeeperUnderTest = {
    readonly keeper: LeaseKeeper;
    readonly threads: InProcessLeaseThreads;
    readonly recorded: RecordedKeeperEvents;
    readonly mainThreadRenewer: ScriptedLeaseRenewer;
    readonly plan: DatabaseLeaseRenewalPlan;
};

/** A started keeper, with the thread it started. */
type StartedKeeper = KeeperUnderTest & { readonly thread: InProcessLeaseThread };

function keeperOver(options: KeeperOptions = {}): KeeperUnderTest
{
    const threads = options.threads ?? new InProcessLeaseThreads();
    const recorded = new RecordedKeeperEvents();
    const mainThreadRenewer = new ScriptedLeaseRenewer();
    const plan = InProcessLeaseThreads.planFor(WORKER_ID);

    const renewThroughMainThreadRenewer = async (lease: JobLease): Promise<LeaseSettlement> =>
    {
        return await mainThreadRenewer.renew(lease);
    };

    const keeper = new LeaseKeeper({
        connectionName: CONNECTION_NAME,
        plan: plan,
        leaseMs: options.leaseMs ?? LEASE_MS,
        blockedThreadGraceMs: GRACE_MS,
        renewOnMainThread: options.renewOnMainThread ?? renewThroughMainThreadRenewer,
        startThread: options.startThread ?? threads.starter,
        events: recorded.events,
    });

    keepersToClose.push(keeper);

    return { keeper: keeper, threads: threads, recorded: recorded, mainThreadRenewer: mainThreadRenewer, plan: plan };
}

async function startedKeeper(options: KeeperOptions = {}): Promise<StartedKeeper>
{
    const keeperUnderTest = keeperOver(options);

    await keeperUnderTest.keeper.start();

    return { ...keeperUnderTest, thread: keeperUnderTest.threads.latest() };
}

/** Lets every message posted between the keeper and its thread arrive. */
async function letMessagesArrive(): Promise<void>
{
    await InProcessLeaseThread.afterPendingReports();
}

/**
 * Lets the keeper's latest instruction reach the thread, then moves the
 * thread's clock on by one renewal interval, so one renewal runs and its
 * report reaches the keeper.
 */
async function passOneRenewalInterval(threads: InProcessLeaseThreads): Promise<void>
{
    await letMessagesArrive();
    await threads.advance(RENEWAL_INTERVAL_MS);
}

/**
 * Starts each thread in-process, then does `act` to it before the
 * thread's own first report can arrive: the keeper attaches its start
 * listeners as the starter returns, and the thread's `ready` crosses the
 * channel only after this microtask has run.
 */
function starterActingBeforeFirstReport(
    threads: InProcessLeaseThreads,
    act: (thread: InProcessLeaseThread) => void
): LeaseThreadStarter
{
    return (start) =>
    {
        const handle = threads.starter(start);
        const thread = threads.latest();

        queueMicrotask(() =>
        {
            act(thread);
        });

        return handle;
    };
}

/** Records the global `setTimeout`, restoring it after the case. */
function recordTimers(shortenedDelays: ReadonlyMap<number, number> = new Map()): TimerRecorder
{
    const recorder = TimerRecorder.install({ shortenedDelays: shortenedDelays });

    restoreAfterCase.push(() =>
    {
        recorder.restore();
    });

    return recorder;
}

/** What a keeper's refusal must say, beside the class, the code and the bug-report request every refusal carries. */
type ExpectedMisuse = {
    readonly reason: LeaseKeeperMisuseReason;

    /** Fragments naming the jobs and the state involved, which only the keeper's own state supplies. */
    readonly naming: readonly string[];

    /** What the message says was left undone. */
    readonly undone: string;
};

function expectMisuse(error: LeaseKeeperMisuseError, expected: ExpectedMisuse): void
{
    expect(error.reason).toBe(expected.reason);
    expect(error.code).toBe("queue-lease-keeper-misuse");
    expect(error.name).toBe("LeaseKeeperMisuseError");

    for (const fragment of expected.naming)
    {
        expect(error.message).toContain(fragment);
    }

    expect(error.message).toContain(expected.undone);
    expect(error.message).toEndWith(REPORT_REQUEST);
}

/**
 * The main thread's renewal interval, seen through spies on the global
 * `setInterval` and `clearInterval`, which still arm and clear for real:
 * the period each interval was armed with, whether the latest lets the
 * process end without it, whether it was cleared, and a way to fire it by
 * hand. Installed for one case and restored after it.
 */
class MainThreadRenewalInterval
{
    private readonly setIntervalSpy = spyOn(globalThis, "setInterval");
    private readonly clearIntervalSpy = spyOn(globalThis, "clearInterval");

    private constructor() {}

    public static install(): MainThreadRenewalInterval
    {
        const interval = new MainThreadRenewalInterval();

        restoreAfterCase.push(() =>
        {
            interval.setIntervalSpy.mockRestore();
            interval.clearIntervalSpy.mockRestore();
        });

        return interval;
    }

    /** The period of every interval armed since the case began, in order. */
    public armedPeriodsMs(): readonly number[]
    {
        return this.setIntervalSpy.mock.calls.map((intervalCall) => Number(intervalCall[1]));
    }

    /** Whether the latest interval holds the process open. */
    public isLatestReferenced(): boolean
    {
        return this.latestHandle().hasRef();
    }

    /** Whether the latest interval has been cleared. */
    public isLatestCleared(): boolean
    {
        const latestHandle = this.latestHandle();

        return this.clearIntervalSpy.mock.calls.some((clearCall) => clearCall[0] === latestHandle);
    }

    /**
     * Fires the latest interval by hand, as its period passing would, then
     * lets the renewal it began answer. Fails when no interval is armed,
     * or the latest has been cleared, since a cleared interval never fires.
     */
    public async fireLatest(): Promise<void>
    {
        if (this.isLatestCleared())
        {
            throw new Error("The latest main-thread renewal interval has been cleared, so it would never fire.");
        }

        const onTick = this.setIntervalSpy.mock.calls.at(-1)?.[0];

        if (typeof onTick !== "function")
        {
            throw new Error("No main-thread renewal interval has been armed.");
        }

        onTick();
        await letMessagesArrive();
    }

    private latestHandle(): ReturnType<typeof setInterval>
    {
        const latestResult = this.setIntervalSpy.mock.results.at(-1);

        if (latestResult === undefined || latestResult.type !== "return")
        {
            throw new Error("No main-thread renewal interval has been armed.");
        }

        return latestResult.value;
    }
}

/** A way a thread fails to start, and the reason the keeper's `LeaseThreadStartError` must give. */
type StartFailure = {
    readonly threadsOptions: InProcessLeaseThreadsOptions;
    readonly actBeforeFirstReport: ((thread: InProcessLeaseThread) => void) | null;
    readonly reason: string;
};

/** Makes the thread send `report` as its first report, ahead of its own `ready`. */
function reportFirst(report: LeaseThreadReport): (thread: InProcessLeaseThread) => void
{
    return (thread) =>
    {
        thread.emit("message", report);
    };
}

/** Makes the thread die as `death` says before it can report ready. */
function dieFirst(death: InProcessThreadDeath): (thread: InProcessLeaseThread) => void
{
    return (thread) =>
    {
        thread.die(death);
    };
}

const START_FAILURES: readonly (readonly [string, StartFailure])[] = [
    [
        "the thread could not open its connection, and reported start-failed",
        {
            threadsOptions: { renewer: new ScriptedLeaseRenewer({ openFailure: new Error("connection refused") }) },
            actBeforeFirstReport: null,
            reason: "connection refused",
        },
    ],
    [
        "the thread failed with an error before it was ready",
        { threadsOptions: {}, actBeforeFirstReport: dieFirst({ kind: "error", message: "out of memory" }), reason: "out of memory" },
    ],
    [
        "the thread exited before it was ready",
        {
            threadsOptions: {},
            actBeforeFirstReport: dieFirst({ kind: "exit", exitCode: 3 }),
            reason: "it exited with code 3 before it was ready",
        },
    ],
    [
        "the thread exited with code 0 before it was ready, which is still a failure that early",
        {
            threadsOptions: {},
            actBeforeFirstReport: dieFirst({ kind: "exit", exitCode: 0 }),
            reason: "it exited with code 0 before it was ready",
        },
    ],
    [
        "the thread's first report was a ping",
        { threadsOptions: {}, actBeforeFirstReport: reportFirst({ type: "ping" }), reason: "it reported 'ping' first" },
    ],
    [
        "the thread's first report was a lost lease",
        {
            threadsOptions: {},
            actBeforeFirstReport: reportFirst({ type: "lease-lost", jobId: LEASE.jobId }),
            reason: "it reported 'lease-lost' first",
        },
    ],
    [
        "the thread's first report was a failed renewal",
        {
            threadsOptions: {},
            actBeforeFirstReport: reportFirst({
                type: "renewal-failed",
                jobId: LEASE.jobId,
                jobName: "NoteJob",
                reason: "connection reset",
                consecutiveFailures: 1,
                leaseRemainingMs: LEASE_MS,
            }),
            reason: "it reported 'renewal-failed' first",
        },
    ],
    [
        "the thread's first report was that it had closed",
        {
            threadsOptions: {},
            actBeforeFirstReport: reportFirst({ type: "closed", closeFailure: null }),
            reason: "it reported 'closed' first",
        },
    ],
];

describe("LeaseKeeper", () =>
{
    describe("start()", () =>
    {
        test("starts the thread with the worker's plan, lease and grace period, resolves once it is ready, and lets the process end without it", async () =>
        {
            const { keeper, threads, plan } = keeperOver();

            await keeper.start();

            const thread = threads.latest();

            expect(threads.started).toHaveLength(1);
            expect(thread.parts.start).toEqual({
                kind: LeaseThread.WORKER_DATA_KIND,
                plan: plan,
                leaseMs: LEASE_MS,
                blockedThreadGraceMs: GRACE_MS,
            });
            expect(thread.parts.start.plan).toBe(plan);
            expect(threads.renewer.opens).toBe(1);
            expect(thread.isUnrefed).toBe(true);
            expect(keeper.hasLostThread).toBe(false);
        });

        test("Regression: a ready thread is let go of after its listeners are added, since Bun holds a worker open again when a message listener comes after unref()", async () =>
        {
            const threads = new InProcessLeaseThreads();
            const calls: string[] = [];

            const recordingStarter: LeaseThreadStarter = (start) =>
            {
                const thread = threads.starter(start) as InProcessLeaseThread;
                const addListener = thread.on.bind(thread);
                const letGo = thread.unref.bind(thread);

                spyOn(thread, "on").mockImplementation((...onArguments: Parameters<EventEmitter["on"]>) =>
                {
                    calls.push(`on ${String(onArguments[0])}`);

                    return addListener(...onArguments);
                });
                spyOn(thread, "unref").mockImplementation(() =>
                {
                    calls.push("unref");
                    letGo();
                });

                return thread;
            };

            await keeperOver({ threads: threads, startThread: recordingStarter }).keeper.start();

            // The start's own once() listeners come first; the keeper's running
            // listeners are the last three, and unref() comes after them.
            expect(calls.slice(-4)).toEqual(["on message", "on error", "on exit", "unref"]);
            expect(calls.filter((call) => call === "unref")).toHaveLength(1);
        });

        test("a ready thread leaves one listener per event, the keeper's own, and its start timer is cleared, so nothing from the start lingers", async () =>
        {
            const timers = recordTimers();
            const { thread } = await startedKeeper();

            expect([thread.listenerCount("message"), thread.listenerCount("error"), thread.listenerCount("exit")]).toEqual([1, 1, 1]);

            const startTimers = timers.timersArmedFor(LeaseKeeper.START_TIMEOUT_MS);

            expect(startTimers).toHaveLength(1);
            expect(startTimers[0]?.isCleared()).toBe(true);
        });

        test.each(START_FAILURES)("fails with LeaseThreadStartError when %s, naming why, with the thread let go of", async (_, failure) =>
        {
            const timers = recordTimers();
            const threads = new InProcessLeaseThreads(failure.threadsOptions);
            const actBeforeFirstReport = failure.actBeforeFirstReport;
            const { keeper } = keeperOver({
                threads: threads,
                startThread: actBeforeFirstReport === null
                    ? threads.starter
                    : starterActingBeforeFirstReport(threads, actBeforeFirstReport),
            });

            const error = await FailureCapture.rejection(() => keeper.start(), LeaseThreadStartError);
            const thread = threads.latest();

            expect(error.reason).toBe(failure.reason);
            expect(error.connectionName).toBe(CONNECTION_NAME);
            expect(error.code).toBe("queue-lease-thread-start-failed");
            expect(error.message).toEndWith(`so it takes no job: ${failure.reason}`);
            // Unref'd even though it never became ready: a failed thread must not hold the process open either.
            expect(thread.isUnrefed).toBe(true);
            // Every start listener is taken off, and no running listener was attached to a thread that never ran.
            expect([thread.listenerCount("message"), thread.listenerCount("error"), thread.listenerCount("exit")]).toEqual([0, 0, 0]);
            expect(timers.timersArmedFor(LeaseKeeper.START_TIMEOUT_MS)[0]?.isCleared()).toBe(true);
            expect(keeper.hasLostThread).toBe(false);
        });

        test("a thread that stays silent fails the start once START_TIMEOUT_MS has passed, the timer armed for exactly that long", async () =>
        {
            // The 30-second start timer is armed for 20 ms here, so the case sees it fire without waiting.
            const timers = recordTimers(new Map([[LeaseKeeper.START_TIMEOUT_MS, 20]]));
            const threads = new InProcessLeaseThreads({ areSilent: true });
            const { keeper } = keeperOver({ threads: threads });

            const error = await FailureCapture.rejection(() => keeper.start(), LeaseThreadStartError);

            expect(error.reason).toBe(`it did not report ready within ${LeaseKeeper.START_TIMEOUT_MS}ms`);
            expect(timers.timersArmedFor(LeaseKeeper.START_TIMEOUT_MS)).toHaveLength(1);
            expect(threads.latest().isUnrefed).toBe(true);
        });

        slowTest("a thread that stays silent fails the start after the real START_TIMEOUT_MS of 30 seconds", async () =>
        {
            const threads = new InProcessLeaseThreads({ areSilent: true });
            const { keeper } = keeperOver({ threads: threads });
            const startedAtMs = performance.now();

            const error = await FailureCapture.rejection(() => keeper.start(), LeaseThreadStartError);

            expect(performance.now() - startedAtMs).toBeGreaterThanOrEqual(LeaseKeeper.START_TIMEOUT_MS - 10);
            expect(error.reason).toBe("it did not report ready within 30000ms");
            expect(threads.latest().isUnrefed).toBe(true);
        }, 45_000);

        test.each([
            ["running", null],
            ["lost, after the thread died", (started: StartedKeeper): void => started.thread.die({ kind: "exit", exitCode: 1 })],
            ["closed", (started: StartedKeeper): void => started.keeper.close()],
            [
                "watching the exit",
                (started: StartedKeeper): void => started.keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS),
            ],
        ] as const)("a second start() while the thread is %s is refused as thread-started-twice, and starts no second thread", async (_, moveThreadOn) =>
        {
            const started = await startedKeeper();

            moveThreadOn?.(started);

            const error = await FailureCapture.rejection(() => started.keeper.start(), LeaseKeeperMisuseError);

            expectMisuse(error, { reason: "thread-started-twice", naming: [], undone: "so a second thread was not started." });
            expect(started.threads.started).toHaveLength(1);
        });
    });

    describe("start(), once only", () =>
    {
        test("regression: a start() after one that failed is refused as thread-start-after-failure, naming the first failure, and starts no second thread", async () =>
        {
            // A failed start left the keeper as if never started, so a
            // second start() was accepted and started another thread.
            const threads = new InProcessLeaseThreads({ renewer: new ScriptedLeaseRenewer({ openFailure: new Error("connection refused") }) });
            const { keeper } = keeperOver({ threads: threads });

            await FailureCapture.rejection(() => keeper.start(), LeaseThreadStartError);

            const error = await FailureCapture.rejection(() => keeper.start(), LeaseKeeperMisuseError);

            expectMisuse(error, {
                reason: "thread-start-after-failure",
                naming: ["after its first start had failed: connection refused"],
                undone: "so the thread was not started again.",
            });
            expect(threads.started).toHaveLength(1);
        });

        test("regression: a start() after close(), with no thread started before it, is refused as thread-start-after-close, and starts no thread", async () =>
        {
            // The refusal used to say the thread had been started already.
            const { keeper, threads } = keeperOver();

            keeper.close();

            const error = await FailureCapture.rejection(() => keeper.start(), LeaseKeeperMisuseError);

            expectMisuse(error, {
                reason: "thread-start-after-close",
                naming: ["after the keeper had been closed, with no thread started before it."],
                undone: "so no thread was started.",
            });
            expect(threads.started).toHaveLength(0);
        });

        test("a start() while the first is still starting is refused as thread-started-twice, and only one thread is started", async () =>
        {
            const renewer = new ScriptedLeaseRenewer({ opensWhenReleased: true });
            const threads = new InProcessLeaseThreads({ renewer: renewer });
            const { keeper } = keeperOver({ threads: threads });
            const firstStart = keeper.start();

            const error = await FailureCapture.rejection(() => keeper.start(), LeaseKeeperMisuseError);

            expectMisuse(error, { reason: "thread-started-twice", naming: [], undone: "so a second thread was not started." });

            renewer.releaseOpen();
            await firstStart;

            expect(threads.started).toHaveLength(1);
        });

        test("a lease asked for while the thread is still starting is refused, saying it was still starting", async () =>
        {
            const renewer = new ScriptedLeaseRenewer({ opensWhenReleased: true });
            const { keeper } = keeperOver({ threads: new InProcessLeaseThreads({ renewer: renewer }) });
            const starting = keeper.start();

            const error = await FailureCapture.rejection(
                () => keeper.keepWhile(LEASE, "NoteJob", null, async () => "never runs"),
                LeaseKeeperMisuseError
            );

            expectMisuse(error, {
                reason: "thread-not-running",
                naming: [`'NoteJob' (${LEASE.jobId})`, "was still starting, and had not yet reported that it was ready."],
                undone: "so the job was not run",
            });

            renewer.releaseOpen();
            await starting;
        });

        test("a keeper closed while its thread was starting closes the thread as soon as it is ready, unref'd, and keeps no lease on it", async () =>
        {
            const renewer = new ScriptedLeaseRenewer({ opensWhenReleased: true });
            const threads = new InProcessLeaseThreads({ renewer: renewer });
            const { keeper, recorded } = keeperOver({ threads: threads });
            const starting = keeper.start();

            keeper.close();
            renewer.releaseOpen();
            await starting;

            const thread = threads.latest();

            expect(thread.instructions).toEqual([{ type: "close" }]);
            expect(thread.isUnrefed).toBe(true);
            expect(await thread.exited).toBe(0);
            // No running listener was attached, so its closing and exit are heard by no one.
            expect(recorded.threadClosings).toEqual([]);
            expect(recorded.threadLosses).toEqual([]);

            const error = await FailureCapture.rejection(
                () => keeper.keepWhile(LEASE, "NoteJob", null, async () => "never runs"),
                LeaseKeeperMisuseError
            );

            expect(error.reason).toBe("thread-not-running");
            expect(error.message).toContain("had already been closed, because the worker is stopping.");
        });

        test("a start() after a running thread was closed is still thread-started-twice: a worker has one thread for its whole life", async () =>
        {
            const started = await startedKeeper();

            started.keeper.close();

            const error = await FailureCapture.rejection(() => started.keeper.start(), LeaseKeeperMisuseError);

            expect(error.reason).toBe("thread-started-twice");
        });
    });

    describe("keepWhile()", () =>
    {
        test("sends renew with the lease, the job's name and its deadline, keeps the lease while the work runs, and returns what the work returns", async () =>
        {
            const { keeper, threads, thread } = await startedKeeper();

            const result = await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                await passOneRenewalInterval(threads);

                expect(keeper.isKeeping(LEASE)).toBe(true);
                expect(thread.instructionsOf("stop")).toEqual([]);

                return "finished";
            });

            expect(result).toBe("finished");
            expect(thread.instructionsOf("renew")).toEqual([
                { type: "renew", lease: LEASE, jobName: "NoteJob", deadline: ATTEMPT_DEADLINE },
            ]);
            expect(threads.renewer.renewals).toEqual([LEASE]);
        });

        test("a null deadline reaches the thread as null, so an attempt with no timeout has no deadline", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                await letMessagesArrive();
            });

            expect(thread.instructionsOf("renew")).toEqual([{ type: "renew", lease: LEASE, jobName: "NoteJob", deadline: null }]);
        });

        test("passes the job's name to the thread as written, control characters, emoji and a lone surrogate included, since only the thread's echo sanitises", async () =>
        {
            const { keeper, thread } = await startedKeeper();
            const hostileJobName = "Note\x1b[2JJob \u{1F642} \uD800";

            await keeper.keepWhile(LEASE, hostileJobName, null, async () =>
            {
                await letMessagesArrive();
            });

            expect(thread.instructionsOf("renew")[0]?.jobName).toBe(hostileJobName);
        });

        test("stops keeping once the work returns: it sends stop for the job, and the thread renews nothing more", async () =>
        {
            const { keeper, threads, thread } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                await passOneRenewalInterval(threads);
            });

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["renew", "stop"]);
            expect(thread.instructionsOf("stop")).toEqual([{ type: "stop", jobId: LEASE.jobId }]);
            expect(keeper.isKeeping(LEASE)).toBe(false);

            await passOneRenewalInterval(threads);
            await threads.advance(RENEWAL_INTERVAL_MS * 10);

            expect(threads.renewer.renewals).toEqual([LEASE]);
            expect(threads.timers.active()).toEqual([]);
        });

        test("stops keeping when the work throws, and rethrows the work's own error", async () =>
        {
            const { keeper, threads, thread } = await startedKeeper();
            const handlerFailure = new Error("handler failed");

            const rejection = await FailureCapture.rejection(() => keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                await letMessagesArrive();

                throw handlerFailure;
            }));

            expect(rejection).toBe(handlerFailure);
            expect(thread.instructionsOf("stop")).toEqual([{ type: "stop", jobId: LEASE.jobId }]);
            expect(keeper.isKeeping(LEASE)).toBe(false);

            await letMessagesArrive();

            expect(threads.timers.active()).toEqual([]);
        });

        test("stops keeping when the work throws before it returns a promise at all", async () =>
        {
            const { keeper, thread } = await startedKeeper();
            const synchronousFailure = new Error("thrown before any promise");

            const throwAtOnce = (): Promise<void> =>
            {
                throw synchronousFailure;
            };

            const rejection = await FailureCapture.rejection(() => keeper.keepWhile(LEASE, "NoteJob", null, throwAtOnce));

            expect(rejection).toBe(synchronousFailure);
            expect(thread.instructionsOf("stop")).toEqual([{ type: "stop", jobId: LEASE.jobId }]);
            expect(keeper.isKeeping(LEASE)).toBe(false);
        });

        test("isKeeping() is true only for the lease kept, matched by its job id whichever object carries it", async () =>
        {
            const { keeper } = await startedKeeper();

            expect(keeper.isKeeping(LEASE)).toBe(false);

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                expect(keeper.isKeeping(LEASE)).toBe(true);
                expect(keeper.isKeeping({ jobId: LEASE.jobId, workerId: LEASE.workerId })).toBe(true);
                expect(keeper.isKeeping(OTHER_LEASE)).toBe(false);
            });

            expect(keeper.isKeeping(LEASE)).toBe(false);
        });

        test("a lease the thread reports lost is no longer kept, and no stop follows once the work returns, since the thread already stopped renewing it", async () =>
        {
            const { keeper, threads, thread, recorded } = await startedKeeper();

            threads.renewer.answerNext("lease-lost");

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                await passOneRenewalInterval(threads);

                expect(recorded.lostLeases).toEqual([LEASE.jobId]);
                expect(keeper.isKeeping(LEASE)).toBe(false);
            });

            expect(thread.instructionsOf("stop")).toEqual([]);
            expect(recorded.lostLeases).toEqual([LEASE.jobId]);
        });

        test("once a lease has been lost, the next job's lease is accepted and renewed", async () =>
        {
            const { keeper, threads, thread } = await startedKeeper();

            threads.renewer.answerNext("lease-lost");

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                await passOneRenewalInterval(threads);
            });
            await keeper.keepWhile(OTHER_LEASE, "SecondJob", null, async () =>
            {
                await passOneRenewalInterval(threads);

                expect(keeper.isKeeping(OTHER_LEASE)).toBe(true);
            });

            expect(thread.instructionsOf("renew").map((instruction) => instruction.lease)).toEqual([LEASE, OTHER_LEASE]);
            expect(threads.renewer.renewals).toEqual([LEASE, OTHER_LEASE]);
        });

        test.each([
            ["another job's lease", OTHER_LEASE, "SecondJob"],
            ["the kept job's own lease, asked for again", LEASE, "NoteJob"],
        ] as const)("%s, while a lease is kept, is refused as second-lease before its work runs, and the first lease is still kept", async (_, secondLease, secondJobName) =>
        {
            const { keeper, thread } = await startedKeeper();
            let hasSecondWorkRun = false;

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                const error = await FailureCapture.rejection(
                    () => keeper.keepWhile(secondLease, secondJobName, null, async () =>
                    {
                        hasSecondWorkRun = true;
                    }),
                    LeaseKeeperMisuseError
                );

                expectMisuse(error, {
                    reason: "second-lease",
                    naming: [
                        `keep the lease on job '${secondJobName}' (${secondLease.jobId})`,
                        `still keeping the lease on job '${LEASE.jobId}'`,
                    ],
                    undone: "The second job was not run, and its lease will lapse, so another worker can take it.",
                });
                expect(hasSecondWorkRun).toBe(false);
                // The refusal sent nothing: no renew for the second lease, and no stop for the first.
                expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["renew"]);
                expect(keeper.isKeeping(LEASE)).toBe(true);
            });
        });

        test("a lease asked for before start() is refused as thread-not-running, saying the thread had not been started", async () =>
        {
            const { keeper, threads } = keeperOver();
            let hasWorkRun = false;

            const error = await FailureCapture.rejection(
                () => keeper.keepWhile(LEASE, "NoteJob", null, async () =>
                {
                    hasWorkRun = true;
                }),
                LeaseKeeperMisuseError
            );

            expectMisuse(error, {
                reason: "thread-not-running",
                naming: [`keep the lease on job 'NoteJob' (${LEASE.jobId})`, "had not been started yet."],
                undone: "so the job was not run, and its lease will lapse, so another worker can take it.",
            });
            expect(hasWorkRun).toBe(false);
            expect(threads.started).toHaveLength(0);
            expect(keeper.isKeeping(LEASE)).toBe(false);
        });

        test("a lease asked for after a failed start is refused as thread-not-running, and nothing reaches the failed thread", async () =>
        {
            const threads = new InProcessLeaseThreads({ renewer: new ScriptedLeaseRenewer({ openFailure: new Error("connection refused") }) });
            const { keeper } = keeperOver({ threads: threads });

            await FailureCapture.rejection(() => keeper.start(), LeaseThreadStartError);

            const error = await FailureCapture.rejection(
                () => keeper.keepWhile(LEASE, "NoteJob", null, async () =>
                {
                    await letMessagesArrive();
                }),
                LeaseKeeperMisuseError
            );

            expectMisuse(error, {
                reason: "thread-not-running",
                naming: [`'NoteJob' (${LEASE.jobId})`, "had failed to start."],
                undone: "so the job was not run",
            });
            expect(threads.latest().instructions).toEqual([]);
        });

        test.each([
            ["after close()", (keeper: LeaseKeeper): void => keeper.close()],
            ["once the thread watches the exit", (keeper: LeaseKeeper): void => keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS)],
        ] as const)("a lease asked for %s is refused as thread-not-running, saying the thread had been closed", async (_, closeKeeper) =>
        {
            const { keeper, thread } = await startedKeeper();
            let hasWorkRun = false;

            closeKeeper(keeper);

            const instructionsBefore = thread.instructions.length;
            const error = await FailureCapture.rejection(
                () => keeper.keepWhile(OTHER_LEASE, "SecondJob", null, async () =>
                {
                    hasWorkRun = true;
                }),
                LeaseKeeperMisuseError
            );

            expectMisuse(error, {
                reason: "thread-not-running",
                naming: [`'SecondJob' (${OTHER_LEASE.jobId})`, "had already been closed, because the worker is stopping."],
                undone: "so the job was not run, and its lease will lapse, so another worker can take it.",
            });
            expect(hasWorkRun).toBe(false);
            expect(thread.instructions).toHaveLength(instructionsBefore);
        });
    });

    describe("replaceDeadline()", () =>
    {
        test("posts replace-deadline for the lease kept, matched by its job id, a null deadline included", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                keeper.replaceDeadline(LEASE, SETTLEMENT_DEADLINE);
                keeper.replaceDeadline({ jobId: LEASE.jobId, workerId: LEASE.workerId }, null);
                await letMessagesArrive();
            });

            expect(thread.instructionsOf("replace-deadline")).toEqual([
                { type: "replace-deadline", jobId: LEASE.jobId, deadline: SETTLEMENT_DEADLINE },
                { type: "replace-deadline", jobId: LEASE.jobId, deadline: null },
            ]);
        });

        test("posts nothing for a lease that is not the one kept", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                keeper.replaceDeadline(OTHER_LEASE, SETTLEMENT_DEADLINE);
            });

            expect(thread.instructionsOf("replace-deadline")).toEqual([]);
        });

        test("posts nothing when no lease is kept: before any job, and after the job's work has returned", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            keeper.replaceDeadline(LEASE, SETTLEMENT_DEADLINE);
            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                await letMessagesArrive();
            });
            keeper.replaceDeadline(LEASE, SETTLEMENT_DEADLINE);

            expect(thread.instructionsOf("replace-deadline")).toEqual([]);
        });

        test("posts nothing once the thread has reported the lease lost, so a lost lease is never kept again", async () =>
        {
            const { keeper, threads, thread } = await startedKeeper();

            threads.renewer.answerNext("lease-lost");

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                await passOneRenewalInterval(threads);
                keeper.replaceDeadline(LEASE, SETTLEMENT_DEADLINE);
            });

            expect(thread.instructionsOf("replace-deadline")).toEqual([]);
        });

        test("posts nothing, and does not throw, once the thread has died, since only the thread enforces a deadline", async () =>
        {
            MainThreadRenewalInterval.install();

            const { keeper, thread } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                keeper.replaceDeadline(LEASE, SETTLEMENT_DEADLINE);
            });

            expect(thread.instructionsOf("replace-deadline")).toEqual([]);
        });

        test("posts nothing once a renewal from the main thread has found the lease lost", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, mainThreadRenewer, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            mainThreadRenewer.answerNext("lease-lost");

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                await interval.fireLatest();

                expect(recorded.lostLeases).toEqual([LEASE.jobId]);

                keeper.replaceDeadline(LEASE, SETTLEMENT_DEADLINE);
            });

            expect(thread.instructionsOf("replace-deadline")).toEqual([]);
        });
    });

    describe("runUnderDeadline()", () =>
    {
        test("arms a deadline of its own before the work runs, cancels it once the work returns, and returns what the work returns", async () =>
        {
            const { keeper, threads, thread } = await startedKeeper();
            const armDeadline: LeaseThreadInstruction = {
                type: "arm-deadline",
                jobId: LEASE.jobId,
                jobName: "LeftoverJob",
                deadline: UNSETTLED_WORK_DEADLINE,
            };
            const deadlineOnThreadMs = UNSETTLED_WORK_DEADLINE.inMs + GRACE_MS;

            const result = await keeper.runUnderDeadline(LEASE, "LeftoverJob", UNSETTLED_WORK_DEADLINE, async () =>
            {
                expect(thread.instructions).toEqual([armDeadline]);

                await letMessagesArrive();

                // The thread holds the deadline while the work runs: its inMs plus the grace period.
                expect(threads.timers.active()).toEqual([{ kind: "once", periodMs: deadlineOnThreadMs, nextAtMs: deadlineOnThreadMs }]);

                return 7;
            });

            expect(result).toBe(7);
            expect(thread.instructions).toEqual([armDeadline, { type: "cancel-deadline", jobId: LEASE.jobId }]);

            await letMessagesArrive();

            expect(threads.timers.active()).toEqual([]);
        });

        test("cancels the deadline when the work throws, and rethrows the work's own error", async () =>
        {
            const { keeper, thread } = await startedKeeper();
            const waitFailure = new Error("the wait failed");

            const rejection = await FailureCapture.rejection(() => keeper.runUnderDeadline(LEASE, "LeftoverJob", UNSETTLED_WORK_DEADLINE, async () =>
            {
                throw waitFailure;
            }));

            expect(rejection).toBe(waitFailure);
            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["arm-deadline", "cancel-deadline"]);
            expect(thread.instructionsOf("cancel-deadline")).toEqual([{ type: "cancel-deadline", jobId: LEASE.jobId }]);
        });

        test.each([
            ["another job's", OTHER_LEASE, "LeftoverJob"],
            ["the kept job's own", LEASE, "NoteJob"],
        ] as const)("a deadline for %s wait while a lease is kept is refused as deadline-while-lease-kept, before its work runs and before anything is armed", async (_, waitLease, waitJobName) =>
        {
            const { keeper, thread } = await startedKeeper();
            let hasWaitRun = false;

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                const error = await FailureCapture.rejection(
                    () => keeper.runUnderDeadline(waitLease, waitJobName, UNSETTLED_WORK_DEADLINE, async () =>
                    {
                        hasWaitRun = true;
                    }),
                    LeaseKeeperMisuseError
                );

                expectMisuse(error, {
                    reason: "deadline-while-lease-kept",
                    naming: [
                        `code from job '${waitJobName}' (${waitLease.jobId})`,
                        `still keeping the lease on job '${LEASE.jobId}'`,
                    ],
                    undone: "The wait was not started.",
                });
                expect(hasWaitRun).toBe(false);
                expect(keeper.isKeeping(LEASE)).toBe(true);
            });

            expect(thread.instructionsOf("arm-deadline")).toEqual([]);
            expect(thread.instructionsOf("cancel-deadline")).toEqual([]);
        });

        test("runs the work with no deadline once the thread has died, since nothing is left to enforce one", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            thread.die({ kind: "exit", exitCode: 1 });

            const result = await keeper.runUnderDeadline(LEASE, "LeftoverJob", UNSETTLED_WORK_DEADLINE, async () =>
            {
                return "waited";
            });

            expect(result).toBe("waited");
            expect(thread.instructions).toEqual([]);
        });

        test.each([
            ["before start()", "had not been started yet.", async (): Promise<LeaseKeeper> => keeperOver().keeper],
            [
                "after a failed start",
                "had failed to start.",
                async (): Promise<LeaseKeeper> =>
                {
                    const threads = new InProcessLeaseThreads({ renewer: new ScriptedLeaseRenewer({ openFailure: new Error("refused") }) });
                    const { keeper } = keeperOver({ threads: threads });

                    await FailureCapture.rejection(() => keeper.start(), LeaseThreadStartError);

                    return keeper;
                },
            ],
            [
                "after close()",
                "had already been closed, because the worker is stopping.",
                async (): Promise<LeaseKeeper> =>
                {
                    const { keeper } = await startedKeeper();

                    keeper.close();

                    return keeper;
                },
            ],
            [
                "once the thread watches the exit",
                "had already been closed, because the worker is stopping.",
                async (): Promise<LeaseKeeper> =>
                {
                    const { keeper } = await startedKeeper();

                    keeper.closeWatchingExit(OTHER_LEASE.jobId, "OtherLeftoverJob", EXIT_BUDGET_MS);

                    return keeper;
                },
            ],
        ] as const)("regression: a deadline asked for %s is refused as thread-not-running, before its work runs", async (_, threadPhrase, keeperInState) =>
        {
            // It used to run the work with no deadline at all, though a
            // live thread was never there to enforce one.
            const keeper = await keeperInState();
            let hasWorkRun = false;

            const error = await FailureCapture.rejection(
                () => keeper.runUnderDeadline(LEASE, "LeftoverJob", UNSETTLED_WORK_DEADLINE, async () =>
                {
                    hasWorkRun = true;
                }),
                LeaseKeeperMisuseError
            );

            expectMisuse(error, {
                reason: "thread-not-running",
                naming: [`enforce a deadline while it waits for code from job 'LeftoverJob' (${LEASE.jobId})`, threadPhrase],
                undone: "so the wait was not started.",
            });
            expect(hasWorkRun).toBe(false);
        });

        test("sends no cancel-deadline when the thread died while the work ran", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.runUnderDeadline(LEASE, "LeftoverJob", UNSETTLED_WORK_DEADLINE, async () =>
            {
                thread.die({ kind: "error", message: "out of memory" });
            });

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["arm-deadline"]);
        });

        test("sends no cancel-deadline when the keeper was closed while the work ran, since the close has cleared it", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.runUnderDeadline(LEASE, "LeftoverJob", UNSETTLED_WORK_DEADLINE, async () =>
            {
                keeper.close();
            });

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["arm-deadline", "close"]);
        });
    });

    describe("close() and closeWatchingExit()", () =>
    {
        test("close() posts close once however often it is called, and the exit that follows is not a loss", async () =>
        {
            const { keeper, thread, recorded } = await startedKeeper();

            keeper.close();
            keeper.close();

            expect(thread.instructionsOf("close")).toEqual([{ type: "close" }]);
            expect(await thread.exited).toBe(0);
            expect(recorded.threadClosings).toEqual([null]);
            expect(recorded.threadLosses).toEqual([]);
            expect(keeper.hasLostThread).toBe(false);
        });

        test("an error from the thread after close() is not a loss either", async () =>
        {
            const { keeper, thread, recorded } = await startedKeeper();

            keeper.close();
            thread.die({ kind: "error", message: "failed while closing" });

            expect(recorded.threadLosses).toEqual([]);
            expect(keeper.hasLostThread).toBe(false);
        });

        test("close() while a lease is kept lets go of it, so the work returning afterwards sends no stop", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                keeper.close();

                expect(keeper.isKeeping(LEASE)).toBe(false);
            });

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["renew", "close"]);
        });

        test("close() before start() posts nothing, and leaves no thread to start a lease on", async () =>
        {
            const { keeper, threads } = keeperOver();

            keeper.close();

            expect(threads.started).toHaveLength(0);
            expect(keeper.hasLostThread).toBe(false);
        });

        test("closeWatchingExit() posts close-watching-exit with the job and the shutdown budget, and lets go of any kept lease", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", ATTEMPT_DEADLINE, async () =>
            {
                keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS);

                expect(keeper.isKeeping(LEASE)).toBe(false);
            });

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["renew", "close-watching-exit"]);
            expect(thread.instructionsOf("close-watching-exit")).toEqual([
                { type: "close-watching-exit", jobId: LEASE.jobId, jobName: "LeftoverJob", exitBudgetMs: EXIT_BUDGET_MS },
            ]);
        });

        test("close() after closeWatchingExit() posts nothing, and neither does a second closeWatchingExit()", async () =>
        {
            const { keeper, thread } = await startedKeeper();

            keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS);
            keeper.close();
            keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS);

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["close-watching-exit"]);
        });

        test("while the thread watches the exit the keeper answers every ping, so the thread kills nothing, ends once the watch is over, and that exit is not a loss", async () =>
        {
            const { keeper, threads, thread, recorded } = await startedKeeper();

            keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS);
            await letMessagesArrive();

            // One ping interval at a time, so each pong reaches the thread before the next ping is due.
            for (let elapsedMs = 0; elapsedMs < EXIT_BUDGET_MS + GRACE_MS; elapsedMs += LeaseThread.EXIT_WATCH_PING_INTERVAL_MS)
            {
                await threads.advance(LeaseThread.EXIT_WATCH_PING_INTERVAL_MS);
            }

            expect(await thread.exited).toBe(0);

            const pingsHeard = thread.reports.filter((report) => report.type === "ping").length;

            expect(pingsHeard).toBeGreaterThanOrEqual((EXIT_BUDGET_MS + GRACE_MS) / LeaseThread.EXIT_WATCH_PING_INTERVAL_MS - 1);
            expect(thread.instructionsOf("pong")).toHaveLength(pingsHeard);
            expect(thread.kills).toBe(0);
            expect(recorded.threadClosings).toEqual([null]);
            expect(recorded.threadLosses).toEqual([]);
        });

        test("closeWatchingExit() once the thread has died closes as close() does: the main thread's renewals stop, and a later lease is refused as closed", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                keeper.closeWatchingExit(LEASE.jobId, "LeftoverJob", EXIT_BUDGET_MS);

                expect(interval.isLatestCleared()).toBe(true);
                expect(keeper.isKeeping(LEASE)).toBe(false);
            });

            const error = await FailureCapture.rejection(
                () => keeper.keepWhile(OTHER_LEASE, "SecondJob", null, async () =>
                {
                    await letMessagesArrive();
                }),
                LeaseKeeperMisuseError
            );

            expect(error.reason).toBe("thread-not-running");
            expect(error.message).toContain("had already been closed");
            expect(thread.instructionsOf("close-watching-exit")).toEqual([]);
            expect(thread.instructionsOf("close")).toEqual([]);
        });

        test("close() once the thread has died stops the main thread's renewals and posts nothing", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                keeper.close();

                expect(interval.isLatestCleared()).toBe(true);
            });

            expect(thread.instructions.map((instruction) => instruction.type)).toEqual(["renew"]);
        });
    });

    describe("the thread's reports", () =>
    {
        test("a ping is answered with a pong", async () =>
        {
            const { thread } = await startedKeeper();

            thread.emit("message", { type: "ping" } satisfies LeaseThreadReport);

            expect(thread.instructionsOf("pong")).toEqual([{ type: "pong" }]);
        });

        test("a start report heard after the start changes nothing: no answer and no event", async () =>
        {
            const { thread, recorded } = await startedKeeper();

            thread.emit("message", { type: "ready" } satisfies LeaseThreadReport);
            thread.emit("message", { type: "start-failed", reason: "connection refused" } satisfies LeaseThreadReport);

            expect(thread.instructions).toEqual([]);
            expect([recorded.lostLeases, recorded.renewalFailures, recorded.threadLosses, recorded.threadClosings]).toEqual([[], [], [], []]);
        });

        test("lease-lost for a job that is not the one kept still reaches onLeaseLost, and the kept lease stays kept: the worker decides which running job, if any, it is about", async () =>
        {
            const { keeper, threads, thread, recorded } = await startedKeeper();

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.emit("message", { type: "lease-lost", jobId: OTHER_LEASE.jobId } satisfies LeaseThreadReport);

                expect(recorded.lostLeases).toEqual([OTHER_LEASE.jobId]);
                expect(keeper.isKeeping(LEASE)).toBe(true);

                await passOneRenewalInterval(threads);
            });

            expect(threads.renewer.renewals).toEqual([LEASE]);
            expect(thread.instructionsOf("stop")).toEqual([{ type: "stop", jobId: LEASE.jobId }]);
        });

        test("lease-lost with no lease kept still reaches onLeaseLost", async () =>
        {
            const { thread, recorded } = await startedKeeper();

            thread.emit("message", { type: "lease-lost", jobId: LEASE.jobId } satisfies LeaseThreadReport);

            expect(recorded.lostLeases).toEqual([LEASE.jobId]);
        });

        test("a renewal-failed report for a job whose lease is no longer kept is not passed on, though it was on its way as the stop went out", async () =>
        {
            const { keeper, thread, recorded } = await startedKeeper();
            const lateReport: LeaseThreadReport = {
                type: "renewal-failed",
                jobId: LEASE.jobId,
                jobName: "NoteJob",
                reason: "Connection terminated unexpectedly",
                consecutiveFailures: 1,
                leaseRemainingMs: 10,
            };

            await keeper.keepWhile(LEASE, "NoteJob", null, async () => "settled");
            // As the thread's port delivers it, after the keeper let the lease go.
            thread.emit("message", lateReport);

            expect(recorded.renewalFailures).toEqual([]);

            await keeper.keepWhile(OTHER_LEASE, "SecondJob", null, async () =>
            {
                thread.emit("message", lateReport);
            });

            expect(recorded.renewalFailures).toEqual([]);
        });

        test("renewal-failed reaches onRenewalFailed with the job and the reason as written, and the lease is still kept and renewed again", async () =>
        {
            const { keeper, threads, recorded } = await startedKeeper();
            const reason = "connection reset \x1b[2J \u{1F642}";

            threads.renewer.answerNext(new Error(reason));

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                await passOneRenewalInterval(threads);

                expect(recorded.renewalFailures).toEqual([{
                    jobId: LEASE.jobId,
                    jobName: "NoteJob",
                    reason: reason,
                    consecutiveFailures: 1,
                    leaseRemainingMs: LEASE_MS - Math.floor(LEASE_MS / 3),
                }]);
                expect(keeper.isKeeping(LEASE)).toBe(true);

                await passOneRenewalInterval(threads);
            });

            expect(threads.renewer.renewals).toEqual([LEASE, LEASE]);
            expect(recorded.lostLeases).toEqual([]);
        });

        test.each([
            ["null after a clean close", {}, null],
            ["the reason when the connection did not close cleanly", { closeFailure: new Error("socket hang up") }, "socket hang up"],
        ] as const)("closed reaches onThreadClosed with %s", async (_, renewerOptions, closeFailure) =>
        {
            const threads = new InProcessLeaseThreads({ renewer: new ScriptedLeaseRenewer(renewerOptions) });
            const { keeper, thread, recorded } = await startedKeeper({ threads: threads });

            keeper.close();

            expect(await thread.exited).toBe(0);
            expect(recorded.threadClosings).toEqual([closeFailure]);
        });
    });

    describe("a thread that dies", () =>
    {
        test.each([
            ["with an error", [{ kind: "error", message: "out of memory" }], "it failed: out of memory"],
            ["with an exit", [{ kind: "exit", exitCode: 9 }], "it exited with code 9"],
            ["with an exit code of 0 that no close asked for", [{ kind: "exit", exitCode: 0 }], "it exited with code 0"],
        ] as const)("%s while a lease is kept reaches onThreadLost with the reason, and renewals move to the main thread", async (_, deaths, reason) =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, recorded, mainThreadRenewer } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            expect(keeper.hasLostThread).toBe(false);

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                for (const death of deaths)
                {
                    thread.die(death);
                }

                expect(recorded.threadLosses).toEqual([reason]);
                expect(keeper.hasLostThread).toBe(true);
                expect(interval.armedPeriodsMs()).toEqual([UNREACHED_LEASE_MS / 3]);

                await interval.fireLatest();

                expect(mainThreadRenewer.renewals).toEqual([LEASE]);
            });
        });

        test("Regression: a lease-lost report heard after the thread died stops the main-thread renewals, which otherwise outlived the job", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "error", message: "out of memory" });

                expect(interval.isLatestCleared()).toBe(false);

                // A report the thread sent before it died, arriving after.
                thread.emit("message", { type: "lease-lost", jobId: LEASE.jobId });

                expect(recorded.lostLeases).toEqual([LEASE.jobId]);
                expect(interval.isLatestCleared()).toBe(true);
            });
        });

        test("an error followed by the thread's exit is one loss, reported once", async () =>
        {
            MainThreadRenewalInterval.install();

            const { keeper, thread, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "error", message: "out of memory" });
                thread.emit("exit", 1);
            });

            expect(recorded.threadLosses).toEqual(["it failed: out of memory"]);
        });

        test.each([
            [1, 1],
            [2, 1],
            [3, 1],
            [30, 10],
            [31, 10],
            [UNREACHED_LEASE_MS, 1_000_000],
            [2_147_483_647, 715_827_882],
        ] as const)("a lease of %d ms is renewed from the main thread every %d ms: a third of the lease, never less than 1 ms", async (leaseMs, periodMs) =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread } = await startedKeeper({ leaseMs: leaseMs });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
            });

            expect(interval.armedPeriodsMs()).toEqual([periodMs]);
        });

        test("the main thread's renewal interval lets the process end without it", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });

                expect(interval.isLatestReferenced()).toBe(false);
            });
        });

        test("the main thread renews the kept lease on its own, on the real interval, while the work runs", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, mainThreadRenewer } = await startedKeeper({ leaseMs: LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });

                await waitUntil(() => mainThreadRenewer.renewals.length >= 2, "the main thread has renewed the lease twice on its own", 2_000);
            });

            expect(mainThreadRenewer.renewals.every((renewedLease) => renewedLease.jobId === LEASE.jobId)).toBe(true);
            expect(interval.isLatestCleared()).toBe(true);
        });

        test("one main-thread renewal at a time: while one waits on the store, the next ones skip, and the one after it runs", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, mainThreadRenewer } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            mainThreadRenewer.answerNext("hang");

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                await interval.fireLatest();
                await interval.fireLatest();
                await interval.fireLatest();

                expect(mainThreadRenewer.renewals).toEqual([LEASE]);

                mainThreadRenewer.releaseHung("settled");
                await letMessagesArrive();
                await interval.fireLatest();

                expect(mainThreadRenewer.renewals).toEqual([LEASE, LEASE]);
            });
        });

        test.each([
            ["returns", async (): Promise<void> =>
            {
                await letMessagesArrive();
            }],
            ["throws", async (): Promise<void> =>
            {
                await letMessagesArrive();

                throw new Error("handler failed");
            }],
        ] as const)("the main thread's renewals stop when the work %s", async (_, finishWork) =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });

                expect(interval.isLatestCleared()).toBe(false);

                await finishWork();
            }).catch((workFailure: unknown) =>
            {
                expect(workFailure).toBeInstanceOf(Error);
            });

            expect(interval.isLatestCleared()).toBe(true);
            expect(keeper.isKeeping(LEASE)).toBe(false);
            // A dead thread is told nothing, a stop included.
            expect(thread.instructionsOf("stop")).toEqual([]);
        });

        test("a main-thread renewal answering lease-lost reaches onLeaseLost once, lets go of the lease, and stops the renewals", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, mainThreadRenewer, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            mainThreadRenewer.answerNext("lease-lost");

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                await interval.fireLatest();

                expect(recorded.lostLeases).toEqual([LEASE.jobId]);
                expect(keeper.isKeeping(LEASE)).toBe(false);
                expect(interval.isLatestCleared()).toBe(true);
            });

            expect(mainThreadRenewer.renewals).toEqual([LEASE]);
            expect(recorded.lostLeases).toEqual([LEASE.jobId]);
        });

        test("regression: a main-thread renewal still waiting when its job settles never reports a loss for the next job's lease", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, mainThreadRenewer, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            mainThreadRenewer.answerNext("hang");

            await keeper.keepWhile(LEASE, "FirstJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                await interval.fireLatest();
            });
            await keeper.keepWhile(OTHER_LEASE, "SecondJob", null, async () =>
            {
                // The first job's renewal, still waiting, now answers that its lease was lost.
                mainThreadRenewer.releaseHung("lease-lost");
                await letMessagesArrive();

                expect(recorded.lostLeases).toEqual([]);
                expect(keeper.isKeeping(OTHER_LEASE)).toBe(true);
                expect(interval.armedPeriodsMs()).toHaveLength(2);

                await interval.fireLatest();
            });

            expect(mainThreadRenewer.renewals).toEqual([LEASE, OTHER_LEASE]);
        });

        test.each([
            ["an Error", (): Promise<LeaseSettlement> => Promise.reject(new Error("connection reset")), "connection reset"],
            ["a string", (): Promise<LeaseSettlement> => Promise.reject("socket closed"), "socket closed"],
            [
                "an object whose text cannot be read",
                (): Promise<LeaseSettlement> => Promise.reject(Object.create(null)),
                "[object Object] (its own text could not be read)",
            ],
            [
                "an Error thrown before any promise",
                (): Promise<LeaseSettlement> =>
                {
                    throw new Error("thrown before any promise");
                },
                "thrown before any promise",
            ],
        ] as const)("a main-thread renewal failing with %s reaches onRenewalFailed, described, and the next renewal still runs", async (_, failFirstRenewal, reason) =>
        {
            const interval = MainThreadRenewalInterval.install();
            const renewedLeases: JobLease[] = [];

            const renewOnMainThread = async (lease: JobLease): Promise<LeaseSettlement> =>
            {
                renewedLeases.push(lease);

                return renewedLeases.length === 1 ? await failFirstRenewal() : "settled";
            };

            const { keeper, thread, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS, renewOnMainThread: renewOnMainThread });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                await interval.fireLatest();

                // The thread died while keeping the lease, so when it last extended it is not known.
                expect(recorded.renewalFailures).toEqual([{
                    jobId: LEASE.jobId,
                    jobName: "NoteJob",
                    reason: reason,
                    consecutiveFailures: 1,
                    leaseRemainingMs: null,
                }]);
                expect(keeper.isKeeping(LEASE)).toBe(true);

                await interval.fireLatest();
            });

            expect(renewedLeases).toEqual([LEASE, LEASE]);
            expect(recorded.lostLeases).toEqual([]);
        });

        test("main-thread failures are counted in a row, and once a main-thread renewal goes through the lease's time left is known again", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const answers: readonly ("fail" | "settled")[] = ["fail", "fail", "settled", "fail"];
            let renewalCount = 0;

            const renewOnMainThread = async (): Promise<LeaseSettlement> =>
            {
                const answer = answers[renewalCount] ?? "settled";

                renewalCount += 1;

                if (answer === "fail")
                {
                    throw new Error("Connection terminated unexpectedly");
                }

                return answer;
            };

            const { keeper, thread, recorded } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS, renewOnMainThread: renewOnMainThread });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });

                for (let tick = 0; tick < answers.length; tick += 1)
                {
                    await interval.fireLatest();
                }
            });

            expect(recorded.renewalFailures.map((failure) => failure.consecutiveFailures)).toEqual([1, 2, 1]);
            expect(recorded.renewalFailures.map((failure) => failure.leaseRemainingMs === null)).toEqual([true, true, false]);
            expect(recorded.renewalFailures[2]?.leaseRemainingMs).toBeGreaterThan(UNREACHED_LEASE_MS - 1_000);
            expect(recorded.renewalFailures.every((failure) => failure.jobName === "NoteJob")).toBe(true);
        });

        test("a lease first kept after the thread died has a known time left from the start, since it was just reserved", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, recorded } = await startedKeeper({
                leaseMs: UNREACHED_LEASE_MS,
                renewOnMainThread: async (): Promise<LeaseSettlement> =>
                {
                    throw new Error("Connection terminated unexpectedly");
                },
            });

            thread.die({ kind: "exit", exitCode: 1 });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                await interval.fireLatest();
            });

            expect(recorded.renewalFailures).toEqual([expect.objectContaining({ consecutiveFailures: 1 })]);
            expect(recorded.renewalFailures[0]?.leaseRemainingMs).toBeGreaterThan(UNREACHED_LEASE_MS - 1_000);
        });

        test("a main-thread renewal that fails after its job settled is not reported", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const renewal = Promise.withResolvers<LeaseSettlement>();
            const { keeper, thread, recorded } = await startedKeeper({
                leaseMs: UNREACHED_LEASE_MS,
                renewOnMainThread: async (): Promise<LeaseSettlement> => await renewal.promise,
            });

            await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
            {
                thread.die({ kind: "exit", exitCode: 1 });
                void interval.fireLatest();
            });

            renewal.reject(new Error("Connection terminated unexpectedly"));
            await letMessagesArrive();

            expect(recorded.renewalFailures).toEqual([]);
        });

        test("a lease kept after the loss is renewed from the main thread, and nothing is sent to the dead thread", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, mainThreadRenewer } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            thread.die({ kind: "exit", exitCode: 1 });

            await keeper.keepWhile(OTHER_LEASE, "SecondJob", ATTEMPT_DEADLINE, async () =>
            {
                expect(keeper.isKeeping(OTHER_LEASE)).toBe(true);

                await interval.fireLatest();
            });

            expect(mainThreadRenewer.renewals).toEqual([OTHER_LEASE]);
            expect(interval.isLatestCleared()).toBe(true);
            expect(thread.instructions).toEqual([]);
        });

        test("a thread that dies with no lease kept starts no main-thread renewals", async () =>
        {
            const interval = MainThreadRenewalInterval.install();
            const { keeper, thread, recorded, mainThreadRenewer } = await startedKeeper({ leaseMs: UNREACHED_LEASE_MS });

            thread.die({ kind: "exit", exitCode: 1 });

            expect(recorded.threadLosses).toEqual(["it exited with code 1"]);
            expect(keeper.hasLostThread).toBe(true);
            expect(interval.armedPeriodsMs()).toEqual([]);
            expect(mainThreadRenewer.renewals).toEqual([]);
        });
    });
});
