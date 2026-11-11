import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Job } from "@voltis/modules/Application/Job";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import { QueuedListenerPayload } from "@voltis/modules/Job/Payload/QueuedListenerPayload";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ReportFailure } from "../fixtures/queued-work-app/modules/Reports/Application/Exceptions/ReportFailure";
import { ReportPublishedEvent } from "../fixtures/queued-work-app/modules/Reports/Application/Events/ReportPublishedEvent";
import { MappedJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/MappedJobExceptionHandler";
import { NotifySubscribers } from "../fixtures/queued-work-app/modules/Reports/Application/Listeners/NotifySubscribers";
import { AttemptLedger } from "../fixtures/queued-work-app/modules/Reports/Application/Services/AttemptLedger";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";
import type { ListenerCall } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";
import { ReportArchive } from "../fixtures/queued-work-app/modules/Reports/Application/Services/ReportArchive";
import { ReportDrafted } from "../fixtures/queued-work-app/modules/Reports/Domain/Events/ReportDrafted";

/**
 * The two kinds of queued work that are not a scanned job class.
 *
 * A delivery to a queued listener names two classes by key, the
 * listener's and its event's, both checked before anything runs: a
 * listener with a `handle()`, and an application event, never a domain
 * event, which a commit releases inside its module and is never queued.
 * The event is rebuilt from its fields over its class's prototype,
 * without its constructor running, and the listener runs with the same
 * frame, timeout and exception chain a job gets, apart from the job's
 * own handler.
 *
 * One of the framework's own jobs is found by the key it is registered
 * under in the `FrameworkJobRegistry`, since the framework's classes are
 * not scanned, and is built through its framework factory. With no
 * scanned metadata to inject by, its `handle()` is called with nothing.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

const REPORT_FAILURE_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [ReportFailure],
    handler: MappedJobExceptionHandler,
};

/** What a framework job's factory gives it, standing in for the services a real one needs. */
class PruneTarget
{
    public constructor(public readonly connectionName: string) {}
}

/** One run of a framework job, as its handle() saw it. */
type FrameworkJobRun = {
    readonly target: PruneTarget;
    readonly handleArgumentCount: number;
    readonly context: JobContext;
    readonly frame: RequestScopeFrame | null;
};

/**
 * A framework job, declared outside the scanned tree as the framework's
 * own are, built only through the transient factory a suite registers.
 */
class PruneReportsJob extends Job<null>
{
    public static override readonly displayName: string = "PruneReportsJob";

    public static readonly runs: FrameworkJobRun[] = [];

    public static failure: Error | null = null;

    public constructor(private readonly target: PruneTarget)
    {
        super();
    }

    public async handle(...handleArguments: readonly unknown[]): Promise<void>
    {
        PruneReportsJob.runs.push({
            target: this.target,
            handleArgumentCount: handleArguments.length,
            context: this.context,
            frame: RequestScope.currentFrame(),
        });

        if (PruneReportsJob.failure !== null)
        {
            throw PruneReportsJob.failure;
        }
    }
}

/** A framework job whose handle() asks for a parameter no scanned metadata could supply. */
class ParameterisedFrameworkJob extends Job<null>
{
    public static override readonly displayName: string = "ParameterisedFrameworkJob";

    public async handle(context: JobContext): Promise<void>
    {
        context.set("ran", true);
    }
}

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

/** A published report's event, queued as a delivery to `NotifySubscribers`. */
function publishedReportEvent(): ReportPublishedEvent
{
    return new ReportPublishedEvent("report-7", Instant.fromIso("2026-11-10T08:30:00.123Z"));
}

function deliveryPayload(event: object, eventClassKey: string, eventName: string): JobPayloadValue
{
    return QueuedListenerPayload.encode(event, eventClassKey, eventName);
}

/** One attempt at a delivery to the listener `listenerName`, carrying `payload`. */
async function runDelivery(
    listenerName: string,
    payload: JobPayloadValue,
    overrides: JobAttemptRequestOverrides = {}
): Promise<JobAttemptResult>
{
    return await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf(listenerName), {
        kind: "listener",
        payload: payload,
        ...overrides,
    }));
}

/** A delivery of a published report to `NotifySubscribers`, with its event named by `eventClassKey`. */
function deliveryNaming(eventClassKey: string): JobPayloadValue
{
    return deliveryPayload(publishedReportEvent(), eventClassKey, "ReportPublishedEvent");
}

