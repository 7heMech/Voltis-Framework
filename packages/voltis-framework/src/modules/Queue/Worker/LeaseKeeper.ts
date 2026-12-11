import { Worker } from "node:worker_threads";

import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LeaseKeeperMisuseError } from "#voltis/modules/Queue/Errors/LeaseKeeperMisuseError";
import { LeaseThreadStartError } from "#voltis/modules/Queue/Errors/LeaseThreadStartError";
import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "#voltis/modules/Queue/Types/JobSettlement";
import type { LeaseRenewalPlan } from "#voltis/modules/Queue/Types/LeaseRenewalPlan";
import { LeaseThread } from "#voltis/modules/Queue/Worker/LeaseThread";
import type { LeaseKeeperIdleThreadState } from "#voltis/modules/Queue/Types/LeaseKeeperMisuse";
import type { LeaseRenewalFailure } from "#voltis/modules/Queue/Worker/Types/LeaseRenewalFailure";
import type { LeaseThreadHandle, LeaseThreadStarter } from "#voltis/modules/Queue/Worker/Types/LeaseThreadHandle";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "#voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import type { ThreadDeadline } from "#voltis/modules/Queue/Worker/Types/ThreadDeadline";

/**
 * What the keeper tells its worker. Each is called on the main thread, once it
 * is free, and none may throw.
 */
export type LeaseKeeperEvents = {
    /**
     * Renewing the job's lease changed nothing: the lease had lapsed, so
     * another worker may reclaim the job at any moment, or another worker
     * has reserved it already.
     */
    readonly onLeaseLost: (jobId: string) => void;

    /**
     * A renewal of the lease being kept could not reach the database; the
     * next one tries again. Only the lease still kept is reported, never a
     * lease whose job has settled since.
     */
    readonly onRenewalFailed: (failure: LeaseRenewalFailure) => void;

    /** The thread died, so renewals now run on the main thread. */
    readonly onThreadLost: (reason: string) => void;

    /** The thread closed its connection; `closeFailure` is `null` when that went cleanly. */
    readonly onThreadClosed: (closeFailure: string | null) => void;
};

export type LeaseKeeperOptions = {
    readonly connectionName: string;
    readonly plan: LeaseRenewalPlan;
    readonly leaseMs: number;

    /** How long the thread lets the main thread stay blocked before it kills the process: `worker.blockedThreadGrace`. */
    readonly blockedThreadGraceMs: number;

    /** Renews from the main thread, for when the thread has died. */
    readonly renewOnMainThread: (lease: JobLease) => Promise<LeaseSettlement>;

    /** Starts the thread: {@link LeaseKeeper.startThreadFromEntry} for a worker. */
    readonly startThread: LeaseThreadStarter;

    readonly events: LeaseKeeperEvents;
};

/**
 * Where the keeper's thread is: not started; starting, while it waits for
 * the thread to report ready; failed to start, with why; running; lost,
 * once it died; watching the process exit; or closed, with whether a
 * thread had started before the keeper was closed.
 */
type ThreadState =
    | { readonly state: "not-started" }
    | { readonly state: "starting" }
    | { readonly state: "start-failed"; readonly reason: string }
    | { readonly state: "running"; readonly thread: LeaseThreadHandle }
    | { readonly state: "lost" }
    | { readonly state: "watching-exit"; readonly thread: LeaseThreadHandle }
    | { readonly state: "closed"; readonly hadThread: boolean };

/**
 * The lease being kept, the name of its job, and how the main thread's
 * renewals of it have gone, once the thread has died: how many have
 * failed in a row, and when the lease was last extended, or `null` when
 * that is not known, as when the thread died while keeping it.
 */
type KeptLease = {
    readonly lease: JobLease;
    readonly jobName: string;
    mainThreadFailures: number;
    lastExtendedAtMs: number | null;
};

/** Whether a new thread could begin renewing, and why not when it could not. */
type ThreadReadiness =
    | { readonly isReady: true }
    | { readonly isReady: false; readonly reason: string };

/**
 * The main thread's side of a worker's lease thread (see `LeaseThread`): it
 * starts the thread, tells it which job to keep and when the job settles, and
 * hears back when a lease is lost. A lease is kept only for as long as the
 * work passed to {@link keepWhile} runs, so stopping the renewals is never
 * left to the caller.
 *
 * The thread is never stopped with `terminate()`, which Bun's docs mark as
 * experimental: `close()` asks it to close its connection and end, and
 * otherwise it ends with the process, which it never holds open. If it dies,
 * the keeper renews from the main thread until the job settles, and the
 * worker then exits for recycling.
 */
