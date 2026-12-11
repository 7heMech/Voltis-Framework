import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { QueueDriver } from "#voltis/modules/Queue/Drivers/QueueDriver";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * Runs each job at once, inside the process that queued it, while keeping the
 * contract a worker keeps, so a job that works here works on a worker: its
 * payload round-trips through JSON, as it would through a table, and the
 * runner it is given finds the job by its class key and runs it in a frame of
 * its own.
 *
 * It takes that runner rather than the job runtime, so it never knows a job
 * class. Every failure is final, because the caller is waiting: `maxAttempts`
 * is forced to 1, and so `runOnce` needs nothing further here. A `delay` cannot
 * be honoured, so the job runs at once with a warning.
 *
 * In production its first job logs a warning, because every job on this
 * connection holds up the request or command that queues it. Only a job makes
 * that true, so an app that never queues one hears nothing.
 */
export class SyncQueueDriver implements QueueDriver
{
    public static readonly displayName: string = "SyncQueueDriver";

    public readonly transactionConnection: string | null = null;

    private hasWarnedOfJobsInProduction: boolean = false;

    public constructor(
        private readonly connectionName: string,
        private readonly isProductionEnvironment: boolean,
        private readonly runJob: (envelope: QueuedJobEnvelope) => Promise<void>
    ) {}

    public async push(envelope: QueuedJobEnvelope): Promise<void>
    {
        this.warnOfFirstJobInProduction(envelope);

        if (envelope.availableAt.isAfter(envelope.createdAt))
        {
            log().channel("Queue").warn(
                "A job with a delay ran at once, because its connection uses the sync driver.",
                { job: JobProtocol.jobNameOf(envelope.job), jobId: envelope.id }
            );
        }

        await this.runJob({
            ...envelope,
            maxAttempts: 1,
            payload: PrototypeSafeJson.parse<JobPayloadValue>(JSON.stringify(envelope.payload)),
        });
    }

    private warnOfFirstJobInProduction(envelope: QueuedJobEnvelope): void
    {
        if (this.isProductionEnvironment === false || this.hasWarnedOfJobsInProduction)
        {
            return;
        }

        this.hasWarnedOfJobsInProduction = true;

        log().channel("Queue").warn(
            `Queue connection '${this.connectionName}' uses the sync driver, so in production every job on it runs ` +
            "inside the request or command that queues it, and a slow job holds that up. Point QUEUE_CONNECTION, or " +
            "the connection the job names, at one with a worker. Logged for this connection's first job only.",
            { job: JobProtocol.jobNameOf(envelope.job), jobId: envelope.id }
        );
    }
}