/** Records every delivery the listener receives, with the frame it ran in. */
function observeDeliveries(): { readonly call: ListenerCall; readonly frame: RequestScopeFrame | null }[]
{
    const deliveries: { readonly call: ListenerCall; readonly frame: RequestScopeFrame | null }[] = [];

    FixtureBehaviour.whenListenerHandles((call) =>
    {
        deliveries.push({ call: call, frame: RequestScope.currentFrame() });
    });

    return deliveries;
}

/** A container with `PruneReportsJob` registered as one of the framework's own jobs, and the key it is queued under. */
function containerWithFrameworkJob(): { readonly container: ServiceContainer; readonly frameworkJobs: FrameworkJobRegistry; readonly key: string }
{
    const container = fixtureTree.createContainer();
    const frameworkJobs = new FrameworkJobRegistry();

    container.registerFrameworkTransientFactory(PruneReportsJob, () => new PruneReportsJob(new PruneTarget("database")), "PruneReportsJob");

    return { container: container, frameworkJobs: frameworkJobs, key: frameworkJobs.register(container, PruneReportsJob, "PruneReportsJob") };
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
    PruneReportsJob.runs.length = 0;
    PruneReportsJob.failure = null;
});

afterEach(() =>
{
    FixtureBehaviour.reset();
    restoreLogger();
});

describe("a delivery to a queued listener", () =>
{
    test("the listener is built by the container and handed the event rebuilt from its fields, its class and getters intact, its constructor never run", async () =>
    {
        const deliveries = observeDeliveries();
        const queuedEvent = publishedReportEvent();

        const result = await runDelivery("NotifySubscribers", deliveryPayload(
            queuedEvent,
            fixtureTree.classKeyOf("ReportPublishedEvent"),
            "ReportPublishedEvent"
        ));

        expect(result.outcome).toBe("finished");
        expect(deliveries).toHaveLength(1);

        const { call } = deliveries[0] as { readonly call: ListenerCall };

        expect(call.listener).toBeInstanceOf(NotifySubscribers);
        expect(call.ledger).toBeInstanceOf(AttemptLedger);
        expect(call.event).toBeInstanceOf(ReportPublishedEvent);
        expect(call.event).not.toBe(queuedEvent);
        // A constructor run on the worker would have stamped a new id and time.
        expect(call.event.eventId).toBe(queuedEvent.eventId);
        expect(call.event.occurredAt.equals(queuedEvent.occurredAt)).toBe(true);
        expect(call.event.approvedAt).toBeInstanceOf(Instant);
        expect(call.event.approvedAt.equals(queuedEvent.approvedAt)).toBe(true);
        expect(call.event.reportId).toBe("report-7");
        expect(call.event.headline).toBe("Report report-7 was published");
    });

    test("it runs in a JOB frame of its own, its context named after the listener", async () =>
    {
        const deliveries = observeDeliveries();

        await runDelivery("NotifySubscribers", deliveryNaming(fixtureTree.classKeyOf("ReportPublishedEvent")), { jobId: "delivery-1" });

        const { frame } = deliveries[0] as { readonly frame: RequestScopeFrame | null };
        const context = frame?.channelContext as JobContext | undefined;

        expect(frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(frame?.parentFrame).toBeNull();
        expect([context?.jobName, context?.jobId]).toEqual(["NotifySubscribers", "delivery-1"]);
    });

    test("its failure goes to the kernel's mapped handler and the default, a listener having no handler of its own", async () =>
    {
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] });
        const jobNamesSeenByHandler: string[] = [];

        FixtureBehaviour.whenListenerHandles(() =>
        {
            throw new ReportFailure("the mail relay refused the message");
        });
        FixtureBehaviour.mappedHandlerBehaves({
            render: (_error, context) =>
            {
                jobNamesSeenByHandler.push(context.jobName);

                return null;
            },
        });

        const result = await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("NotifySubscribers"), {
            kind: "listener",
            payload: deliveryNaming(fixtureTree.classKeyOf("ReportPublishedEvent")),
            attempt: 1,
            maxAttempts: 3,
        }));
        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(result.outcome).toBe("retry");
        expect(jobNamesSeenByHandler).toEqual(["NotifySubscribers"]);
        expect(records.map((record) => [record.levelName, record.message, record.context["job"]])).toEqual([
            ["ERROR", "the mail relay refused the message", "NotifySubscribers"],
        ]);
    });
});

