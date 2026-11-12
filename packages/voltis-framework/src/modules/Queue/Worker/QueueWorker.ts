import { hostname } from "node:os";

import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseClosedError } from "@voltis/modules/Database/Errors/DatabaseClosedError";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { JobWorkerLostError } from "@voltis/modules/Job/Errors/JobWorkerLostError";
import { JobKernel } from "@voltis/modules/Job/JobKernel";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import type { WorkerLossReason } from "@voltis/modules/Job/Types/WorkerLossReason";
import type { ChannelLogger } from "@voltis/modules/Logging/ChannelLogger";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { WorkableQueueDriver } from "@voltis/modules/Queue/Drivers/QueueDriver";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import { FinishedJobPruning } from "@voltis/modules/Queue/History/FinishedJobPruning";
import { InvalidJobRowError } from "@voltis/modules/Queue/Errors/InvalidJobRowError";
import { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";
import { QueueTablesMissingError } from "@voltis/modules/Queue/Errors/QueueTablesMissingError";
import type { OldestFinishedJobReader } from "@voltis/modules/Queue/History/Types/OldestFinishedJobReader";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { ScheduleRunner } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { JobReservation } from "@voltis/modules/Queue/Types/JobReservation";
import type { JobFailureRecord, LeaseSettlement } from "@voltis/modules/Queue/Types/JobSettlement";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";
import { LeaseKeeper } from "@voltis/modules/Queue/Worker/LeaseKeeper";
import type { LeaseThreadStarter } from "@voltis/modules/Queue/Worker/Types/LeaseThreadHandle";
import type { QueueWorkerEnding } from "@voltis/modules/Queue/Worker/Types/QueueWorkerEnding";
import type { QueueWorkerOptions } from "@voltis/modules/Queue/Worker/Types/QueueWorkerOptions";
import type { QueueWorkerRunListeners } from "@voltis/modules/Queue/Worker/Types/QueueWorkerRunListeners";
import type { ThreadDeadline } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

export type QueueWorkerDependencies = {
    readonly workerId: string;
    readonly driver: WorkableQueueDriver;
    readonly jobKernel: JobKernel;

    /** Reads the age of the oldest finished job, to see that pruning keeps up. */
    readonly history: OldestFinishedJobReader;

    /** Queues this worker's share of the schedule for its connection. */
    readonly scheduleRunner: ScheduleRunner;

    readonly settings: QueueSettings;

    /** Names a job's error class the way it was declared, through its metadata. */
    readonly container: ServiceContainer;

    /** Starts the lease thread: `LeaseKeeper.startThreadFromEntry` for a worker `queue:work` runs. */
    readonly startLeaseThread: LeaseThreadStarter;
};

/** Why the running attempt's signal was aborted. */
type AbortCause = "drain" | "lease-lost";

/** The attempt the worker is running now. */
type RunningAttempt = {
    readonly lease: JobLease;
    readonly controller: AbortController;
    abortCause: AbortCause | null;
    drainTimer: ReturnType<typeof setTimeout> | null;
};

/**
 * Whether a job's `failed()` hook ran, and so whether its failure may be
 * recorded. `lease-lost` and `gave-up` both leave the job to the worker
 * that reclaims it once its lease lapses.
 */
type FailedHookRun = "ran" | "lease-lost" | "gave-up";

/**
 * What came of a job the worker held: it was never started, because its one
 * start could not be claimed, or its attempt ran and was settled.
 */
type HeldJobRun =
    | { readonly outcome: "not-started" }
    | { readonly outcome: "settled"; readonly result: JobAttemptResult };

/** What the worker does after one job: take the next, or end with a reason. */
type NextStep =
    | { readonly action: "take-next-job" }
    | { readonly action: "end"; readonly ending: QueueWorkerEnding };

/** What the log lines about one job carry. Never the payload. */
type JobLogContext = {
    readonly worker: string;
    readonly job: string;
    readonly jobId: string;
    readonly queue: string;
    readonly attempt: number;
    readonly waitMs: number;
};

/**
 * One queue worker: it takes one job at a time from a workable driver, runs
 * it through the job runtime, and settles it, for as long as it is left to.
 *
 * Each turn of its loop stops if a stop was requested, ends the worker if
 * it is due to recycle, then reserves a job. With nothing ready it sleeps,
 * waking early for a stop; otherwise it runs the job and settles it. Every
 * change to a held job is fenced by its lease, so a job this worker lost is
 * never settled by it.
 *
 * A lease thread (`LeaseKeeper`) renews the running job's lease from the
 * moment it is reserved until it settles, `failed()` included, so a job that
 * blocks this thread keeps its lease while the lease thread runs and the
 * database answers. If the lease thread dies, this thread renews instead,
 * and a job blocking it can then lose its lease.
 *
 * Each stretch of a job runs under a deadline the lease thread enforces:
 * the attempt the job's timeout; the `failed()` hook the job's timeout as
 * well, or `JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS` (60 seconds) for a
 * job with no timeout; each settlement one lease (which
 * {@link settleRetrying} gives up within); and the wait for code that
 * outlived its attempt {@link UNSETTLED_WORK_GRACE_MS}.
 * This thread moves the deadline on as each stretch ends, so a deadline is
 * missed only while this thread is blocked, or waiting on a statement that
 * has hung, and the process is then killed. A worker that ends because a
 * job's code outlived that wait closes the lease thread into a watch of the
 * process exit (`LeaseKeeper.closeWatchingExit()`), since that code can
 * still block this thread before the process exits.
 *
 * It also queues its share of the schedule (`ScheduleRunner`), from the
 * moment it is ready until it is told to stop, and serves the framework's
 * own queue beside the ones it was started for.
 *
 * A database outage is logged and backed off, up to
 * {@link OUTAGE_BACKOFF_UP_TO_MS}, rather than ending the worker. Missing or
 * mismatched tables do end it, since only a deploy can fix them, and so does
 * a database the app has already closed.
 */
export class QueueWorker
{
    public static readonly displayName: string = "QueueWorker";

    /**
     * How long a job's code may run on after its attempt ended, by a timeout
     * or a drain, before the worker exits for recycling. The wait runs
     * under a deadline of the same length, so code that blocks this thread
     * meanwhile gets the process killed.
     */
    public static readonly UNSETTLED_WORK_GRACE_MS: number = 10_000;

    public static readonly OUTAGE_BACKOFF_FROM_MS: number = 1_000;
    public static readonly OUTAGE_BACKOFF_UP_TO_MS: number = 30_000;

    private readonly outageBackoff: Backoff = Backoff.exponential({
        from: Duration.ofMilliseconds(QueueWorker.OUTAGE_BACKOFF_FROM_MS),
        upTo: Duration.ofMilliseconds(QueueWorker.OUTAGE_BACKOFF_UP_TO_MS),
    });

    private readonly leaseKeeper: LeaseKeeper;

    /**
     * The queues this worker reserves from. Every worker serves the
     * framework's own queue, so a worker started for named queues takes
     * from that one first, then from its own in the order given. A worker
     * of every queue already includes it, oldest job first.
     */
    private readonly selectionWithInternalQueue: QueueSelection;

    private stopRequest: "none" | "drain" | "now" = "none";
    private runningAttempt: RunningAttempt | null = null;
    private endPause: (() => void) | null = null;
    private consecutiveOutages: number = 0;
    private jobsTaken: number = 0;
    private startedAtMs: number | null = null;

    public constructor(
        private readonly options: QueueWorkerOptions,
        private readonly dependencies: QueueWorkerDependencies
    )
    {
        this.selectionWithInternalQueue = options.selection.kind === "every-queue"
            ? options.selection
            : { kind: "named", queues: [QueueValueDomain.INTERNAL_QUEUE_NAME, ...options.selection.queues] };
        this.leaseKeeper = new LeaseKeeper({
            connectionName: options.connectionName,
            plan: dependencies.driver.leaseRenewalPlan(dependencies.workerId),
            leaseMs: dependencies.settings.leaseMs,
            renewOnMainThread: async (lease) => await this.renewLease(lease),
            startThread: dependencies.startLeaseThread,
            events: {
                onLeaseLost: (jobId) => this.loseLease(jobId),
                onRenewalFailed: (jobId, reason) => this.channel().warn(
                    "The lease on a running job could not be renewed. The next renewal tries again; if renewals " +
                    "keep failing until the lease runs out, another worker may reclaim the job while it is still " +
                    "running here.",
                    { worker: dependencies.workerId, jobId: jobId, reason: reason }
                ),
                onThreadLost: (reason) => this.channel().error(
                    "The worker's lease thread died, so leases are renewed from the main thread until the " +
                    "running job settles, and the worker then exits for recycling.",
                    { worker: dependencies.workerId, reason: reason }
                ),
                onThreadClosed: (closeFailure) =>
                {
                    if (closeFailure !== null)
                    {
                        this.channel().warn("The worker's lease thread could not close its connection cleanly.", {
                            worker: dependencies.workerId,
                            reason: closeFailure,
                        });
                    }
                },
            },
        });
    }

    /**
     * Runs until the worker is stopped or recycles, and says which. Rejects
     * when the store cannot hold jobs, or the lease thread cannot start.
     */
    public async run(listeners: QueueWorkerRunListeners | null = null): Promise<QueueWorkerEnding>
    {
        if (this.startedAtMs !== null)
        {
            throw new Error("A queue worker runs once.");
        }

        this.startedAtMs = performance.now();

        if (await this.waitUntilReady() === false)
        {
            return { reason: "stopped" };
        }

        await this.leaseKeeper.start();
        await this.warnWhenPruningHasFallenBehind();

        // The schedule starts inside the try, so its timers are cancelled
        // however the worker ends, a failure before the first job included.
        try
        {
            await this.dependencies.scheduleRunner.start();
            this.channel().info("The queue worker is taking jobs.", {
                worker: this.dependencies.workerId,
                connection: this.options.connectionName,
                queues: this.options.selection.kind === "every-queue" ? "every queue" : this.options.selection.queues.join(", "),
            });
            listeners?.onTakingJobs();

            const ending = await this.takeJobsUntilDone();

            // That job's code may still block this thread as the process
            // exits, after the lease thread would otherwise have closed.
            if (ending.reason === "job-outlived-timeout")
            {
                this.leaseKeeper.closeWatchingExit(ending.jobId, ending.jobName, this.options.shutdownTimeoutMs);
            }

            return ending;
        }
        finally
        {
            this.dependencies.scheduleRunner.stopAllTimers();
            this.leaseKeeper.close();
        }
    }

    /**
     * Checks that this worker could start, without taking a job: its
     * queue's tables are ready, and its lease thread starts and reaches the
     * database, after which the thread is closed. Rejects with the first
     * thing that would stop the worker, at once, where {@link run} waits
     * out a database outage. A worker checks or runs, once. For
     * `queue:work --check`.
     */
    public async check(): Promise<void>
    {
        if (this.startedAtMs !== null)
        {
            throw new Error("A queue worker checks or runs once.");
        }

        this.startedAtMs = performance.now();

        await this.dependencies.driver.requireReady();
        await this.leaseKeeper.start();
        this.leaseKeeper.close();
    }

    /** How long a stop lets the running job finish before stopping it: `worker.drainTimeout`. */
    public get drainTimeoutMs(): number
    {
        return this.dependencies.settings.drainTimeoutMs;
    }

    /**
     * Stops taking jobs. A running job may finish, for up to
     * `worker.drainTimeout`, and is then stopped through its signal and put
     * back on its queue, without the attempt counting against its attempts.
     * A started `runOnce` job, or a `LeaseLost.Fail` job whose code is still
     * running, fails instead, since its outcome is unknown. Idempotent.
     */
    public stop(): void
    {
        if (this.stopRequest !== "none")
        {
            return;
        }

        this.stopRequest = "drain";
        this.channel().info("The queue worker is stopping: it takes no more jobs, and lets the running job finish.", {
            worker: this.dependencies.workerId,
            drainTimeoutMs: this.dependencies.settings.drainTimeoutMs,
        });
        this.dependencies.scheduleRunner.stopAllTimers();
        this.endPause?.();
        this.beginDrainOfRunningAttempt();
    }

    /**
     * An id for a new worker, unique across hosts and restarts: the host and
     * process show where a lease is held, and the random part tells one run of
     * a process from the next.
     */
    public static newWorkerId(): string
    {
        return `${hostname()}:${process.pid}:${Bun.randomUUIDv7().slice(-12)}`;
    }

    /** Stops at once: a running job is stopped through its signal now, without the drain's wait. */
    public stopNow(): void
    {
        if (this.stopRequest === "now")
        {
            return;
        }

        this.stopRequest = "now";
        this.channel().warn("The queue worker is stopping now: the running job is stopped without waiting.", {
            worker: this.dependencies.workerId,
        });
        this.dependencies.scheduleRunner.stopAllTimers();
        this.endPause?.();
        this.abortRunningAttempt("drain");
    }

    private channel(): ChannelLogger
    {
        return log().channel("Queue");
    }

    private static isQueueTableError(failure: unknown): boolean
    {
        return failure instanceof QueueTablesMissingError || failure instanceof QueueTableMismatchError;
    }

    /**
     * Failures that waiting cannot fix end the worker: tables only a deploy
     * can create or reshape, and a database the app has already closed.
     */
    private static requireRecoverable(failure: unknown): void
    {
        if (QueueWorker.isQueueTableError(failure) || failure instanceof DatabaseClosedError)
        {
            throw failure;
        }
    }

    /** False when the worker was stopped before the store was ready. */
    private async waitUntilReady(): Promise<boolean>
    {
        while (this.stopRequest === "none")
        {
            try
            {
                await this.dependencies.driver.requireReady();
                this.consecutiveOutages = 0;

                return true;
            }
            catch (readinessFailure)
            {
                QueueWorker.requireRecoverable(readinessFailure);
                await this.pauseForOutage("check the queue's tables", readinessFailure);
            }
        }

        return false;
    }

    private async takeJobsUntilDone(): Promise<QueueWorkerEnding>
    {
        while (true)
        {
            if (this.stopRequest !== "none")
            {
                return { reason: "stopped" };
            }

            const recycle = this.recycleDue();

            if (recycle !== null)
            {
                return recycle;
            }

            const reservation = await this.reserveNext();

            switch (reservation.outcome)
            {
                case "store-unavailable":
                    continue;
                case "none":
                    await this.pause(this.idleWaitMs());

                    continue;
                case "invalid":
                    this.jobsTaken += 1;
                    await this.failInvalidRow(reservation.lease, reservation.problem);

                    continue;
                case "reserved":
                {
                    this.jobsTaken += 1;

                    const nextStep = await this.handleReservation(reservation.reservation);

                    if (nextStep.action === "end")
                    {
                        return nextStep.ending;
                    }

                    continue;
                }
            }
        }
    }

    private recycleDue(): QueueWorkerEnding | null
    {
        if (this.leaseKeeper.hasLostThread)
        {
            return { reason: "lease-thread-lost" };
        }

        if (this.options.maxJobs !== null && this.jobsTaken >= this.options.maxJobs)
        {
            return { reason: "max-jobs" };
        }

        if (this.options.maxRuntimeMs !== null && this.elapsedMs() >= this.options.maxRuntimeMs)
        {
            return { reason: "max-runtime" };
        }

        return null;
    }

    /** `store-unavailable` after an outage, once the backoff has been waited out. */
    private async reserveNext(): Promise<ReservationResult | { readonly outcome: "store-unavailable" }>
    {
        try
        {
            const reservation = await this.dependencies.driver.reserve(
                this.selectionWithInternalQueue,
                this.dependencies.workerId,
                Duration.ofMilliseconds(this.dependencies.settings.leaseMs)
            );

            this.consecutiveOutages = 0;

            return reservation;
        }
        catch (reservationFailure)
        {
            QueueWorker.requireRecoverable(reservationFailure);
            await this.pauseForOutage("reserve its next job", reservationFailure);

            return { outcome: "store-unavailable" };
        }
    }

    /** Runs one reserved job and settles it, and says what the worker does next. */
    private async handleReservation(reservation: JobReservation): Promise<NextStep>
    {
        const { lease, envelope, disposition } = reservation;
        const jobName = JobProtocol.jobNameOf(envelope.job);
        const logContext = this.jobLogContextOf(reservation, jobName);
        const controller = new AbortController();
        const request = this.attemptRequestOf(reservation, controller.signal);

        // A worker before this one was lost holding the job, and the job must
        // not run again. That holds through a stop, which would otherwise
        // hide the loss by putting the job back.
        if (disposition.action === "fail")
        {
            await this.failJobLeftByLostWorker(request, lease, jobName, disposition.reason, logContext);

            return { action: "take-next-job" };
        }

        if (this.stopRequest !== "none")
        {
            await this.giveBackUnstarted(lease, logContext);

            return { action: "take-next-job" };
        }

        if (reservation.previousOwner !== null)
        {
            this.reportReclaim(reservation, request, logContext);
        }

        // The first deadline is a settlement's, since a runOnce job claims
        // its start through the queue before its attempt begins.
        const heldJobRun = await this.leaseKeeper.keepWhile(lease, jobName, this.settlementDeadline(), async () =>
            await this.runJobHoldingLease(reservation, request, controller, logContext)
        );

        if (heldJobRun.outcome === "not-started")
        {
            return { action: "take-next-job" };
        }

        return await this.nextStepAfterJob(lease, heldJobRun.result, logContext);
    }

    /**
     * Runs the job and settles it, while {@link handleReservation} keeps its
     * lease, moving the lease thread's deadline from the attempt's to the
     * settlement's as the attempt ends.
     */
    private async runJobHoldingLease(
        reservation: JobReservation,
        request: JobAttemptRequest,
        controller: AbortController,
        logContext: JobLogContext
    ): Promise<HeldJobRun>
    {
        const { lease, envelope } = reservation;

        if (envelope.runOnce && await this.claimStartOf(lease, logContext) === false)
        {
            return { outcome: "not-started" };
        }

        const runningAttempt: RunningAttempt = {
            lease: lease,
            controller: controller,
            abortCause: null,
            drainTimer: null,
        };

        this.runningAttempt = runningAttempt;
        this.beginDrainOfRunningAttempt();
        this.leaseKeeper.replaceDeadline(lease, QueueWorker.attemptDeadlineOf(request));
        this.channel().debug(`Job '${logContext.job}' started.`, logContext);

        const result = await this.dependencies.jobKernel.runAttempt(request);

        this.endRunningAttempt(runningAttempt);
        this.leaseKeeper.replaceDeadline(lease, this.settlementDeadline());
        await this.settleResult(reservation, request, result, runningAttempt.abortCause, logContext);

        return { outcome: "settled", result: result };
    }

    /**
     * A worker before this one held the job and let its lease lapse before
     * the job settled, usually because that worker crashed or was killed,
     * and the job is about to run here. A job that is failed instead, rather
     * than run again, is reported when it fails.
     */
    private reportReclaim(reservation: JobReservation, request: JobAttemptRequest, logContext: JobLogContext): void
    {
        const whatFollows = reservation.envelope.runOnce
            ? "It had not started there, so this is its one run."
            : "Its earlier attempt may have done some of its work, and the job runs again as attempt " +
                `${request.attempt} of ${request.maxAttempts}.`;

        this.channel().warn(
            `Job '${logContext.job}' was reclaimed from a worker whose lease on it lapsed before the job settled, ` +
            `usually because that worker crashed or was killed. ${whatFollows}`,
            { ...logContext, previousOwner: reservation.previousOwner }
        );
    }

    /**
     * A `runOnce` job runs only after this worker has claimed its one start,
     * in one fenced statement. False means the claim was lost, and the job
     * must not run.
     */
    private async claimStartOf(lease: JobLease, logContext: JobLogContext): Promise<boolean>
    {
        const claim = await this.settleRetrying(lease, logContext, async () => await this.dependencies.driver.claimStart(lease));

        if (claim === "claimed")
        {
            return true;
        }

        this.channel().warn(
            `Job '${logContext.job}' was not started: its start could not be claimed, because its lease had lapsed or ` +
            "another worker holds it, or because the claim could not be recorded.",
            logContext
        );

        return false;
    }

    private async settleResult(
        reservation: JobReservation,
        request: JobAttemptRequest,
        result: JobAttemptResult,
        abortCause: AbortCause | null,
        logContext: JobLogContext
    ): Promise<void>
    {
        const { lease } = reservation;
        const driver = this.dependencies.driver;

        switch (result.outcome)
        {
            case "finished":
            {
                const settlement = await this.settleRetrying(lease, logContext, async () =>
                    await driver.finish(lease, { durationMs: result.durationMs })
                );

                this.reportSettlement(settlement, `Job '${logContext.job}' finished.`, "info", {
                    ...logContext,
                    durationMs: result.durationMs,
                });

                return;
            }
            case "retry":
            {
                const now = Clock.now();
                const retryWaitMs = result.delay.toMilliseconds();

                // The backoff was judged at the push, but a handler's
                // JobOutcome.retry() can name any wait.
                if (QueueValueDomain.endsByLatestStorableTime(now.toEpochMilliseconds(), retryWaitMs) === false)
                {
                    this.channel().warn(
                        `Job '${logContext.job}' cannot be retried: its wait of ${retryWaitMs} ms before the retry ` +
                        "would end after 13 September 275760, the latest time the queue can store, so the job fails " +
                        "instead.",
                        logContext
                    );

                    await this.failJob(request, lease, result.error, result.durationMs, logContext);

                    return;
                }

                const availableAt = now.plus(result.delay);
                const settlement = await this.settleRetrying(lease, logContext, async () =>
                    await driver.release(lease, {
                        availableAt: availableAt,
                        lastError: ThrownValueDescriber.messageOf(result.error),
                        countAttempt: true,
                    })
                );

                this.reportSettlement(settlement, `Job '${logContext.job}' goes back on its queue to be retried.`, "debug", {
                    ...logContext,
                    durationMs: result.durationMs,
                    retryAt: availableAt.toIso(),
                });

                return;
            }
            case "failed":
            {
                await this.failJob(request, lease, result.error, result.durationMs, logContext);

                return;
            }
            case "dropped":
            {
                const settlement = await this.settleRetrying(lease, logContext, async () => await driver.drop(lease));

                this.reportSettlement(settlement, `Job '${logContext.job}' was dropped by its exception handler.`, "info", {
                    ...logContext,
                    durationMs: result.durationMs,
                });

                return;
            }
            case "interrupted":
            {
                await this.settleInterrupted(reservation, request, result, abortCause, logContext);

                return;
            }
        }
    }

    /**
     * A final failure: the job's `failed()` hook, then the job moved to the
     * failed jobs table, both only while the job is still reserved by this
     * worker (see {@link runFailedHookHoldingLease}).
     */
    private async failJob(
        request: JobAttemptRequest,
        lease: JobLease,
        error: unknown,
        durationMs: number,
        logContext: JobLogContext
    ): Promise<void>
    {
        const hookRun = await this.runFailedHookHoldingLease(request, lease, error, logContext);

        if (hookRun !== "ran")
        {
            return;
        }

        // Built before the retried call, so only the store's own failure is
        // taken for an outage.
        const failureRecord = this.failureRecordOf(JobFailureKind.Failed, error);
        const settlement = await this.settleRetrying(lease, logContext, async () =>
            await this.dependencies.driver.fail(lease, failureRecord)
        );

        this.reportSettlement(
            settlement,
            `Job '${logContext.job}' failed and will not be retried. It is recorded as a failed job, which ` +
            "`queue:failed` lists.",
            "info",
            { ...logContext, durationMs: durationMs }
        );
    }

    /**
     * When the lease was lost, the job is no longer reserved by this worker,
     * and another worker may already be running it, so nothing is settled
     * here. A drain puts the job back on its queue, without the attempt
     * counting against its attempts, unless its outcome is unknown: a
     * `runOnce` job that started, or a `LeaseLost.Fail` job whose code was
     * still running, fails instead.
     */
    private async settleInterrupted(
        reservation: JobReservation,
        request: JobAttemptRequest,
        result: Extract<JobAttemptResult, { outcome: "interrupted" }>,
        abortCause: AbortCause | null,
        logContext: JobLogContext
    ): Promise<void>
    {
        const { lease, envelope } = reservation;

        if (abortCause === "lease-lost")
        {
            this.channel().warn(
                `Job '${logContext.job}' was stopped: its lease had lapsed or another worker holds it, so another ` +
                "worker may run it.",
                logContext
            );

            return;
        }

        const lossReason: WorkerLossReason | null = envelope.runOnce
            ? "run-once-started"
            : envelope.onLeaseLost === LeaseLost.Fail && result.unsettledWork !== null ? "lease-lost" : null;

        if (lossReason !== null)
        {
            await this.failAsWorkerLost(request, lease, lossReason, JobFailureKind.OutcomeUnknown, logContext);

            return;
        }

        const settlement = await this.settleRetrying(lease, logContext, async () =>
            await this.dependencies.driver.release(lease, {
                availableAt: Clock.now(),
                lastError: null,
                countAttempt: false,
            })
        );

        this.reportSettlement(
            settlement,
            `Job '${logContext.job}' was stopped by the worker's drain. It goes back on its queue, and this attempt ` +
            "does not count against its attempts.",
            "warn",
            { ...logContext, durationMs: result.durationMs }
        );
    }

    /**
     * A job whose code kept running after its attempt ended may still be
     * changing things, so the worker waits a while for it and then exits
     * rather than let it linger beside the next job. The job has settled by
     * then, so its lease is no longer kept, but the wait still runs under a
     * deadline, in case that code blocks this thread.
     */
    private async nextStepAfterJob(lease: JobLease, result: JobAttemptResult, logContext: JobLogContext): Promise<NextStep>
    {
        const unsettledWork = result.outcome === "finished" ? null : result.unsettledWork;

        if (unsettledWork === null)
        {
            return { action: "take-next-job" };
        }

        const hasSettled = await this.leaseKeeper.runUnderDeadline(
            lease,
            logContext.job,
            { phase: "unsettled-work", inMs: QueueWorker.UNSETTLED_WORK_GRACE_MS },
            async () => await PromiseSettlement.settledWithin(unsettledWork, QueueWorker.UNSETTLED_WORK_GRACE_MS)
        );

        if (hasSettled === false)
        {
            this.channel().warn(
                `Job '${logContext.job}' kept running ${QueueWorker.UNSETTLED_WORK_GRACE_MS}ms after its attempt ` +
                "ended, so the worker exits for recycling.",
                logContext
            );

            return {
                action: "end",
                ending: { reason: "job-outlived-timeout", jobId: logContext.jobId, jobName: logContext.job },
            };
        }

        return { action: "take-next-job" };
    }

    /**
     * A worker before this one was lost while holding the job, and the job
     * will not run again: its `failed()` hook is told why, and the job is
     * moved to the failed jobs table, both only while the job is still
     * reserved by this worker (see {@link runFailedHookHoldingLease}). A job
     * that never started is recorded as `failed`; any other may have done
     * its work, so it is recorded as `outcome-unknown`.
     */
    private async failJobLeftByLostWorker(
        request: JobAttemptRequest,
        lease: JobLease,
        jobName: string,
        reason: WorkerLossReason,
        logContext: JobLogContext
    ): Promise<void>
    {
        const failureKind = reason === "run-once-reclaims-used" ? JobFailureKind.Failed : JobFailureKind.OutcomeUnknown;

        await this.leaseKeeper.keepWhile(lease, jobName, this.settlementDeadline(), async () =>
            await this.failAsWorkerLost(request, lease, reason, failureKind, logContext)
        );
    }

    private async failAsWorkerLost(
        request: JobAttemptRequest,
        lease: JobLease,
        reason: WorkerLossReason,
        failureKind: JobFailureKind,
        logContext: JobLogContext
    ): Promise<void>
    {
        const lossError = new JobWorkerLostError(logContext.job, reason);

        const hookRun = await this.runFailedHookHoldingLease(request, lease, lossError, logContext);

        if (hookRun !== "ran")
        {
            return;
        }

        const failureRecord = this.failureRecordOf(failureKind, lossError);
        const settlement = await this.settleRetrying(lease, logContext, async () =>
            await this.dependencies.driver.fail(lease, failureRecord)
        );

        this.reportSettlement(settlement, lossError.message, "warn", { ...logContext, failureKind: failureKind });
    }

    /**
     * A row that cannot be run, which only someone editing it by hand could
     * have caused. No deploy can fix a bad column, so the row is moved
     * straight to the failed jobs table, with no attempt counted and no hook
     * run, since nothing in it can be trusted.
     */
    private async failInvalidRow(lease: JobLease, problem: string): Promise<void>
    {
        const invalidRowError = new InvalidJobRowError(this.options.connectionName, lease.jobId, problem);
        const logContext = { worker: this.dependencies.workerId, jobId: lease.jobId };

        this.channel().error(invalidRowError.message, logContext);

        const settlement = await this.settleRetrying(lease, logContext, async () =>
            await this.dependencies.driver.fail(lease, {
                kind: JobFailureKind.Failed,
                errorClass: InvalidJobRowError.displayName,
                errorMessage: invalidRowError.message,
                errorStack: null,
            })
        );

        if (settlement === "lease-lost")
        {
            this.channel().warn("An unrunnable job row was reclaimed by another worker before it could be failed.", logContext);
        }
    }

    /**
     * Stopped between taking a job and running it: the job goes back on its
     * queue, without the attempt counting against its attempts.
     */
    private async giveBackUnstarted(lease: JobLease, logContext: JobLogContext): Promise<void>
    {
        const settlement = await this.settleRetrying(lease, logContext, async () =>
            await this.dependencies.driver.release(lease, { availableAt: Clock.now(), lastError: null, countAttempt: false })
        );

        this.reportSettlement(settlement, `Job '${logContext.job}' was not started, because the worker is stopping.`, "debug", logContext);
    }

    /**
     * `failed()` runs only on a job's final failure, so only while the job is
     * still reserved by this worker. Once its lease is lost, the worker that
     * reclaims the job decides what happens to it: under `LeaseLost.Retry`,
     * with attempts left, that worker runs it again, and the run may finish,
     * so running the hook here would report a failure that was never final.
     *
     * So the hook runs only after a fenced renewal confirms the job is still
     * reserved by this worker, and not at all once a renewal has reported the
     * lease lost. A lease can still be lost while the hook runs, if renewals
     * keep failing for a whole lease, and the worker that reclaims the job
     * then runs the hook again if it fails the job rather than running it.
     *
     * The hook runs under a deadline of its own: the job's timeout, or
     * `DEFAULT_FAILED_HOOK_TIMEOUT_MS` when the job has none. Once it
     * returns, the settlement that records the failure gets its own.
     */
    private async runFailedHookHoldingLease(
        request: JobAttemptRequest,
        lease: JobLease,
        error: unknown,
        logContext: JobLogContext
    ): Promise<FailedHookRun>
    {
        const leaseCheck = this.leaseKeeper.isKeeping(lease)
            ? await this.settleRetrying(lease, logContext, async () => await this.renewLease(lease))
            : "lease-lost";

        if (leaseCheck === "gave-up")
        {
            return "gave-up";
        }

        if (leaseCheck === "lease-lost")
        {
            this.channel().warn(
                `Job '${logContext.job}' was about to be failed, but its lease had been lost, so the job is no longer ` +
                "reserved by this worker. Its failed() hook was not run and nothing was recorded here: the worker " +
                "that reclaims the job decides whether it runs again or fails, and runs the hook if it fails.",
                logContext
            );

            return "lease-lost";
        }

        this.leaseKeeper.replaceDeadline(lease, {
            phase: "failed-hook",
            inMs: request.timeoutMs ?? JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS,
        });

        // A drain never cuts a running failed() hook short, so the hook is
        // given no stop signal: the attempt's may have fired already, and
        // the kernel does not start a hook whose signal has.
        await this.dependencies.jobKernel.runFailedHook({ ...request, abortSignal: null }, error);

        this.leaseKeeper.replaceDeadline(lease, this.settlementDeadline());

        return "ran";
    }

    /** The attempt runs under its timeout, or under no deadline when the job has none. */
    private static attemptDeadlineOf(request: JobAttemptRequest): ThreadDeadline | null
    {
        return request.timeoutMs === null ? null : { phase: "attempt", inMs: request.timeoutMs };
    }

    /** One settlement: {@link settleRetrying} gives up within one lease. */
    private settlementDeadline(): ThreadDeadline
    {
        return { phase: "settlement", inMs: this.dependencies.settings.leaseMs };
    }

    /** One fenced renewal: `lease-lost` when the job is no longer reserved by this worker. */
    private async renewLease(lease: JobLease): Promise<LeaseSettlement>
    {
        return await this.dependencies.driver.renewLease(lease, Duration.ofMilliseconds(this.dependencies.settings.leaseMs));
    }

    /**
     * Settles through the driver, retrying a database failure with the
     * outage backoff for up to one lease, then gives up and answers
     * `gave-up`. Another worker reclaims a job given up on, and decides its
     * fate, once its lease lapses: at most one lease after its renewals
     * stop, which they do when the work `LeaseKeeper.keepWhile()` runs
     * returns.
     */
    private async settleRetrying<SettlementType>(
        lease: JobLease,
        logContext: Readonly<Record<string, unknown>>,
        settle: () => Promise<SettlementType>
    ): Promise<SettlementType | "gave-up">
    {
        const leaseMs = this.dependencies.settings.leaseMs;
        const giveUpAtMs = performance.now() + leaseMs;
        let failedAttempts = 0;

        // The loop has three exits: it returns once the settlement succeeds,
        // rethrows a failure that retrying cannot fix, or returns "gave-up"
        // once the next wait would pass giveUpAtMs. Every failed try waits at
        // least OUTAGE_BACKOFF_FROM_MS, so that deadline is always reached.
        while (true)
        {
            try
            {
                return await settle();
            }
            catch (settlementFailure)
            {
                QueueWorker.requireRecoverable(settlementFailure);

                failedAttempts += 1;

                const backoffMs = this.outageBackoff.delayForAttempt(failedAttempts).toMilliseconds();

                if (performance.now() + backoffMs >= giveUpAtMs)
                {
                    this.channel().error(
                        `The worker could not update a job it holds in the queue within ${leaseMs} ms, so it gives ` +
                        "up on the job. Another worker will reclaim it once its lease lapses.",
                        { ...logContext, jobId: lease.jobId, reason: ThrownValueDescriber.messageOf(settlementFailure) }
                    );

                    return "gave-up";
                }

                this.channel().warn(
                    `The worker could not update a job it holds in the queue. It tries again in ${backoffMs} ms, and ` +
                    `gives up if the update has not succeeded within ${leaseMs} ms of its first try.`,
                    {
                        ...logContext,
                        jobId: lease.jobId,
                        retryInMs: backoffMs,
                        reason: ThrownValueDescriber.messageOf(settlementFailure),
                    }
                );
                await Bun.sleep(backoffMs);
            }
        }
    }

    private reportSettlement(
        settlement: LeaseSettlement | "gave-up",
        message: string,
        level: "debug" | "info" | "warn",
        logContext: Readonly<Record<string, unknown>>
    ): void
    {
        if (settlement === "gave-up")
        {
            return;
        }

        if (settlement === "lease-lost")
        {
            this.channel().warn(
                `${message} Its lease had already been lost, so another worker holds it and nothing was recorded here.`,
                logContext
            );

            return;
        }

        this.channel()[level](message, logContext);
    }

    private failureRecordOf(kind: JobFailureKind, error: unknown): JobFailureRecord
    {
        return {
            kind: kind,
            errorClass: this.errorClassOf(error),
            errorMessage: ThrownValueDescriber.messageOf(error),
            errorStack: ThrownValueDescriber.stackOf(error) ?? null,
        };
    }

    /**
     * The class an error was declared as, through the container's metadata
     * first, so the name survives a minified build; then its `displayName`,
     * or its runtime name. A thrown value with no class to name, a
     * primitive or a prototype-less object, is named by its `typeof`. Never
     * throws: a constructor the metadata lookup cannot read, such as a
     * revoked proxy or one whose `name` getter throws, is named as
     * `readConstructorName()` names it.
     */
    private errorClassOf(error: unknown): string
    {
        if (typeof error !== "object" || error === null)
        {
            return typeof error;
        }

        // Read without trusting the value: a getter, or a revoked proxy,
        // can throw here, and a prototype-less object has no constructor.
        const errorConstructor = ThrownValueDescriber.constructorOf(error);

        if (typeof errorConstructor !== "function")
        {
            return typeof error;
        }

        try
        {
            const metadata = this.dependencies.container.findClassMetadataByConstructor(
                errorConstructor as ServiceConstructor
            );

            return metadata !== null ? metadata.className : readConstructorName(errorConstructor);
        }
        catch
        {
            // The lookup reads the constructor's name in development, which a
            // hostile value can make throw; its failure must not become the
            // job's.
            return readConstructorName(errorConstructor);
        }
    }

    private attemptRequestOf(reservation: JobReservation, abortSignal: AbortSignal): JobAttemptRequest
    {
        const { envelope } = reservation;

        return {
            jobId: envelope.id,
            kind: envelope.kind,
            jobClassKey: envelope.job,
            payload: envelope.payload,
            queue: envelope.queue,
            connection: this.options.connectionName,
            queuedAt: envelope.createdAt,
            // A runOnce job's attempts count the workers lost before it
            // started, which never ran it: this is its one run.
            attempt: envelope.runOnce ? 1 : envelope.attempts,
            maxAttempts: envelope.maxAttempts,
            timeoutMs: envelope.timeoutMs,
            backoff: Backoff.fromPlainData(envelope.backoff),
            previousErrorMessage: reservation.lastError,
            abortSignal: abortSignal,
            enterAttemptContext: null,
            // A job on a worker was queued, not called, so no job runs inside it.
            isFailureReportedWithin: null,
        };
    }

    private jobLogContextOf(reservation: JobReservation, jobName: string): JobLogContext
    {
        return {
            worker: this.dependencies.workerId,
            job: jobName,
            jobId: reservation.lease.jobId,
            queue: reservation.envelope.queue,
            attempt: reservation.envelope.runOnce ? 1 : reservation.envelope.attempts,
            waitMs: reservation.waitMs,
        };
    }

    /** Arms the drain's wait on the running attempt, when a stop has been asked for. */
    private beginDrainOfRunningAttempt(): void
    {
        const runningAttempt = this.runningAttempt;

        if (runningAttempt === null || this.stopRequest === "none")
        {
            return;
        }

        if (this.stopRequest === "now")
        {
            this.abortRunningAttempt("drain");

            return;
        }

        if (runningAttempt.drainTimer === null)
        {
            runningAttempt.drainTimer = setTimeout(
                () => this.abortRunningAttempt("drain"),
                this.dependencies.settings.drainTimeoutMs
            );
        }
    }

    private abortRunningAttempt(cause: AbortCause): void
    {
        const runningAttempt = this.runningAttempt;

        if (runningAttempt === null || runningAttempt.abortCause !== null)
        {
            return;
        }

        runningAttempt.abortCause = cause;
        this.clearDrainTimer(runningAttempt);
        runningAttempt.controller.abort();
    }

    private endRunningAttempt(runningAttempt: RunningAttempt): void
    {
        this.clearDrainTimer(runningAttempt);

        if (this.runningAttempt === runningAttempt)
        {
            this.runningAttempt = null;
        }
    }

    private clearDrainTimer(runningAttempt: RunningAttempt): void
    {
        if (runningAttempt.drainTimer !== null)
        {
            clearTimeout(runningAttempt.drainTimer);
            runningAttempt.drainTimer = null;
        }
    }

    /**
     * The lease thread reported that the running job is no longer reserved
     * by this worker, so the job's signal is aborted, which ends its attempt.
     */
    private loseLease(jobId: string): void
    {
        if (this.runningAttempt?.lease.jobId === jobId)
        {
            this.abortRunningAttempt("lease-lost");
        }
    }

    private async pauseForOutage(whatFailed: string, failure: unknown): Promise<void>
    {
        this.consecutiveOutages += 1;

        const backoffMs = this.outageBackoff.delayForAttempt(this.consecutiveOutages).toMilliseconds();

        this.channel().warn(
            `The queue worker could not ${whatFailed} on queue connection '${this.options.connectionName}', and ` +
            `takes no jobs until it can. It tries again in ${backoffMs} ms, waiting longer after each failure in ` +
            `a row, up to ${QueueWorker.OUTAGE_BACKOFF_UP_TO_MS} ms.`,
            {
                worker: this.dependencies.workerId,
                connection: this.options.connectionName,
                consecutiveFailures: this.consecutiveOutages,
                retryInMs: backoffMs,
                reason: ThrownValueDescriber.messageOf(failure),
            }
        );
        await this.pause(backoffMs);
    }

    /**
     * Waits `durationMs`, or less when the worker is stopped meanwhile. The
     * timer keeps the process alive, since waiting for work is the worker's
     * job.
     */
    private async pause(durationMs: number): Promise<void>
    {
        if (this.stopRequest !== "none")
        {
            return;
        }

        const paused = Promise.withResolvers<void>();
        const pauseTimer = setTimeout(() => paused.resolve(), durationMs);

        this.endPause = () => paused.resolve();

        try
        {
            await paused.promise;
        }
        finally
        {
            clearTimeout(pauseTimer);
            this.endPause = null;
        }
    }

    /** The poll interval, or less when the worker's runtime ends sooner. */
    private idleWaitMs(): number
    {
        const pollIntervalMs = this.dependencies.settings.pollIntervalMs;

        if (this.options.maxRuntimeMs === null)
        {
            return pollIntervalMs;
        }

        return Math.max(0, Math.min(pollIntervalMs, this.options.maxRuntimeMs - this.elapsedMs()));
    }

    private elapsedMs(): number
    {
        return this.startedAtMs === null ? 0 : performance.now() - this.startedAtMs;
    }

    /**
     * Warns when the oldest finished job is well past `finishedJobs.retention`,
     * which means the framework's prune job has stopped keeping up: it keeps
     * failing, or no worker has run it. Checked once, as the worker starts, so
     * a prune that never succeeds is not silent. Never rejects.
     */
    private async warnWhenPruningHasFallenBehind(): Promise<void>
    {
        if (this.dependencies.settings.keepsFinishedJobs === false)
        {
            return;
        }

        try
        {
            const overdueByMs = await FinishedJobPruning.overdueByMs(this.dependencies.history, this.dependencies.settings);

            if (overdueByMs !== null)
            {
                this.channel().warn(FinishedJobPruning.FALLEN_BEHIND_MESSAGE, {
                    worker: this.dependencies.workerId,
                    connection: this.options.connectionName,
                    oldestFinishedJobIsPastRetentionByMs: overdueByMs,
                });
            }
        }
        catch (readFailure)
        {
            this.channel().debug("The age of the oldest finished job could not be read as the worker started.", {
                worker: this.dependencies.workerId,
                reason: ThrownValueDescriber.messageOf(readFailure),
            });
        }
    }
}