export class LeaseKeeper
{
    public static readonly displayName: string = "LeaseKeeper";

    /** How long the thread may take to open its connection and report ready. */
    public static readonly START_TIMEOUT_MS: number = 30_000;

    private threadState: ThreadState = { state: "not-started" };
    private currentLease: KeptLease | null = null;
    private mainThreadRenewalTimer: ReturnType<typeof setInterval> | null = null;
    private isRenewingOnMainThread: boolean = false;

    public constructor(private readonly options: LeaseKeeperOptions) {}

    /**
     * Starts the thread a worker runs: the app's own entry again, which
     * hands over to `LeaseThread.serve()` before it boots anything.
     */
    public static readonly startThreadFromEntry: LeaseThreadStarter = (start) =>
        new Worker(Bun.main, { workerData: start });

    /** Whether the thread has died, so the worker should recycle once its job settles. */
    public get hasLostThread(): boolean
    {
        return this.threadState.state === "lost";
    }

    /**
     * Whether `lease` is the lease being kept and no renewal has yet reported
     * it lost, on the thread or on the main thread. A report waits for the
     * main thread to be free, so `true` does not prove the job is still
     * reserved by this worker: only a fenced statement can.
     */
    public isKeeping(lease: JobLease): boolean
    {
        return this.currentLease?.lease.jobId === lease.jobId;
    }

    /**
     * Starts the thread and waits for it to report ready, failing with
     * `LeaseThreadStartError`, naming why, when it does not. A worker has
     * one thread and starts it once, so any later call throws
     * `LeaseKeeperMisuseError`: while the thread starts or after it has,
     * after a start that failed, and after the keeper was closed. A keeper
     * closed while its thread was starting closes the thread as soon as it
     * is ready.
     */
    public async start(): Promise<void>
    {
        this.requireStartable();
        this.threadState = { state: "starting" };

        const start: LeaseThreadStart = {
            kind: LeaseThread.WORKER_DATA_KIND,
            plan: this.options.plan,
            leaseMs: this.options.leaseMs,
            blockedThreadGraceMs: this.options.blockedThreadGraceMs,
        };
        const thread = this.options.startThread(start);
        const readiness = await LeaseKeeper.waitForReady(thread);

        if (readiness.isReady === false)
        {
            // It must never hold the process open, ready or not.
            thread.unref();

            if (this.threadState.state === "starting")
            {
                this.threadState = { state: "start-failed", reason: readiness.reason };
            }

            throw new LeaseThreadStartError(this.options.connectionName, readiness.reason);
        }

        if (this.threadState.state !== "starting")
        {
            // close() came while the thread was starting, so it is closed now.
            this.instruct(thread, { type: "close" });
            thread.unref();

            return;
        }

        this.threadState = { state: "running", thread: thread };

        thread.on("message", (report: LeaseThreadReport) => this.hearReport(thread, report));
        thread.on("error", (threadError: Error) => this.loseThread(`it failed: ${threadError.message}`));
        thread.on("exit", (exitCode: number) => this.loseThread(`it exited with code ${exitCode}`));

        // Last, so it must never hold the process open: Bun refs a worker
        // again when a "message" listener is added after `unref()`.
        thread.unref();
    }

    /**
     * Keeps `lease` while `work` runs, and stops keeping it once `work` has
     * returned or thrown, so no lease is still being renewed after its job
     * has settled. This is the only way to keep a lease. `deadline` bounds
     * the first stretch of `work`, after which, plus the thread's grace
     * period, a blocked process is killed; `null` sets no limit, and
     * {@link replaceDeadline} bounds each stretch after it.
     *
     * Throws `LeaseKeeperMisuseError` before `work` runs when it already
     * keeps a lease, since a worker runs one job at a time, or when its
     * thread has not been started or has been closed.
     */
    public async keepWhile<ResultType>(
        lease: JobLease,
        jobName: string,
        deadline: ThreadDeadline | null,
        work: () => Promise<ResultType>
    ): Promise<ResultType>
    {
        this.startKeeping(lease, jobName, deadline);

        try
        {
            return await work();
        }
        finally
        {
            this.stopKeeping(lease);
        }
    }

