import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { InvalidJobOutcomeError } from "@voltis/modules/Job/Errors/InvalidJobOutcomeError";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ReportFailure } from "../fixtures/queued-work-app/modules/Reports/Application/Exceptions/ReportFailure";
import { MappedJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/MappedJobExceptionHandler";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";

/**
 * Who decides what happens to a failed attempt, in order: the job's own
 * handler (its static `exceptionHandler`), then the kernel's mapped
 * handlers (an app's `bootstrap/JobKernel.ts`), then the framework's
 * default, which always decides. Whatever layers a failure passes
 * through, it is reported once, and a handler that crashes never
 * replaces the failure it was handling, nor leaves it unreported.
 *
 * `SelfHandledJob` declares the fixture's `OwnJobExceptionHandler`;
 * `MappedJobExceptionHandler` is mapped on the kernel. Each case sets
 * how both behave through `FixtureBehaviour`.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

const KERNEL_HANDLER_CRASH_MESSAGE = "A job exception handler crashed, so the framework default decides.";

const OWN_HANDLER_CRASH_MESSAGE = "A job's exception handler crashed, so the next layer decides.";

/** A failure the kernel maps no handler to. */
class UnmappedFailure extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "UnmappedFailure";
    }
}

const REPORT_FAILURE_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [ReportFailure],
    handler: MappedJobExceptionHandler,
};

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

/** Runs one attempt at the fixture job named `jobName`, which throws `failure`. */
async function runFailingAttempt(
    jobName: "ProbeJob" | "SelfHandledJob",
    failure: unknown,
    overrides: JobAttemptRequestOverrides = {}
): Promise<JobAttemptResult>
{
    FixtureBehaviour.whenHandled(() =>
    {
        throw failure;
    });

    const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] });

    return await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf(jobName), {
        attempt: 1,
        maxAttempts: 3,
        ...overrides,
    }));
}

/** Each Queue record by level and message, for pinning which entries a failure left. */
async function queueEntries(): Promise<readonly (readonly [string, string])[]>
{
    return (await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message] as const);
}

/** Counts each call it is handed, for pinning which steps of a handler ran. */
class StepCounter
{
    public count: number = 0;

    public readonly countCall = (): void =>
    {
        this.count += 1;
    };
}

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
});

afterEach(() =>
{
    FixtureBehaviour.reset();
    restoreLogger();
});

/** What every line the job runtime logs names beside the job and its attempt: where it was queued, and its worker. */
const ATTEMPT_PLACE = {
    queue: "default",
    connection: "database",
    worker: JobKernelHarness.DEFAULT_WORKER_ID,
} as const;

describe("the chain, in order", () =>
{
    test("the job's own handler decides first: an outcome it claims ends the chain, so the kernel's handler is never built", async () =>
    {
        const mappedHandlerBuilds = new StepCounter();

        FixtureBehaviour.ownHandlerBehaves({ render: () => JobOutcome.drop() });
        FixtureBehaviour.mappedHandlerBehaves({ construct: mappedHandlerBuilds.countCall });

        const result = await runFailingAttempt("SelfHandledJob", new ReportFailure("the report was withdrawn"));

        expect(result.outcome).toBe("dropped");
        expect(mappedHandlerBuilds.count).toBe(0);
    });

    test("an own handler that passes the decision on hands it to the kernel's handler, which does not report the failure again", async () =>
    {
        const mappedHandlerReports = new StepCounter();

        FixtureBehaviour.ownHandlerBehaves({ render: () => null });
        FixtureBehaviour.mappedHandlerBehaves({
            report: (error) =>
            {
                mappedHandlerReports.countCall();

                return ExceptionReport.error(String(error));
            },
            render: () => JobOutcome.fail(),
        });

        // The default would retry attempt 1 of 3, so a failure here is the kernel's handler's decision.
        const result = await runFailingAttempt("SelfHandledJob", new ReportFailure("the report can never render"));

        expect(result.outcome).toBe("failed");
        expect(mappedHandlerReports.count).toBe(0);
        expect(await queueEntries()).toEqual([["ERROR", "the report can never render"]]);
    });

    test("with no handler claiming it, the framework default decides, retrying while attempts remain", async () =>
    {
        FixtureBehaviour.ownHandlerBehaves({ render: () => null });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => null });

        const result = await runFailingAttempt("SelfHandledJob", new ReportFailure("the ledger was unreachable"), {
            backoff: Backoff.fixed(Duration.ofSeconds(12)),
        });

        expect(JobKernelHarness.requireOutcome(result, "retry").delay.toMilliseconds()).toBe(12_000);
    });

    test("a job with no handler of its own starts the chain at the kernel's handler", async () =>
    {
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.drop() });

        const result = await runFailingAttempt("ProbeJob", new ReportFailure("the report was withdrawn"));

        expect(result.outcome).toBe("dropped");
    });

    test("a failure the kernel maps no handler to passes its handler by and goes to the default, which reports it", async () =>
    {
        const mappedHandlerBuilds = new StepCounter();

        FixtureBehaviour.mappedHandlerBehaves({ construct: mappedHandlerBuilds.countCall, render: () => JobOutcome.drop() });

        const result = await runFailingAttempt("ProbeJob", new UnmappedFailure("the disk was full"));

        expect(result.outcome).toBe("retry");
        expect(mappedHandlerBuilds.count).toBe(0);
        expect(await queueEntries()).toEqual([["WARN", "Job 'ProbeJob' failed on attempt 1 of 3, so it will be retried: the disk was full"]]);
    });
});

