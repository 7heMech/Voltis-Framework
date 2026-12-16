import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";

import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { JobExceptionHandlerMapping } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { JobContext } from "#voltis/modules/Job/JobContext";
import { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import { JobPayloadCodec } from "#voltis/modules/Job/Payload/JobPayloadCodec";
import type { JobAttemptRequest } from "#voltis/modules/Job/Types/JobAttemptRequest";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { StoreDisposalRecorder } from "#voltis/modules/Testing/Internal/Container/StoreDisposalRecorder";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    enableRequestIdsOnTestLogger,
    installCapturingLogger,
    recordsCapturedOnChannel,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { ReportFailure } from "../fixtures/queued-work-app/modules/Reports/Application/Exceptions/ReportFailure";
import { MappedJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/MappedJobExceptionHandler";
import { ProbeJob } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/ProbeJob";
import { AttemptLedger } from "../fixtures/queued-work-app/modules/Reports/Application/Services/AttemptLedger";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";
import type { HandleCall } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";

/**
 * Each attempt is a request of its own: a `JOB` frame with no parent,
 * carrying the attempt's `JobContext`, over a fresh store the kernel
 * disposes with how the attempt ended, so the attempt gets its own unit
 * of work, its own request-scoped services and the request-end work that
 * hangs off the store. It runs in the clean async context the kernel
 * captured when it was built, so a job run by the sync driver inside a
 * request inherits neither that request, its transaction nor its
 * request id, and its log lines carry its own job id.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

const REPORT_FAILURE_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [ReportFailure],
    handler: MappedJobExceptionHandler,
};

/** What a case saw from inside one attempt's handle(). */
type ObservedAttempt = {
    readonly call: HandleCall;
    readonly frame: RequestScopeFrame | null;
    readonly liveFrameCount: number;
};

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

function probeJobRequest(overrides: JobAttemptRequestOverrides = {}): JobAttemptRequest
{
    return JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), overrides);
}

/** Records, from inside each handle(), the call and the frame it ran in. */
function observeEachAttempt(): ObservedAttempt[]
{
    const observed: ObservedAttempt[] = [];

    FixtureBehaviour.whenHandled((call) =>
    {
        observed.push({ call: call, frame: RequestScope.currentFrame(), liveFrameCount: RequestScope.liveFrameChain().length });
    });

    return observed;
}

function onlyObservation(observed: readonly ObservedAttempt[]): ObservedAttempt
{
    expect(observed).toHaveLength(1);

    return observed[0] as ObservedAttempt;
}

/**
 * Runs `work` with the own name of each of `constructors` set to
 * `mangledName`, as a minifier renames classes, putting every name back
 * afterwards.
 */
