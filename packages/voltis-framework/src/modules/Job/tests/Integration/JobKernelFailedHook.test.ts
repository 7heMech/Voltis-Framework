import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";

import { Job } from "@voltis/modules/Application/Job";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobKernel } from "@voltis/modules/Job/JobKernel";
import { JobPayloadCodec } from "@voltis/modules/Job/Payload/JobPayloadCodec";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { StoreDisposalRecorder } from "@voltis/modules/Testing/Internal/Container/StoreDisposalRecorder";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    enableRequestIdsOnTestLogger,
    installCapturingLogger,
    recordsCapturedOnChannel,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { TimerRecorder } from "@voltis/modules/Testing/Internal/Timers/TimerRecorder";
import { ReportFailure } from "../fixtures/queued-work-app/modules/Reports/Application/Exceptions/ReportFailure";
import { ProbeJob } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/ProbeJob";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";
import type { FailedHookCall } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";

/**
 * `runFailedHook()` runs a job's `failed()` once the job has failed and
 * will not be retried. The failed attempt's scope has ended, and after a
 * crash there was none, so the hook runs on a fresh instance in a scope
 * of its own, bounded by the job's timeout, or by the kernel's default
 * when the job has none. The failure it follows already stands: the
 * hook's own failure is logged and changes nothing, so it never rejects.
 * With no class or payload to give it, it is skipped and that is logged.
 * A queued listener has no hook.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

const SHORT_TIMEOUT_MS = 20;

/** What a case saw from inside one run of the hook. */
type ObservedHook = {
    readonly call: FailedHookCall;
    readonly frame: RequestScopeFrame | null;
};

/** What every line the job runtime logs names beside the job: its attempt, where it was queued, and its worker. */
const HOOK_ATTEMPT_FIELDS = {
    attempt: 3,
    maxAttempts: 3,
    queue: "default",
    connection: "database",
    worker: JobKernelHarness.DEFAULT_WORKER_ID,
} as const;

/** A framework job with a hook, declared outside the scanned tree as the framework's own are. */
class PruneReportsJob extends Job<null>
{
    public static override readonly displayName: string = "PruneReportsJob";

    public static readonly hookErrors: unknown[] = [];

    public async handle(): Promise<void>
    {
        throw new ReportFailure("the history table was locked");
    }

    public override async failed(error: unknown): Promise<void>
    {
        PruneReportsJob.hookErrors.push(error);
    }
}

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};
let timerRecorder: TimerRecorder | null = null;

function probeJobRequest(overrides: JobAttemptRequestOverrides = {}): JobAttemptRequest
{
    return JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), { attempt: 3, maxAttempts: 3, ...overrides });
}

/** Records every run of the fixture job's hook, with the frame it ran in. */
function observeHooks(): ObservedHook[]
{
    const observed: ObservedHook[] = [];

    FixtureBehaviour.whenFailedHookRuns((call) =>
    {
        observed.push({ call: call, frame: RequestScope.currentFrame() });
    });

    return observed;
}

/** Sets the hook to wait until the case releases it, ignoring its signal; the hook's context is kept for the case. */
function holdTheHookUntilReleased(): { readonly release: () => void; readonly started: Promise<FailedHookCall> }
{
    const hookStarted = Promise.withResolvers<FailedHookCall>();
    const hookReleased = Promise.withResolvers<void>();

    FixtureBehaviour.whenFailedHookRuns(async (call) =>
    {
        hookStarted.resolve(call);
        await hookReleased.promise;
    });

    return { release: () => hookReleased.resolve(), started: hookStarted.promise };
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
    PruneReportsJob.hookErrors.length = 0;
});

afterEach(() =>
{
    timerRecorder?.restore();
    timerRecorder = null;
    FixtureBehaviour.reset();
    restoreLogger();
});