    /**
     * Gives the lease being kept a new deadline, measured from now, as the
     * worker moves from one stretch of a job to the next: its attempt, its
     * `failed()` hook, settling it. It does nothing unless `lease` is the one
     * being kept, so a lease that has been lost is not kept again, and
     * nothing once the thread has died, since only the thread enforces a
     * deadline.
     */
    public replaceDeadline(lease: JobLease, deadline: ThreadDeadline | null): void
    {
        if (this.currentLease?.lease.jobId !== lease.jobId || this.threadState.state !== "running")
        {
            return;
        }

        this.instruct(this.threadState.thread, {
            type: "replace-deadline",
            jobId: lease.jobId,
            deadline: deadline,
        });
    }

    /**
     * Runs `work` under `deadline` while no lease is kept, as while the
     * worker waits for a settled job's leftover code to stop, and cancels
     * the deadline once `work` has returned or thrown. Past the deadline
     * plus the thread's grace period, a blocked process is killed. Once the
     * thread has died, nothing enforces the deadline, and `work` runs
     * without one.
     *
     * Throws `LeaseKeeperMisuseError` before `work` runs when a lease is
     * being kept, since a kept lease carries its own deadline, and when no
     * thread is running that could enforce it: before the thread was
     * started, while it starts, after it failed to start, or once the
     * keeper was closed.
     */
    public async runUnderDeadline<ResultType>(
        lease: JobLease,
        jobName: string,
        deadline: ThreadDeadline,
        work: () => Promise<ResultType>
    ): Promise<ResultType>
    {
        if (this.currentLease !== null)
        {
            throw new LeaseKeeperMisuseError({
                reason: "deadline-while-lease-kept",
                keptJobId: this.currentLease.lease.jobId,
                requestedJobName: jobName,
                requestedJobId: lease.jobId,
            });
        }

        const thread = this.threadForDeadline(lease, jobName);

        if (thread !== null)
        {
            this.instruct(thread, { type: "arm-deadline", jobId: lease.jobId, jobName: jobName, deadline: deadline });
        }

        try
        {
            return await work();
        }
        finally
        {
            if (thread !== null && this.threadState.state === "running")
            {
                this.instruct(thread, { type: "cancel-deadline", jobId: lease.jobId });
            }
        }
    }

    /**
     * Asks the thread to close its connection and end. Idempotent, and does
     * nothing once {@link closeWatchingExit} has closed the thread. A
     * thread still starting is closed once it is ready.
     */
    public close(): void
    {
        if (this.threadState.state === "watching-exit" || this.threadState.state === "closed")
        {
            return;
        }

        const hadThread = this.threadState.state === "running" || this.threadState.state === "lost";

        this.currentLease = null;
        this.stopRenewingOnMainThread();

        if (this.threadState.state === "running")
        {
            this.instruct(this.threadState.thread, { type: "close" });
        }

        this.threadState = { state: "closed", hadThread: hadThread };
    }

    /**
     * Closes the thread as {@link close} does, for a worker that stopped
     * while the code of job `jobName` was still running, which could block
     * the process as it exits. The thread closes its connection, then
     * watches the exit: it pings this thread, which answers while it is
     * free, and kills the process once the answers have stopped for its
     * grace period. The watch lasts for at least `exitBudgetMs`, the app's
     * shutdown budget, plus the grace period, and then until this thread
     * next answers. Once the thread has died there is nothing to watch
     * with, and this closes as {@link close} does.
     */
    public closeWatchingExit(jobId: string, jobName: string, exitBudgetMs: number): void
    {
        if (this.threadState.state !== "running")
        {
            this.close();

            return;
        }

        this.currentLease = null;
        this.stopRenewingOnMainThread();
        this.instruct(this.threadState.thread, {
            type: "close-watching-exit",
            jobId: jobId,
            jobName: jobName,
            exitBudgetMs: exitBudgetMs,
        });
        this.threadState = { state: "watching-exit", thread: this.threadState.thread };
    }

    /**
     * The first report says whether the thread could open its connection. An
     * error or an exit first means it could not even begin.
     */
    private static async waitForReady(thread: LeaseThreadHandle): Promise<ThreadReadiness>
    {
        const readiness = Promise.withResolvers<ThreadReadiness>();

        const onReport = (report: LeaseThreadReport): void =>
        {
            readiness.resolve(report.type === "ready"
                ? { isReady: true }
                : {
                    isReady: false,
                    reason: report.type === "start-failed" ? report.reason : `it reported '${report.type}' first`,
                });
        };

        const onError = (threadError: Error): void =>
        {
            readiness.resolve({
                isReady: false,
                reason: threadError.message,
            });
        };

        const onExit = (exitCode: number): void =>
        {
            readiness.resolve({
                isReady: false,
                reason: `it exited with code ${exitCode} before it was ready`,
            });
        };

        const onStartTimeout = (): void =>
        {
            readiness.resolve({
                isReady: false,
                reason: `it did not report ready within ${LeaseKeeper.START_TIMEOUT_MS}ms`,
            });
        };

        const startTimer = setTimeout(onStartTimeout, LeaseKeeper.START_TIMEOUT_MS);

        thread.once("message", onReport);
        thread.once("error", onError);
        thread.once("exit", onExit);

        try
        {
            return await readiness.promise;
        }
        finally
        {
            clearTimeout(startTimer);
            thread.off("message", onReport);
            thread.off("error", onError);
            thread.off("exit", onExit);
        }
    }

