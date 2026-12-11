import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { Backoff } from "#voltis/modules/Job/Backoff";
import type { JobKernel } from "#voltis/modules/Job/JobKernel";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import type { JobAttemptRequest } from "#voltis/modules/Job/Types/JobAttemptRequest";
import { SyncJobDepthExceededError } from "#voltis/modules/Queue/Errors/SyncJobDepthExceededError";
import { SyncJobChain } from "#voltis/modules/Queue/Internal/SyncJobChain";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { SyncJobChainLink } from "#voltis/modules/Queue/Types/SyncJobChainLink";

/**
 * Runs a sync connection's job through the job runtime, and answers as a call
 * does: a job that failed reports through its exception chain, runs `failed()`,
 * and throws to the code that queued it. Its error comes wrapped as already
 * reported, since the chain has logged it. A job a handler dropped is not a
 * failure to the caller.
 *
 * When the code that queued it is itself a sync job, the failure is recorded
 * for that job too, so its own chain, failing on the same error, does not
 * report it again: a chain of sync jobs failing on one error, a refused cycle
 * among them, writes one entry, from the job where it was first reported.
 * Every job in the chain still runs its `failed()` hook, since each of them
 * failed. A thrown value that is not an object cannot be recorded, so it is
 * reported by each job it reaches.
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
        const queuingLink = SyncJobChain.current();

        if (queuingLink.jobNames.length >= SyncJobChain.MAXIMUM_SYNC_JOB_DEPTH)
        {
            throw new SyncJobDepthExceededError(
                SyncJobChain.MAXIMUM_SYNC_JOB_DEPTH,
                queuingLink.jobNames.slice(-SyncJobRunner.DEPTH_ERROR_JOB_COUNT)
            );
        }

        const failuresReportedToThisJob = new WeakSet<object>();
        const linkOfThisJob: SyncJobChainLink = {
            jobNames: [...queuingLink.jobNames, JobProtocol.jobNameOf(envelope.job)],
            failuresReportedToInnermostJob: failuresReportedToThisJob,
        };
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
            // A job on a sync connection runs inside the queue() call that
            // queued it, so no queue worker runs it and its lines name none.
            workerId: null,
            abortSignal: null,
            enterAttemptContext: async (work) => await SyncJobChain.run(linkOfThisJob, work),
            isFailureReportedWithin: (failure) => SyncJobRunner.isRecordable(failure) && failuresReportedToThisJob.has(failure),
        };

        const result = await this.jobKernel.runAttempt(request);

        // Never a retry: the driver gives every job one attempt, and the
        // kernel treats a retry past the last attempt as a failure.
        if (result.outcome === "failed")
        {
            if (queuingLink.failuresReportedToInnermostJob !== null && SyncJobRunner.isRecordable(result.error))
            {
                queuingLink.failuresReportedToInnermostJob.add(result.error);
            }

            await this.jobKernel.runFailedHook(request, result.error);

            throw new AlreadyReportedError(result.error);
        }
    }

    /** Whether a thrown value can be held in a `WeakSet`, so recognised later. */
    private static isRecordable(failure: unknown): failure is object
    {
        return (typeof failure === "object" && failure !== null) || typeof failure === "function";
    }
}
