import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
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
import { AttemptLedger } from "../fixtures/queued-work-app/modules/Reports/Application/Services/AttemptLedger";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";

/**
 * `JobKernel.runAttempt()` answers how one attempt ended, every outcome
 * named, and a queue driver acts on nothing else: it finishes the job,
 * releases it for another attempt after the delay given, moves it to the
 * failed jobs table, deletes it, or, for an interrupted attempt, leaves it
 * for the worker that reclaims it. So each outcome, the delay a retry
 * carries and the work an attempt leaves running are the contract.
 *
 * The jobs are the fixture's, scanned from `queued-work-app` and loaded
 * by the container from their files, as a worker loads a job a row names.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

const REPORT_FAILURE_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [ReportFailure],
    handler: MappedJobExceptionHandler,
};

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

async function runProbeJob(
    overrides: JobAttemptRequestOverrides = {},
    exceptionHandlers: readonly JobExceptionHandlerMapping[] = []
): Promise<JobAttemptResult>
{
    const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: exceptionHandlers });

    return await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), overrides));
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

describe("an attempt whose job returns", () =>
{
    test("has finished, carrying how long it took and nothing else, and logs nothing on the Queue channel", async () =>
    {
        FixtureBehaviour.whenHandled(async () =>
        {
            await Bun.sleep(30);
        });

        const result = await runProbeJob();

        expect(Object.keys(result).sort()).toEqual(["durationMs", "outcome"]);
        JobKernelHarness.requireOutcome(result, "finished");
        expect(Number.isSafeInteger(result.durationMs)).toBe(true);
        // A timer may fire a millisecond early, so the bound sits below the sleep.
        expect(result.durationMs).toBeGreaterThanOrEqual(25);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });
});

describe("an attempt whose job throws, decided by the framework's default", () =>
{
    test("with attempts remaining is to be retried after the wait its backoff gives for that attempt, carrying the error itself", async () =>
    {
        const thrown = new ReportFailure("the ledger was unreachable");

        FixtureBehaviour.whenHandled(() =>
        {
            throw thrown;
        });

        // Attempt 2 of an exponential backoff from 10 seconds waits twice that.
        const result = JobKernelHarness.requireOutcome(await runProbeJob({
            attempt: 2,
            maxAttempts: 3,
            backoff: Backoff.exponential({ from: Duration.ofSeconds(10), upTo: Duration.ofHours(1) }),
        }), "retry");

        expect(result.error).toBe(thrown);
        expect(result.delay.toMilliseconds()).toBe(20_000);
        expect(result.unsettledWork).toBeNull();
    });

    test("on its last attempt has failed, carrying the error itself, with no work left running", async () =>
    {
        const thrown = new ReportFailure("the ledger was unreachable");

        FixtureBehaviour.whenHandled(() =>
        {
            throw thrown;
        });

        const result = JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 3, maxAttempts: 3 }), "failed");

        expect(result.error).toBe(thrown);
        expect(result.unsettledWork).toBeNull();
    });

    test("on an attempt numbered past its last, as one run after a worker crashed on the last can be, has failed", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the ledger was unreachable");
        });

        JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 4, maxAttempts: 3 }), "failed");
    });

    test("a thrown value that is not an Error is carried as it was thrown", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            // A job's code can throw anything, and the kernel must carry it as thrown.
            throw "a bare string";
        });

        const result = JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 1, maxAttempts: 3 }), "retry");

        expect(result.error).toBe("a bare string");
    });
});

describe("an attempt whose job throws a value no String() can convert", () =>
{
    /** Values JavaScript lets code throw, which `String()` throws on. */
    function unconvertibleValues(): readonly (readonly [string, () => unknown])[]
    {
        return [
            ["a prototype-less object", () => Object.create(null) as unknown],
            ["an object whose toString() throws", () => ({
                toString: function(): string
                {
                    throw new Error("toString() refused");
                },
            })],
            ["a revoked proxy", () =>
            {
                const { proxy, revoke } = Proxy.revocable({}, {});

                revoke();

                return proxy;
            }],
            ["an Error whose message and stack getters throw", () =>
            {
                const error = new Error("unreadable");

                for (const field of ["message", "stack"])
                {
                    Object.defineProperty(error, field, {
                        get: function(): string
                        {
                            throw new Error(`${field} getter refused`);
                        },
                    });
                }

                return error;
            }],
        ];
    }

    test.each(unconvertibleValues())("ends as any failure does when it throws %s, and the kernel never rejects", async (_, thrownValue) =>
    {
        const thrown = thrownValue();

        FixtureBehaviour.whenHandled(() =>
        {
            throw thrown;
        });

        // Regression: describing the failure called String() on it, so
        // runAttempt() rejected, and a worker that reserved the job crashed,
        // as every worker that reserved it after did.
        const result = JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 1, maxAttempts: 3 }), "retry");
        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(result.error).toBe(thrown);
        expect(records.map((record) => record.levelName)).toEqual(["WARN"]);
        expect(String(records[0]?.message)).toMatch(/could not be (read|described)/u);
    });

    test("passes a kernel handler mapped to Error by, since no class can be read off it, and the default decides", async () =>
    {
        let mappedHandlersBuilt = 0;

        FixtureBehaviour.whenHandled(() =>
        {
            throw Object.create(null) as unknown;
        });
        FixtureBehaviour.mappedHandlerBehaves({
            construct: () =>
            {
                mappedHandlersBuilt += 1;
            },
        });

        const result = await runProbeJob({ attempt: 3, maxAttempts: 3 }, [{ exceptions: [Error], handler: MappedJobExceptionHandler }]);

        expect(result.outcome).toBe("failed");
        expect(mappedHandlersBuilt).toBe(0);
    });

    test.each(unconvertibleValues())("is reported by the job's own handler, through the base report(), when it throws %s", async (_, thrownValue) =>
    {
        const thrown = thrownValue();

        FixtureBehaviour.whenHandled(() =>
        {
            throw thrown;
        });
        FixtureBehaviour.ownHandlerBehaves({ render: () => JobOutcome.drop() });

        const result = await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("SelfHandledJob"))
        );
        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        // One entry, the handler's own report: had report() thrown, the
        // crash entry would be here instead.
        expect(result.outcome).toBe("dropped");
        expect(records.map((record) => record.levelName)).toEqual(["ERROR"]);
        expect(String(records[0]?.message)).toMatch(/could not be (read|described)/u);
    });
});