describe("a delivery whose classes cannot take part is a failed attempt, the listener never running", () =>
{
    test("a listener key naming a job class is refused as not-a-listener", async () =>
    {
        const deliveries = observeDeliveries();
        const result = await runDelivery("ProbeJob", deliveryNaming(fixtureTree.classKeyOf("ReportPublishedEvent")));
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect(result.outcome).toBe("retry");
        expect([refusal.reason, refusal.role, refusal.className]).toEqual(["not-a-listener", "listener", "ProbeJob"]);
        expect(deliveries).toEqual([]);
    });

    test("a listener class with no handle() is refused as not-a-listener", async () =>
    {
        const result = await runDelivery("UnfinishedListener", deliveryNaming(fixtureTree.classKeyOf("ReportPublishedEvent")));
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect([refusal.reason, refusal.className]).toEqual(["not-a-listener", "UnfinishedListener"]);
        expect(refusal.message).toContain("declares no handle() method");
    });

    test("an event key naming a class that is not an event is refused as not-an-event, naming the event's part, and the class is never built", async () =>
    {
        const deliveries = observeDeliveries();
        const result = await runDelivery("NotifySubscribers", deliveryNaming(fixtureTree.classKeyOf("ReportArchive")));
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect([refusal.reason, refusal.role, refusal.className]).toEqual(["not-an-event", "event", "ReportArchive"]);
        expect(ReportArchive.instancesMade).toBe(0);
        expect(deliveries).toEqual([]);
    });

    test("an event key naming a domain event is refused as not-an-event, since a domain event is never queued", async () =>
    {
        const deliveries = observeDeliveries();
        const drafted = new ReportDrafted("report-7");
        const result = await runDelivery("NotifySubscribers", deliveryPayload(drafted, fixtureTree.classKeyOf("ReportDrafted"), "ReportDrafted"));
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect([refusal.reason, refusal.className]).toEqual(["not-an-event", "ReportDrafted"]);
        expect(refusal.message).toContain("only an application event is queued for a listener");
        expect(deliveries).toEqual([]);
    });

    test("a listener key this process does not know is JobClassNotFoundError for a listener", async () =>
    {
        const missingKey = "modules/Reports/Application/Listeners/RetiredListener.ts#RetiredListener";
        const result = await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(JobKernelHarness.attemptAt(missingKey, {
            kind: "listener",
            payload: deliveryNaming(fixtureTree.classKeyOf("ReportPublishedEvent")),
        }));
        const notFound = JobKernelHarness.errorOf(result, JobClassNotFoundError);

        expect([notFound.role, notFound.classKey]).toEqual(["listener", missingKey]);
        expect(notFound.message).toContain("No queued listener class is known");
    });

    test("an event key this process does not know is JobClassNotFoundError for an event", async () =>
    {
        const missingKey = "modules/Reports/Application/Events/RetiredEvent.ts#RetiredEvent";
        const result = await runDelivery("NotifySubscribers", deliveryNaming(missingKey));
        const notFound = JobKernelHarness.errorOf(result, JobClassNotFoundError);

        expect([notFound.role, notFound.classKey]).toEqual(["event", missingKey]);
        expect(notFound.message).toContain("No event class is known");
    });

    test("a delivery of the wrong shape is refused as a malformed event", async () =>
    {
        for (const malformedPayload of [null, "an event", [], { event: 7, fields: {} }, { event: "a#B" }, { fields: {} }] as const)
        {
            const result = await runDelivery("NotifySubscribers", malformedPayload);

            expect(JobKernelHarness.errorOf(result, JobPayloadError).reason).toBe("malformed-event");
        }
    });

    test("the listener is checked before its delivery is read, so a class that is not a listener is named even beside a malformed delivery", async () =>
    {
        const result = await runDelivery("ProbeJob", "not a delivery");

        expect(JobKernelHarness.errorOf(result, InvalidJobClassError).reason).toBe("not-a-listener");
    });

    test("on the last attempt a refused delivery fails", async () =>
    {
        const result = await runDelivery("UnfinishedListener", deliveryNaming(fixtureTree.classKeyOf("ReportPublishedEvent")), {
            attempt: 3,
            maxAttempts: 3,
        });

        expect(result.outcome).toBe("failed");
    });
});

