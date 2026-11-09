import { writeSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";

import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { DatabaseLeaseRenewer } from "@voltis/modules/Queue/Drivers/Database/DatabaseLeaseRenewer";
import type { LeaseRenewer } from "@voltis/modules/Queue/Drivers/LeaseRenewer";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import { DeadlineTimer } from "@voltis/modules/Queue/Worker/DeadlineTimer";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "@voltis/modules/Queue/Worker/Types/LeaseThreadMessage";

/**
 * The lease a thread is keeping from lapsing right now, the name of the job
 * it belongs to, and the timers that keep it.
 */
type CurrentLease = {
    readonly lease: JobLease;
    readonly jobName: string;
    readonly renewalTimer: ReturnType<typeof setInterval>;
    readonly deadlineTimer: DeadlineTimer | null;
};

/**
 * The thread side of a queue worker's lease thread: one small thread for the
 * worker's whole life, with a database connection of its own, which renews
 * the running job's lease while the job runs on the main thread. A job whose
 * code never awaits can block the main thread, but not this one, so a lease
 * means "this process is alive" rather than "its main thread is free".
 *
 * It is started by `LeaseKeeper` as `new Worker(Bun.main)`, re-entering the
 * app's own entry, so the entry's first step must be to hand over to
 * {@link serve} before it boots anything: `Application.runFromCommandLine()`
 * and the `voltis` command both do. An entry that boots without handing
 * over is refused by `Application.boot()` with
 * `LeaseThreadBootRefusedError`, so the worker fails at once rather than
 * running a second copy of the app inside the thread.
 *
 * Past a job's timeout plus {@link DEADLINE_GRACE_MS}, the main thread has
 * not settled the job, which it does as soon as it is free, so it is blocked:
 * this thread then kills its own process, and the job's lease lapses for
 * another worker to reclaim. A job with no timeout has no deadline.
 *
 * Nothing in the thread boots the app, so it writes nothing to the logs: it
 * reports to the main thread, which logs, and writes to stderr only the line
 * that comes just before it kills the process.
 */
export class LeaseThread
{
    public static readonly displayName: string = "LeaseThread";

    /** Marks a thread's `workerData` as a lease thread's. */
    public static readonly WORKER_DATA_KIND = "voltis.queue.lease-thread" as const;

    /**
     * How far past a job's timeout the thread waits for the main thread to
     * settle it before killing the process: long enough for a free main
     * thread to settle any job, however slow its database.
     */
    public static readonly DEADLINE_GRACE_MS: number = 30_000;

    private readonly renewer: LeaseRenewer;
    private currentLease: CurrentLease | null = null;
    private isRenewing: boolean = false;

    /** Resolves with the thread's exit code once it has finished. */
    private readonly finished: PromiseWithResolvers<ExitCode> = Promise.withResolvers<ExitCode>();

    private constructor(
        private readonly start: LeaseThreadStart,
        private readonly port: MessagePort
    )
    {
        this.renewer = LeaseThread.renewerFor(start);
    }

    /** Whether this code runs on a lease thread, so the entry hands over to {@link serve}. */
    public static isCurrentThread(): boolean
    {
        return isMainThread === false && LeaseThread.isLeaseThreadStart(workerData);
    }

    /**
     * Runs the thread until it has finished, and resolves with its exit
     * code: `0` once its worker has closed it, or `1` when it could not open
     * its connection. The entry passes the code to `process.exit()`, which
     * on a worker thread ends only the thread. The thread also ends with its
     * process.
     */
    public static async serve(): Promise<ExitCode>
    {
        const start: unknown = workerData;

        if (parentPort === null || LeaseThread.isLeaseThreadStart(start) === false)
        {
            throw new Error("LeaseThread.serve() runs only on a thread a queue worker started.");
        }

        const thread = new LeaseThread(start, parentPort);

        await thread.begin();

        return await thread.finished.promise;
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
        return failure instanceof Error ? failure.message : String(failure);
    }

    private async begin(): Promise<void>
    {
        try
        {
            await this.renewer.open();
        }
        catch (openFailure)
        {
            this.report({ type: "start-failed", reason: LeaseThread.describeFailure(openFailure) });
            this.port.close();
            this.finished.resolve(ExitCode.Failure);

            return;
        }

        this.port.on("message", (instruction: LeaseThreadInstruction) => this.follow(instruction));
        this.report({ type: "ready" });
    }

    private follow(instruction: LeaseThreadInstruction): void
    {
        switch (instruction.type)
        {
            case "renew":
                this.startKeepingLease(instruction.lease, instruction.jobName, instruction.deadlineInMs);

                return;
            case "replace-deadline":
                if (this.currentLease?.lease.jobId === instruction.jobId)
                {
                    this.replaceCurrentDeadline(instruction.deadlineInMs);
                }

                return;
            case "stop":
                if (this.currentLease?.lease.jobId === instruction.jobId)
                {
                    this.stopKeepingLease();
                }

                return;
            case "close":
                void this.closeThread();

                return;
        }
    }

    private startKeepingLease(lease: JobLease, jobName: string, deadlineInMs: number | null): void
    {
        this.stopKeepingLease();

        const renewalIntervalMs = Math.max(1, Math.floor(this.start.leaseMs / 3));

        this.currentLease = {
            lease: lease,
            jobName: jobName,
            renewalTimer: setInterval(() => void this.renewCurrentLease(), renewalIntervalMs),
            deadlineTimer: this.armDeadline(deadlineInMs),
        };
    }

    /** Swaps the current lease's deadline timer for a new one, leaving its renewals as they are. */
    private replaceCurrentDeadline(deadlineInMs: number | null): void
    {
        const currentLease = this.currentLease;

        if (currentLease === null)
        {
            return;
        }

        currentLease.deadlineTimer?.cancel();

        this.currentLease = { ...currentLease, deadlineTimer: this.armDeadline(deadlineInMs) };
    }

    /**
     * A timeout can be as long as the longest wait one `setTimeout` can
     * arm, so the deadline, which adds the grace period to it, can be
     * longer: {@link DeadlineTimer} arms it in steps.
     */
    private armDeadline(deadlineInMs: number | null): DeadlineTimer | null
    {
        if (deadlineInMs === null)
        {
            return null;
        }

        return DeadlineTimer.start(deadlineInMs + LeaseThread.DEADLINE_GRACE_MS, () => this.killProcessPastDeadline());
    }

    private stopKeepingLease(): void
    {
        const currentLease = this.currentLease;

        if (currentLease === null)
        {
            return;
        }

        clearInterval(currentLease.renewalTimer);
        currentLease.deadlineTimer?.cancel();

        this.currentLease = null;
    }

    /**
     * One renewal at a time: a renewal still waiting on the database when the
     * next is due makes the next one skip. Never rejects, since a failure is
     * reported and the next renewal tries again.
     */
    private async renewCurrentLease(): Promise<void>
    {
        const currentLease = this.currentLease;

        if (currentLease === null || this.isRenewing)
        {
            return;
        }

        this.isRenewing = true;

        try
        {
            const settlement = await this.renewer.renew(currentLease.lease);

            if (settlement === "lease-lost" && this.currentLease === currentLease)
            {
                this.stopKeepingLease();
                this.report({ type: "lease-lost", jobId: currentLease.lease.jobId });
            }
        }
        catch (renewalFailure)
        {
            this.report({
                type: "renewal-failed",
                jobId: currentLease.lease.jobId,
                reason: LeaseThread.describeFailure(renewalFailure),
            });
        }
        finally
        {
            this.isRenewing = false;
        }
    }

    /**
     * The main thread is blocked, so it can neither stop the job nor log, and
     * only killing the process frees the job for another worker. The one line
     * goes straight to stderr, which needs no other thread to write it.
     */
    private killProcessPastDeadline(): void
    {
        const currentLease = this.currentLease;
        const jobDescription = currentLease === null
            ? "A job"
            : `Job '${ControlCharacterSanitiser.sanitise(currentLease.jobName)}' (${currentLease.lease.jobId})`;

        try
        {
            writeSync(
                2,
                `[Voltis][Queue] ${jobDescription} is still running ${LeaseThread.DEADLINE_GRACE_MS}ms past its ` +
                "timeout and the worker's main thread is not responding, so the worker process is being killed. " +
                "The job's lease will lapse, and another worker will reclaim it.\n"
            );
        }
        finally
        {
            process.kill(process.pid, "SIGKILL");
        }
    }

    private async closeThread(): Promise<void>
    {
        this.stopKeepingLease();

        let closeFailure: string | null = null;

        try
        {
            await this.renewer.close();
        }
        catch (failure)
        {
            closeFailure = LeaseThread.describeFailure(failure);
        }

        this.report({ type: "closed", closeFailure: closeFailure });
        this.port.close();
        this.finished.resolve(ExitCode.Success);
    }

    private report(report: LeaseThreadReport): void
    {
        this.port.postMessage(report);
    }
}