async function withMangledName<ResultType>(
    constructors: readonly ServiceConstructor[],
    mangledName: string,
    work: () => Promise<ResultType>
): Promise<ResultType>
{
    const originalDescriptors = constructors.map((constructor) => Object.getOwnPropertyDescriptor(constructor, "name"));

    for (const constructor of constructors)
    {
        Object.defineProperty(constructor, "name", { value: mangledName, configurable: true });
    }

    try
    {
        return await work();
    }
    finally
    {
        constructors.forEach((constructor, position) =>
        {
            const originalDescriptor = originalDescriptors[position];

            if (originalDescriptor !== undefined)
            {
                Object.defineProperty(constructor, "name", originalDescriptor);
            }
        });
    }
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

describe("the attempt's frame", () =>
{
    test("handle() runs in a JOB frame with no parent, whose channel context is the job's own context, given to handle() as well", async () =>
    {
        const observed = observeEachAttempt();

        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(probeJobRequest());

        const { call, frame, liveFrameCount } = onlyObservation(observed);

        expect(frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(frame?.parentFrame).toBeNull();
        expect(liveFrameCount).toBe(1);
        expect(call.context).toBeInstanceOf(JobContext);
        expect(frame?.channelContext).toBe(call.context);
        expect(call.parameterContext).toBe(call.context);
    });

    test("an attempt run from inside a request is a request of its own: that request's frame is not its parent, and its store is not the job's", async () =>
    {
        const observed = observeEachAttempt();
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer());
        const caller: { frame: RequestScopeFrame | null } = { frame: null };

        await runInTestRequestScope(async () =>
        {
            caller.frame = RequestScope.currentFrame();
            await kernel.runAttempt(probeJobRequest());
        });

        const { frame, liveFrameCount } = onlyObservation(observed);

        expect(caller.frame).not.toBeNull();
        expect(frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(frame?.parentFrame).toBeNull();
        expect(liveFrameCount).toBe(1);
        expect(frame?.requestScopedInstanceStore).not.toBe(caller.frame?.requestScopedInstanceStore);
    });

    test("a kernel built inside a request scope still opens each attempt's frame with no parent: the frame it captured is not the attempt's request", async () =>
    {
        const observed = observeEachAttempt();
        const kernel = runInTestRequestScope(() => JobKernelHarness.kernelOver(fixtureTree.createContainer()));

        await kernel.runAttempt(probeJobRequest());

        const { frame, liveFrameCount } = onlyObservation(observed);

        expect(frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(frame?.parentFrame).toBeNull();
        expect(liveFrameCount).toBe(1);
    });

    test("an attempt run from inside another job's handle(), as the sync driver runs one, is a request of its own, and the outer job's frame is its own again once it returns", async () =>
    {
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer());
        const framesSeen: {
            readonly label: string;
            readonly frame: RequestScopeFrame | null;
            readonly jobId: string;
            readonly storeDisposed: boolean | undefined;
        }[] = [];

        FixtureBehaviour.whenHandled(async (call) =>
        {
            const startedIn = RequestScope.currentFrame();

            framesSeen.push({ label: "started", frame: startedIn, jobId: call.context.jobId, storeDisposed: startedIn?.requestScopedInstanceStore.isDisposed });

            if (call.context.jobId === "outer-job")
            {
                await kernel.runAttempt(probeJobRequest({ jobId: "inner-job" }));

                const resumedIn = RequestScope.currentFrame();

                framesSeen.push({
                    label: "after the inner job",
                    frame: resumedIn,
                    jobId: call.context.jobId,
                    storeDisposed: resumedIn?.requestScopedInstanceStore.isDisposed,
                });
            }
        });

        await kernel.runAttempt(probeJobRequest({ jobId: "outer-job" }));

        const [outerStart, innerStart, outerAfter] = framesSeen;

        expect(framesSeen.map((seen) => [seen.label, seen.jobId])).toEqual([
            ["started", "outer-job"],
            ["started", "inner-job"],
            ["after the inner job", "outer-job"],
        ]);
        expect(innerStart?.frame?.parentFrame).toBeNull();
        expect(innerStart?.frame).not.toBe(outerStart?.frame);
        expect(outerAfter?.frame).toBe(outerStart?.frame);
        // The inner attempt disposed its own store, never the outer job's.
        expect(outerAfter?.storeDisposed).toBe(false);
    });

    test("two attempts running at once on one kernel each keep to their own frame, context and request id", async () =>
    {
        enableRequestIdsOnTestLogger();

        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer());
        const bothStarted = { count: 0, resolvers: Promise.withResolvers<void>() };
        const seenAfterInterleaving: { readonly jobId: string; readonly contextJobId: string | undefined; readonly requestId: string | null }[] = [];

        FixtureBehaviour.whenHandled(async (call) =>
        {
            bothStarted.count += 1;

            if (bothStarted.count === 2)
            {
                bothStarted.resolvers.resolve();
            }

            // Each attempt reads its scope only once the other has started.
            await bothStarted.resolvers.promise;

            const frameContext = RequestScope.currentFrame()?.channelContext as JobContext | undefined;

            seenAfterInterleaving.push({ jobId: call.context.jobId, contextJobId: frameContext?.jobId, requestId: log().currentRequestId() });
        });

        await Promise.all([
            kernel.runAttempt(probeJobRequest({ jobId: "first-job" })),
            kernel.runAttempt(probeJobRequest({ jobId: "second-job" })),
        ]);

        expect([...seenAfterInterleaving].sort((left, right) => left.jobId.localeCompare(right.jobId))).toEqual([
            { jobId: "first-job", contextJobId: "first-job", requestId: "first-job" },
            { jobId: "second-job", contextJobId: "second-job", requestId: "second-job" },
        ]);
    });

    test("each attempt has a fresh store, so a request-scoped service is shared within one attempt and never across two", async () =>
    {
        const container = fixtureTree.createContainer();
        const observed = observeEachAttempt();
        const kernel = JobKernelHarness.kernelOver(container);

        container.requestScoped(AttemptLedger, AttemptLedger);

        await kernel.runAttempt(probeJobRequest());
        await kernel.runAttempt(probeJobRequest());

        expect(observed).toHaveLength(2);

        const [first, second] = observed as [ObservedAttempt, ObservedAttempt];

        expect(first.call.constructorLedger).toBe(first.call.parameterLedger);
        expect(second.call.constructorLedger).toBe(second.call.parameterLedger);
        expect(first.call.constructorLedger).not.toBe(second.call.constructorLedger);
        expect(first.frame?.requestScopedInstanceStore).not.toBe(second.frame?.requestScopedInstanceStore);
        expect(first.call.job).not.toBe(second.call.job);
    });
});

describe("the attempt's JobContext", () =>
{
    test("carries the attempt as the request states it, the job named after its class", async () =>
    {
        const observed = observeEachAttempt();
        const queuedAt = Instant.fromIso("2026-11-09T22:15:00.000Z");

        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(probeJobRequest({
            jobId: "0193a7f0-0000-7000-8000-000000000001",
            attempt: 2,
            maxAttempts: 5,
            queue: "reports",
            connection: "analytics",
            queuedAt: queuedAt,
            previousErrorMessage: "the ledger was unreachable",
        }));

        const { context } = onlyObservation(observed).call;

        expect({
            jobName: context.jobName,
            jobId: context.jobId,
            attempt: context.attempt,
            maxAttempts: context.maxAttempts,
            queue: context.queue,
            connection: context.connection,
            previousErrorMessage: context.previousErrorMessage,
            signalAborted: context.signal.aborted,
        }).toEqual({
            jobName: "ProbeJob",
            jobId: "0193a7f0-0000-7000-8000-000000000001",
            attempt: 2,
            maxAttempts: 5,
            queue: "reports",
            connection: "analytics",
            previousErrorMessage: "the ledger was unreachable",
            signalAborted: false,
        });
        expect(context.queuedAt).toBe(queuedAt);
    });

    test("a first attempt carries no previous error", async () =>
    {
        const observed = observeEachAttempt();

        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(probeJobRequest());

        expect(onlyObservation(observed).call.context.previousErrorMessage).toBeNull();
    });

    test("the payload reaches the job decoded, a temporal value rebuilt as one", async () =>
    {
        const observed = observeEachAttempt();
        const since = Instant.fromIso("2026-11-01T00:00:00.000Z");

        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runAttempt(probeJobRequest({
            payload: JobPayloadCodec.encode({ label: "monthly", since: since }),
        }));

        const payload = onlyObservation(observed).call.payload as { readonly label: string; readonly since: unknown };

        expect(payload.label).toBe("monthly");
        expect(payload.since).toBeInstanceOf(Instant);
        expect((payload.since as Instant).equals(since)).toBe(true);
    });

    test("a minified build, where unrelated classes can share one mangled name, still names the job after its class and injects its handle()", async () =>
    {
        // A production build finds classes by identity through its
        // compiled registry; the job's name is read from its class key.
        const container = fixtureTree.createContainer({
            compiledClassRegistry: fixtureTree.compiledClassRegistryFor(new Map<string, ServiceConstructor>([
                ["ProbeJob", ProbeJob],
                ["AttemptLedger", AttemptLedger],
            ])),
        });
        const observed: ObservedAttempt[] = [];

        FixtureBehaviour.whenHandled((call) =>
        {
            observed.push({ call: call, frame: RequestScope.currentFrame(), liveFrameCount: RequestScope.liveFrameChain().length });

            throw new ReportFailure("the ledger was unreachable");
        });

        const result = await withMangledName([ProbeJob, AttemptLedger], "a", async () =>
            await JobKernelHarness.kernelOver(container).runAttempt(probeJobRequest())
        );

        const { call } = onlyObservation(observed);
        const failureEntry = (await recordsCapturedOnChannel(logTransport, "Queue"))[0];

        expect(result.outcome).toBe("retry");
        expect(call.context.jobName).toBe("ProbeJob");
        expect(call.parameterLedger).toBeInstanceOf(AttemptLedger);
        expect(call.constructorLedger).toBeInstanceOf(AttemptLedger);
        expect(failureEntry?.context["job"]).toBe("ProbeJob");
    });

    test("its state map is the attempt's own, shared by the job and its exception handlers, and empty on the next attempt", async () =>
    {
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] });
        const stagesSeenByHandler: unknown[] = [];
        const stagesSeenAtStart: boolean[] = [];

        FixtureBehaviour.whenHandled((call) =>
        {
            stagesSeenAtStart.push(call.context.has("stage"));
            call.context.set("stage", "rendering");

            throw new ReportFailure("the renderer gave out");
        });
        FixtureBehaviour.mappedHandlerBehaves({
            render: (_error, context) =>
            {
                stagesSeenByHandler.push(context.get<string>("stage"));

                return JobOutcome.retry();
            },
        });

        await kernel.runAttempt(probeJobRequest({ attempt: 1 }));
        await kernel.runAttempt(probeJobRequest({ attempt: 2 }));

        expect(stagesSeenByHandler).toEqual(["rendering", "rendering"]);
        expect(stagesSeenAtStart).toEqual([false, false]);
    });
});