    /**
     * Hears the thread once it is ready: `start()` attaches this only after
     * `waitForReady()` has heard the one start report a thread sends, so a
     * start report here has nothing left to say.
     */
    private hearReport(thread: LeaseThreadHandle, report: LeaseThreadReport): void
    {
        switch (report.type)
        {
            case "ready":
            case "start-failed":
                return;
            case "ping":
                this.instruct(thread, { type: "pong" });

                return;
            case "lease-lost":
                if (this.currentLease?.lease.jobId === report.jobId)
                {
                    this.currentLease = null;
                    // A report can still arrive after the thread died, when
                    // renewals have moved to this thread.
                    this.stopRenewingOnMainThread();
                }

                this.options.events.onLeaseLost(report.jobId);

                return;
            case "renewal-failed":
                // The thread reports only the lease it keeps, but a stop
                // can be on its way to it as the report is on its way here.
                if (this.currentLease?.lease.jobId === report.jobId)
                {
                    this.options.events.onRenewalFailed({
                        jobId: report.jobId,
                        jobName: report.jobName,
                        reason: report.reason,
                        consecutiveFailures: report.consecutiveFailures,
                        leaseRemainingMs: report.leaseRemainingMs,
                    });
                }

                return;
            case "closed":
                this.options.events.onThreadClosed(report.closeFailure);

                return;
        }
    }

    /** An exit after `close()` is the thread ending as asked, not a loss. */
    private loseThread(reason: string): void
    {
        if (this.threadState.state !== "running")
        {
            return;
        }

        this.threadState = { state: "lost" };
        this.options.events.onThreadLost(reason);

        if (this.currentLease !== null)
        {
            // When the thread last extended the lease is not known here.
            this.currentLease.lastExtendedAtMs = null;
            this.startRenewingOnMainThread();
        }
    }

    private startKeeping(lease: JobLease, jobName: string, deadline: ThreadDeadline | null): void
    {
        if (this.currentLease !== null)
        {
            throw new LeaseKeeperMisuseError({
                reason: "second-lease",
                keptJobId: this.currentLease.lease.jobId,
                requestedJobName: jobName,
                requestedJobId: lease.jobId,
            });
        }

        switch (this.threadState.state)
        {
            case "running":
                this.currentLease = LeaseKeeper.keptLeaseOf(lease, jobName);
                this.instruct(this.threadState.thread, {
                    type: "renew",
                    lease: lease,
                    jobName: jobName,
                    deadline: deadline,
                });

                return;
            case "lost":
                this.currentLease = LeaseKeeper.keptLeaseOf(lease, jobName);
                this.startRenewingOnMainThread();

                return;
            case "not-started":
            case "starting":
            case "start-failed":
            case "watching-exit":
            case "closed":
                throw new LeaseKeeperMisuseError({
                    reason: "thread-not-running",
                    threadState: LeaseKeeper.idleThreadStateOf(this.threadState.state),
                    request: "keep-lease",
                    requestedJobName: jobName,
                    requestedJobId: lease.jobId,
                });
        }
    }

    /** Refuses a start once one has been made, naming what came of it. */
    private requireStartable(): void
    {
        switch (this.threadState.state)
        {
            case "not-started":
                return;
            case "start-failed":
                throw new LeaseKeeperMisuseError({ reason: "thread-start-after-failure", startFailure: this.threadState.reason });
            case "closed":
                throw new LeaseKeeperMisuseError(
                    this.threadState.hadThread ? { reason: "thread-started-twice" } : { reason: "thread-start-after-close" }
                );
            case "starting":
            case "running":
            case "lost":
            case "watching-exit":
                throw new LeaseKeeperMisuseError({ reason: "thread-started-twice" });
        }
    }