describe("a job's failed() hook", () =>
{
    test("runs on a fresh instance in a fresh JOB scope of its own, with a fresh context for the same attempt, the payload and the very error it follows", async () =>
    {
        const container = fixtureTree.createContainer();
        const kernel = JobKernelHarness.kernelOver(container);
        const request = probeJobRequest({ jobId: "job-hook", payload: JobPayloadCodec.encode({ label: "nightly" }) });
        const failure = new ReportFailure("the ledger was unreachable");
        const attempt: { job: object | null; store: RequestScopedInstanceStore | null; context: object | null } = {
            job: null,
            store: null,
            context: null,
        };

        FixtureBehaviour.whenHandled((call) =>
        {
            attempt.job = call.job;
            attempt.context = call.context;
            attempt.store = RequestScope.currentFrame()?.requestScopedInstanceStore ?? null;

            throw failure;
        });

        const observed = observeHooks();
        const result = await kernel.runAttempt(request);

        expect(result.outcome).toBe("failed");

        await kernel.runFailedHook(request, failure);

        expect(observed).toHaveLength(1);

        const { call, frame } = observed[0] as ObservedHook;

        expect(call.job).toBeInstanceOf(ProbeJob);
        expect(attempt.job).not.toBeNull();
        expect(call.job).not.toBe(attempt.job);
        expect(frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(frame?.parentFrame).toBeNull();
        expect(frame?.channelContext).toBe(call.context);
        expect(attempt.store).not.toBeNull();
        expect(frame?.requestScopedInstanceStore).not.toBe(attempt.store);
        expect(call.error).toBe(failure);
        expect(call.payload).toEqual({ label: "nightly" });
        expect(attempt.context).not.toBeNull();
        expect(call.context).not.toBe(attempt.context);
        expect([call.context.jobName, call.context.jobId, call.context.attempt]).toEqual(["ProbeJob", "job-hook", 3]);
    });

    test("that returns ends its scope completed and logs nothing", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);

        observeHooks();
        await JobKernelHarness.kernelOver(container).runFailedHook(probeJobRequest(), new ReportFailure("the ledger was unreachable"));

        expect(disposals.storesCreated).toBe(1);
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "completed" }]);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("that throws is logged, naming the job, and changes nothing: runFailedHook() still resolves", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const hookFailure = new Error("the alert could not be sent");

        FixtureBehaviour.whenFailedHookRuns(() =>
        {
            throw hookFailure;
        });

        await JobKernelHarness.kernelOver(container).runFailedHook(probeJobRequest({ jobId: "job-hook-throws" }), new ReportFailure("the ledger was unreachable"));

        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["ERROR", "A failed job's failed() hook threw. The job's failure stands.", {
                job: "ProbeJob",
                jobId: "job-hook-throws",
                ...HOOK_ATTEMPT_FIELDS,
                error: "the alert could not be sent",
                stack: hookFailure.stack,
            }],
        ]);
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("is bounded by the job's timeout: one that outlives it is left running, logged, and its signal aborted with the timeout's error", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const hook = holdTheHookUntilReleased();

        await JobKernelHarness.kernelOver(container).runFailedHook(
            probeJobRequest({ jobId: "job-hook-slow", timeoutMs: SHORT_TIMEOUT_MS }),
            new ReportFailure("the ledger was unreachable")
        );

        const hookCall = await hook.started;

        hook.release();

        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["ERROR", "A failed job's failed() hook passed its timeout. The job's failure stands.", {
                job: "ProbeJob",
                jobId: "job-hook-slow",
                ...HOOK_ATTEMPT_FIELDS,
            }],
        ]);
        expect(hookCall.context.signal.aborted).toBe(true);
        expect(hookCall.context.signal.reason).toBeInstanceOf(JobTimedOutError);
        expect((hookCall.context.signal.reason as JobTimedOutError).timeoutMs).toBe(SHORT_TIMEOUT_MS);
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "timed-out" }]);
    });

    test("of a job with no timeout is bounded by DEFAULT_FAILED_HOOK_TIMEOUT_MS, with one timer that does not hold the process open", async () =>
    {
        // The minute-long timer is armed for real, but fires after fifty milliseconds.
        const recorder = TimerRecorder.install({
            shortenedDelays: new Map([[JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS, 50]]),
        });
        const hookReleased = Promise.withResolvers<void>();
        const whileTheHookRan: { timerCount: number | null; timerHoldsProcess: boolean | null; signal: AbortSignal | null } = {
            timerCount: null,
            timerHoldsProcess: null,
            signal: null,
        };

        timerRecorder = recorder;
        FixtureBehaviour.whenFailedHookRuns(async (call) =>
        {
            // Read while the timer is armed: a timer that has fired or been cleared holds nothing.
            whileTheHookRan.timerCount = recorder.timersArmedFor(JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS).length;
            whileTheHookRan.timerHoldsProcess = recorder.timersArmedFor(JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS)[0]?.handle.hasRef() ?? null;
            whileTheHookRan.signal = call.context.signal;
            await hookReleased.promise;
        });

        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runFailedHook(
            probeJobRequest({ timeoutMs: null }),
            new ReportFailure("the ledger was unreachable")
        );
        hookReleased.resolve();

        expect(JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS).toBe(60_000);
        expect([whileTheHookRan.timerCount, whileTheHookRan.timerHoldsProcess]).toEqual([1, false]);
        expect((whileTheHookRan.signal?.reason as JobTimedOutError | undefined)?.timeoutMs).toBe(JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS);
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => record.message)).toEqual([
            "A failed job's failed() hook passed its timeout. The job's failure stands.",
        ]);
    });

    test("stopped from outside while it runs is logged as interrupted, and its scope ends as cut off by a shutdown", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const outside = new AbortController();
        const hook = holdTheHookUntilReleased();

        const pendingHook = JobKernelHarness.kernelOver(container).runFailedHook(
            probeJobRequest({ jobId: "job-hook-stopped", abortSignal: outside.signal }),
            new ReportFailure("the ledger was unreachable")
        );

        await hook.started;
        outside.abort();
        await pendingHook;
        hook.release();

        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["WARN", "A failed job's failed() hook was interrupted. The job's failure stands.", {
                job: "ProbeJob",
                jobId: "job-hook-stopped",
                ...HOOK_ATTEMPT_FIELDS,
            }],
        ]);
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "shutdown" }]);
    });

    test("given a signal that has already stopped is not run, and says so: a stop the hook could not hear is never ignored", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const observed = observeHooks();
        const outside = new AbortController();

        outside.abort();
        await JobKernelHarness.kernelOver(container).runFailedHook(
            probeJobRequest({ jobId: "job-hook-stopped-before", abortSignal: outside.signal }),
            new ReportFailure("the ledger was unreachable")
        );

        // Regression: an `abort` listener added to a signal that has already
        // fired never runs, so the hook ran to its own limit regardless.
        expect(observed).toEqual([]);
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["WARN", "A failed job's failed() hook was not run: it was asked to stop before it started. The job's failure stands.", {
                job: "ProbeJob",
                jobId: "job-hook-stopped-before",
                ...HOOK_ATTEMPT_FIELDS,
            }],
        ]);
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "shutdown" }]);
    });

    test("given a stopped signal and a class this process does not know is reported as not run because of the stop, not skipped for its class", async () =>
    {
        const outside = new AbortController();

        outside.abort();
        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runFailedHook(
            JobKernelHarness.attemptAt("modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob", { abortSignal: outside.signal }),
            new ReportFailure("the ledger was unreachable")
        );

        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => record.message)).toEqual([
            "A failed job's failed() hook was not run: it was asked to stop before it started. The job's failure stands.",
        ]);
    });

    test("stopped while it is being prepared is not run either, and its job is never built", async () =>
    {
        const observed = observeHooks();
        const outside = new AbortController();
        const pendingHook = JobKernelHarness.kernelOver(fixtureTree.createContainer()).runFailedHook(
            probeJobRequest({ jobId: "job-hook-stopped-preparing", abortSignal: outside.signal }),
            new ReportFailure("the ledger was unreachable")
        );

        // The kernel loads the job's class asynchronously, so this stop
        // lands while the hook is being prepared, after the first check.
        outside.abort();
        await pendingHook;

        expect(observed).toEqual([]);
        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => record.message)).toEqual([
            "A failed job's failed() hook was not run: it was asked to stop before it started. The job's failure stands.",
        ]);
    });

    test("is skipped when its payload cannot be decoded, since there is nothing true to give it, and the skip is logged naming the job", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        const observed = observeHooks();

        await JobKernelHarness.kernelOver(container).runFailedHook(
            probeJobRequest({ jobId: "job-hook-undecodable", payload: { $voltis: "NotATemporalType", value: "2026-11-10" } }),
            new ReportFailure("the ledger was unreachable")
        );

        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(observed).toEqual([]);
        expect(records.map((record) => [record.levelName, record.message, record.context["job"], record.context["jobId"]])).toEqual([
            ["WARN", "A failed job's failed() hook was skipped: its class or payload could not be read.", "ProbeJob", "job-hook-undecodable"],
        ]);
        expect(records[0]?.context["error"]).toBe(
            "A job's payload cannot carry payload: it has a tag this code does not know, so a newer process may have queued it."
        );
        expect(disposals.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("is skipped the same way when its class is one this process does not know", async () =>
    {
        const container = fixtureTree.createContainer();

        await JobKernelHarness.kernelOver(container).runFailedHook(
            JobKernelHarness.attemptAt("modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob", { jobId: "job-hook-unknown" }),
            new ReportFailure("the ledger was unreachable")
        );

        const records = await recordsCapturedOnChannel(logTransport, "Queue");

        expect(records.map((record) => [record.levelName, record.message, record.context["job"]])).toEqual([
            ["WARN", "A failed job's failed() hook was skipped: its class or payload could not be read.", "RenamedJob"],
        ]);
        expect(String(records[0]?.context["error"])).toContain("No job class is known for 'modules/Reports/Application/Jobs/RenamedJob.ts#RenamedJob'");
    });

    test("is skipped when the class a key names cannot run as a job", async () =>
    {
        await JobKernelHarness.kernelOver(fixtureTree.createContainer()).runFailedHook(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ReportArchive")),
            new ReportFailure("the ledger was unreachable")
        );

        expect((await recordsCapturedOnChannel(logTransport, "Queue")).map((record) => record.message)).toEqual([
            "A failed job's failed() hook was skipped: its class or payload could not be read.",
        ]);
    });

    test("runs in the clean async context, inside the caller's enterAttemptContext, its lines carrying the job's id", async () =>
    {
        const callerStorage = new AsyncLocalStorage<string>();
        const carriedStorage = new AsyncLocalStorage<string>();
        const kernel = JobKernelHarness.kernelOver(fixtureTree.createContainer());
        const seen: { caller: string | undefined; carried: string | undefined; requestId: string | null }[] = [];

        enableRequestIdsOnTestLogger();
        FixtureBehaviour.whenFailedHookRuns(() =>
        {
            seen.push({ caller: callerStorage.getStore(), carried: carriedStorage.getStore(), requestId: log().currentRequestId() });
        });

        await callerStorage.run("the caller's own context", async () => await kernel.runFailedHook(
            probeJobRequest({
                jobId: "job-hook-context",
                enterAttemptContext: async (work) => await carriedStorage.run("a sync job chain two deep", work),
            }),
            new ReportFailure("the ledger was unreachable")
        ));

        expect(seen).toEqual([{ caller: undefined, carried: "a sync job chain two deep", requestId: "job-hook-context" }]);
    });
});