describe("how the attempt's scope ends", () =>
{
    test("a job that returns ends its scope completed, the one store disposed once", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);

        await JobKernelHarness.kernelOver(container).runAttempt(probeJobRequest());

        expect(disposals.storesCreated).toBe(1);
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "completed" }]);
    });

    test("a job that throws ends its scope failed, as having thrown, whatever its handlers decided", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);

        FixtureBehaviour.whenHandled(() =>
        {
            throw new ReportFailure("the report was withdrawn");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.drop() });

        const result = await JobKernelHarness.kernelOver(container, { exceptionHandlers: [REPORT_FAILURE_MAPPING] }).runAttempt(probeJobRequest());

        expect(result.outcome).toBe("dropped");
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("a class this process cannot find ends the scope failed, as having thrown", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);

        await JobKernelHarness.kernelOver(container).runAttempt(JobKernelHarness.attemptAt("modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob"));

        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("a job that passes its timeout ends its scope failed, as timed out", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const jobReleased = Promise.withResolvers<void>();

        FixtureBehaviour.whenHandled(async () =>
        {
            await jobReleased.promise;
        });

        const result = await JobKernelHarness.kernelOver(container).runAttempt(probeJobRequest({ timeoutMs: 15 }));

        jobReleased.resolve();
        await JobKernelHarness.unsettledWorkOf(result);

        // The attempt's scope ends first, at its timeout, while the job's
        // code still runs; the exception chain's own scope ends after it.
        expect(disposals.disposedOutcomes).toEqual([
            { outcome: "failed", reason: "timed-out" },
            { outcome: "completed" },
        ]);
    });

    test("an attempt stopped from outside ends its scope failed, as cut off by a shutdown, before its work starts or while it runs", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const kernel = JobKernelHarness.kernelOver(container);
        const stoppedBefore = new AbortController();
        const stoppedDuring = new AbortController();
        const jobStarted = Promise.withResolvers<void>();
        const jobReleased = Promise.withResolvers<void>();

        stoppedBefore.abort();
        await kernel.runAttempt(probeJobRequest({ abortSignal: stoppedBefore.signal }));

        FixtureBehaviour.whenHandled(async () =>
        {
            jobStarted.resolve();
            await jobReleased.promise;
        });

        const pendingResult = kernel.runAttempt(probeJobRequest({ abortSignal: stoppedDuring.signal }));

        await jobStarted.promise;
        stoppedDuring.abort();

        const result = await pendingResult;

        jobReleased.resolve();
        await JobKernelHarness.unsettledWorkOf(result);

        expect(disposals.disposedOutcomes).toEqual([
            { outcome: "failed", reason: "shutdown" },
            { outcome: "failed", reason: "shutdown" },
        ]);
    });

    test("the store is still live while the exception chain runs, so a handler works in the attempt's own scope, and is disposed once the attempt resolves", async () =>
    {
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] });
        const seen: {
            jobStore: RequestScopedInstanceStore | null;
            handlerStore: RequestScopedInstanceStore | null;
            disposedWhileHandlerRan: boolean | null;
        } = { jobStore: null, handlerStore: null, disposedWhileHandlerRan: null };

        FixtureBehaviour.whenHandled(() =>
        {
            seen.jobStore = RequestScope.currentFrame()?.requestScopedInstanceStore ?? null;

            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({
            render: () =>
            {
                seen.handlerStore = RequestScope.currentFrame()?.requestScopedInstanceStore ?? null;
                seen.disposedWhileHandlerRan = seen.handlerStore?.isDisposed ?? null;

                return null;
            },
        });

        await kernel.runAttempt(probeJobRequest());

        expect(seen.jobStore).not.toBeNull();
        expect(seen.handlerStore).toBe(seen.jobStore);
        expect(seen.disposedWhileHandlerRan).toBe(false);
        expect(seen.jobStore?.isDisposed).toBe(true);
    });
});

