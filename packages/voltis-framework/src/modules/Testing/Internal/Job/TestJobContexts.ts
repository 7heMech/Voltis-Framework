import { Instant } from "@voltis/modules/DateTime/Instant";
import { JobContext } from "@voltis/modules/Job/JobContext";
import type { JobContextOptions } from "@voltis/modules/Job/JobContext";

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
}
