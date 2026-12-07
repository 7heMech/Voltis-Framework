import { describe, expect, test } from "bun:test";
import { MessageChannel } from "node:worker_threads";

import type { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LeaseRenewalUnconfirmedError } from "@voltis/modules/Queue/Errors/LeaseRenewalUnconfirmedError";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "@voltis/modules/Queue/Types/JobSettlement";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "@voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import type { DeadlinePhase } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { InProcessLeaseThread } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessLeaseThreads } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import { ManualLeaseThreadTimers } from "@voltis/modules/Testing/Internal/Queue/ManualLeaseThreadTimers";
import type { ManualTimer } from "@voltis/modules/Testing/Internal/Queue/ManualLeaseThreadTimers";
import { ScriptedLeaseRenewer } from "@voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * The lease thread's own side: a real `LeaseThread`, run in-process over
 * a `MessageChannel` by `InProcessLeaseThreads`, with a scripted renewer,
 * a clock the case moves by hand, and a process control that records the
 * line before a kill and the kill itself, rather than end the runner.
 *
 * The thread is what keeps a job's lease while a job whose code never
 * awaits blocks the main thread, and what kills a process whose main
 * thread is blocked past a deadline, so the job's lease lapses and
 * another worker can reclaim it. A thread that renewed two leases at once,
 * kept a lost lease, killed a free worker, or never killed a blocked one,
 * would either run a job on two workers or leave it reserved by a process
 * that will never finish it. The main thread's side, `LeaseKeeper`, and
 * the worker over both, have suites of their own.
 */

/** A lease of 30ms, renewed every 10ms, so a case moves the clock in small steps. */
const LEASE_MS = 30;
const RENEWAL_INTERVAL_MS = 10;

/**
 * The grace period a thread is given unless a case says otherwise: a
 * worker's default `worker.blockedThreadGrace`, which the timings below are
 * written in.
 */
const GRACE_MS = QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS;

/**
 * A grace period other than the default, for the cases that show a thread
 * keeps to the grace it was given.
 */
const CONFIGURED_GRACE_MS = 7_000;
const PING_INTERVAL_MS = LeaseThread.EXIT_WATCH_PING_INTERVAL_MS;

const JOB_A: JobLease = { jobId: "0197c0de-0000-7000-8000-00000000000a", workerId: "worker-a" };
const JOB_B: JobLease = { jobId: "0197c0de-0000-7000-8000-00000000000b", workerId: "worker-a" };

/** A deadline far enough off that no case reaches it by accident. */
const DISTANT_DEADLINE_MS = 10_000_000;

/** What a worker starts its thread with, for a store the scripted renewer stands in for. */
function threadStart(leaseMs: number = LEASE_MS, graceMs: number = GRACE_MS): LeaseThreadStart
{
    return {
        kind: LeaseThread.WORKER_DATA_KIND,
        plan: InProcessLeaseThreads.planFor(JOB_A.workerId),
        leaseMs: leaseMs,
        blockedThreadGraceMs: graceMs,
    };
}

/** Starts a thread through `threads`, and waits until it has reported ready. */
async function readyThread(
    threads: InProcessLeaseThreads,
    leaseMs: number = LEASE_MS,
    graceMs: number = GRACE_MS
): Promise<InProcessLeaseThread>
{
    threads.starter(threadStart(leaseMs, graceMs));
    await InProcessLeaseThread.afterPendingReports();

    const thread = threads.latest();

    if (thread.reports[0]?.type !== "ready")
    {
        throw new Error(`The lease thread did not report ready: it reported ${JSON.stringify(thread.reports)}.`);
    }

    return thread;
}

/** Sends `instruction` to the thread, as its worker's main thread does, and lets it arrive. */
async function instruct(thread: InProcessLeaseThread, instruction: LeaseThreadInstruction): Promise<void>
{
    thread.postMessage(instruction);
    await InProcessLeaseThread.afterPendingReports();
}

/** Tells the thread to keep `lease` for job `jobName`, under an attempt's deadline of `deadlineInMs`, or none. */
async function keepLease(
    thread: InProcessLeaseThread,
    lease: JobLease,
    deadlineInMs: number | null,
    jobName: string = "NoteJob"
): Promise<void>
{
    await instruct(thread, {
        type: "renew",
        lease: lease,
        jobName: jobName,
        deadline: deadlineInMs === null ? null : { phase: "attempt", inMs: deadlineInMs },
    });
}

/** The reports the thread sent after `ready`, in order. */
function reportsAfterReady(thread: InProcessLeaseThread): readonly LeaseThreadReport[]
{
    return thread.reports.slice(1);
}

/** How many times the thread asked its main thread to answer. */
function pingsSent(thread: InProcessLeaseThread): number
{
    return thread.reports.filter((report) => report.type === "ping").length;
}

/** The timers of `kind` the thread still has armed on the clock. */
function armedTimers(threads: InProcessLeaseThreads, kind: ManualTimer["kind"]): readonly ManualTimer[]
{
    return threads.timers.active().filter((armedTimer) => armedTimer.kind === kind);
}

/**
 * Where a thread is, read without waiting for it to finish: its exit code,
 * `null` for a silent thread, which never runs (as the helper's `exited`
 * says), or `still-running`.
 */
type ThreadProgress = ExitCode | null | "still-running";

/**
 * The thread's progress, read without waiting for it. The helper hands the
 * exit code on only after every report the thread sent has arrived, so a
 * case lets those arrive (`afterPendingReports()`) before it reads an exit
 * it expects.
 */
function observeExit(thread: InProcessLeaseThread): () => ThreadProgress
{
    let progress: ThreadProgress = "still-running";

    void thread.exited.then((finishedWith) =>
    {
        progress = finishedWith;
    });

    return () => progress;
}

/**
 * Answers every ping the thread sends with a pong, as a free main thread
 * does, until the function handed back is called.
 */
function answerEveryPing(thread: InProcessLeaseThread): () => void
{
    const answerPing = (report: LeaseThreadReport): void =>
    {
        if (report.type === "ping")
        {
            thread.postMessage({ type: "pong" });
        }
    };

    thread.on("message", answerPing);

    return () =>
    {
        thread.off("message", answerPing);
    };
}

