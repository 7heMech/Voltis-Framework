import { writeSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { DatabaseLeaseRenewer } from "@voltis/modules/Queue/Drivers/Database/DatabaseLeaseRenewer";
import type { LeaseRenewer } from "@voltis/modules/Queue/Drivers/LeaseRenewer";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import { DeadlineTimer } from "@voltis/modules/Queue/Worker/DeadlineTimer";
import type {
    LeaseThreadDependencies,
    LeaseThreadProcessControl,
    LeaseThreadTimer,
    LeaseThreadTimers,
} from "@voltis/modules/Queue/Worker/Types/LeaseThreadDependencies";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "@voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import type { DeadlinePhase, ThreadDeadline } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";

/** The job a deadline belongs to, which the line written before a kill names. */
type DeadlineSubject = {
    readonly jobId: string;
    readonly jobName: string;
};

/** A deadline being enforced, and what the main thread is doing under it. */
type ArmedDeadline = {
    readonly phase: DeadlinePhase;
    readonly timer: LeaseThreadTimer;
};

/**
 * How the renewals of the lease being kept have gone: how many have
 * failed in a row, and when the lease was last extended, when keeping it
 * began or by the last renewal that went through.
 */
type RenewalRecord = {
    consecutiveFailures: number;
    lastExtendedAtMs: number;
};

/**
 * The lease a thread is keeping from lapsing right now, the name of the job
 * it belongs to, the timer that renews it, its deadline, if it has one, and
 * how its renewals have gone. A new deadline replaces this object, so a
 * renewal tells whether its lease is still the one kept by `lease`, which
 * stays the same object for as long as the lease is kept.
 */
type CurrentLease = {
    readonly lease: JobLease;
    readonly jobName: string;
    readonly renewalTimer: LeaseThreadTimer;
    readonly deadline: ArmedDeadline | null;
    readonly renewals: RenewalRecord;
};

/** A deadline enforced while no lease is kept, and the job it belongs to. */
type LeaseFreeDeadline = DeadlineSubject & ArmedDeadline;

/**
 * A watch of the process exit: the timer that pings the main thread, and
 * the time from which the main thread's next answer ends the watch.
 */
type ExitWatch = {
    readonly pingTimer: LeaseThreadTimer;
    readonly endsAtAnswerFromMs: number;
};

/**
 * What the thread does once it has closed its connection: end, or watch the
 * process exit, because the worker stopped while a job's code was still
 * running and that code could block the exit.
 */
type ThreadClosing =
    | { readonly kind: "end" }
    | { readonly kind: "watch-exit"; readonly subject: DeadlineSubject; readonly exitBudgetMs: number };

/**
 * The thread side of a queue worker's lease thread: one small thread for the
 * worker's whole life, with a database connection of its own, which renews
 * the running job's lease while the job runs on the main thread. A job whose
 * code never awaits can block the main thread, but not this one, so a lease
 * means "this process is alive" rather than "its main thread is free".
 *
 * A worker's `LeaseKeeper` starts it as `new Worker(Bun.main)`
 * (`LeaseKeeper.startThreadFromEntry`), re-entering the app's own entry,
 * so the entry's first step must be to hand over to {@link serve} before
 * it boots anything: `Application.runFromCommandLine()`
 * and the `voltis` command both do. An entry that boots without handing
 * over is refused by `Application.boot()` with
 * `LeaseThreadBootRefusedError`, so the worker fails at once rather than
 * running a second copy of the app inside the thread.
 *
 * The worker gives each stretch of a job a deadline: its attempt the job's
 * timeout; its `failed()` hook the job's timeout as well, or 60 seconds
 * for a job with no timeout (`JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS`);
 * settling it one lease; and each wait for code that kept running after
 * its attempt ended a grace period of its own. A free main thread moves on
 * from each before its deadline, and gives the next stretch its own. Past a deadline plus
 * {@link DEADLINE_GRACE_MS}, the main thread is taken to be blocked (or
 * stuck on a statement that has hung): this thread then kills its own
 * process, and the job's lease lapses for another worker to reclaim. An
 * attempt with no timeout has no deadline.
 *
 * A worker that stops while a job's code is still running closes the
 * thread with `close-watching-exit`. The thread then closes its connection
 * and pings the main thread every {@link EXIT_WATCH_PING_INTERVAL_MS}: a
 * main thread that has not answered for {@link DEADLINE_GRACE_MS} is
 * blocked, so the thread kills the process, which would otherwise never
 * exit. The watch lasts for at least the app's shutdown budget plus the
 * grace period, and then until the main thread next answers, so a main
 * thread that blocks late in the watch, or a shutdown budget shorter than
 * one ping interval, is still caught. A main thread that keeps answering,
 * such as one that runs the worker in-process and carries on, is left
 * alone, and the thread ends at its first answer once that time has passed.
 *
 * Nothing in the thread boots the app, so it writes nothing to the logs: it
 * reports to the main thread, which logs, and writes to stderr only the line
 * that comes just before it kills the process.
 *
 * Its port, renewer, timers and process control are passed in, so a test
 * runs one in-process over a `MessageChannel`, with timers it advances by
 * hand and a process control that records a kill rather than make it.
 */
export class LeaseThread
{
    public static readonly displayName: string = "LeaseThread";

    /** Marks a thread's `workerData` as a lease thread's. */
    public static readonly WORKER_DATA_KIND = "voltis.queue.lease-thread" as const;

    /**
     * How far past a deadline the thread waits before killing the process.
     * A free main thread moves on from a stretch by its deadline: the
     * attempt's timeout, the `failed()` hook's and the wait each end on a
     * timer of the main thread's own, and a settlement gives up between its tries. So a main
     * thread still in the stretch at the end of this is blocked, or waiting
     * on a database statement that has hung, and either way the process is
     * killed.
     */
    public static readonly DEADLINE_GRACE_MS: number = 30_000;

    /** How often a thread watching the process exit asks the main thread to answer. */
    public static readonly EXIT_WATCH_PING_INTERVAL_MS: number = 1_000;

    /** The system's timers, which a worker's thread runs on. */
    private static readonly SYSTEM_TIMERS: LeaseThreadTimers = {
        now: () =>
        {
            return performance.now();
        },
        repeat: (intervalMs, onTick) =>
        {
            const interval = setInterval(onTick, intervalMs);

            return { cancel: () => clearInterval(interval) };
        },
        once: (delayMs, onDue) =>
        {
            const timer = DeadlineTimer.start(delayMs, onDue);

            return { cancel: () => timer.cancel() };
        },
    };

    /** The real stderr and the real kill, which a worker's thread uses. */
    private static readonly SYSTEM_PROCESS_CONTROL: LeaseThreadProcessControl = {
        writeLastLine: (line) =>
        {
            writeSync(2, line);
        },
        killProcess: () =>
        {
            process.kill(process.pid, "SIGKILL");
        },
    };

    private currentLease: CurrentLease | null = null;
    private leaseFreeDeadline: LeaseFreeDeadline | null = null;
    private isRenewing: boolean = false;

    /** The watch of the process exit, once the worker has closed the thread into one. */
    private exitWatch: ExitWatch | null = null;

    /** When the main thread last answered a ping, while the thread watches the process exit. */
    private lastAnswerAtMs: number = 0;

    /** Resolves with the thread's exit code once it has finished. */
    private readonly finished: PromiseWithResolvers<ExitCode> = Promise.withResolvers<ExitCode>();

    public constructor(private readonly dependencies: LeaseThreadDependencies) {}

    /** Whether this code runs on a lease thread, so the entry hands over to {@link serve}. */
    public static isCurrentThread(): boolean
    {
        return isMainThread === false && LeaseThread.isLeaseThreadStart(workerData);
    }

    /**
     * Runs the thread until it has finished, and resolves with its exit
     * code: `0` once its worker has closed it, and any watch of the
     * process exit is over, or `1` when it could not open its connection.
     * The entry passes the code to `process.exit()`, which on a worker
     * thread ends only the thread. The thread also ends with its process.
     */
    public static async serve(): Promise<ExitCode>
    {
        const start: unknown = workerData;

        if (parentPort === null || LeaseThread.isLeaseThreadStart(start) === false)
        {
            throw new Error("LeaseThread.serve() runs only on a thread a queue worker started.");
        }

        const thread = new LeaseThread({
            leaseMs: start.leaseMs,
            port: parentPort,
            renewer: LeaseThread.renewerFor(start),
            timers: LeaseThread.SYSTEM_TIMERS,
            processControl: LeaseThread.SYSTEM_PROCESS_CONTROL,
        });

        return await thread.run();
    }

    /**
     * Opens the renewer's connection, then follows its worker's
     * instructions, and resolves with the thread's exit code once it has
     * finished: `0` once its worker has closed it, and any watch of the
     * process exit is over, or `1` when it could not open its connection.
     */
    public async run(): Promise<ExitCode>
    {
        await this.begin();

        return await this.finished.promise;
    }

    private static isLeaseThreadStart(value: unknown): value is LeaseThreadStart
    {
        return typeof value === "object"
            && value !== null
            && (value as { readonly kind?: unknown }).kind === LeaseThread.WORKER_DATA_KIND;
    }

    private static renewerFor(start: LeaseThreadStart): LeaseRenewer
    {
        switch (start.plan.driver)
        {
            case "database":
                return new DatabaseLeaseRenewer(start.plan, start.leaseMs);
        }
    }

    private static describeFailure(failure: unknown): string
    {
        return ThrownValueDescriber.messageOf(failure);
    }

    private async begin(): Promise<void>
    {
        try
        {
            await this.dependencies.renewer.open();
        }
        catch (openFailure)
        {
            this.report({ type: "start-failed", reason: LeaseThread.describeFailure(openFailure) });
            this.dependencies.port.close();
            this.finished.resolve(ExitCode.Failure);

            return;
        }

        this.dependencies.port.on("message", (instruction: LeaseThreadInstruction) => this.follow(instruction));
        this.report({ type: "ready" });
    }

    private follow(instruction: LeaseThreadInstruction): void
    {
        switch (instruction.type)
        {
            case "renew":
                this.startKeepingLease(instruction.lease, instruction.jobName, instruction.deadline);

                return;
            case "replace-deadline":
                if (this.currentLease?.lease.jobId === instruction.jobId)
                {
                    this.replaceCurrentDeadline(instruction.deadline);
                }

                return;
            case "stop":
                if (this.currentLease?.lease.jobId === instruction.jobId)
                {
                    this.stopKeepingLease();
                }

                return;
            case "arm-deadline":
                this.armLeaseFreeDeadline(
                    { jobId: instruction.jobId, jobName: instruction.jobName },
                    instruction.deadline
                );

                return;
            case "cancel-deadline":
                if (this.leaseFreeDeadline?.jobId === instruction.jobId)
                {
                    this.cancelLeaseFreeDeadline();
                }

                return;
            case "close":
                void this.closeThread({ kind: "end" });

                return;
            case "close-watching-exit":
                void this.closeThread({
                    kind: "watch-exit",
                    subject: { jobId: instruction.jobId, jobName: instruction.jobName },
                    exitBudgetMs: instruction.exitBudgetMs,
                });

                return;
            case "pong":
                this.hearAnswer();

                return;
        }
    }

    private startKeepingLease(lease: JobLease, jobName: string, deadline: ThreadDeadline | null): void
    {
        this.stopKeepingLease();

        const renewalIntervalMs = Math.max(1, Math.floor(this.dependencies.leaseMs / 3));

        this.currentLease = {
            lease: lease,
            jobName: jobName,
            renewalTimer: this.dependencies.timers.repeat(renewalIntervalMs, () => void this.renewCurrentLease()),
            deadline: this.armDeadline({ jobId: lease.jobId, jobName: jobName }, deadline),
            // The worker reserved the job, which set its lease, just before it asked for it to be kept.
            renewals: { consecutiveFailures: 0, lastExtendedAtMs: this.dependencies.timers.now() },
        };
    }

    /** Swaps the current lease's deadline for a new one, leaving its renewals as they are. */
    private replaceCurrentDeadline(deadline: ThreadDeadline | null): void
    {
        const currentLease = this.currentLease;

        if (currentLease === null)
        {
            return;
        }

        currentLease.deadline?.timer.cancel();

        this.currentLease = {
            ...currentLease,
            deadline: this.armDeadline({ jobId: currentLease.lease.jobId, jobName: currentLease.jobName }, deadline),
        };
    }

    /** Replaces any deadline armed while no lease is kept. */
    private armLeaseFreeDeadline(subject: DeadlineSubject, deadline: ThreadDeadline): void
    {
        this.cancelLeaseFreeDeadline();

        const armedDeadline = this.armDeadline(subject, deadline);

        this.leaseFreeDeadline = armedDeadline === null ? null : { ...subject, ...armedDeadline };
    }

    private cancelLeaseFreeDeadline(): void
    {
        this.leaseFreeDeadline?.timer.cancel();
        this.leaseFreeDeadline = null;
    }

    /**
     * A timeout can be as long as the longest wait one `setTimeout` can
     * arm, so the deadline, which adds the grace period to it, can be
     * longer: the system's timers arm it in steps, through
     * {@link DeadlineTimer}.
     */
    private armDeadline(subject: DeadlineSubject, deadline: ThreadDeadline | null): ArmedDeadline | null
    {
        if (deadline === null)
        {
            return null;
        }

        return {
            phase: deadline.phase,
            timer: this.dependencies.timers.once(
                deadline.inMs + LeaseThread.DEADLINE_GRACE_MS,
                () => this.killProcessPastDeadline(subject, deadline.phase)
            ),
        };
    }

    private stopKeepingLease(): void
    {
        const currentLease = this.currentLease;

        if (currentLease === null)
        {
            return;
        }

        currentLease.renewalTimer.cancel();
        currentLease.deadline?.timer.cancel();

        this.currentLease = null;
    }

    /**
     * One renewal at a time: a renewal still waiting on the database when the
     * next is due makes the next one skip. Never rejects, since a failure is
     * reported and the next renewal tries again. What a renewal finds is
     * acted on only while its lease is still the one kept: a lease that was
     * stopped, or replaced by the next job's, has nothing left to report.
     */
    private async renewCurrentLease(): Promise<void>
    {
        const currentLease = this.currentLease;

        if (currentLease === null || this.isRenewing)
        {
            return;
        }

        this.isRenewing = true;

        // The new expiry is measured from when the statement ran, which
        // is no earlier than this.
        const renewalSentAtMs = this.dependencies.timers.now();

        try
        {
            const settlement = await this.dependencies.renewer.renew(currentLease.lease);

            if (this.isStillKeeping(currentLease) === false)
            {
                return;
            }

            if (settlement === "lease-lost")
            {
                this.stopKeepingLease();
                this.report({ type: "lease-lost", jobId: currentLease.lease.jobId });

                return;
            }

            currentLease.renewals.consecutiveFailures = 0;
            currentLease.renewals.lastExtendedAtMs = renewalSentAtMs;
        }
        catch (renewalFailure)
        {
            if (this.isStillKeeping(currentLease))
            {
                this.reportRenewalFailure(currentLease, renewalFailure);
            }
        }
        finally
        {
            this.isRenewing = false;
        }
    }

    private isStillKeeping(currentLease: CurrentLease): boolean
    {
        return this.currentLease?.lease === currentLease.lease;
    }

    private reportRenewalFailure(currentLease: CurrentLease, renewalFailure: unknown): void
    {
        const renewals = currentLease.renewals;

        renewals.consecutiveFailures += 1;

        const sinceExtendedMs = this.dependencies.timers.now() - renewals.lastExtendedAtMs;

        this.report({
            type: "renewal-failed",
            jobId: currentLease.lease.jobId,
            jobName: currentLease.jobName,
            reason: LeaseThread.describeFailure(renewalFailure),
            consecutiveFailures: renewals.consecutiveFailures,
            leaseRemainingMs: Math.max(0, Math.round(this.dependencies.leaseMs - sinceExtendedMs)),
        });
    }

    /**
     * What the main thread did not finish, for the line written before a
     * kill, and what becomes of the job.
     */
    private static describeMissedDeadline(subject: DeadlineSubject, phase: DeadlinePhase): string
    {
        const job = `Job '${ControlCharacterSanitiser.sanitise(subject.jobName)}' (${subject.jobId})`;
        const grace = `${LeaseThread.DEADLINE_GRACE_MS}ms`;
        const lapse = "The job's lease will lapse, and another worker will reclaim it.";

        switch (phase)
        {
            case "attempt":
                return `${job} is still running ${grace} past its timeout, and the worker's main thread is not ` +
                    `responding, so the worker process is being killed. ${lapse}`;
            case "failed-hook":
                return `The failed() hook of ${job} is still running ${grace} past its time limit, and the worker's ` +
                    `main thread is not responding, so the worker process is being killed. ${lapse}`;
            case "settlement":
                return `${job} has still not been settled ${grace} after the worker should have given up on it, ` +
                    `and the worker's main thread is not responding, so the worker process is being killed. ${lapse}`;
            case "drain-wait":
                return `${job} was stopped by the worker's drain, and the worker's main thread is not responding ` +
                    `${grace} after it should have stopped waiting for the job's code, so the worker process is ` +
                    `being killed. ${lapse}`;
            case "unsettled-work":
                return `The worker's main thread is not responding ${grace} after it should have stopped waiting ` +
                    `for the code of ${job}, which kept running after its attempt ended, so the worker process is ` +
                    "being killed. The job itself was already settled.";
        }
    }

    /**
     * The main thread is blocked, so it can neither stop the job nor log, and
     * only killing the process frees the job for another worker. The one line
     * goes straight to stderr, which needs no other thread to write it.
     */
    private killProcessPastDeadline(subject: DeadlineSubject, phase: DeadlinePhase): void
    {
        try
        {
            this.dependencies.processControl.writeLastLine(
                `[Voltis][Queue] ${LeaseThread.describeMissedDeadline(subject, phase)}\n`
            );
        }
        finally
        {
            this.dependencies.processControl.killProcess();
        }
    }

    private async closeThread(closing: ThreadClosing): Promise<void>
    {
        this.stopKeepingLease();
        this.cancelLeaseFreeDeadline();

        let closeFailure: string | null = null;

        try
        {
            await this.dependencies.renewer.close();
        }
        catch (failure)
        {
            closeFailure = LeaseThread.describeFailure(failure);
        }

        this.report({ type: "closed", closeFailure: closeFailure });

        switch (closing.kind)
        {
            case "end":
                this.endThread();

                return;
            case "watch-exit":
                this.watchProcessExit(closing.subject, closing.exitBudgetMs);

                return;
        }
    }

    /**
     * Pings the main thread until the process exits, which ends the thread
     * with it, or until the main thread answers once the app's shutdown
     * budget plus the grace period has passed, which ends the thread. The
     * watch never ends on time alone: a main thread that blocked late in
     * the watch sends no answer, so it is still caught. A main thread that
     * has not answered for the grace period is blocked, so the process is
     * killed, whenever in the watch that is.
     */
    private watchProcessExit(subject: DeadlineSubject, exitBudgetMs: number): void
    {
        const timers = this.dependencies.timers;
        const watchStartedAtMs = timers.now();

        this.lastAnswerAtMs = watchStartedAtMs;
        this.exitWatch = {
            pingTimer: timers.repeat(LeaseThread.EXIT_WATCH_PING_INTERVAL_MS, () => this.pingOrKillAtExit(subject)),
            endsAtAnswerFromMs: watchStartedAtMs + exitBudgetMs + LeaseThread.DEADLINE_GRACE_MS,
        };
    }

    private pingOrKillAtExit(subject: DeadlineSubject): void
    {
        if (this.dependencies.timers.now() - this.lastAnswerAtMs > LeaseThread.DEADLINE_GRACE_MS)
        {
            this.killProcessBlockedAtExit(subject);

            return;
        }

        this.report({ type: "ping" });
    }

    /**
     * Records the main thread's answer, and ends the watch of the process
     * exit when the answer comes once the watch's shortest length has
     * passed: the main thread was free after that time, so nothing is
     * blocking the exit that the shutdown budget does not bound.
     */
    private hearAnswer(): void
    {
        const answeredAtMs = this.dependencies.timers.now();
        const exitWatch = this.exitWatch;

        this.lastAnswerAtMs = answeredAtMs;

        if (exitWatch === null || answeredAtMs < exitWatch.endsAtAnswerFromMs)
        {
            return;
        }

        exitWatch.pingTimer.cancel();
        this.exitWatch = null;
        this.endThread();
    }

    private endThread(): void
    {
        this.dependencies.port.close();
        this.finished.resolve(ExitCode.Success);
    }

    /** As {@link killProcessPastDeadline}: the main thread can neither exit nor log. */
    private killProcessBlockedAtExit(subject: DeadlineSubject): void
    {
        const job = `job '${ControlCharacterSanitiser.sanitise(subject.jobName)}' (${subject.jobId})`;

        try
        {
            this.dependencies.processControl.writeLastLine(
                `[Voltis][Queue] The worker's main thread has not answered for ${LeaseThread.DEADLINE_GRACE_MS}ms ` +
                `while the worker was exiting, after the code of ${job} kept running past its attempt, so the ` +
                "worker process is being killed. The job itself was already settled.\n"
            );
        }
        finally
        {
            this.dependencies.processControl.killProcess();
        }
    }

    private report(report: LeaseThreadReport): void
    {
        this.dependencies.port.postMessage(report);
    }
}