describe("the clean async context", () =>
{
    test("a store the caller's code set is not seen by the job: the attempt runs in the context the kernel captured when it was built", async () =>
    {
        const callerStorage = new AsyncLocalStorage<string>();
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer());
        const storesSeen: (string | undefined)[] = [];

        FixtureBehaviour.whenHandled(() =>
        {
            storesSeen.push(callerStorage.getStore());
        });

        await callerStorage.run("the HTTP request that queued it", async () => await kernel.runAttempt(probeJobRequest()));

        expect(storesSeen).toEqual([undefined]);
    });

    test("a kernel built inside a store keeps that store for every attempt, since the context is captured when the kernel is built", async () =>
    {
        // Why the kernel is built at boot, outside every async store.
        const bootStorage = new AsyncLocalStorage<string>();
        const kernel = bootStorage.run("boot", () => JobKernelHarness.kernelOver(fixtureTree.createContainer()));
        const storesSeen: (string | undefined)[] = [];

        FixtureBehaviour.whenHandled(() =>
        {
            storesSeen.push(bootStorage.getStore());
        });

        await kernel.runAttempt(probeJobRequest());

        expect(storesSeen).toEqual(["boot"]);
    });

    test("a caller's enterAttemptContext wraps the whole attempt inside the clean context, so the job and its handlers see what it carries across", async () =>
    {
        const callerStorage = new AsyncLocalStorage<string>();
        const carriedStorage = new AsyncLocalStorage<string>();
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: [REPORT_FAILURE_MAPPING] });
        const seenByJob: (string | undefined)[] = [];
        const seenByHandler: (string | undefined)[] = [];
        let wrapperCalls = 0;

        FixtureBehaviour.whenHandled(() =>
        {
            seenByJob.push(carriedStorage.getStore(), callerStorage.getStore());

            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({
            render: () =>
            {
                seenByHandler.push(carriedStorage.getStore());

                return null;
            },
        });

        await callerStorage.run("the caller's own context", async () => await kernel.runAttempt(probeJobRequest({
            enterAttemptContext: async (work) =>
            {
                wrapperCalls += 1;

                return await carriedStorage.run("a sync job chain three deep", work);
            },
        })));

        expect(wrapperCalls).toBe(1);
        expect(seenByJob).toEqual(["a sync job chain three deep", undefined]);
        expect(seenByHandler).toEqual(["a sync job chain three deep"]);
    });

    test("the attempt's log lines carry its job id as their request id, the caller's own id restored once it ends", async () =>
    {
        enableRequestIdsOnTestLogger();

        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer());
        const requestIdsSeen: (string | null)[] = [];
        const afterAttempt: { requestId: string | null } = { requestId: null };

        FixtureBehaviour.whenHandled(() =>
        {
            requestIdsSeen.push(log().currentRequestId());
            log().channel("Reports").info("rendering the report");

            throw new ReportFailure("the renderer gave out");
        });

        await log().runWithRequestId("the caller's request", async () =>
        {
            await kernel.runAttempt(probeJobRequest({ jobId: "0193a7f0-0000-7000-8000-00000000000a" }));
            afterAttempt.requestId = log().currentRequestId();
        });

        const jobLine = (await recordsCapturedOnChannel(logTransport, "Reports"))[0];
        const failureEntry = (await recordsCapturedOnChannel(logTransport, "Queue"))[0];

        expect(requestIdsSeen).toEqual(["0193a7f0-0000-7000-8000-00000000000a"]);
        expect(jobLine?.extra["requestId"]).toBe("0193a7f0-0000-7000-8000-00000000000a");
        expect(failureEntry?.extra["requestId"]).toBe("0193a7f0-0000-7000-8000-00000000000a");
        expect(afterAttempt.requestId).toBe("the caller's request");
    });
});