describe("an attempt whose job throws, decided by a handler", () =>
{
    test("a handler that drops the job ends the attempt as dropped, keeping the error, though attempts remain", async () =>
    {
        const thrown = new ReportFailure("the report was withdrawn");

        FixtureBehaviour.whenHandled(() =>
        {
            throw thrown;
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.drop() });

        const result = JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 1, maxAttempts: 3 }, [REPORT_FAILURE_MAPPING]), "dropped");

        expect(result.error).toBe(thrown);
        expect(result.unsettledWork).toBeNull();
    });

    test("a handler that fails the job ends it at once, though attempts remain", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the report can never render");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.fail() });

        JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 1, maxAttempts: 3 }, [REPORT_FAILURE_MAPPING]), "failed");
    });

    test("a handler's retry with a wait of its own replaces the wait the backoff would give", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.retry(Duration.ofSeconds(7)) });

        const result = JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 1, maxAttempts: 3 }, [REPORT_FAILURE_MAPPING]), "retry");

        expect(result.delay.toMilliseconds()).toBe(7_000);
    });

    test("a handler's retry with a wait of zero retries at once, rather than falling back to the backoff", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.retry(Duration.ofMilliseconds(0)) });

        const result = JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 1, maxAttempts: 3 }, [REPORT_FAILURE_MAPPING]), "retry");

        expect(result.delay.toMilliseconds()).toBe(0);
    });

    test("a handler's retry with no wait of its own retries after the backoff's wait", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.retry() });

        const result = JobKernelHarness.requireOutcome(await runProbeJob({
            attempt: 1,
            maxAttempts: 3,
            backoff: Backoff.fixed(Duration.ofSeconds(45)),
        }, [REPORT_FAILURE_MAPPING]), "retry");

        expect(result.delay.toMilliseconds()).toBe(45_000);
    });

    test("a handler's retry on the last attempt is a failure, so no handler can keep a job alive for ever", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.retry(Duration.ofSeconds(7)) });

        JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 3, maxAttempts: 3 }, [REPORT_FAILURE_MAPPING]), "failed");
    });

    test("a handler's retry past the last attempt is a failure too", async () =>
    {
        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.retry() });

        JobKernelHarness.requireOutcome(await runProbeJob({ attempt: 4, maxAttempts: 3 }, [REPORT_FAILURE_MAPPING]), "failed");
    });
});