describe("the hook of other kinds of queued work", () =>
{
    test("a delivery to a queued listener has no hook: nothing runs, no scope is opened and nothing is logged", async () =>
    {
        const container = fixtureTree.createContainer();
        const disposals = new StoreDisposalRecorder(container);
        let wrapperCalls = 0;

        await JobKernelHarness.kernelOver(container).runFailedHook(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("NotifySubscribers"), {
                kind: "listener",
                payload: "not even a delivery",
                enterAttemptContext: async (work) =>
                {
                    wrapperCalls += 1;

                    return await work();
                },
            }),
            new ReportFailure("the mail relay refused the message")
        );

        expect(disposals.storesCreated).toBe(0);
        expect(wrapperCalls).toBe(0);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("one of the framework's own jobs runs its hook, found by its key in the registry", async () =>
    {
        const container = fixtureTree.createContainer();
        const frameworkJobs = new FrameworkJobRegistry();
        const failure = new ReportFailure("the history table was locked");

        container.registerFrameworkTransientFactory(PruneReportsJob, () => new PruneReportsJob(), "PruneReportsJob");

        const key = frameworkJobs.register(container, PruneReportsJob, "PruneReportsJob");

        await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }).runFailedHook(JobKernelHarness.attemptAt(key, { kind: "framework" }), failure);

        expect(PruneReportsJob.hookErrors).toEqual([failure]);
    });
});
