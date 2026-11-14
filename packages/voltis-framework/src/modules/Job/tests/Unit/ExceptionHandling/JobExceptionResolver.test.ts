import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { DuplicateExceptionMappingError } from "@voltis/modules/ExceptionHandling/DuplicateExceptionMappingError";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { InvalidJobOutcomeError } from "@voltis/modules/Job/Errors/InvalidJobOutcomeError";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type {
    JobExceptionHandlerConstructor,
    JobExceptionHandlerMapping,
} from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { JobExceptionResolver } from "@voltis/modules/Job/ExceptionHandling/JobExceptionResolver";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import type { JobAttemptLogContext } from "@voltis/modules/Job/Types/JobAttemptLogContext";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestJobContexts } from "@voltis/modules/Testing/Internal/Job/TestJobContexts";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    type CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `JobExceptionResolver` runs the handlers an app's `JobKernel` maps,
 * between a job's own handler and the framework's default. The closest
 * registered ancestor of the thrown class wins, whatever the order of
 * the mappings. The handler is resolved through the attempt's own
 * store, reports unless an earlier layer already did, and then renders;
 * `reported` carries the single-entry rule on to the default. A
 * handler that crashes is not caught here: the crash propagates as it
 * is, for the kernel to log beside the original failure.
 */

class ReceiptFailure extends Error {}

class MailerFailure extends ReceiptFailure {}

class MailerTimeout extends MailerFailure {}

class UnrelatedFailure extends Error {}

let capturedLogs: { readonly transport: CapturingTransport; readonly restore: () => void };

beforeEach(() =>
{
    capturedLogs = installCapturingLogger();
});

afterEach(() =>
{
    capturedLogs.restore();
});

/** What the job runtime's lines name for an attempt in {@link attemptContext}, on the default worker. */
function attemptLogContext(): JobAttemptLogContext
{
    return TestJobContexts.logContextOf(attemptContext());
}

function attemptContext(): JobContext
{
    return TestJobContexts.of({
        attempt: 2,
        maxAttempts: 5,
        queue: "receipts",
        connection: "database",
        previousErrorMessage: "mailer unreachable",
    });
}

async function queueRecords(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records().filter((record) => record.channel === "Queue");
}

/** The outcome a recording handler claims, kept so a case can check the resolver hands back that very outcome. */
const CLAIMED_RETRY = JobOutcome.retry(Duration.ofSeconds(30));

/** A handler that records what it was given, reports at error and claims {@link CLAIMED_RETRY}. */
function recordingHandler(calls: string[], seen: unknown[]): JobExceptionHandlerConstructor
{
    class RecordingHandler extends JobExceptionHandler
    {
        public override report(error: unknown, context: JobContext): ExceptionReport
        {
            calls.push("report");
            seen.push(error, context);

            return ExceptionReport.error("receipt failed", { orderId: "order-77" });
        }

        public override async render(error: unknown, context: JobContext): Promise<JobOutcome | null>
        {
            calls.push("render");
            seen.push(error, context);

            return CLAIMED_RETRY;
        }
    }

    return RecordingHandler;
}