describe("a failure is reported once, however many layers it passes", () =>
{
    test("reported by the job's own handler, it is not reported again by the kernel's handler or the default", async () =>
    {
        FixtureBehaviour.ownHandlerBehaves({ render: () => null });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => null });

        const result = await runFailingAttempt("SelfHandledJob", new ReportFailure("the ledger was unreachable"));

        expect(result.outcome).toBe("retry");
        // The own handler's inherited report() writes an error entry; the default would have written a warning.
        expect(await queueEntries()).toEqual([["ERROR", "the ledger was unreachable"]]);
    });

    test("reported by the kernel's handler, which passes the decision on, it is not reported again by the default", async () =>
    {
        FixtureBehaviour.mappedHandlerBehaves({ render: () => null });

        const result = await runFailingAttempt("ProbeJob", new ReportFailure("the ledger was unreachable"));

        expect(result.outcome).toBe("retry");
        // The kernel handler's inherited report() writes an error entry; the default would have written a warning.
        expect(await queueEntries()).toEqual([["ERROR", "the ledger was unreachable"]]);
    });

    test("a handler's report() that suppresses its entry is the failure's one report, so no later layer writes one", async () =>
    {
        FixtureBehaviour.ownHandlerBehaves({ report: () => ExceptionReport.suppress(), render: () => null });

        const result = await runFailingAttempt("SelfHandledJob", new UnmappedFailure("an expected failure"));

        expect(result.outcome).toBe("retry");
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("left to the default, it is a warning naming the job and its attempt while a retry remains, and an error on the last attempt", async () =>
    {
        const earlierFailure = new UnmappedFailure("the disk was full");
        const lastFailure = new UnmappedFailure("the disk was still full");

        const earlierResult = await runFailingAttempt("ProbeJob", earlierFailure, { jobId: "job-earlier", attempt: 2, maxAttempts: 3 });
        const lastResult = await runFailingAttempt("ProbeJob", lastFailure, { jobId: "job-last", attempt: 3, maxAttempts: 3 });

        expect([earlierResult.outcome, lastResult.outcome]).toEqual(["retry", "failed"]);
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["WARN", "Job 'ProbeJob' failed on attempt 2 of 3, so it will be retried: the disk was full", {
                job: "ProbeJob",
                jobId: "job-earlier",
                attempt: 2,
                maxAttempts: 3,
                ...ATTEMPT_PLACE,
                error: "the disk was full",
                stack: earlierFailure.stack,
            }],
            ["ERROR", "Job 'ProbeJob' failed on its last attempt, 3 of 3, so it will not be retried: the disk was still full", {
                job: "ProbeJob",
                jobId: "job-last",
                attempt: 3,
                maxAttempts: 3,
                ...ATTEMPT_PLACE,
                error: "the disk was still full",
                stack: lastFailure.stack,
            }],
        ]);
    });
});

/**
 * A sync job runs inside the attempt that queued it, so its failure can
 * reach that attempt as the error its code threw, already reported by
 * the sync job's own chain. The request says which failures those are,
 * and none of them is reported a second time.
 */