describe("an attempt stopped from outside", () =>
{
    test("before its work starts is interrupted: the job is never built, and nothing is reported, since it is no failure of the job's own", async () =>
    {
        const container = fixtureTree.createContainer();
        const outside = new AbortController();
        let handleRan = false;

        AttemptLedger.instancesMade = 0;
        FixtureBehaviour.whenHandled(() =>
        {
            handleRan = true;
        });
        outside.abort();

        const result = JobKernelHarness.requireOutcome(await JobKernelHarness.kernelOver(container, { exceptionHandlers: [REPORT_FAILURE_MAPPING] }).runAttempt(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), { abortSignal: outside.signal })
        ), "interrupted");

        expect(result.unsettledWork).toBeNull();
        expect(handleRan).toBe(false);
        expect(AttemptLedger.instancesMade).toBe(0);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("before its work starts, with a class this process does not know, is interrupted, never a failed attempt that retries", async () =>
    {
        const outside = new AbortController();

        outside.abort();

        // Regression: preparation ran before the stop was read, so a class
        // that could not be loaded made a stopped attempt a failed one,
        // counting an attempt the job never ran.
        const result = await JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] }).runAttempt(
            JobKernelHarness.attemptAt("modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob", { abortSignal: outside.signal })
        );

        expect(result.outcome).toBe("interrupted");
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("while its work is being prepared is interrupted, and the job is never built or run", async () =>
    {
        const container = fixtureTree.createContainer();
        const outside = new AbortController();
        let handleRan = false;

        AttemptLedger.instancesMade = 0;
        FixtureBehaviour.whenHandled(() =>
        {
            handleRan = true;
        });

        const pendingResult = JobKernelHarness.kernelOver(container).runAttempt(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), { abortSignal: outside.signal })
        );

        // The kernel loads the job's class asynchronously, so this stop
        // lands while the work is being prepared, after the first check.
        outside.abort();

        const result = JobKernelHarness.requireOutcome(await pendingResult, "interrupted");

        expect(result.unsettledWork).toBeNull();
        expect(handleRan).toBe(false);
        expect(AttemptLedger.instancesMade).toBe(0);
    });

    test("while its work is being prepared, whose class cannot be loaded, is interrupted rather than failed", async () =>
    {
        const outside = new AbortController();
        const pendingResult = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] }).runAttempt(
            JobKernelHarness.attemptAt("modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob", { abortSignal: outside.signal })
        );

        outside.abort();

        expect((await pendingResult).outcome).toBe("interrupted");
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("while its work runs is interrupted at once, its exception chain never runs, and the job's signal fires", async () =>
    {
        const outside = new AbortController();
        const jobStarted = Promise.withResolvers<void>();
        const jobReleased = Promise.withResolvers<void>();
        let mappedHandlersBuilt = 0;
        const signalWhenReleased: { aborted: boolean | null } = { aborted: null };

        FixtureBehaviour.whenHandled(async (call) =>
        {
            jobStarted.resolve();
            await jobReleased.promise;
            signalWhenReleased.aborted = call.context.signal.aborted;

            throw new ReportFailure("the job failed once it was released");
        });
        FixtureBehaviour.mappedHandlerBehaves({
            construct: () =>
            {
                mappedHandlersBuilt += 1;
            },
        });

        // Mapped to every error, so any run of the chain would build the handler.
        const pendingResult = runProbeJob({ abortSignal: outside.signal }, [{ exceptions: [Error], handler: MappedJobExceptionHandler }]);

        await jobStarted.promise;
        outside.abort();

        const result = JobKernelHarness.requireOutcome(await pendingResult, "interrupted");

        expect(result.unsettledWork).not.toBeNull();

        jobReleased.resolve();
        await result.unsettledWork;

        expect(signalWhenReleased.aborted).toBe(true);
        expect(mappedHandlersBuilt).toBe(0);
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => record.message)).toEqual([
            "A job's code failed after its attempt had already ended.",
        ]);
    });

    test("the work it leaves running settles when the job's code ends and never rejects, its failure logged once and passed no further", async () =>
    {
        const outside = new AbortController();
        const jobStarted = Promise.withResolvers<void>();
        const jobReleased = Promise.withResolvers<void>();

        FixtureBehaviour.whenHandled(async () =>
        {
            jobStarted.resolve();
            await jobReleased.promise;

            throw new ReportFailure("the job failed once it was released");
        });

        const pendingResult = runProbeJob({ jobId: "job-late-failure", abortSignal: outside.signal });

        await jobStarted.promise;
        outside.abort();

        const result = JobKernelHarness.requireOutcome(await pendingResult, "interrupted");
        let workSettledAfterRelease = false;
        const settling = result.unsettledWork?.then(() =>
        {
            workSettledAfterRelease = true;
        });

        // Still running: nothing has released the job's code yet.
        await Bun.sleep(10);
        expect(workSettledAfterRelease).toBe(false);

        jobReleased.resolve();
        await settling;

        const queueRecords = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(workSettledAfterRelease).toBe(true);
        expect(queueRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["WARN", "A job's code failed after its attempt had already ended.", {
                job: "ProbeJob",
                jobId: "job-late-failure",
                attempt: 1,
                maxAttempts: JobKernelHarness.DEFAULT_MAX_ATTEMPTS,
                queue: "default",
                connection: "database",
                worker: JobKernelHarness.DEFAULT_WORKER_ID,
                error: "the job failed once it was released",
            }],
        ]);
    });
});
