import { Worker } from "node:worker_threads";

import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LeaseKeeperMisuseError } from "@voltis/modules/Queue/Errors/LeaseKeeperMisuseError";
import { LeaseThreadStartError } from "@voltis/modules/Queue/Errors/LeaseThreadStartError";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "@voltis/modules/Queue/Types/JobSettlement";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import type { LeaseThreadHandle, LeaseThreadStarter } from "@voltis/modules/Queue/Worker/Types/LeaseThreadHandle";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "@voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import type { ThreadDeadline } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";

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

    /** A renewal could not reach the database; the next one tries again. */
    readonly onRenewalFailed: (jobId: string, reason: string) => void;

    /** The thread died, so renewals now run on the main thread. */
    readonly onThreadLost: (reason: string) => void;

    /** The thread closed its connection; `closeFailure` is `null` when that went cleanly. */
    readonly onThreadClosed: (closeFailure: string | null) => void;
};

export type LeaseKeeperOptions = {
    readonly connectionName: string;
    readonly plan: LeaseRenewalPlan;
    readonly leaseMs: number;

    /** Renews from the main thread, for when the thread has died. */
    readonly renewOnMainThread: (lease: JobLease) => Promise<LeaseSettlement>;

    /** Starts the thread: {@link LeaseKeeper.startThreadFromEntry} for a worker. */
    readonly startThread: LeaseThreadStarter;

    readonly events: LeaseKeeperEvents;
};

type ThreadState =
    | { readonly state: "not-started" }
    | { readonly state: "running"; readonly thread: LeaseThreadHandle }
    | { readonly state: "lost" }
    | { readonly state: "watching-exit"; readonly thread: LeaseThreadHandle }
    | { readonly state: "closed" };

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
    private currentLease: JobLease | null = null;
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
        return this.currentLease?.jobId === lease.jobId;
    }

    /**
     * Starts the thread and waits for it to report ready, failing with
     * `LeaseThreadStartError`, naming why, when it does not. A second call
     * throws `LeaseKeeperMisuseError`, since a worker has one thread.
     */
    public async start(): Promise<void>
    {
        if (this.threadState.state !== "not-started")
        {
            throw new LeaseKeeperMisuseError({ reason: "thread-started-twice" });
        }

        const start: LeaseThreadStart = {
            kind: LeaseThread.WORKER_DATA_KIND,
            plan: this.options.plan,
            leaseMs: this.options.leaseMs,
        };
        const thread = this.options.startThread(start);
        const readiness = await LeaseKeeper.waitForReady(thread);

        if (readiness.isReady === false)
        {
            // It must never hold the process open, ready or not.
            thread.unref();

            throw new LeaseThreadStartError(this.options.connectionName, readiness.reason);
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
        if (this.currentLease?.jobId !== lease.jobId || this.threadState.state !== "running")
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
     * being kept, since a kept lease carries its own deadline.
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
                keptJobId: this.currentLease.jobId,
                requestedJobName: jobName,
                requestedJobId: lease.jobId,
            });
        }

        const thread = this.threadState.state === "running" ? this.threadState.thread : null;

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
     * nothing once {@link closeWatchingExit} has closed the thread.
     */
    public close(): void
    {
        if (this.threadState.state === "watching-exit")
        {
            return;
        }

        this.currentLease = null;
        this.stopRenewingOnMainThread();

        if (this.threadState.state === "running")
        {
            this.instruct(this.threadState.thread, { type: "close" });
        }

        this.threadState = { state: "closed" };
    }

    /**
     * Closes the thread as {@link close} does, for a worker that stopped
     * while the code of job `jobName` was still running, which could block
     * the process as it exits. The thread closes its connection, then
     * watches the exit for `exitBudgetMs`, the app's shutdown budget, plus
     * its grace period: it pings this thread, which answers while it is
     * free, and kills the process if the answers stop. Once the thread has
     * died there is nothing to watch with, and this closes as
     * {@link close} does.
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
                if (this.currentLease?.jobId === report.jobId)
                {
                    this.currentLease = null;
                    // A report can still arrive after the thread died, when
                    // renewals have moved to this thread.
                    this.stopRenewingOnMainThread();
                }

                this.options.events.onLeaseLost(report.jobId);

                return;
            case "renewal-failed":
                this.options.events.onRenewalFailed(report.jobId, report.reason);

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
            this.startRenewingOnMainThread();
        }
    }

    private startKeeping(lease: JobLease, jobName: string, deadline: ThreadDeadline | null): void
    {
        if (this.currentLease !== null)
        {
            throw new LeaseKeeperMisuseError({
                reason: "second-lease",
                keptJobId: this.currentLease.jobId,
                requestedJobName: jobName,
                requestedJobId: lease.jobId,
            });
        }

        switch (this.threadState.state)
        {
            case "running":
                this.currentLease = lease;
                this.instruct(this.threadState.thread, {
                    type: "renew",
                    lease: lease,
                    jobName: jobName,
                    deadline: deadline,
                });

                return;
            case "lost":
                this.currentLease = lease;
                this.startRenewingOnMainThread();

                return;
            case "not-started":
            case "watching-exit":
            case "closed":
                throw new LeaseKeeperMisuseError({
                    reason: "thread-not-running",
                    // A thread watching the exit has already been closed.
                    threadState: this.threadState.state === "not-started" ? "not-started" : "closed",
                    requestedJobName: jobName,
                    requestedJobId: lease.jobId,
                });
        }
    }

    /**
     * Once a lease has been lost, the thread has already stopped renewing it,
     * so there is nothing to tell it.
     */
    private stopKeeping(lease: JobLease): void
    {
        if (this.currentLease?.jobId !== lease.jobId)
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

    /** Never rejects: a failure is reported, and the next renewal tries again. */
    private async renewOnMainThread(): Promise<void>
    {
        const currentLease = this.currentLease;

        if (currentLease === null || this.isRenewingOnMainThread)
        {
            return;
        }

        this.isRenewingOnMainThread = true;

        try
        {
            const settlement = await this.options.renewOnMainThread(currentLease);

            if (settlement === "lease-lost" && this.currentLease === currentLease)
            {
                this.currentLease = null;
                this.stopRenewingOnMainThread();
                this.options.events.onLeaseLost(currentLease.jobId);
            }
        }
        catch (renewalFailure)
        {
            this.options.events.onRenewalFailed(
                currentLease.jobId,
                ThrownValueDescriber.messageOf(renewalFailure)
            );
        }
        finally
        {
            this.isRenewingOnMainThread = false;
        }
    }
}