/**
 * Moves the clock on in `stepCount` steps of `stepMs`, letting each
 * step's reports, and any answers to them, arrive before the next.
 */
async function advanceInSteps(threads: InProcessLeaseThreads, stepMs: number, stepCount: number): Promise<void>
{
    for (let step = 0; step < stepCount; step += 1)
    {
        await threads.advance(stepMs);
    }
}


/**
 * A scripted renewer whose next renewals throw values that are not
 * `Error`s, as code a renewer calls into can, after recording the lease
 * as every renewal does.
 */
class NonErrorThrowingLeaseRenewer extends ScriptedLeaseRenewer
{
    private readonly valuesToThrow: { readonly thrown: unknown }[] = [];

    public throwOnNextRenewals(...thrownValues: readonly unknown[]): this
    {
        this.valuesToThrow.push(...thrownValues.map((thrown) => ({ thrown: thrown })));

        return this;
    }

    public override async renew(lease: JobLease): Promise<LeaseSettlement>
    {
        const settlement = await super.renew(lease);
        const nextThrow = this.valuesToThrow.shift();

        if (nextThrow !== undefined)
        {
            throw nextThrow.thrown;
        }

        return settlement;
    }
}

/**
 * A thread over a channel of the case's own, whose stderr refuses every
 * write, as a closed pipe does. The in-process helper's stderr always
 * takes the line, and these cases need one that does not.
 */
class UnwritableStderrThread
{
    public readonly timers: ManualLeaseThreadTimers = new ManualLeaseThreadTimers();
    public readonly running: Promise<ExitCode>;

    private readonly channel: MessageChannel = new MessageChannel();
    private killCount: number = 0;

    public constructor()
    {
        const thread = new LeaseThread({
            leaseMs: LEASE_MS,
            blockedThreadGraceMs: GRACE_MS,
            port: this.channel.port2,
            renewer: new ScriptedLeaseRenewer(),
            timers: this.timers,
            processControl: {
                writeLastLine: () =>
                {
                    throw new Error("EPIPE: broken pipe, write");
                },
                killProcess: () =>
                {
                    this.killCount += 1;
                },
            },
        });

        this.running = thread.run();
    }

    public get kills(): number
    {
        return this.killCount;
    }

    public async instruct(instruction: LeaseThreadInstruction): Promise<void>
    {
        this.channel.port1.postMessage(instruction);
        await InProcessLeaseThread.afterPendingReports();
    }

    /** Closes the thread as its worker would, and the case's side of the channel. */
    public async close(): Promise<ExitCode>
    {
        await this.instruct({ type: "close" });

        const exitCode = await this.running;

        this.closeChannel();

        return exitCode;
    }

    /** Closes the channel, for a thread left watching an exit no one will advance the clock through. */
    public closeChannel(): void
    {
        this.channel.port1.close();
    }
}

/** How a worker gives its main thread one stretch's deadline, and what only that stretch's kill line says. */
type MissedDeadlineCase = {
    readonly phase: DeadlinePhase;
    readonly instruction: string;
    readonly armDeadline: (thread: InProcessLeaseThread, inMs: number) => Promise<void>;
    readonly uniquePhrase: string;
    readonly lastSentence: string;
};

const LEASE_LAPSES = "The job's lease will lapse, and another worker will reclaim it.";

const MISSED_DEADLINE_CASES: readonly MissedDeadlineCase[] = [
    {
        phase: "attempt",
        instruction: "renew",
        armDeadline: async (thread, inMs) =>
        {
            await instruct(thread, { type: "renew", lease: JOB_A, jobName: "SpinJob", deadline: { phase: "attempt", inMs: inMs } });
        },
        uniquePhrase: `Job 'SpinJob' (${JOB_A.jobId}) is still running ${GRACE_MS}ms past its timeout, ` +
            "and the worker's main thread is not responding, so the worker process is being killed.",
        lastSentence: LEASE_LAPSES,
    },
    {
        phase: "failed-hook",
        instruction: "replace-deadline",
        armDeadline: async (thread, inMs) =>
        {
            await keepLease(thread, JOB_A, DISTANT_DEADLINE_MS, "SpinJob");
            await instruct(thread, { type: "replace-deadline", jobId: JOB_A.jobId, deadline: { phase: "failed-hook", inMs: inMs } });
        },
        uniquePhrase: `The failed() hook of Job 'SpinJob' (${JOB_A.jobId}) is still running ${GRACE_MS}ms past its time limit, ` +
            "and the worker's main thread is not responding, so the worker process is being killed.",
        lastSentence: LEASE_LAPSES,
    },
    {
        phase: "settlement",
        instruction: "renew",
        armDeadline: async (thread, inMs) =>
        {
            await instruct(thread, { type: "renew", lease: JOB_A, jobName: "SpinJob", deadline: { phase: "settlement", inMs: inMs } });
        },
        uniquePhrase: `Job 'SpinJob' (${JOB_A.jobId}) has still not been settled ${GRACE_MS}ms after the worker should have given up on it, ` +
            "and the worker's main thread is not responding, so the worker process is being killed.",
        lastSentence: LEASE_LAPSES,
    },
    {
        phase: "drain-wait",
        instruction: "replace-deadline",
        armDeadline: async (thread, inMs) =>
        {
            await keepLease(thread, JOB_A, DISTANT_DEADLINE_MS, "SpinJob");
            await instruct(thread, { type: "replace-deadline", jobId: JOB_A.jobId, deadline: { phase: "drain-wait", inMs: inMs } });
        },
        uniquePhrase: `Job 'SpinJob' (${JOB_A.jobId}) was stopped by the worker's drain, and the worker's main thread is not ` +
            `responding ${GRACE_MS}ms after it should have stopped waiting for the job's code, so the worker process is being killed.`,
        lastSentence: LEASE_LAPSES,
    },
    {
        phase: "unsettled-work",
        instruction: "arm-deadline",
        armDeadline: async (thread, inMs) =>
        {
            await instruct(thread, {
                type: "arm-deadline",
                jobId: JOB_A.jobId,
                jobName: "SpinJob",
                deadline: { phase: "unsettled-work", inMs: inMs },
            });
        },
        uniquePhrase: `The worker's main thread is not responding ${GRACE_MS}ms after it should have stopped waiting for the code of ` +
            `Job 'SpinJob' (${JOB_A.jobId}), which kept running after its attempt ended, so the worker process is being killed.`,
        lastSentence: "The job itself was already settled.",
    },
];

