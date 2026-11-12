import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobKernel } from "@voltis/modules/Job/JobKernel";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `JobKernelHarness` is how a suite drives `JobKernel` as a queue driver
 * does. A suite states only what a case is about, so the defaults are
 * part of what every case relies on; and the readers must fail loud,
 * naming what the attempt did instead, so a case expecting a failure is
 * never passed by an attempt that ended another way.
 */

/** One of the framework's own jobs, the one kind of job a kernel finds with no scanned tree. */
class TidyUpJob extends Job<null>
{
    public static override readonly displayName: string = "TidyUpJob";

    public static runCount: number = 0;

    public async handle(): Promise<void>
    {
        TidyUpJob.runCount += 1;
    }
}

const FINISHED: JobAttemptResult = { outcome: "finished", durationMs: 3 };

const INTERRUPTED: JobAttemptResult = { outcome: "interrupted", durationMs: 3, unsettledWork: null };

let restoreLogger: () => void = () => {};

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    TidyUpJob.runCount = 0;
});

afterEach(() =>
{
    restoreLogger();
});

describe("JobKernelHarness.attemptAt()", () =>
{
    test("defaults to the first of three attempts at a job with no payload and no timeout, on the default queue of the harness's worker, nothing outside able to stop it", () =>
    {
        const request = JobKernelHarness.attemptAt("modules/Reports/Application/Jobs/ReportJob.ts#ReportJob");

        expect({
            kind: request.kind,
            jobClassKey: request.jobClassKey,
            payload: request.payload,
            queue: request.queue,
            connection: request.connection,
            attempt: request.attempt,
            maxAttempts: request.maxAttempts,
            timeoutMs: request.timeoutMs,
            previousErrorMessage: request.previousErrorMessage,
            workerId: request.workerId,
            abortSignal: request.abortSignal,
            enterAttemptContext: request.enterAttemptContext,
        }).toEqual({
            kind: "job",
            jobClassKey: "modules/Reports/Application/Jobs/ReportJob.ts#ReportJob",
            payload: null,
            queue: "default",
            connection: "database",
            attempt: 1,
            maxAttempts: 3,
            timeoutMs: null,
            previousErrorMessage: null,
            workerId: JobKernelHarness.DEFAULT_WORKER_ID,
            abortSignal: null,
            enterAttemptContext: null,
        });
        expect(request.queuedAt).toBe(JobKernelHarness.DEFAULT_QUEUED_AT);
        expect(request.backoff.delayForAttempt(1).toMilliseconds()).toBe(30_000);
        expect(request.backoff.delayForAttempt(5).toMilliseconds()).toBe(30_000);
    });

    test("gives each request a fresh job id, a version 7 UUID", () =>
    {
        const first = JobKernelHarness.attemptAt("a#A");
        const second = JobKernelHarness.attemptAt("a#A");

        expect(first.jobId).not.toBe(second.jobId);
        expect(first.jobId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    });

    test("an override replaces only the field it names", () =>
    {
        const request = JobKernelHarness.attemptAt("a#A", { jobId: "job-1", attempt: 2, timeoutMs: 50 });

        expect([request.jobId, request.attempt, request.timeoutMs, request.maxAttempts, request.queue]).toEqual(["job-1", 2, 50, 3, "default"]);
    });
});

describe("JobKernelHarness.kernelOver()", () =>
{
    test("builds a kernel over the container with no handlers and an empty registry when given nothing", async () =>
    {
        const kernel = JobKernelHarness.kernelOver(createTestServiceContainer());
        const result = await kernel.runAttempt(JobKernelHarness.attemptAt("voltis#TidyUpJob", { kind: "framework" }));

        expect(kernel).toBeInstanceOf(JobKernel);
        expect(JobKernelHarness.errorOf(result, JobClassNotFoundError).classKey).toBe("voltis#TidyUpJob");
    });

    test("uses the registry it is given, so a framework job registered there runs", async () =>
    {
        const container = createTestServiceContainer();
        const frameworkJobs = new FrameworkJobRegistry();

        container.registerFrameworkTransientFactory(TidyUpJob, () => new TidyUpJob(), "TidyUpJob");

        const key = frameworkJobs.register(container, TidyUpJob, "TidyUpJob");
        const result = await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs })
            .runAttempt(JobKernelHarness.attemptAt(key, { kind: "framework" }));

        expect(result.outcome).toBe("finished");
        expect(TidyUpJob.runCount).toBe(1);
    });
});

describe("JobKernelHarness's readers", () =>
{
    test("requireOutcome() hands back a result that ended as asked, and fails naming both outcomes otherwise", () =>
    {
        expect(JobKernelHarness.requireOutcome(FINISHED, "finished")).toBe(FINISHED);

        const refusal = FailureCapture.thrown(() => JobKernelHarness.requireOutcome(FINISHED, "retry"), Error);

        expect(refusal.message).toBe("expected the attempt to end as 'retry', but it ended as 'finished'");
    });

    test("errorOf() hands back the error a failed attempt carries, typed as the class asked for", () =>
    {
        const timedOut = new JobTimedOutError("ReportJob", 20);
        const result: JobAttemptResult = { outcome: "failed", error: timedOut, durationMs: 20, unsettledWork: null };

        expect(JobKernelHarness.errorOf(result, JobTimedOutError).timeoutMs).toBe(20);
    });

    test("errorOf() fails for an attempt that carries no error, naming how it ended", () =>
    {
        for (const result of [FINISHED, INTERRUPTED])
        {
            const refusal = FailureCapture.thrown(() => JobKernelHarness.errorOf(result, JobTimedOutError), Error);

            expect(refusal.message).toBe(
                `expected the attempt to carry a JobTimedOutError, but it ended as '${result.outcome}', carrying no error`
            );
        }
    });

    test("errorOf() fails for an error of another class, keeping it as the cause", () =>
    {
        const carried = new Error("the ledger was unreachable");
        const result: JobAttemptResult = { outcome: "retry", error: carried, delay: Duration.ofSeconds(1), durationMs: 1, unsettledWork: null };
        const refusal = FailureCapture.thrown(() => JobKernelHarness.errorOf(result, JobTimedOutError), Error);

        expect(refusal.message).toBe("expected the attempt to carry a JobTimedOutError, but it carried Error: the ledger was unreachable");
        expect(refusal.cause).toBe(carried);
    });

    test("unsettledWorkOf() is null for a finished attempt and the work itself for any other", () =>
    {
        const leftRunning = Promise.resolve();
        const dropped: JobAttemptResult = { outcome: "dropped", error: null, durationMs: 1, unsettledWork: leftRunning };

        expect(JobKernelHarness.unsettledWorkOf(FINISHED)).toBeNull();
        expect(JobKernelHarness.unsettledWorkOf(INTERRUPTED)).toBeNull();
        expect(JobKernelHarness.unsettledWorkOf(dropped)).toBe(leftRunning);
    });
});