    /**
     * The thread that enforces a deadline while no lease is kept: the
     * running thread, or `null` once it has died, when nothing can. Throws
     * when no thread was ever running, or the keeper was closed.
     */
    private threadForDeadline(lease: JobLease, jobName: string): LeaseThreadHandle | null
    {
        switch (this.threadState.state)
        {
            case "running":
                return this.threadState.thread;
            case "lost":
                return null;
            case "not-started":
            case "starting":
            case "start-failed":
            case "watching-exit":
            case "closed":
                throw new LeaseKeeperMisuseError({
                    reason: "thread-not-running",
                    threadState: LeaseKeeper.idleThreadStateOf(this.threadState.state),
                    request: "enforce-deadline",
                    requestedJobName: jobName,
                    requestedJobId: lease.jobId,
                });
        }
    }

    /**
     * Where a thread that is not running is, for a refusal: a thread
     * watching the exit has been closed.
     */
    private static idleThreadStateOf(
        state: Exclude<ThreadState["state"], "running" | "lost">
    ): LeaseKeeperIdleThreadState
    {
        switch (state)
        {
            case "not-started":
            case "starting":
            case "start-failed":
                return state;
            case "watching-exit":
            case "closed":
                return "closed";
        }
    }

    /**
     * Once a lease has been lost, the thread has already stopped renewing it,
     * so there is nothing to tell it.
     */
    private stopKeeping(lease: JobLease): void
    {
        if (this.currentLease?.lease.jobId !== lease.jobId)
        {
            return;
        }

        this.currentLease = null;
        this.stopRenewingOnMainThread();

        if (this.threadState.state === "running")
        {
            this.instruct(this.threadState.thread, { type: "stop", jobId: lease.jobId });
        }
    }

    private instruct(thread: LeaseThreadHandle, instruction: LeaseThreadInstruction): void
    {
        thread.postMessage(instruction);
    }

    private startRenewingOnMainThread(): void
    {
        if (this.mainThreadRenewalTimer !== null)
        {
            return;
        }

        const renewalIntervalMs = Math.max(1, Math.floor(this.options.leaseMs / 3));

        this.mainThreadRenewalTimer = setInterval(() => void this.renewOnMainThread(), renewalIntervalMs);
        this.mainThreadRenewalTimer.unref();
    }

    private stopRenewingOnMainThread(): void
    {
        if (this.mainThreadRenewalTimer === null)
        {
            return;
        }

        clearInterval(this.mainThreadRenewalTimer);
        this.mainThreadRenewalTimer = null;
    }

    /** A lease about to be kept, which the worker reserved, and so extended, just before. */
    private static keptLeaseOf(lease: JobLease, jobName: string): KeptLease
    {
        return { lease: lease, jobName: jobName, mainThreadFailures: 0, lastExtendedAtMs: performance.now() };
    }

    /**
     * Never rejects: a failure is reported, and the next renewal tries
     * again. What a renewal finds is acted on only while its lease is
     * still the one kept.
     */
    private async renewOnMainThread(): Promise<void>
    {
        const keptLease = this.currentLease;

        if (keptLease === null || this.isRenewingOnMainThread)
        {
            return;
        }

        this.isRenewingOnMainThread = true;

        const renewalSentAtMs = performance.now();

        try
        {
            const settlement = await this.options.renewOnMainThread(keptLease.lease);

            if (this.currentLease !== keptLease)
            {
                return;
            }

            if (settlement === "lease-lost")
            {
                this.currentLease = null;
                this.stopRenewingOnMainThread();
                this.options.events.onLeaseLost(keptLease.lease.jobId);

                return;
            }

            keptLease.mainThreadFailures = 0;
            keptLease.lastExtendedAtMs = renewalSentAtMs;
        }
        catch (renewalFailure)
        {
            if (this.currentLease === keptLease)
            {
                this.reportMainThreadRenewalFailure(keptLease, renewalFailure);
            }
        }
        finally
        {
            this.isRenewingOnMainThread = false;
        }
    }

    private reportMainThreadRenewalFailure(keptLease: KeptLease, renewalFailure: unknown): void
    {
        keptLease.mainThreadFailures += 1;

        const lastExtendedAtMs = keptLease.lastExtendedAtMs;

        this.options.events.onRenewalFailed({
            jobId: keptLease.lease.jobId,
            jobName: keptLease.jobName,
            reason: ThrownValueDescriber.messageOf(renewalFailure),
            consecutiveFailures: keptLease.mainThreadFailures,
            leaseRemainingMs: lastExtendedAtMs === null
                ? null
                : Math.max(0, Math.round(this.options.leaseMs - (performance.now() - lastExtendedAtMs))),
        });
    }
}