/** The words that tell each stretch's line from the others'. */
const PHASE_MARKERS: Readonly<Record<DeadlinePhase, string>> = {
    "attempt": "past its timeout",
    "failed-hook": "The failed() hook of",
    "settlement": "has still not been settled",
    "drain-wait": "was stopped by the worker's drain",
    "unsettled-work": "should have stopped waiting for the code of",
};

/** Every C0 and C1 control but the newline, which ends the line. */
const CONTROL_CHARACTER_BUT_NEWLINE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;

/**
 * A job name carrying an escape sequence that clears the screen, an OSC
 * window title ended by BEL, a newline that would forge a second line,
 * and a C1 CSI, beside an emoji and a combining mark that are not
 * control characters and must stay.
 */
const HOSTILE_JOB_NAME = "Spin\x1b[2J\x1b]0;owned\x07Job\nInjected\u009b31m\u{1F642}é";
const SANITISED_JOB_NAME = "Spin[2J]0;ownedJobInjected31m\u{1F642}é";

describe("starting", () =>
{
    test("the thread reports ready only once its renewer has opened, so a worker takes no job before renewals can reach the store", async () =>
    {
        const renewer = new ScriptedLeaseRenewer({ opensWhenReleased: true });
        const threads = new InProcessLeaseThreads({ renewer: renewer });

        threads.starter(threadStart());
        await InProcessLeaseThread.afterPendingReports();

        expect(renewer.opens).toBe(1);
        expect(threads.latest().reports).toEqual([]);

        renewer.releaseOpen();
        await InProcessLeaseThread.afterPendingReports();

        expect(threads.latest().reports).toEqual([{ type: "ready" }]);
    });

    test("a renewer that cannot open is reported as start-failed with its reason, then the thread exits with 1, the report arriving first", async () =>
    {
        const renewer = new ScriptedLeaseRenewer({ openFailure: new Error("connect ECONNREFUSED 127.0.0.1:5432") });
        const threads = new InProcessLeaseThreads({ renewer: renewer });

        threads.starter(threadStart());

        const thread = threads.latest();
        const heard: string[] = [];

        thread.on("message", (report: LeaseThreadReport) => heard.push(report.type));
        thread.on("exit", (exitCode: number) => heard.push(`exit ${exitCode}`));

        expect(await thread.exited).toBe(1);
        expect(heard).toEqual(["start-failed", "exit 1"]);
        expect(thread.reports).toEqual([{ type: "start-failed", reason: "connect ECONNREFUSED 127.0.0.1:5432" }]);
        expect(renewer.closes).toBe(0);
    });

    test("a thread that failed to start follows no instruction, since it is no longer listening", async () =>
    {
        const threads = new InProcessLeaseThreads({
            renewer: new ScriptedLeaseRenewer({ openFailure: new Error("password authentication failed") }),
        });

        threads.starter(threadStart());
        await threads.latest().exited;
        await keepLease(threads.latest(), JOB_A, 100);
        await threads.advance(100 + GRACE_MS);

        expect(threads.renewer.renewals).toEqual([]);
        expect(threads.timers.totalArmed).toBe(0);
        expect(threads.latest().kills).toBe(0);
    });
});