describe("JobExceptionResolver — which handler runs", () =>
{
    test("a failure no mapping matches leaves the decision to the next layer, passing the reported flag on unchanged", async () =>
    {
        let handlersBuilt = 0;

        class MailerHandler extends JobExceptionHandler
        {
            public constructor()
            {
                super();
                handlersBuilt += 1;
            }
        }

        const resolver = new JobExceptionResolver(createTestServiceContainer(), [{ exceptions: [MailerFailure], handler: MailerHandler }]);
        const store = createTestServiceContainer().createRequestScopedInstanceStore();

        expect(await resolver.resolveAndRun(new UnrelatedFailure("x"), attemptContext(), store, false, attemptLogContext()))
            .toEqual({ outcome: null, reported: false });
        expect(await resolver.resolveAndRun(new UnrelatedFailure("x"), attemptContext(), store, true, attemptLogContext()))
            .toEqual({ outcome: null, reported: true });
        expect(handlersBuilt).toBe(0);
        expect(await queueRecords()).toEqual([]);
    });

    test("a thrown value with no class — a primitive, or an object with no prototype — matches no mapping, even one on Error", async () =>
    {
        const calls: string[] = [];
        const resolver = new JobExceptionResolver(createTestServiceContainer(), [
            { exceptions: [Error], handler: recordingHandler(calls, []) },
        ]);
        const store = createTestServiceContainer().createRequestScopedInstanceStore();

        for (const thrown of ["quota exceeded", 42, null, undefined, Symbol("failure"), Object.create(null)])
        {
            expect(await resolver.resolveAndRun(thrown, attemptContext(), store, false, attemptLogContext())).toEqual({ outcome: null, reported: false });
        }

        expect(calls).toEqual([]);
    });

    test("the closest registered ancestor of the thrown class wins, whatever order the mappings are declared in", async () =>
    {
        const ranFor: string[] = [];

        class ReceiptHandler extends JobExceptionHandler
        {
            public override async render(): Promise<JobOutcome | null>
            {
                ranFor.push("receipt");

                return JobOutcome.fail();
            }
        }

        class MailerHandler extends JobExceptionHandler
        {
            public override async render(): Promise<JobOutcome | null>
            {
                ranFor.push("mailer");

                return JobOutcome.drop();
            }
        }

        const receiptMapping: JobExceptionHandlerMapping = { exceptions: [ReceiptFailure], handler: ReceiptHandler };
        const mailerMapping: JobExceptionHandlerMapping = { exceptions: [MailerFailure], handler: MailerHandler };
        const store = createTestServiceContainer().createRequestScopedInstanceStore();

        for (const mappings of [[receiptMapping, mailerMapping], [mailerMapping, receiptMapping]])
        {
            const resolver = new JobExceptionResolver(createTestServiceContainer(), mappings);

            // MailerTimeout extends MailerFailure extends ReceiptFailure.
            expect((await resolver.resolveAndRun(new MailerTimeout("slow"), attemptContext(), store, true, attemptLogContext())).outcome?.kind).toBe("drop");
            expect((await resolver.resolveAndRun(new ReceiptFailure("bad"), attemptContext(), store, true, attemptLogContext())).outcome?.kind).toBe("fail");
        }

        expect(ranFor).toEqual(["mailer", "receipt", "mailer", "receipt"]);
    });

    test("an exception class mapped twice is refused when the resolver is built, at boot, never at the first failure", () =>
    {
        class FirstHandler extends JobExceptionHandler {}

        class SecondHandler extends JobExceptionHandler {}

        const refusal = FailureCapture.thrown(
            () => new JobExceptionResolver(createTestServiceContainer(), [
                { exceptions: [MailerFailure], handler: FirstHandler },
                { exceptions: [ReceiptFailure, MailerFailure], handler: SecondHandler },
            ]),
            DuplicateExceptionMappingError
        );

        expect(refusal.message).toContain("MailerFailure");
    });

    test("the handler is resolved through the attempt's own store, so its request-scoped state is the attempt's", async () =>
    {
        const instancesThatRan: unknown[] = [];

        class ScopedHandler extends JobExceptionHandler
        {
            public override async render(): Promise<JobOutcome | null>
            {
                instancesThatRan.push(this);

                return JobOutcome.fail();
            }
        }

        const serviceContainer = createTestServiceContainer();

        serviceContainer.requestScoped(ScopedHandler, ScopedHandler);

        const resolver = new JobExceptionResolver(serviceContainer, [{ exceptions: [MailerFailure], handler: ScopedHandler }]);
        const attemptStore = serviceContainer.createRequestScopedInstanceStore();
        const otherAttemptStore = serviceContainer.createRequestScopedInstanceStore();
        const attemptsHandler = await serviceContainer.resolve(ScopedHandler, attemptStore);

        await resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), attemptStore, true, attemptLogContext());
        await resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), otherAttemptStore, true, attemptLogContext());

        expect(instancesThatRan[0]).toBe(attemptsHandler);
        expect(instancesThatRan[1]).not.toBe(attemptsHandler);
    });
});