describe("a failure a job queued inside the attempt has already reported", () =>
{
    test("is reported by no layer, while the layers still decide: the job's own handler and the kernel's skip their report()", async () =>
    {
        const failure = new ReportFailure("the nested report could not render");
        const ownHandlerReports = new StepCounter();
        const mappedHandlerReports = new StepCounter();
        const mappedHandlerRenders = new StepCounter();

        FixtureBehaviour.ownHandlerBehaves({
            report: () =>
            {
                ownHandlerReports.countCall();

                return ExceptionReport.error("the job's own handler reported it");
            },
            render: () => null,
        });
        FixtureBehaviour.mappedHandlerBehaves({
            report: () =>
            {
                mappedHandlerReports.countCall();

                return ExceptionReport.error("the kernel's handler reported it");
            },
            render: () =>
            {
                mappedHandlerRenders.countCall();

                return JobOutcome.fail();
            },
        });

        const result = await runFailingAttempt("SelfHandledJob", failure, {
            isFailureReportedWithin: (reportedFailure) => reportedFailure === failure,
        });

        // The default would retry attempt 1 of 3, so a failure here is the kernel's handler's decision.
        expect(result.outcome).toBe("failed");
        expect(mappedHandlerRenders.count).toBe(1);
        expect(ownHandlerReports.count).toBe(0);
        expect(mappedHandlerReports.count).toBe(0);
        expect(await queueEntries()).toEqual([]);
    });

    test("left to the default, it is decided without a report: the attempt retries, and no warning is written", async () =>
    {
        const failure = new UnmappedFailure("the nested job's disk was full");

        const result = await runFailingAttempt("ProbeJob", failure, { isFailureReportedWithin: () => true });

        expect(result.outcome).toBe("retry");
        expect(await queueEntries()).toEqual([]);
    });

    test("a failure the request does not name as reported is reported as usual: the answer is read, not the record's presence", async () =>
    {
        const failure = new UnmappedFailure("the job's own disk was full");

        const result = await runFailingAttempt("ProbeJob", failure, { isFailureReportedWithin: () => false });

        expect(result.outcome).toBe("retry");
        expect(await queueEntries()).toEqual([
            ["WARN", "Job 'ProbeJob' failed on attempt 1 of 3, so it will be retried: the job's own disk was full"],
        ]);
    });
});

describe("a kernel handler that crashes leaves the failure reported, and the default decides", () =>
{
    test("one whose resolution throws leaves one entry, carrying the original failure's message and stack beside the crash", async () =>
    {
        const failure = new ReportFailure("the ledger was unreachable");
        const crash = new Error("the handler's dependency could not be built");

        FixtureBehaviour.mappedHandlerBehaves({
            construct: () =>
            {
                throw crash;
            },
        });

        const result = await runFailingAttempt("ProbeJob", failure, { jobId: "job-crash-resolve" });

        // The default retries attempt 1 of 3, carrying the job's failure, never the crash.
        expect(JobKernelHarness.requireOutcome(result, "retry").error).toBe(failure);
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["ERROR", KERNEL_HANDLER_CRASH_MESSAGE, {
                job: "ProbeJob",
                jobId: "job-crash-resolve",
                attempt: 1,
                maxAttempts: 3,
                ...ATTEMPT_PLACE,
                error: "the ledger was unreachable",
                stack: failure.stack,
                handlerCrash: "the handler's dependency could not be built",
                handlerStack: crash.stack,
            }],
        ]);
    });

    test("one whose report() throws leaves the same one entry, so the failure is never left unreported", async () =>
    {
        const failure = new ReportFailure("the ledger was unreachable");
        const crash = new Error("the handler's report() broke");

        FixtureBehaviour.mappedHandlerBehaves({
            report: () =>
            {
                throw crash;
            },
            render: () => JobOutcome.drop(),
        });

        const result = await runFailingAttempt("ProbeJob", failure, { jobId: "job-crash-report" });

        // Its render() never ran: the drop it would have claimed did not happen.
        expect(result.outcome).toBe("retry");
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["ERROR", KERNEL_HANDLER_CRASH_MESSAGE, {
                job: "ProbeJob",
                jobId: "job-crash-report",
                attempt: 1,
                maxAttempts: 3,
                ...ATTEMPT_PLACE,
                error: "the ledger was unreachable",
                stack: failure.stack,
                handlerCrash: "the handler's report() broke",
                handlerStack: crash.stack,
            }],
        ]);
    });

    test("one whose render() asks for a month-long retry has crashed: the attempt still ends, its report stands, and the crash entry names both failures", async () =>
    {
        // Regression: a month-long wait used to reach the release, which
        // threw on its calendar unit and ended the worker. JobOutcome
        // refuses it inside render(), which the chain treats as a crash.
        const failure = new ReportFailure("the ledger was unreachable");
        let refusal: unknown = null;

        FixtureBehaviour.mappedHandlerBehaves({
            render: () =>
            {
                try
                {
                    return JobOutcome.retry(Duration.ofMonths(1));
                }
                catch (outcomeRefusal)
                {
                    refusal = outcomeRefusal;

                    throw outcomeRefusal;
                }
            },
        });

        const result = await runFailingAttempt("ProbeJob", failure, {
            jobId: "job-crash-render",
            backoff: Backoff.fixed(Duration.ofSeconds(30)),
        });

        expect(refusal).toBeInstanceOf(InvalidJobOutcomeError);
        // The default decided, so the retry waits the backoff's wait, not a month.
        const retried = JobKernelHarness.requireOutcome(result, "retry");

        expect(retried.delay.toMilliseconds()).toBe(30_000);
        expect(retried.error).toBe(failure);

        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(records.map((record) => [record.levelName, record.message])).toEqual([
            ["ERROR", "the ledger was unreachable"],
            ["ERROR", KERNEL_HANDLER_CRASH_MESSAGE],
        ]);
        expect(records[1]?.context).toEqual({
            job: "ProbeJob",
            jobId: "job-crash-render",
            attempt: 1,
            maxAttempts: 3,
            ...ATTEMPT_PLACE,
            error: "the ledger was unreachable",
            stack: failure.stack,
            handlerCrash: "Invalid job outcome: a retry's wait must have a fixed length, so not months or years.",
            handlerStack: (refusal as InvalidJobOutcomeError).stack,
        });
    });

    test("one whose render() crashes on the last attempt leaves the default to fail the job", async () =>
    {
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.retry(Duration.ofYears(1)) });

        const result = await runFailingAttempt("ProbeJob", new ReportFailure("the ledger was unreachable"), {
            attempt: 3,
            maxAttempts: 3,
        });

        expect(result.outcome).toBe("failed");
    });
});

