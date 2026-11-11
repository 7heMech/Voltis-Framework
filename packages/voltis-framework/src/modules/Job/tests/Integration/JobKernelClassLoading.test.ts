import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MappedJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/MappedJobExceptionHandler";
import { ProbeJob } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/ProbeJob";
import { AttemptLedger } from "../fixtures/queued-work-app/modules/Reports/Application/Services/AttemptLedger";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";
import { ReportArchive } from "../fixtures/queued-work-app/modules/Reports/Application/Services/ReportArchive";

/**
 * A worker finds a job's class again by the key its row names, so the
 * key comes from outside the process: the class it finds must carry the
 * job brand, and must not be bound as a singleton or request-scoped,
 * before anything is built. A key this process does not know is an
 * ordinary failed attempt, which retries, because during a rolling deploy
 * an older worker can reserve a job only newer code knows, and a newer
 * worker will pick it up.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

const RENAMED_JOB_KEY = "modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob";

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

async function runAttemptAt(classKey: string, overrides: JobAttemptRequestOverrides = {}): Promise<JobAttemptResult>
{
    return await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(JobKernelHarness.attemptAt(classKey, overrides));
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
    ReportArchive.instancesMade = 0;
    AttemptLedger.instancesMade = 0;
});

afterEach(() =>
{
    FixtureBehaviour.reset();
    restoreLogger();
});

describe("a class found by its key", () =>
{
    test("a job is loaded from its file by the class key it was queued under, and runs", async () =>
    {
        const jobsRun: object[] = [];

        FixtureBehaviour.whenHandled((call) =>
        {
            jobsRun.push(call.job);
        });

        const result = await runAttemptAt(fixtureTree.classKeyOf("ProbeJob"));

        expect(result.outcome).toBe("finished");
        expect(jobsRun).toHaveLength(1);
        expect(jobsRun[0]).toBeInstanceOf(ProbeJob);
    });

    test("a job class bound transient runs, since each attempt still gets an instance of its own", async () =>
    {
        const container = fixtureTree.createContainer();

        container.transient(ProbeJob, ProbeJob);

        const result = await JobKernelHarness.kernelOver(container).runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob")));

        expect(result.outcome).toBe("finished");
    });
});

describe("a class that cannot run as a job is refused before anything is built", () =>
{
    test("a key naming a scanned class that is not a job fails the attempt as not-a-job, and no instance of the class is made", async () =>
    {
        const result = await runAttemptAt(fixtureTree.classKeyOf("ReportArchive"), { attempt: 1, maxAttempts: 3 });
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect(result.outcome).toBe("retry");
        expect([refusal.reason, refusal.role, refusal.className]).toEqual(["not-a-job", "job", "ReportArchive"]);
        expect(refusal.message).toContain("it does not extend Job");
        expect(ReportArchive.instancesMade).toBe(0);
    });

    test("a job class bound as a singleton fails the attempt as not-transient, before the job or its dependencies are built", async () =>
    {
        const container = fixtureTree.createContainer();
        let handleRan = false;

        container.singleton(ProbeJob, ProbeJob);
        FixtureBehaviour.whenHandled(() =>
        {
            handleRan = true;
        });

        const result = await JobKernelHarness.kernelOver(container).runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob")));
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect([refusal.reason, refusal.className]).toEqual(["not-transient", "ProbeJob"]);
        expect(refusal.message).toContain("bound as a singleton or request-scoped");
        expect(handleRan).toBe(false);
        expect(AttemptLedger.instancesMade).toBe(0);
    });

    test("a job class bound request-scoped is refused the same way", async () =>
    {
        const container = fixtureTree.createContainer();

        container.requestScoped(ProbeJob, ProbeJob);

        const result = await JobKernelHarness.kernelOver(container).runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob")));

        expect(JobKernelHarness.errorOf(result, InvalidJobClassError).reason).toBe("not-transient");
        expect(AttemptLedger.instancesMade).toBe(0);
    });

    test("the class is checked before the payload is read, so a class that is not a job is named even when its payload is undecodable", async () =>
    {
        const result = await runAttemptAt(fixtureTree.classKeyOf("ReportArchive"), {
            payload: { $voltis: "NotATemporalType", value: "2026-11-10" },
        });

        expect(JobKernelHarness.errorOf(result, InvalidJobClassError).reason).toBe("not-a-job");
    });

    test("a refusal is an ordinary failure: the kernel's handlers mapped to it see it, with the job named by the name its key ends in", async () =>
    {
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), {
            exceptionHandlers: [{ exceptions: [InvalidJobClassError], handler: MappedJobExceptionHandler }],
        });
        const jobNamesSeen: string[] = [];

        FixtureBehaviour.mappedHandlerBehaves({
            render: (_error, context) =>
            {
                jobNamesSeen.push(context.jobName);

                return JobOutcome.fail();
            },
        });

        const result = await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ReportArchive")));

        expect(result.outcome).toBe("failed");
        expect(jobNamesSeen).toEqual(["ReportArchive"]);
    });
});

describe("a key this process does not know", () =>
{
    test("is JobClassNotFoundError, a failed attempt that retries, carrying the container's refusal as its cause", async () =>
    {
        const result = await runAttemptAt(RENAMED_JOB_KEY, { attempt: 1, maxAttempts: 3 });
        const notFound = JobKernelHarness.errorOf(result, JobClassNotFoundError);

        expect(result.outcome).toBe("retry");
        expect([notFound.classKey, notFound.role]).toEqual([RENAMED_JOB_KEY, "job"]);
        expect(notFound.message).toContain(`No job class is known for '${RENAMED_JOB_KEY}'`);
        expect(String((notFound.cause as Error | undefined)?.message)).toContain("No class metadata found");
    });

    test("is reported by the default, at warn while a retry remains, naming the job by the name its key ends in", async () =>
    {
        await runAttemptAt(RENAMED_JOB_KEY, { attempt: 1, maxAttempts: 3 });

        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(records.map((record) => [record.levelName, record.context["job"]])).toEqual([["WARN", "RenamedJob"]]);
    });

    test("on the job's last attempt, fails it", async () =>
    {
        const result = await runAttemptAt(RENAMED_JOB_KEY, { attempt: 3, maxAttempts: 3 });

        expect(result.outcome).toBe("failed");
        expect(JobKernelHarness.errorOf(result, JobClassNotFoundError).classKey).toBe(RENAMED_JOB_KEY);
    });

    test("whatever the key holds, a prototype's property name or no class path at all, finds nothing and builds nothing", async () =>
    {
        for (const unreadableKey of ["__proto__", "constructor", "toString", "", "#", "not a class key", "modules/Reports/Application/Jobs/ProbeJob.ts"])
        {
            const result = await runAttemptAt(unreadableKey);

            expect(JobKernelHarness.errorOf(result, JobClassNotFoundError).classKey).toBe(unreadableKey);
        }
    });
});

describe("a payload this process cannot decode", () =>
{
    test("fails the attempt with JobPayloadError, a failed attempt that retries, and the job is never built", async () =>
    {
        const container = fixtureTree.createContainer();

        const result = await JobKernelHarness.kernelOver(container).runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), {
            attempt: 1,
            maxAttempts: 3,
            payload: { report: { $voltis: "NotATemporalType", value: "2026-11-10" } },
        }));
        const refusal = JobKernelHarness.errorOf(result, JobPayloadError);

        expect(result.outcome).toBe("retry");
        expect([refusal.reason, refusal.path]).toEqual(["unknown-tag", "payload.report"]);
        expect(AttemptLedger.instancesMade).toBe(0);
    });
});