describe("JobExceptionResolver — reporting and rendering", () =>
{
    test("a matching handler reports first, then renders, each given the original failure and the attempt's context", async () =>
    {
        const calls: string[] = [];
        const seen: unknown[] = [];
        const resolver = new JobExceptionResolver(createTestServiceContainer(), [
            { exceptions: [MailerFailure], handler: recordingHandler(calls, seen) },
        ]);
        const failure = new MailerTimeout("slow");
        const context = attemptContext();

        const resolution = await resolver.resolveAndRun(failure, context, createTestServiceContainer().createRequestScopedInstanceStore(), false, TestJobContexts.logContextOf(context));

        expect(calls).toEqual(["report", "render"]);
        expect(seen).toEqual([failure, context, failure, context]);
        expect(resolution.outcome).toBe(CLAIMED_RETRY);
        expect(resolution.reported).toBe(true);
    });

    test("its report becomes the failure's one entry on the Queue channel, naming the job and the attempt", async () =>
    {
        const resolver = new JobExceptionResolver(createTestServiceContainer(), [
            { exceptions: [MailerFailure], handler: recordingHandler([], []) },
        ]);

        await resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), createTestServiceContainer().createRequestScopedInstanceStore(), false, attemptLogContext());

        const records = await queueRecords();

        expect(records.map((record) => [record.level, record.message, record.context])).toEqual([
            [
                LogLevel.ERROR,
                "receipt failed",
                {
                    job: "SendReceiptJob",
                    jobId: "019a7c1e-0000-7000-8000-000000000001",
                    attempt: 2,
                    maxAttempts: 5,
                    queue: "receipts",
                    connection: "database",
                    worker: TestJobContexts.WORKER_ID,
                    orderId: "order-77",
                },
            ],
        ]);
    });

    test("when an earlier layer already reported the failure, report() is not called and nothing is logged, but the handler still decides", async () =>
    {
        const calls: string[] = [];
        const resolver = new JobExceptionResolver(createTestServiceContainer(), [
            { exceptions: [MailerFailure], handler: recordingHandler(calls, []) },
        ]);

        const resolution = await resolver.resolveAndRun(
            new MailerFailure("x"),
            attemptContext(),
            createTestServiceContainer().createRequestScopedInstanceStore(),
            true,
            attemptLogContext()
        );

        expect(calls).toEqual(["render"]);
        expect(resolution.outcome?.kind).toBe("retry");
        expect(resolution.reported).toBe(true);
        expect(await queueRecords()).toEqual([]);
    });

    test("a reporting-only handler writes its entry and leaves the decision to the default, marked reported so the default writes no second one", async () =>
    {
        class AuditingHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.warn("receipt failure audited");
            }
        }

        const resolver = new JobExceptionResolver(createTestServiceContainer(), [{ exceptions: [MailerFailure], handler: AuditingHandler }]);

        const resolution = await resolver.resolveAndRun(
            new MailerFailure("x"),
            attemptContext(),
            createTestServiceContainer().createRequestScopedInstanceStore(),
            false,
            attemptLogContext()
        );

        expect(resolution).toEqual({ outcome: null, reported: true });
        expect((await queueRecords()).map((record) => record.message)).toEqual(["receipt failure audited"]);
    });

    test("a handler that suppresses its report writes nothing, and the failure still counts as reported, so the default stays quiet too", async () =>
    {
        class QuietHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.suppress();
            }
        }

        const resolver = new JobExceptionResolver(createTestServiceContainer(), [{ exceptions: [MailerFailure], handler: QuietHandler }]);

        const resolution = await resolver.resolveAndRun(
            new MailerFailure("x"),
            attemptContext(),
            createTestServiceContainer().createRequestScopedInstanceStore(),
            false,
            attemptLogContext()
        );

        expect(resolution).toEqual({ outcome: null, reported: true });
        expect(await queueRecords()).toEqual([]);
    });
});