describe("renewing a kept lease", () =>
{
    test("the lease is renewed every third of the lease from the renew instruction on, as the lease it was given", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, null);

        expect(armedTimers(threads, "repeat").map((renewalTimer) => renewalTimer.periodMs)).toEqual([RENEWAL_INTERVAL_MS]);

        await threads.advance(RENEWAL_INTERVAL_MS - 1);

        expect(threads.renewer.renewals).toEqual([]);

        await threads.advance(1);
        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toEqual([JOB_A, JOB_A]);
        expect(reportsAfterReady(thread)).toEqual([]);
    });

    test.each([
        ["a lease that is a multiple of three", 3_000, 1_000],
        ["a lease that is not a multiple of three", 3_002, 1_000],
        ["a lease whose third rounds down to zero", 2, 1],
        ["the shortest whole-millisecond lease", 1, 1],
        ["the longest lease, as long as one timer can wait", PromiseSettlement.MAX_WINDOW_MS, 715_827_882],
    ])("%s, of %ims, is renewed every %ims: a whole number of milliseconds, never zero", async (_, leaseMs, expectedIntervalMs) =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads, leaseMs);

        await keepLease(thread, JOB_A, null);

        expect(armedTimers(threads, "repeat").map((renewalTimer) => renewalTimer.periodMs)).toEqual([expectedIntervalMs]);
    });

    test("one renewal at a time: a renewal still waiting on the store makes the next one skip, and renewing resumes once it answers", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("hang");
        await keepLease(thread, JOB_A, null);
        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toHaveLength(1);
        expect(threads.renewer.hungCount).toBe(1);

        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toHaveLength(1);

        threads.renewer.releaseHung("settled");
        await InProcessLeaseThread.afterPendingReports();
        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toHaveLength(2);
        expect(reportsAfterReady(thread)).toEqual([]);
    });

    test("a renewal answering lease-lost stops the renewals and the deadline, and the loss is reported once", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("lease-lost");
        await keepLease(thread, JOB_A, 100);
        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(reportsAfterReady(thread)).toEqual([{ type: "lease-lost", jobId: JOB_A.jobId }]);
        expect(threads.timers.active()).toEqual([]);

        await threads.advance(100 + GRACE_MS);

        // Another worker may run the job now, so this one neither renews
        // its lease again nor kills itself over a deadline it gave up.
        expect(threads.renewer.renewals).toHaveLength(1);
        expect(thread.kills).toBe(0);
        expect(reportsAfterReady(thread)).toHaveLength(1);
    });

    test.each([
        ["an error from the store", new Error("Connection terminated unexpectedly")],
        ["a renewal the database did not count", new LeaseRenewalUnconfirmedError(JOB_A.jobId)],
    ])("%s is reported as renewal-failed with its message, never as a lost lease, and the next renewal still runs", async (_, renewalFailure) =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext(renewalFailure);
        await keepLease(thread, JOB_A, DISTANT_DEADLINE_MS);
        await threads.advance(RENEWAL_INTERVAL_MS);

        // Kept at 0 ms and renewed at 10 ms, the lease extended at 0 ms has 20 ms of its 30 left.
        expect(reportsAfterReady(thread)).toEqual([
            {
                type: "renewal-failed",
                jobId: JOB_A.jobId,
                jobName: "NoteJob",
                reason: renewalFailure.message,
                consecutiveFailures: 1,
                leaseRemainingMs: LEASE_MS - RENEWAL_INTERVAL_MS,
            },
        ]);
        expect(armedTimers(threads, "repeat")).toHaveLength(1);
        expect(armedTimers(threads, "once")).toHaveLength(1);

        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toEqual([JOB_A, JOB_A]);
        expect(reportsAfterReady(thread)).toHaveLength(1);
    });

    test("a renewal that throws a value that is not an Error is reported as renewal-failed all the same, and renewing goes on", async () =>
    {
        // A value with no prototype cannot be turned into text by String(),
        // which is how a careless report would have crashed the thread.
        const unprintable: unknown = Object.create(null);
        const renewer = new NonErrorThrowingLeaseRenewer().throwOnNextRenewals("socket hang up", unprintable);
        const threads = new InProcessLeaseThreads({ renewer: renewer });
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, null);
        await advanceInSteps(threads, RENEWAL_INTERVAL_MS, 3);

        expect(reportsAfterReady(thread)).toEqual([
            {
                type: "renewal-failed",
                jobId: JOB_A.jobId,
                jobName: "NoteJob",
                reason: "socket hang up",
                consecutiveFailures: 1,
                leaseRemainingMs: LEASE_MS - RENEWAL_INTERVAL_MS,
            },
            {
                type: "renewal-failed",
                jobId: JOB_A.jobId,
                jobName: "NoteJob",
                reason: ThrownValueDescriber.messageOf(unprintable),
                consecutiveFailures: 2,
                leaseRemainingMs: LEASE_MS - 2 * RENEWAL_INTERVAL_MS,
            },
        ]);
        expect(renewer.renewals).toHaveLength(3);
    });

    test("regression: a renewal that fails after its lease was replaced by the next job's reports nothing, so no warning names a job that has settled", async () =>
    {
        // The failure was reported for the old job, whose lease the
        // worker no longer kept, as though that job were still running.
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("hang");
        await keepLease(thread, JOB_A, null);
        await threads.advance(RENEWAL_INTERVAL_MS);
        await keepLease(thread, JOB_B, null);

        threads.renewer.failHung(new Error("Connection terminated unexpectedly"));
        await InProcessLeaseThread.afterPendingReports();

        expect(reportsAfterReady(thread)).toEqual([]);

        // The next job's own renewals go on, and its failures are counted from one.
        threads.renewer.answerNext(new Error("Connection terminated unexpectedly"));
        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(reportsAfterReady(thread)).toEqual([expect.objectContaining({
            type: "renewal-failed",
            jobId: JOB_B.jobId,
            consecutiveFailures: 1,
        })]);
    });

    test("a renewal that fails after its job was stopped reports nothing", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("hang");
        await keepLease(thread, JOB_A, null);
        await threads.advance(RENEWAL_INTERVAL_MS);
        await instruct(thread, { type: "stop", jobId: JOB_A.jobId });

        threads.renewer.failHung(new Error("Connection terminated unexpectedly"));
        await InProcessLeaseThread.afterPendingReports();

        expect(reportsAfterReady(thread)).toEqual([]);
    });

    test("regression: a renewal answering lease-lost after a new deadline arrived for the same lease still reports the loss", async () =>
    {
        // A new deadline replaced the record of the kept lease, and the
        // renewal took that for a lease no longer kept, so the loss went
        // unreported and the thread kept renewing a lease it had lost.
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("hang");
        await keepLease(thread, JOB_A, DISTANT_DEADLINE_MS);
        await threads.advance(RENEWAL_INTERVAL_MS);
        await instruct(thread, { type: "replace-deadline", jobId: JOB_A.jobId, deadline: { phase: "settlement", inMs: 100 } });

        threads.renewer.releaseHung("lease-lost");
        await InProcessLeaseThread.afterPendingReports();

        expect(reportsAfterReady(thread)).toEqual([{ type: "lease-lost", jobId: JOB_A.jobId }]);
        expect(armedTimers(threads, "repeat")).toEqual([]);
        expect(armedTimers(threads, "once")).toEqual([]);
    });

    test("failures in a row are counted, and a renewal that goes through resets the count and the lease's time left", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const failure = new Error("Connection terminated unexpectedly");

        threads.renewer.answerNext(failure, failure, "settled", failure);
        await keepLease(thread, JOB_A, null);
        await advanceInSteps(threads, RENEWAL_INTERVAL_MS, 4);

        // Failures at 10 and 20 ms, the lease extended at 0 ms; through at
        // 30 ms, extending it again; a failure at 40 ms, 10 ms after that.
        expect(reportsAfterReady(thread).map((report) =>
            report.type === "renewal-failed" ? [report.consecutiveFailures, report.leaseRemainingMs] : report.type
        )).toEqual([
            [1, LEASE_MS - RENEWAL_INTERVAL_MS],
            [2, LEASE_MS - 2 * RENEWAL_INTERVAL_MS],
            [1, LEASE_MS - RENEWAL_INTERVAL_MS],
        ]);
    });

    test("a lease whose renewals have failed for longer than the lease reports no time left, never a negative one", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const failure = new Error("Connection terminated unexpectedly");

        threads.renewer.answerNext(failure, failure, failure, failure);
        await keepLease(thread, JOB_A, null);
        await advanceInSteps(threads, RENEWAL_INTERVAL_MS, 4);

        expect(reportsAfterReady(thread).map((report) => report.type === "renewal-failed" ? report.leaseRemainingMs : null))
            .toEqual([20, 10, 0, 0]);
    });

    test("a renewal still in flight when its job is stopped reports no loss, even when it answers lease-lost", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("hang");
        await keepLease(thread, JOB_A, null);
        await threads.advance(RENEWAL_INTERVAL_MS);
        await instruct(thread, { type: "stop", jobId: JOB_A.jobId });

        // The job settled on this worker; the row the late renewal found
        // no longer reserved is the settled one, not a lost lease.
        threads.renewer.releaseHung("lease-lost");
        await InProcessLeaseThread.afterPendingReports();

        expect(reportsAfterReady(thread)).toEqual([]);
    });

    test("a renewal still in flight when the next job's lease begins neither reports a loss nor stops the next job's lease", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("hang");
        await keepLease(thread, JOB_A, null);
        await threads.advance(RENEWAL_INTERVAL_MS);
        await instruct(thread, { type: "stop", jobId: JOB_A.jobId });
        await keepLease(thread, JOB_B, 100);

        threads.renewer.releaseHung("lease-lost");
        await InProcessLeaseThread.afterPendingReports();

        expect(reportsAfterReady(thread)).toEqual([]);
        expect(armedTimers(threads, "repeat")).toHaveLength(1);
        expect(armedTimers(threads, "once")).toHaveLength(1);

        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toEqual([JOB_A, JOB_B]);
    });
});

