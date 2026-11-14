import type { DatabaseLeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import type { LeaseThreadStarter } from "@voltis/modules/Queue/Worker/Types/LeaseThreadHandle";
import { InProcessLeaseThread } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { ManualLeaseThreadTimers } from "@voltis/modules/Testing/Internal/Queue/ManualLeaseThreadTimers";
import { ScriptedLeaseRenewer } from "@voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";

export type InProcessLeaseThreadsOptions = {
    /** The renewer every thread renews through; a fresh `ScriptedLeaseRenewer` when absent. */
    readonly renewer?: ScriptedLeaseRenewer;

    /** The clock every thread runs on; a fresh `ManualLeaseThreadTimers` when absent. */
    readonly timers?: ManualLeaseThreadTimers;

    /** Whether each thread stays silent, never reporting ready, as one that hangs at its start. */
    readonly areSilent?: boolean;
};

/**
 * The lease threads a `LeaseKeeper` or a `QueueWorker` starts in a test:
 * hand either {@link starter} in place of `LeaseKeeper.startThreadFromEntry`,
 * and each thread it starts runs in-process, over the one renewer and the
 * one clock this holds, so a test scripts every renewal and moves every
 * thread's time.
 */
export class InProcessLeaseThreads
{
    public static readonly displayName: string = "InProcessLeaseThreads";

    public readonly renewer: ScriptedLeaseRenewer;
    public readonly timers: ManualLeaseThreadTimers;

    private readonly startedThreads: InProcessLeaseThread[] = [];

    public constructor(private readonly options: InProcessLeaseThreadsOptions = {})
    {
        this.renewer = options.renewer ?? new ScriptedLeaseRenewer();
        this.timers = options.timers ?? new ManualLeaseThreadTimers();
    }

    /** Starts a thread in-process, as `LeaseKeeper.startThreadFromEntry` starts a real one. */
    public readonly starter: LeaseThreadStarter = (start) =>
    {
        const thread = new InProcessLeaseThread({
            start: start,
            renewer: this.renewer,
            timers: this.timers,
            isSilent: this.options.areSilent ?? false,
        });

        this.startedThreads.push(thread);

        return thread;
    };

    /**
     * A renewal plan for a store the scripted renewer stands in for, as a
     * driver hands a worker one: an in-process thread never opens its
     * connection, so its target is a host that cannot be reached.
     */
    public static planFor(workerId: string): DatabaseLeaseRenewalPlan
    {
        return {
            driver: "database",
            connection: {
                driverName: "postgres",
                target: {
                    connectionName: "scripted",
                    side: "write",
                    host: "scripted-renewer.invalid",
                    port: 1,
                    database: "unused",
                    username: "unused",
                    password: null,
                    ssl: null,
                    applicationName: `in-process lease thread of ${workerId}`,
                    searchPath: null,
                    statementTimeoutMs: null,
                    connectTimeoutMs: null,
                },
            },
            statementText: "-- renewed by a scripted renewer",
            parameterCount: 4,
            jobIdParameterIndex: 0,
            workerIdParameterIndex: 1,
            reservedUntilParameterIndex: 2,
            renewedAtParameterIndex: 3,
        };
    }

    /** Every thread started, in order. */
    public get started(): readonly InProcessLeaseThread[]
    {
        return this.startedThreads;
    }

    /** The thread started last; fails when none has been. */
    public latest(): InProcessLeaseThread
    {
        const latestThread = this.startedThreads.at(-1);

        if (latestThread === undefined)
        {
            throw new Error("No lease thread has been started.");
        }

        return latestThread;
    }

    /**
     * Moves every thread's clock on by `durationMs`, then lets the reports
     * that sent arrive, and the renewals it began answer.
     */
    public async advance(durationMs: number): Promise<void>
    {
        this.timers.advance(durationMs);
        await InProcessLeaseThread.afterPendingReports();
    }
}
