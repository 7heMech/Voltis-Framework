import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { JobAttemptRequestOverrides } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { TimerRecorder } from "@voltis/modules/Testing/Internal/Timers/TimerRecorder";
import { MappedJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/MappedJobExceptionHandler";
import { OwnJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/OwnJobExceptionHandler";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";

/**
 * An attempt with a timeout races its work against one timer. Nothing on
 * this thread can stop code running on it, so when the timer wins, the
 * attempt ends as a failure through the job's exception chain
 * (`JobTimedOutError`), the job's signal is aborted for code that honours
 * it, and the work left running is handed back for a worker to wait on.
 * The attempt's scope ends at the timeout, before the chain decides, so
 * ORM work that code attempts after it is refused, and the chain runs in
 * a scope of its own. The timer never holds the process open.
 *
 * Timeouts here are tens of milliseconds, so the suite never waits on a
 * real job's limit.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

/** Long enough for the attempt to start, short enough to keep each case fast. */
const SHORT_TIMEOUT_MS = 20;

/** A distinctive limit, so the recorder can tell the attempt's timer from any other. */
const DISTINCT_TIMEOUT_MS = 4_321;

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};
let timerRecorder: TimerRecorder | null = null;
let fakeDatabase: FakeOrmDatabase | null = null;

async function runProbeJob(
    overrides: JobAttemptRequestOverrides = {},
    exceptionHandlers: readonly JobExceptionHandlerMapping[] = []
): Promise<JobAttemptResult>
{
    return await JobKernelHarness.kernelOver(fixtureTree.createContainer(), { exceptionHandlers: exceptionHandlers }).runAttempt(
        JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), overrides)
    );
}