describe("stopping a lease, and keeping the next", () =>
{
    test("stop ends the renewals and cancels the deadline of the job it names, leaving nothing armed", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, 100);
        await instruct(thread, { type: "stop", jobId: JOB_A.jobId });

        expect(threads.timers.active()).toEqual([]);

        await threads.advance(100 + GRACE_MS);

        expect(threads.renewer.renewals).toEqual([]);
        expect(thread.kills).toBe(0);
    });

    test("a stop naming another job is ignored, so the kept lease is still renewed and its deadline still kills", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, 100, "SpinJob");
        await instruct(thread, { type: "stop", jobId: JOB_B.jobId });
        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toEqual([JOB_A]);

        await threads.advance(100 + GRACE_MS - RENEWAL_INTERVAL_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(`Job 'SpinJob' (${JOB_A.jobId})`);
    });

    test("a second renew replaces the first lease's renewals and deadline, so never more than one interval and one deadline are armed", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, 100, "FirstJob");
        await keepLease(thread, JOB_B, 500, "SecondJob");

        expect(armedTimers(threads, "repeat")).toHaveLength(1);
        expect(armedTimers(threads, "once").map((deadlineTimer) => deadlineTimer.periodMs)).toEqual([500 + GRACE_MS]);

        await threads.advance(RENEWAL_INTERVAL_MS);

        expect(threads.renewer.renewals).toEqual([JOB_B]);

        await threads.advance(100 + GRACE_MS - RENEWAL_INTERVAL_MS);

        expect(thread.kills).toBe(0);

        await threads.advance(400);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(`Job 'SecondJob' (${JOB_B.jobId})`);
    });

    test("a lease with no deadline arms only its renewals, and its process is never killed however long the job runs", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads, 3_000);

        await keepLease(thread, JOB_A, null);

        expect(threads.timers.active().map((armedTimer) => armedTimer.kind)).toEqual(["repeat"]);

        await threads.advance(10 * GRACE_MS);

        expect(thread.kills).toBe(0);
        expect(thread.lastLines).toEqual([]);
    });
});

describe("replace-deadline", () =>
{
    test("it swaps the kept lease's deadline for the new one, leaving the renewals on the cadence they had", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, 100, "SpinJob");
        await threads.advance(25);

        const timersArmedBefore = threads.timers.totalArmed;

        await instruct(thread, {
            type: "replace-deadline",
            jobId: JOB_A.jobId,
            deadline: { phase: "failed-hook", inMs: 200 },
        });

        // One new timer, the deadline; the renewal timer is the one armed
        // at the renew, still due on its 10ms cadence, at 30ms.
        expect(threads.timers.totalArmed).toBe(timersArmedBefore + 1);
        expect(armedTimers(threads, "repeat")).toEqual([{ kind: "repeat", periodMs: RENEWAL_INTERVAL_MS, nextAtMs: 30 }]);
        expect(armedTimers(threads, "once")).toEqual([{ kind: "once", periodMs: 200 + GRACE_MS, nextAtMs: 25 + 200 + GRACE_MS }]);

        await threads.advance(100 + GRACE_MS - 25);

        expect(thread.kills).toBe(0);

        await threads.advance(200 - 100 + 25 - 1);

        expect(thread.kills).toBe(0);

        await threads.advance(1);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(PHASE_MARKERS["failed-hook"]);
    });

    test("a replace-deadline with no deadline leaves the kept lease with none, still renewed", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads, 3_000);

        await keepLease(thread, JOB_A, 100);
        await instruct(thread, { type: "replace-deadline", jobId: JOB_A.jobId, deadline: null });

        expect(threads.timers.active().map((armedTimer) => armedTimer.kind)).toEqual(["repeat"]);

        await threads.advance(10 * GRACE_MS);

        expect(thread.kills).toBe(0);
    });

    test("a replace-deadline naming another job is ignored, and the kept lease's own deadline still kills", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, 100, "SpinJob");

        const timersArmedBefore = threads.timers.totalArmed;

        await instruct(thread, { type: "replace-deadline", jobId: JOB_B.jobId, deadline: { phase: "failed-hook", inMs: 5_000 } });

        expect(threads.timers.totalArmed).toBe(timersArmedBefore);

        await threads.advance(100 + GRACE_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(PHASE_MARKERS.attempt);
    });

    test("a replace-deadline after the lease was lost arms nothing, so a lost lease is never kept again", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        threads.renewer.answerNext("lease-lost");
        await keepLease(thread, JOB_A, 100);
        await threads.advance(RENEWAL_INTERVAL_MS);
        await instruct(thread, { type: "replace-deadline", jobId: JOB_A.jobId, deadline: { phase: "failed-hook", inMs: 200 } });

        expect(threads.timers.active()).toEqual([]);

        await threads.advance(200 + GRACE_MS);

        expect(thread.kills).toBe(0);
        expect(threads.renewer.renewals).toHaveLength(1);
    });
});

