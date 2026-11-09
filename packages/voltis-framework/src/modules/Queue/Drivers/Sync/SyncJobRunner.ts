import { AlreadyReportedError } from "@voltis/modules/ExceptionHandling/AlreadyReportedError";
import { Backoff } from "@voltis/modules/Job/Backoff";
import type { JobKernel } from "@voltis/modules/Job/JobKernel";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import { SyncJobDepthExceededError } from "@voltis/modules/Queue/Errors/SyncJobDepthExceededError";
import { SyncJobChain } from "@voltis/modules/Queue/Internal/SyncJobChain";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";

/**
 * Runs a sync connection's job through the job runtime, and answers as a call
 * does: a job that failed reports through its exception chain, runs `failed()`,
 * and throws to the code that queued it. Its error comes wrapped as already
 * reported, since the chain has logged it. A job a handler dropped is not a
 * failure to the caller.
 */
export class SyncJobRunner
{
    public static readonly displayName: string = "SyncJobRunner";

    /** How many of the most recent jobs the depth error names. */
    private static readonly DEPTH_ERROR_JOB_COUNT: number = 10;

    public constructor(private readonly jobKernel: JobKernel) {}

    public async run(connectionName: string, envelope: QueuedJobEnvelope): Promise<void>
    {
        // Read here, because the attempt's clean async context clears it.
        const chain = SyncJobChain.current();

        if (chain.length >= SyncJobChain.MAXIMUM_SYNC_JOB_DEPTH)
        {
            throw new SyncJobDepthExceededError(
                SyncJobChain.MAXIMUM_SYNC_JOB_DEPTH,
                chain.slice(-SyncJobRunner.DEPTH_ERROR_JOB_COUNT)
            );
        }

        const chainWithThisJob = [...chain, JobProtocol.jobNameOf(envelope.job)];
        const request: JobAttemptRequest = {
            jobId: envelope.id,
            kind: envelope.kind,
            jobClassKey: envelope.job,
            payload: envelope.payload,
            queue: envelope.queue,
            connection: connectionName,
            queuedAt: envelope.createdAt,
            attempt: 1,
            maxAttempts: envelope.maxAttempts,
            timeoutMs: envelope.timeoutMs,
            backoff: Backoff.fromPlainData(envelope.backoff),
            previousErrorMessage: null,
            abortSignal: null,
            enterAttemptContext: async (work) => await SyncJobChain.run(chainWithThisJob, work),
        };

        const result = await this.jobKernel.runAttempt(request);

        // Never a retry: the driver gives every job one attempt, and the
        // kernel treats a retry past the last attempt as a failure.
        if (result.outcome === "failed")
        {
            await this.jobKernel.runFailedHook(request, result.error);

            throw new AlreadyReportedError(result.error);
        }
    }
}
