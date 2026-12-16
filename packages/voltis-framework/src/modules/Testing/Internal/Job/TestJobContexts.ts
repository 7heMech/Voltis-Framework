import { Instant } from "#voltis/modules/DateTime/Instant";
import { JobContext } from "#voltis/modules/Job/JobContext";
import type { JobContextOptions } from "#voltis/modules/Job/JobContext";
import type { JobAttemptLogContext } from "#voltis/modules/Job/Types/JobAttemptLogContext";

/**
 * `JobContext`s for suites that run a job's handlers, invokers or
 * framework code against a context without a kernel. Each is the first of
 * three attempts at `SendReceiptJob` on the `default` queue of the `sync`
 * connection, queued at a fixed time, with a signal no one has stopped
 * and no earlier failure, and takes whatever a test names over that.
 */
export class TestJobContexts
{
    public static readonly displayName: string = "TestJobContexts";

    public static readonly QUEUED_AT: Instant = Instant.fromIso("2026-11-10T09:00:00.000Z");

    /** The worker {@link logContextOf} names unless told otherwise. */
    public static readonly WORKER_ID: string = "context-host:1:0197c0a7e001";

    public static of(overrides: Partial<JobContextOptions> = {}): JobContext
    {
        return new JobContext({
            jobName: "SendReceiptJob",
            jobId: "019a7c1e-0000-7000-8000-000000000001",
            attempt: 1,
            maxAttempts: 3,
            queue: "default",
            connection: "sync",
            queuedAt: TestJobContexts.QUEUED_AT,
            signal: new AbortController().signal,
            previousErrorMessage: null,
            ...overrides,
        });
    }

    /**
     * What the job runtime's lines name for an attempt in `context`, on
     * worker `workerId`, or on no worker when it is `null`, as the kernel
     * builds it.
     */
    public static logContextOf(context: JobContext, workerId: string | null = TestJobContexts.WORKER_ID): JobAttemptLogContext
    {
        return {
            job: context.jobName,
            jobId: context.jobId,
            attempt: context.attempt,
            maxAttempts: context.maxAttempts,
            queue: context.queue,
            connection: context.connection,
            worker: workerId,
        };
    }
}