describe("a deadline while no lease is kept", () =>
{
    test("arm-deadline enforces one with no renewals, and its cancel-deadline lifts it", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, {
            type: "arm-deadline",
            jobId: JOB_A.jobId,
            jobName: "LeftoverJob",
            deadline: { phase: "unsettled-work", inMs: 10_000 },
        });

        expect(threads.timers.active()).toEqual([{ kind: "once", periodMs: 10_000 + GRACE_MS, nextAtMs: 10_000 + GRACE_MS }]);

        await instruct(thread, { type: "cancel-deadline", jobId: JOB_A.jobId });

        expect(threads.timers.active()).toEqual([]);

        await threads.advance(10_000 + GRACE_MS);

        expect(thread.kills).toBe(0);
        expect(threads.renewer.renewals).toEqual([]);
    });

    test("a cancel-deadline naming another job is ignored, and the armed deadline still kills, naming its own job", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, {
            type: "arm-deadline",
            jobId: JOB_A.jobId,
            jobName: "LeftoverJob",
            deadline: { phase: "unsettled-work", inMs: 10_000 },
        });
        await instruct(thread, { type: "cancel-deadline", jobId: JOB_B.jobId });
        await threads.advance(10_000 + GRACE_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(`Job 'LeftoverJob' (${JOB_A.jobId})`);
    });

    test("a second arm-deadline replaces the first, so one such deadline is armed at a time", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, {
            type: "arm-deadline",
            jobId: JOB_A.jobId,
            jobName: "FirstLeftoverJob",
            deadline: { phase: "unsettled-work", inMs: 10_000 },
        });
        await instruct(thread, {
            type: "arm-deadline",
            jobId: JOB_B.jobId,
            jobName: "SecondLeftoverJob",
            deadline: { phase: "unsettled-work", inMs: 50_000 },
        });

        expect(armedTimers(threads, "once")).toHaveLength(1);

        await threads.advance(50_000 + GRACE_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines).toHaveLength(1);
        expect(thread.lastLines[0]).toContain(`Job 'SecondLeftoverJob' (${JOB_B.jobId})`);
    });
});

describe("killing the process past a deadline", () =>
{
    test.each([...MISSED_DEADLINE_CASES])(
        "a missed $phase deadline, given by $instruction, kills exactly at the deadline plus the grace, with a line naming that stretch and the job",
        async (missedDeadline) =>
        {
            const threads = new InProcessLeaseThreads();
            const thread = await readyThread(threads);

            await missedDeadline.armDeadline(thread, 100);
            await threads.advance(100 + GRACE_MS - 1);

            expect(thread.kills).toBe(0);
            expect(thread.lastLines).toEqual([]);

            await threads.advance(1);

            expect(thread.kills).toBe(1);
            expect(thread.lastLines).toEqual([`[Voltis][Queue] ${missedDeadline.uniquePhrase} ${missedDeadline.lastSentence}\n`]);

            for (const [otherPhase, otherMarker] of Object.entries(PHASE_MARKERS))
            {
                if (otherPhase !== missedDeadline.phase)
                {
                    expect(thread.lastLines[0]).not.toContain(otherMarker);
                }
            }
        }
    );

    test("a thread given a grace period other than the default kills exactly at the deadline plus that grace, and its line names that grace", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads, LEASE_MS, CONFIGURED_GRACE_MS);

        await keepLease(thread, JOB_A, 100, "SpinJob");
        await threads.advance(100 + CONFIGURED_GRACE_MS - 1);

        expect(thread.kills).toBe(0);

        await threads.advance(1);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(`is still running ${CONFIGURED_GRACE_MS}ms past its timeout`);
    });

    test("a job name carrying control characters is written to the kill line with them removed, so the line cannot rewrite the terminal", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await keepLease(thread, JOB_A, 100, HOSTILE_JOB_NAME);
        await threads.advance(100 + GRACE_MS);

        const line = thread.lastLines[0] ?? "";

        expect(line).toContain(`Job '${SANITISED_JOB_NAME}' (${JOB_A.jobId})`);
        expect(line).not.toMatch(CONTROL_CHARACTER_BUT_NEWLINE);
        expect(line.indexOf("\n")).toBe(line.length - 1);
    });

    test("a kill whose line cannot be written to stderr still kills, since nothing else can free a job from a blocked main thread", async () =>
    {
        const thread = new UnwritableStderrThread();

        await InProcessLeaseThread.afterPendingReports();
        await thread.instruct({
            type: "arm-deadline",
            jobId: JOB_A.jobId,
            jobName: "SpinJob",
            deadline: { phase: "unsettled-work", inMs: 100 },
        });

        const writeFailure = FailureCapture.thrown(() => thread.timers.advance(100 + GRACE_MS), Error);

        expect(writeFailure.message).toBe("EPIPE: broken pipe, write");
        expect(thread.kills).toBe(1);
        expect(await thread.close()).toBe(0);
    });

    test("a deadline longer than one timer can wait is handed to the thread's timers whole, as one timer of its exact length", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const ceilingMs = PromiseSettlement.MAX_WINDOW_MS;

        await keepLease(thread, JOB_A, ceilingMs);

        expect(armedTimers(threads, "once").map((deadlineTimer) => deadlineTimer.periodMs)).toEqual([ceilingMs + GRACE_MS]);

        await instruct(thread, { type: "stop", jobId: JOB_A.jobId });
        await instruct(thread, {
            type: "arm-deadline",
            jobId: JOB_A.jobId,
            jobName: "SpinJob",
            deadline: { phase: "unsettled-work", inMs: ceilingMs },
        });
        await threads.advance(ceilingMs + GRACE_MS - 1);

        expect(thread.kills).toBe(0);

        await threads.advance(1);

        expect(thread.kills).toBe(1);
    });
});