describe("one of the framework's own jobs", () =>
{
    test("is built through its transient factory, found by the key it is registered under, and its handle() is called with nothing", async () =>
    {
        const { container, frameworkJobs, key } = containerWithFrameworkJob();

        const result = await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }).runAttempt(JobKernelHarness.attemptAt(key, { kind: "framework" }));

        expect(key).toBe("voltis#PruneReportsJob");
        expect(result.outcome).toBe("finished");
        expect(PruneReportsJob.runs).toHaveLength(1);

        const run = PruneReportsJob.runs[0] as FrameworkJobRun;

        expect(run.target.connectionName).toBe("database");
        expect(run.handleArgumentCount).toBe(0);
        expect(run.context.jobName).toBe("PruneReportsJob");
        expect(run.frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(run.frame?.channelContext).toBe(run.context);
    });

    test("each attempt builds a fresh instance through the factory", async () =>
    {
        const { container, frameworkJobs, key } = containerWithFrameworkJob();
        const kernel = JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs });

        await kernel.runAttempt(JobKernelHarness.attemptAt(key, { kind: "framework" }));
        await kernel.runAttempt(JobKernelHarness.attemptAt(key, { kind: "framework" }));

        const [first, second] = PruneReportsJob.runs as [FrameworkJobRun, FrameworkJobRun];

        expect(first.target).not.toBe(second.target);
        expect(first.context).not.toBe(second.context);
    });

    test("its failure goes through the same chain: the kernel's mapped handler decides it", async () =>
    {
        const { container, frameworkJobs, key } = containerWithFrameworkJob();

        PruneReportsJob.failure = new ReportFailure("the history table was locked");
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.fail() });

        const result = await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs, exceptionHandlers: [REPORT_FAILURE_MAPPING] }).runAttempt(
            JobKernelHarness.attemptAt(key, { kind: "framework", attempt: 1, maxAttempts: 3 })
        );

        expect(result.outcome).toBe("failed");
        expect(JobKernelHarness.errorOf(result, ReportFailure).message).toBe("the history table was locked");
    });

    test("whose handle() asks for a parameter fails its attempt, since a framework class has no scanned metadata to inject it by", async () =>
    {
        const container = fixtureTree.createContainer();
        const frameworkJobs = new FrameworkJobRegistry();

        container.registerFrameworkTransientFactory(ParameterisedFrameworkJob, () => new ParameterisedFrameworkJob(), "ParameterisedFrameworkJob");

        const key = frameworkJobs.register(container, ParameterisedFrameworkJob, "ParameterisedFrameworkJob");
        const result = await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }).runAttempt(JobKernelHarness.attemptAt(key, { kind: "framework" }));
        const refusal = JobKernelHarness.errorOf(result, InvalidJobClassError);

        expect([refusal.reason, refusal.className]).toEqual(["unreadable-handle-parameters", "ParameterisedFrameworkJob"]);
    });

    test("a framework key this process has not registered is JobClassNotFoundError, a failed attempt that retries, as a rolling deploy needs", async () =>
    {
        const { container, frameworkJobs } = containerWithFrameworkJob();

        const result = await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }).runAttempt(
            JobKernelHarness.attemptAt("voltis#ArchiveReportsJob", { kind: "framework", attempt: 1, maxAttempts: 3 })
        );
        const notFound = JobKernelHarness.errorOf(result, JobClassNotFoundError);

        expect(result.outcome).toBe("retry");
        expect([notFound.classKey, notFound.role]).toEqual(["voltis#ArchiveReportsJob", "job"]);
        expect(PruneReportsJob.runs).toEqual([]);
    });

    test("the kind decides where a key is looked up: a framework key is never looked for among the scanned classes, nor a class key in the registry", async () =>
    {
        const { container, frameworkJobs, key } = containerWithFrameworkJob();
        const kernel = JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs });
        let probeJobRan = false;

        FixtureBehaviour.whenHandled(() =>
        {
            probeJobRan = true;
        });

        const classKeyAsFramework = await kernel.runAttempt(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), { kind: "framework" })
        );
        const frameworkKeyAsJob = await kernel.runAttempt(JobKernelHarness.attemptAt(key, { kind: "job" }));

        expect(JobKernelHarness.errorOf(classKeyAsFramework, JobClassNotFoundError).classKey).toBe(fixtureTree.classKeyOf("ProbeJob"));
        expect(JobKernelHarness.errorOf(frameworkKeyAsJob, JobClassNotFoundError).classKey).toBe(key);
        expect(probeJobRan).toBe(false);
        expect(PruneReportsJob.runs).toEqual([]);
    });
});