describe("JobExceptionResolver — a handler that crashes", () =>
{
    test("a crash in report() propagates as itself, before render() and before any entry, so the kernel's entry carries the failure", async () =>
    {
        const crash = new Error("report broke");
        let rendered = false;

        class BrokenReportHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                throw crash;
            }

            public override async render(): Promise<JobOutcome | null>
            {
                rendered = true;

                return JobOutcome.fail();
            }
        }

        const resolver = new JobExceptionResolver(createTestServiceContainer(), [{ exceptions: [MailerFailure], handler: BrokenReportHandler }]);

        const rejection = await FailureCapture.rejection(
            () => resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), createTestServiceContainer().createRequestScopedInstanceStore(), false, attemptLogContext())
        );

        expect(rejection).toBe(crash);
        expect(rendered).toBe(false);
        expect(await queueRecords()).toEqual([]);
    });

    test("a crash in render() propagates as itself after report() has written the failure's one entry", async () =>
    {
        const crash = new Error("render broke");

        class BrokenRenderHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.error("receipt failed");
            }

            public override async render(): Promise<JobOutcome | null>
            {
                throw crash;
            }
        }

        const resolver = new JobExceptionResolver(createTestServiceContainer(), [{ exceptions: [MailerFailure], handler: BrokenRenderHandler }]);

        const rejection = await FailureCapture.rejection(
            () => resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), createTestServiceContainer().createRequestScopedInstanceStore(), false, attemptLogContext())
        );

        expect(rejection).toBe(crash);
        expect((await queueRecords()).map((record) => record.message)).toEqual(["receipt failed"]);
    });

    test("a render() asking for a retry after a month throws InvalidJobOutcomeError, a crash like any other, so the next layer decides", async () =>
    {
        // Regression: a calendar-length retry wait reached the release and
        // threw UnsupportedDurationUnitError there, ending the worker. The
        // outcome now refuses it where the handler builds it.
        class MonthlyRetryHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.error("receipt failed");
            }

            public override async render(): Promise<JobOutcome | null>
            {
                return JobOutcome.retry(Duration.ofMonths(1));
            }
        }

        const resolver = new JobExceptionResolver(createTestServiceContainer(), [{ exceptions: [MailerFailure], handler: MonthlyRetryHandler }]);

        const rejection = await FailureCapture.rejection(
            () => resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), createTestServiceContainer().createRequestScopedInstanceStore(), false, attemptLogContext()),
            InvalidJobOutcomeError
        );

        expect(rejection.code).toBe("job-outcome-invalid");
        expect(rejection.message).toBe("Invalid job outcome: a retry's wait must have a fixed length, so not months or years.");
        expect((await queueRecords()).map((record) => record.message)).toEqual(["receipt failed"]);
    });

    test("a handler the container cannot build rejects with the wiring error, having reported nothing", async () =>
    {
        class UnwirableHandler extends JobExceptionHandler
        {
            public constructor(public readonly auditTrail: unknown)
            {
                super();
            }
        }

        const serviceContainer = createTestServiceContainerWith({
            classMetadataEntries: [
                createTestClassMetadata({
                    className: "UnwirableHandler",
                    constructorParameters: [createTestParameterMetadata({ name: "auditTrail", declaredTypeName: "AuditTrailInterface" })],
                }),
            ],
        });
        const resolver = new JobExceptionResolver(serviceContainer, [{ exceptions: [MailerFailure], handler: UnwirableHandler }]);

        const rejection = await FailureCapture.rejection(
            () => resolver.resolveAndRun(new MailerFailure("x"), attemptContext(), serviceContainer.createRequestScopedInstanceStore(), false, attemptLogContext()),
            Error
        );

        expect(rejection.message).toContain("Cannot resolve parameter 'auditTrail: AuditTrailInterface' of 'UnwirableHandler'");
        expect(await queueRecords()).toEqual([]);
    });
});