describe("close", () =>
{
    test("close stops the kept lease's renewals and deadline, closes the renewer, reports closed, then exits with 0, holding no timer", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const heard: string[] = [];

        thread.on("message", (report: LeaseThreadReport) => heard.push(report.type));
        thread.on("exit", (exitCode: number) => heard.push(`exit ${exitCode}`));
        await keepLease(thread, JOB_A, 100);
        await instruct(thread, { type: "close" });

        expect(await thread.exited).toBe(0);
        expect(heard).toEqual(["closed", "exit 0"]);
        expect(reportsAfterReady(thread)).toEqual([{ type: "closed", closeFailure: null }]);
        expect(threads.renewer.closes).toBe(1);
        expect(threads.timers.active()).toEqual([]);

        await threads.advance(100 + GRACE_MS);

        expect(threads.renewer.renewals).toEqual([]);
        expect(thread.kills).toBe(0);
    });

    test("close also lifts a deadline armed while no lease was kept", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, {
            type: "arm-deadline",
            jobId: JOB_A.jobId,
            jobName: "LeftoverJob",
            deadline: { phase: "unsettled-work", inMs: 100 },
        });
        await instruct(thread, { type: "close" });

        expect(await thread.exited).toBe(0);
        expect(threads.timers.active()).toEqual([]);

        await threads.advance(100 + GRACE_MS);

        expect(thread.kills).toBe(0);
    });

    test("a renewer whose close rejects is reported in closed's closeFailure, and the thread still exits with 0", async () =>
    {
        const renewer = new ScriptedLeaseRenewer({ closeFailure: new Error("terminating connection due to administrator command") });
        const threads = new InProcessLeaseThreads({ renewer: renewer });
        const thread = await readyThread(threads);

        await instruct(thread, { type: "close" });

        expect(await thread.exited).toBe(0);
        expect(reportsAfterReady(thread)).toEqual([
            { type: "closed", closeFailure: "terminating connection due to administrator command" },
        ]);
    });

    test("an instruction sent after the thread closed reaches nothing, since the thread closed its port", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, { type: "close" });
        await thread.exited;
        await keepLease(thread, JOB_A, 100);
        await threads.advance(100 + GRACE_MS);

        expect(threads.renewer.renewals).toEqual([]);
        expect(threads.timers.active()).toEqual([]);
        expect(thread.kills).toBe(0);
    });
});