describe("a job's own handler that crashes hands the failure on to the next layer", () =>
{
    test("one whose resolution throws logs the crash, and the failure is reported once, by the layer that decides", async () =>
    {
        const crash = new Error("the own handler's dependency could not be built");

        FixtureBehaviour.ownHandlerBehaves({
            construct: () =>
            {
                throw crash;
            },
        });

        const failure = new UnmappedFailure("the disk was full");
        const result = await runFailingAttempt("SelfHandledJob", failure, { jobId: "job-own-crash" });
        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(result.outcome).toBe("retry");
        expect(records.map((record) => [record.levelName, record.message])).toEqual([
            ["ERROR", OWN_HANDLER_CRASH_MESSAGE],
            ["WARN", "Job 'SelfHandledJob' failed on attempt 1 of 3, so it will be retried: the disk was full"],
        ]);
        // The crash entry names the failure the handler was handling, as a
        // kernel handler's crash entry does, so it reads on its own.
        expect(records[0]?.context).toEqual({
            job: "SelfHandledJob",
            jobId: "job-own-crash",
            attempt: 1,
            maxAttempts: 3,
            ...ATTEMPT_PLACE,
            error: "the disk was full",
            stack: failure.stack,
            handlerCrash: "the own handler's dependency could not be built",
            handlerStack: crash.stack,
        });
    });

    test("one whose render() crashes after its report has already reported the failure, so no later layer reports it again", async () =>
    {
        const mappedHandlerReports = new StepCounter();

        FixtureBehaviour.ownHandlerBehaves({ render: () => JobOutcome.retry(Duration.ofYears(1)) });
        FixtureBehaviour.mappedHandlerBehaves({
            report: (error) =>
            {
                mappedHandlerReports.countCall();

                return ExceptionReport.error(String(error));
            },
            render: () => null,
        });

        const result = await runFailingAttempt("SelfHandledJob", new ReportFailure("the ledger was unreachable"));

        expect(result.outcome).toBe("retry");
        expect(mappedHandlerReports.count).toBe(0);
        expect(await queueEntries()).toEqual([
            ["ERROR", "the ledger was unreachable"],
            ["ERROR", OWN_HANDLER_CRASH_MESSAGE],
        ]);
    });
});

describe("a failure before the work is prepared", () =>
{
    test("a payload this process cannot decode passes the job's own handler by, since no job was built, and the kernel's handlers decide", async () =>
    {
        const ownHandlerBuilds = new StepCounter();
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), {
            exceptionHandlers: [{ exceptions: [JobPayloadError], handler: MappedJobExceptionHandler }],
        });
        let errorSeenByKernelHandler: unknown = null;

        FixtureBehaviour.ownHandlerBehaves({ construct: ownHandlerBuilds.countCall, render: () => JobOutcome.drop() });
        FixtureBehaviour.mappedHandlerBehaves({
            render: (error) =>
            {
                errorSeenByKernelHandler = error;

                return JobOutcome.fail();
            },
        });

        const result = await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("SelfHandledJob"), {
            payload: { $voltis: "NotATemporalType", value: "2026-11-10" },
        }));

        expect(result.outcome).toBe("failed");
        expect(ownHandlerBuilds.count).toBe(0);
        expect(errorSeenByKernelHandler).toBeInstanceOf(JobPayloadError);
    });
});