/** Sets the job to wait until the case releases it, ignoring its signal, as a job that does not honour it would. */
function holdTheJobUntilReleased(): { readonly release: () => void }
{
    const jobReleased = Promise.withResolvers<void>();

    FixtureBehaviour.whenHandled(async () =>
    {
        await jobReleased.promise;
    });

    return { release: () => jobReleased.resolve() };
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

afterEach(async () =>
{
    timerRecorder?.restore();
    timerRecorder = null;
    await fakeDatabase?.release();
    fakeDatabase = null;
    FixtureBehaviour.reset();
    restoreLogger();
});

describe("the attempt's timer", () =>
{
    test("an attempt with a timeout arms one timer, for that limit, which does not hold the process open, and clears it once the work settles first", async () =>
    {
        const recorder = TimerRecorder.install();
        const whileTheJobRan: { timerCount: number | null; timerHoldsProcess: boolean | null } = { timerCount: null, timerHoldsProcess: null };

        timerRecorder = recorder;
        FixtureBehaviour.whenHandled(async () =>
        {
            // The timer is armed once the job's code first yields, and read
            // while it is armed: a cleared timer holds nothing, whatever it did.
            await Promise.resolve();
            whileTheJobRan.timerCount = recorder.timersArmedFor(DISTINCT_TIMEOUT_MS).length;
            whileTheJobRan.timerHoldsProcess = recorder.timersArmedFor(DISTINCT_TIMEOUT_MS)[0]?.handle.hasRef() ?? null;
        });

        const result = await runProbeJob({ timeoutMs: DISTINCT_TIMEOUT_MS });
        const attemptTimers = recorder.timersArmedFor(DISTINCT_TIMEOUT_MS);

        expect(result.outcome).toBe("finished");
        expect(whileTheJobRan).toEqual({ timerCount: 1, timerHoldsProcess: false });
        expect(recorder.timersArmed()).toHaveLength(1);
        expect(attemptTimers).toHaveLength(1);
        expect(attemptTimers[0]?.isCleared()).toBe(true);
    });

    test("an attempt whose job throws clears its timer as well", async () =>
    {
        timerRecorder = TimerRecorder.install();
        FixtureBehaviour.whenHandled(() =>
        {
            throw new Error("the renderer gave out");
        });

        await runProbeJob({ timeoutMs: DISTINCT_TIMEOUT_MS });

        expect(timerRecorder.timersArmedFor(DISTINCT_TIMEOUT_MS)[0]?.isCleared()).toBe(true);
    });

    test("an attempt with no timeout arms no timer at all", async () =>
    {
        timerRecorder = TimerRecorder.install();

        const result = await runProbeJob({ timeoutMs: null });

        expect(result.outcome).toBe("finished");
        expect(timerRecorder.timersArmed()).toEqual([]);
    });
});

describe("an attempt that passes its timeout", () =>
{
    test("fails through the chain as JobTimedOutError, naming the job and its limit, while attempts remain retrying it", async () =>
    {
        const job = holdTheJobUntilReleased();
        const errorsSeenByHandler: unknown[] = [];

        FixtureBehaviour.mappedHandlerBehaves({
            render: (error) =>
            {
                errorsSeenByHandler.push(error);

                return null;
            },
        });

        const result = await runProbeJob(
            { timeoutMs: SHORT_TIMEOUT_MS, attempt: 1, maxAttempts: 3 },
            [{ exceptions: [JobTimedOutError], handler: MappedJobExceptionHandler }]
        );

        job.release();
        await JobKernelHarness.unsettledWorkOf(result);

        expect(result.outcome).toBe("retry");

        const timedOut = result.outcome === "retry" ? result.error : null;

        expect(timedOut).toBeInstanceOf(JobTimedOutError);
        expect([(timedOut as JobTimedOutError).jobName, (timedOut as JobTimedOutError).timeoutMs]).toEqual(["ProbeJob", SHORT_TIMEOUT_MS]);
        expect((timedOut as JobTimedOutError).message).toBe(`Job 'ProbeJob' passed its timeout of ${SHORT_TIMEOUT_MS}ms.`);
        expect(errorsSeenByHandler).toEqual([timedOut]);
    });

    test("on its last attempt fails the job, handing back the work still running", async () =>
    {
        const job = holdTheJobUntilReleased();

        const result = JobKernelHarness.requireOutcome(
            await runProbeJob({ timeoutMs: SHORT_TIMEOUT_MS, attempt: 3, maxAttempts: 3 }),
            "failed"
        );

        expect(result.error).toBeInstanceOf(JobTimedOutError);
        expect(result.unsettledWork).not.toBeNull();

        job.release();
        await result.unsettledWork;
    });

    test("can be dropped by a handler, as any failure can, the work still running handed back", async () =>
    {
        const job = holdTheJobUntilReleased();

        FixtureBehaviour.mappedHandlerBehaves({ render: () => JobOutcome.drop() });

        const result = JobKernelHarness.requireOutcome(await runProbeJob(
            { timeoutMs: SHORT_TIMEOUT_MS },
            [{ exceptions: [JobTimedOutError], handler: MappedJobExceptionHandler }]
        ), "dropped");

        expect(result.unsettledWork).not.toBeNull();

        job.release();
        await result.unsettledWork;
    });

    test("aborts the job's signal with the timeout's own error, so code that honours the signal can stop", async () =>
    {
        const seenByJob: { abortReason: unknown } = { abortReason: null };

        FixtureBehaviour.whenHandled(async (call) =>
        {
            const aborted = Promise.withResolvers<void>();

            call.context.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
            await aborted.promise;
            seenByJob.abortReason = call.context.signal.reason;
        });

        const result = await runProbeJob({ timeoutMs: SHORT_TIMEOUT_MS });

        await JobKernelHarness.unsettledWorkOf(result);

        expect(seenByJob.abortReason).toBeInstanceOf(JobTimedOutError);
        expect(seenByJob.abortReason).toBe(result.outcome === "retry" ? result.error : null);
    });

    test("aborts the one signal the job holds when a signal from outside is also given, and the outside signal is left alone", async () =>
    {
        const outside = new AbortController();
        const seenByJob: { signal: AbortSignal | null } = { signal: null };

        FixtureBehaviour.whenHandled(async (call) =>
        {
            const aborted = Promise.withResolvers<void>();

            seenByJob.signal = call.context.signal;
            call.context.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
            await aborted.promise;
        });

        const result = await runProbeJob({ timeoutMs: SHORT_TIMEOUT_MS, abortSignal: outside.signal });

        await JobKernelHarness.unsettledWorkOf(result);

        expect(result.outcome).toBe("retry");
        expect(seenByJob.signal?.aborted).toBe(true);
        expect(seenByJob.signal?.reason).toBeInstanceOf(JobTimedOutError);
        expect(outside.signal.aborted).toBe(false);
    });
});

describe("the work a timed-out attempt leaves running", () =>
{
    test("is handed back, settling once the job's code ends and never rejecting, though that code throws, its failure logged once", async () =>
    {
        const jobReleased = Promise.withResolvers<void>();

        FixtureBehaviour.whenHandled(async () =>
        {
            await jobReleased.promise;

            throw new Error("the renderer gave out after the timeout");
        });

        const result = await runProbeJob({ jobId: "job-late-renderer", timeoutMs: SHORT_TIMEOUT_MS, attempt: 1, maxAttempts: 3 });
        const unsettledWork = JobKernelHarness.unsettledWorkOf(result);

        expect(unsettledWork).not.toBeNull();

        let settled = false;
        const settling = unsettledWork?.then(() =>
        {
            settled = true;
        });

        await Bun.sleep(10);
        expect(settled).toBe(false);

        jobReleased.resolve();
        await settling;

        const lateFailureEntries = (await recordsCapturedOnChannel(logTransport, "Queue"))
            .filter((record) => record.message === "A job's code failed after its attempt had already ended.");

        expect(settled).toBe(true);
        expect(lateFailureEntries.map((record) => [record.levelName, record.context])).toEqual([
            ["WARN", {
                job: "ProbeJob",
                jobId: "job-late-renderer",
                attempt: 1,
                maxAttempts: 3,
                queue: "default",
                connection: "database",
                worker: JobKernelHarness.DEFAULT_WORKER_ID,
                error: "the renderer gave out after the timeout",
            }],
        ]);
    });

    test("is refused the ORM work it attempts late, its scope having ended, though the same work was accepted before the timeout", async () =>
    {
        fakeDatabase = FakeOrmDatabase.bind();

        const jobReleased = Promise.withResolvers<void>();
        const commits: { beforeTimeout: unknown; afterTimeout: unknown } = { beforeTimeout: null, afterTimeout: null };

        FixtureBehaviour.whenHandled(async (call) =>
        {
            commits.beforeTimeout = await call.commit().then(() => "accepted", (refusal: unknown) => refusal);
            await jobReleased.promise;
            commits.afterTimeout = await call.commit().then(() => "accepted", (refusal: unknown) => refusal);
        });

        const result = await runProbeJob({ timeoutMs: SHORT_TIMEOUT_MS });

        jobReleased.resolve();
        await JobKernelHarness.unsettledWorkOf(result);

        expect(commits.beforeTimeout).toBe("accepted");
        expect(commits.afterTimeout).toBeInstanceOf(UnitOfWorkUnavailableError);

        const lateRefusal = commits.afterTimeout as UnitOfWorkUnavailableError;

        expect([lateRefusal.reason, lateRefusal.operation]).toEqual(["scope-ended", "commit()"]);
    });

    test("is refused a commit it attempts while the exception chain is still deciding, since its scope ends at the timeout", async () =>
    {
        fakeDatabase = FakeOrmDatabase.bind();

        const jobReleased = Promise.withResolvers<void>();
        const lateCommitSettled = Promise.withResolvers<unknown>();
        const scopes: { job: RequestScopedInstanceStore | null; chain: RequestScopedInstanceStore | null } = { job: null, chain: null };

        FixtureBehaviour.whenHandled(async (call) =>
        {
            scopes.job = RequestScope.currentFrame()?.requestScopedInstanceStore ?? null;
            await jobReleased.promise;
            lateCommitSettled.resolve(await call.commit().then(() => "accepted", (refusal: unknown) => refusal));
        });

        // The handler lets the job's code go on only once the chain is
        // deciding, and waits for its commit before it decides.
        FixtureBehaviour.mappedHandlerBehaves({
            render: async () =>
            {
                scopes.chain = RequestScope.currentFrame()?.requestScopedInstanceStore ?? null;
                jobReleased.resolve();
                await lateCommitSettled.promise;

                return JobOutcome.fail();
            },
        });

        const result = await runProbeJob(
            { timeoutMs: SHORT_TIMEOUT_MS },
            [{ exceptions: [JobTimedOutError], handler: MappedJobExceptionHandler }]
        );

        await JobKernelHarness.unsettledWorkOf(result);

        // Regression: the attempt's scope ended only once the chain had
        // decided, so a commit made while a handler was still deciding was
        // accepted, for a job whose attempt had already failed.
        const lateCommit = await lateCommitSettled.promise;

        expect(lateCommit).toBeInstanceOf(UnitOfWorkUnavailableError);
        expect((lateCommit as UnitOfWorkUnavailableError).reason).toBe("scope-ended");
        expect(result.outcome).toBe("failed");

        // The chain ran in a scope of its own, live while it decided.
        expect(scopes.chain).not.toBeNull();
        expect(scopes.chain).not.toBe(scopes.job);
        expect(scopes.job?.isDisposed).toBe(true);
        expect(scopes.chain?.isDisposed).toBe(true);
    });

    test("leaves the job's own handler to be built from the chain's live scope, never the attempt's ended one", async () =>
    {
        const container = fixtureTree.createContainer();
        const resolveContainer = container.resolve.bind(container);
        const handlerBuiltFrom: { storeWasDisposed: boolean | null } = { storeWasDisposed: null };
        const job = holdTheJobUntilReleased();

        container.resolve = async function<InstanceType>(
            token: ServiceToken<InstanceType>,
            store?: RequestScopedInstanceStore
        ): Promise<InstanceType>
        {
            if ((token as unknown) === OwnJobExceptionHandler)
            {
                handlerBuiltFrom.storeWasDisposed = store?.isDisposed ?? null;
            }

            return await resolveContainer(token, store);
        };

        FixtureBehaviour.ownHandlerBehaves({ render: () => JobOutcome.drop() });

        const result = await JobKernelHarness.kernelOver(container).runAttempt(
            JobKernelHarness.attemptAt(fixtureTree.classKeyOf("SelfHandledJob"), { timeoutMs: SHORT_TIMEOUT_MS })
        );

        job.release();
        await JobKernelHarness.unsettledWorkOf(result);

        expect(result.outcome).toBe("dropped");
        expect(handlerBuiltFrom.storeWasDisposed).toBe(false);
    });
});