describe("watching the process exit", () =>
{
    test("close-watching-exit stops the kept lease, closes the renewer and reports closed, then pings every second", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);

        await keepLease(thread, JOB_A, 100);
        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 60_000 });

        expect(reportsAfterReady(thread)).toEqual([{ type: "closed", closeFailure: null }]);
        expect(threads.renewer.closes).toBe(1);
        // No timer ends the watch: only an answer, once its shortest length has passed.
        expect(threads.timers.active()).toEqual([
            { kind: "repeat", periodMs: PING_INTERVAL_MS, nextAtMs: PING_INTERVAL_MS },
        ]);

        await threads.advance(PING_INTERVAL_MS - 1);

        expect(pingsSent(thread)).toBe(0);

        await threads.advance(1);

        expect(pingsSent(thread)).toBe(1);

        await advanceInSteps(threads, PING_INTERVAL_MS, 2);

        expect(pingsSent(thread)).toBe(3);
        expect(threads.renewer.renewals).toEqual([]);
        expect(exitCode()).toBe("still-running");
    });

    test("a renewer whose close rejects is reported in closed's closeFailure, and the thread watches the exit all the same", async () =>
    {
        const renewer = new ScriptedLeaseRenewer({ closeFailure: new Error("Connection terminated") });
        const threads = new InProcessLeaseThreads({ renewer: renewer });
        const thread = await readyThread(threads);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 60_000 });
        await threads.advance(PING_INTERVAL_MS);

        expect(reportsAfterReady(thread)).toEqual([{ type: "closed", closeFailure: "Connection terminated" }, { type: "ping" }]);
    });

    test("regression: at the first answer once the shutdown budget plus the grace has passed, the thread ends with 0, holding no timer and sending no ping after it", async () =>
    {
        // The thread is unref'd, so a thread held open for ever kept no
        // process up, and nothing outside the thread could see it; only its
        // exit code says the watch ended.
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);

        answerEveryPing(thread);
        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "NoteJob", exitBudgetMs: 5_000 });
        await advanceInSteps(threads, PING_INTERVAL_MS, 34);
        await threads.advance(PING_INTERVAL_MS - 1);

        expect(exitCode()).toBe("still-running");

        await threads.advance(1);
        await InProcessLeaseThread.afterPendingReports();

        expect(exitCode()).toBe(0);
        expect(thread.kills).toBe(0);

        const pingsWhileWatching = pingsSent(thread);

        await advanceInSteps(threads, PING_INTERVAL_MS, 10);

        expect(pingsWhileWatching).toBe(35);
        expect(pingsSent(thread)).toBe(pingsWhileWatching);
        expect(threads.timers.active()).toEqual([]);
    });

    test("regression: a silent main thread is killed even when the shutdown budget is shorter than one ping interval", async () =>
    {
        // The watch used to end on a timer at the budget plus the grace,
        // which came before the first ping that could see the silence had
        // passed the grace, so a blocked worker with a short budget was
        // never killed and never exited.
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 500 });
        await threads.advance(GRACE_MS + 500);

        expect(thread.kills).toBe(0);
        expect(exitCode()).toBe("still-running");

        await threads.advance(PING_INTERVAL_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain("while the worker was exiting");
    });

    test("regression: a silent main thread is killed when the shutdown budget is zero", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 0 });
        await threads.advance(GRACE_MS + PING_INTERVAL_MS);

        expect(thread.kills).toBe(1);
    });

    test("a thread given a grace period other than the default kills a main thread silent for longer than that grace, and its line names that grace", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads, LEASE_MS, CONFIGURED_GRACE_MS);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 0 });
        await threads.advance(CONFIGURED_GRACE_MS);

        expect(thread.kills).toBe(0);

        await threads.advance(PING_INTERVAL_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines[0]).toContain(`has not answered for ${CONFIGURED_GRACE_MS}ms while the worker was exiting`);
    });

    test("regression: a main thread that blocks in the last second of the watch is still killed, the watch running on past its shortest length", async () =>
    {
        // Its last answer came a second before the watch's shortest length
        // ended, so the old timer ended the watch with the main thread
        // blocked and the process never exiting.
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);
        const stopAnswering = answerEveryPing(thread);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 5_000 });
        await advanceInSteps(threads, PING_INTERVAL_MS, 34);
        stopAnswering();
        await advanceInSteps(threads, PING_INTERVAL_MS, GRACE_MS / PING_INTERVAL_MS);

        // Past the shortest length, still pinging, silent for exactly the grace period.
        expect(exitCode()).toBe("still-running");
        expect(thread.kills).toBe(0);
        expect(pingsSent(thread)).toBe(34 + GRACE_MS / PING_INTERVAL_MS);

        await threads.advance(PING_INTERVAL_MS);

        expect(thread.kills).toBe(1);
    });

    test("a watch past its shortest length ends at the main thread's next answer, however long it was silent before", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);
        const stopAnswering = answerEveryPing(thread);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "NoteJob", exitBudgetMs: 5_000 });
        await advanceInSteps(threads, PING_INTERVAL_MS, 20);
        stopAnswering();
        // Silent from 20s to 40s: past the shortest length of 35s, and within the grace.
        await advanceInSteps(threads, PING_INTERVAL_MS, 20);

        expect(exitCode()).toBe("still-running");

        answerEveryPing(thread);
        await threads.advance(PING_INTERVAL_MS);
        await InProcessLeaseThread.afterPendingReports();

        expect(exitCode()).toBe(0);
        expect(thread.kills).toBe(0);
        expect(threads.timers.active()).toEqual([]);
    });

    test("an answer before the watch's shortest length has passed does not end it", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "NoteJob", exitBudgetMs: 5_000 });
        await threads.advance(5_000 + GRACE_MS - 1);
        await instruct(thread, { type: "pong" });

        expect(exitCode()).toBe("still-running");

        await threads.advance(1);
        await instruct(thread, { type: "pong" });
        await InProcessLeaseThread.afterPendingReports();

        expect(exitCode()).toBe(0);
    });

    test("an answer heard while no exit is being watched ends nothing", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);

        await threads.advance(GRACE_MS * 3);
        await instruct(thread, { type: "pong" });
        await InProcessLeaseThread.afterPendingReports();

        expect(exitCode()).toBe("still-running");
        expect(reportsAfterReady(thread)).toEqual([]);

        await instruct(thread, { type: "close" });

        expect(await thread.exited).toBe(0);
    });

    test("a main thread that answers every ping is never killed, however long the watch", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const exitCode = observeExit(thread);

        answerEveryPing(thread);
        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "NoteJob", exitBudgetMs: 60_000 });
        await advanceInSteps(threads, PING_INTERVAL_MS, 90);
        await InProcessLeaseThread.afterPendingReports();

        expect(thread.kills).toBe(0);
        expect(thread.lastLines).toEqual([]);
        expect(pingsSent(thread)).toBe(90);
        expect(exitCode()).toBe(0);
    });

    test("a main thread silent for more than the grace period is killed, with a line saying the worker was exiting and naming the job", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 60_000 });
        await threads.advance(GRACE_MS);

        // Silent for exactly the grace period: not yet more than it.
        expect(thread.kills).toBe(0);

        await threads.advance(PING_INTERVAL_MS);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines).toEqual([
            `[Voltis][Queue] The worker's main thread has not answered for ${GRACE_MS}ms while the worker was exiting, ` +
            `after the code of job 'BlocksAtExitJob' (${JOB_A.jobId}) kept running past its attempt, so the worker ` +
            "process is being killed. The job itself was already settled.\n",
        ]);
    });

    test("the silence is counted from the last answer, so a main thread that answered then blocked is killed a grace period after it", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);
        const stopAnswering = answerEveryPing(thread);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 60_000 });
        await advanceInSteps(threads, PING_INTERVAL_MS, 10);
        stopAnswering();
        await threads.advance(GRACE_MS);

        expect(thread.kills).toBe(0);

        await threads.advance(PING_INTERVAL_MS);

        expect(thread.kills).toBe(1);
    });

    test("the silence is counted from the start of the watch, so a worker whose thread has run a while is not killed at the first ping", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads, 3_000);

        await keepLease(thread, JOB_A, null);
        await threads.advance(5 * GRACE_MS);
        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 60_000 });
        await threads.advance(PING_INTERVAL_MS);

        expect(thread.kills).toBe(0);
        expect(pingsSent(thread)).toBe(1);
    });

    test("a job name carrying control characters is written to the exit-watch kill line with them removed", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await readyThread(threads);

        await instruct(thread, { type: "close-watching-exit", jobId: JOB_A.jobId, jobName: HOSTILE_JOB_NAME, exitBudgetMs: 60_000 });
        await threads.advance(GRACE_MS + PING_INTERVAL_MS);

        const line = thread.lastLines[0] ?? "";

        expect(line).toContain(`job '${SANITISED_JOB_NAME}' (${JOB_A.jobId})`);
        expect(line).not.toMatch(CONTROL_CHARACTER_BUT_NEWLINE);
        expect(line.indexOf("\n")).toBe(line.length - 1);
    });

    test("an exit-watch kill whose line cannot be written to stderr still kills", async () =>
    {
        const thread = new UnwritableStderrThread();

        await InProcessLeaseThread.afterPendingReports();
        await thread.instruct({ type: "close-watching-exit", jobId: JOB_A.jobId, jobName: "BlocksAtExitJob", exitBudgetMs: 60_000 });
        thread.timers.advance(GRACE_MS);

        const writeFailure = FailureCapture.thrown(() => thread.timers.advance(PING_INTERVAL_MS), Error);

        expect(writeFailure.message).toBe("EPIPE: broken pipe, write");
        expect(thread.kills).toBe(1);

        thread.closeChannel();
    });
});

describe("on the main thread", () =>
{
    test("serve() refuses to run, since only a thread a queue worker started has a worker to hear", async () =>
    {
        const refusal = await FailureCapture.rejection(() => LeaseThread.serve(), Error);

        expect(refusal.message).toBe("LeaseThread.serve() runs only on a thread a queue worker started.");
    });

    test("isCurrentThread() is false, so an entry run on the main thread boots the app as usual", () =>
    {
        expect(LeaseThread.isCurrentThread()).toBe(false);
    });
});
