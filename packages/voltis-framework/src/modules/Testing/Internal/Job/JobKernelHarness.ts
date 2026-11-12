import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { Backoff } from "@voltis/modules/Job/Backoff";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobKernel } from "@voltis/modules/Job/JobKernel";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";

/** What a suite states about an attempt; everything else takes the harness's defaults. */
export type JobAttemptRequestOverrides = Partial<Omit<JobAttemptRequest, "jobClassKey">>;

/** What a suite gives the kernel it builds, beside its container. */
export type TestJobKernelOptions = {
    /** The kernel's mapped handlers, as an app's `bootstrap/JobKernel.ts` declares them; none when absent. */
    readonly exceptionHandlers?: readonly JobExceptionHandlerMapping[];

    /** The framework's own jobs; an empty registry when absent. */
    readonly frameworkJobs?: FrameworkJobRegistry;
};

/** The result of an attempt that ended as `OutcomeType`. */
export type JobAttemptResultOf<OutcomeType extends JobAttemptResult["outcome"]> = Extract<
    JobAttemptResult,
    { readonly outcome: OutcomeType }
>;

/** Any error class, abstract ones included, matched by `instanceof`. */
type ErrorClass<ErrorType extends Error> = abstract new (...constructorArguments: never[]) => ErrorType;

/**
 * Drives the job runtime directly, as a queue driver does, for a suite
 * that tests `JobKernel` itself: it builds a kernel over a suite's
 * container, the attempt a driver hands it, and reads back how the
 * attempt ended.
 *
 * A request states only what the case is about; the rest is the first
 * attempt of three at a job with no payload and no timeout, on the
 * `default` queue of a `database` connection, with a fixed backoff of
 * thirty seconds, which nothing outside can stop and nothing wraps.
 *
 * The readers fail loud, naming what the attempt did instead, so a case
 * that expected a failure is never passed by an attempt that finished.
 */
export class JobKernelHarness
{
    public static readonly displayName: string = "JobKernelHarness";

    /** When every default request was queued, the same for each, so a suite can compare it. */
    public static readonly DEFAULT_QUEUED_AT: Instant = Instant.fromIso("2026-11-10T09:00:00.000Z");

    public static readonly DEFAULT_MAX_ATTEMPTS: number = 3;

    public static readonly DEFAULT_BACKOFF_WAIT: Duration = Duration.ofSeconds(30);

    /** The worker an attempt runs on unless `overrides` names another, or `null` for none. */
    public static readonly DEFAULT_WORKER_ID: string = "harness-host:1:0197a77e0001";

    /** A kernel over `serviceContainer`, built where the call is made, so it captures that call's async context. */
    public static kernelOver(serviceContainer: ServiceContainer, options: TestJobKernelOptions = {}): JobKernel
    {
        return new JobKernel({
            serviceContainer: serviceContainer,
            exceptionHandlers: options.exceptionHandlers ?? [],
            frameworkJobs: options.frameworkJobs ?? new FrameworkJobRegistry(),
        });
    }

    /**
     * One attempt at the work queued under `jobClassKey`, with a fresh
     * job id unless `overrides` names one.
     */
    public static attemptAt(jobClassKey: string, overrides: JobAttemptRequestOverrides = {}): JobAttemptRequest
    {
        return {
            jobId: Bun.randomUUIDv7(),
            kind: "job",
            jobClassKey: jobClassKey,
            payload: null,
            queue: "default",
            connection: "database",
            queuedAt: JobKernelHarness.DEFAULT_QUEUED_AT,
            attempt: 1,
            maxAttempts: JobKernelHarness.DEFAULT_MAX_ATTEMPTS,
            timeoutMs: null,
            backoff: Backoff.fixed(JobKernelHarness.DEFAULT_BACKOFF_WAIT),
            previousErrorMessage: null,
            workerId: JobKernelHarness.DEFAULT_WORKER_ID,
            abortSignal: null,
            enterAttemptContext: null,
            isFailureReportedWithin: null,
            ...overrides,
        };
    }

    /** `result`, which must have ended as `outcome`; fails naming the outcome it had otherwise. */
    public static requireOutcome<OutcomeType extends JobAttemptResult["outcome"]>(
        result: JobAttemptResult,
        outcome: OutcomeType
    ): JobAttemptResultOf<OutcomeType>
    {
        if (result.outcome !== outcome)
        {
            throw new Error(`expected the attempt to end as '${outcome}', but it ended as '${result.outcome}'`);
        }

        return result as JobAttemptResultOf<OutcomeType>;
    }

    /**
     * The error an attempt that retried, failed or was dropped carries,
     * which must be an `errorClass`; fails naming what the attempt did or
     * carried otherwise.
     */
    public static errorOf<ErrorType extends Error>(result: JobAttemptResult, errorClass: ErrorClass<ErrorType>): ErrorType
    {
        if (result.outcome === "finished" || result.outcome === "interrupted")
        {
            throw new Error(`expected the attempt to carry a ${readConstructorName(errorClass)}, but it ended as '${result.outcome}', carrying no error`);
        }

        if ((result.error instanceof errorClass) === false)
        {
            throw new Error(
                `expected the attempt to carry a ${readConstructorName(errorClass)}, but it carried ${String(result.error)}`,
                { cause: result.error }
            );
        }

        return result.error as ErrorType;
    }

    /** The work the attempt left running, or `null` when its job's code had settled, or it finished. */
    public static unsettledWorkOf(result: JobAttemptResult): Promise<unknown> | null
    {
        return result.outcome === "finished" ? null : result.unsettledWork;
    }
}
