import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobContext } from "@voltis/modules/Job/JobContext";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import { JobPayloadCodec } from "@voltis/modules/Job/Payload/JobPayloadCodec";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { SyncJobDepthExceededError } from "@voltis/modules/Queue/Errors/SyncJobDepthExceededError";
import { SyncJobChain } from "@voltis/modules/Queue/Internal/SyncJobChain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { PingJob } from "../fixtures/sync-driver-app/modules/Ledger/Application/Jobs/PingJob";
import { PongJob } from "../fixtures/sync-driver-app/modules/Ledger/Application/Jobs/PongJob";
import { RecordingJob } from "../fixtures/sync-driver-app/modules/Ledger/Application/Jobs/RecordingJob";
import { RunOnceJob } from "../fixtures/sync-driver-app/modules/Ledger/Application/Jobs/RunOnceJob";
import { SelfHandledJob } from "../fixtures/sync-driver-app/modules/Ledger/Application/Jobs/SelfHandledJob";
import { SyncJobSteps } from "../fixtures/sync-driver-app/modules/Ledger/Application/Services/SyncJobSteps";
import type { SyncJobRun } from "../fixtures/sync-driver-app/modules/Ledger/Application/Services/SyncJobSteps";

/**
 * The sync driver runs a job at once, inside the process that queues it,
 * through the same job runtime a worker uses, and keeps the contract a
 * worker keeps, so a job that works under it works on a worker: its
 * payload round-trips through JSON as it would through a table, it is
 * found again by its class key, and it runs in a `JOB` frame of its own
 * in a clean async context. Every failure is final, since the caller is
 * waiting: it goes through the job's exception chain, then `failed()`,
 * and then reaches the code that queued the job as the very value thrown.
 *
 * Jobs nest: a sync job that queues a sync job runs it inside its own
 * attempt. The chain of nested jobs is carried into each job's clean
 * context, so a cycle is refused at the deepest a chain may go.
 *
 * The fixture's jobs (`sync-driver-app`) do what each case sets through
 * `SyncJobSteps`; the steps run inside the job's own async context.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/sync-driver-app", import.meta.url));

/** When every job in this suite is queued: the framework clock is frozen here. */
const QUEUED_AT = Instant.fromIso("2026-11-11T08:30:00.123Z");

/** Two sync connections, so a case can tell one connection's warning from another's. */
const SYNC_QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        reports: { driver: "sync" },
    },
};

const DELAY_WARNING = "A job with a delay ran at once, because its connection uses the sync driver.";

const FAILED_HOOK_THREW = "A failed job's failed() hook threw. The job's failure stands.";

const UNREADABLE_OBJECT_TEXT = "[object Object] (its own text could not be read)";

/**
 * The entry the exception chain's default writes for a sync job's
 * failure: a sync job has one attempt, so every failure is its last.
 */
function finalFailureReportOf(jobName: string, errorText: string): string
{
    return `Job '${jobName}' failed on its last attempt, 1 of 1, so it will not be retried: ${errorText}`;
}

/** The production warning for the connection named `connectionName`, up to where it starts advising. */
function productionWarningFor(connectionName: string): string
{
    return `Queue connection '${connectionName}' uses the sync driver, so in production every job on it runs ` +
        "inside the request or command that queues it";
}

/** A failure a fixture job throws, distinct from anything the framework throws. */
class LedgerFailure extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "LedgerFailure";
    }
}

/** A failure a fixture job's `failed()` hook throws. */
class HookFailure extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "HookFailure";
    }
}

/** What a case throws from a transaction's callback to roll it back. */
class RollbackRequested extends Error
{
    public constructor()
    {
        super("The case asked for a rollback.");
        this.name = "RollbackRequested";
    }
}

/** A run of a fixture job, with what its async context held. */
type ObservedRun = SyncJobRun & {
    readonly frame: RequestScopeFrame | null;
    readonly liveFrameCount: number;
    readonly chain: readonly string[];
};

let fixtureTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

/**
 * A queue manager over a fresh container of the fixture, with a job
 * kernel connected, as the Queue module connects one at boot. Built
 * where the call is made, outside any async store the case enters, so
 * the kernel's clean context is what an app's would be.
 */
function syncQueueOver(options: { readonly isProductionEnvironment?: boolean; readonly container?: ServiceContainer } = {}): QueueManager
{
    const container = options.container ?? fixtureTree.createContainer();
    const manager = new QueueManager(
        QueueSettings.fromConfig(SYNC_QUEUE_CONFIG, options.isProductionEnvironment ?? false, null),
        container,
        new FrameworkJobRegistry()
    );

    manager.connectJobKernel(JobKernelHarness.kernelOver(container));

    return manager;
}

/**
 * A fresh container of the fixture holding `fakeDatabase`'s manager, as a
 * booted app's container holds its `DatabaseManager`, so the queue places
 * a push by the transactions around it.
 */
function fixtureContainerOver(fakeDatabase: FakeDatabase): ServiceContainer
{
    const container = fixtureTree.createContainer();

    container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        fakeDatabase.manager,
        "DatabaseManager"
    );

    return container;
}

/**
 * Records every fixture job's run, with the frame, live frame chain and
 * sync job chain its async context holds, then runs `afterRecording`.
 */
function recordEveryRun(afterRecording: (run: SyncJobRun) => Promise<void> | void = () => {}): ObservedRun[]
{
    const observedRuns: ObservedRun[] = [];

    SyncJobSteps.whenHandled(async (run) =>
    {
        observedRuns.push({
            ...run,
            frame: RequestScope.currentFrame(),
            liveFrameCount: RequestScope.liveFrameChain().length,
            chain: [...SyncJobChain.current().jobNames],
        });

        await afterRecording(run);
    });

    return observedRuns;
}

/** The one run `observedRuns` holds; fails naming how many it holds otherwise. */
function onlyRunOf(observedRuns: readonly ObservedRun[]): ObservedRun
{
    const [onlyRun] = observedRuns;

    if (onlyRun === undefined || observedRuns.length > 1)
    {
        throw new Error(`expected exactly one job to run, but ${observedRuns.length} ran`);
    }

    return onlyRun;
}

/** The payload a run carried, read as the shape the case queued. */
function payloadOf<PayloadType>(run: ObservedRun): PayloadType
{
    return run.payload as PayloadType;
}

/**
 * What `work` rejected with, held in a record. `FailureCapture` hands the
 * value back as an async function's result, and resolving a promise with
 * a revoked proxy reads the proxy's `then`, which throws, so a case
 * about one needs the value wrapped.
 */
async function rejectionHeldInRecord(work: () => Promise<unknown>): Promise<{ readonly rejected: unknown }>
{
    try
    {
        await work();
    }
    catch (rejection)
    {
        return { rejected: rejection };
    }

    throw new Error("expected the call to reject, but it resolved");
}

/** Every error `failed()` was given, in the order the hooks ran. */
function recordEveryFailedHook(): unknown[]
{
    const hookErrors: unknown[] = [];

    SyncJobSteps.whenFailedHookRuns((run) =>
    {
        hookErrors.push(run.error);
    });

    return hookErrors;
}

/** Every record on the `Queue` channel, once the logger has flushed. */
async function queueChannelRecords(): Promise<readonly LogRecord[]>
{
    return await recordsCapturedOnChannel(logTransport, "Queue");
}

/** The one record on the `Queue` channel; fails naming how many there are otherwise. */
async function onlyQueueChannelRecord(): Promise<LogRecord>
{
    const records = await queueChannelRecords();
    const [onlyRecord] = records;

    if (onlyRecord === undefined || records.length > 1)
    {
        throw new Error(
            `expected exactly one record on the Queue channel, but there were ${records.length}: ` +
            records.map((record) => record.message).join(" | ")
        );
    }

    return onlyRecord;
}

/**
 * Makes every fixture job queue the next until `totalJobs` have started,
 * each nested inside the one before: `RecordingJob` first, then `PingJob`
 * and `PongJob` in turn. Returns the chain each started job saw.
 */
function queueNestedChainOf(manager: QueueManager, totalJobs: number): (readonly string[])[]
{
    const chainsSeen: (readonly string[])[] = [];

    SyncJobSteps.whenHandled(async (run) =>
    {
        chainsSeen.push([...SyncJobChain.current().jobNames]);

        if (chainsSeen.length < totalJobs)
        {
            await manager.push(run.jobName === "PingJob" ? PongJob : PingJob);
        }
    });

    return chainsSeen;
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
    Clock.bind(new FrozenClock(QUEUED_AT));
});

afterEach(() =>
{
    SyncJobSteps.reset();
    Clock.bind(new SystemClock());
    restoreLogger();
    restoreLogger = () => {};
});

describe("SyncQueueDriver: the payload a job reads is the payload a worker would read", () =>
{
    test("a payload's keys come back sorted, nested ones too, as a worker decoding a jsonb row gives them", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, { zebra: 1, apple: { mango: "m", banana: "b" }, kiwi: [{ yew: true, ash: false }], b: 2 });

        expect(JSON.stringify(payloadOf(onlyRunOf(observedRuns))))
            .toBe('{"apple":{"banana":"b","mango":"m"},"b":2,"kiwi":[{"ash":false,"yew":true}],"zebra":1}');
    });

    test("-0 comes back as 0, as it does from a table, though the payload codec alone would keep it", async () =>
    {
        // The codec keeps -0, so the 0 the job reads comes from the JSON
        // round trip the driver makes, as a worker's would through its table.
        expect(Object.is(JobPayloadCodec.decode(JobPayloadCodec.encode(-0)), -0)).toBe(true);

        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, { balance: -0, entries: [-0, 1] });

        const payload = payloadOf<{ readonly balance: number; readonly entries: readonly number[] }>(onlyRunOf(observedRuns));

        expect(payload.balance).toBe(0);
        expect(Object.is(payload.balance, -0)).toBe(false);
        expect(Object.is(payload.entries[0], -0)).toBe(false);
        expect(payload.entries).toEqual([0, 1]);
    });

    test("temporal values come back rebuilt as their own classes, to the millisecond, across a clock change and a leap day", async () =>
    {
        const sent = {
            // 01:30 UTC on the morning British Summer Time begins.
            at: Instant.fromIso("2026-03-29T01:30:00.123Z"),
            day: LocalDate.of(2028, 2, 29),
            // A local time London's clocks show twice, the morning they go back.
            localMoment: LocalDateTime.parse("2026-10-25T01:59:59.999"),
            closingTime: LocalTime.of(23, 59, 59, 999),
        };
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, sent);

        const received = payloadOf<typeof sent>(onlyRunOf(observedRuns));

        expect(received.at).toBeInstanceOf(Instant);
        expect(received.at.toEpochMilliseconds()).toBe(sent.at.toEpochMilliseconds());
        expect(received.day).toBeInstanceOf(LocalDate);
        expect(received.day.equals(sent.day)).toBe(true);
        expect(received.localMoment).toBeInstanceOf(LocalDateTime);
        expect(received.localMoment.equals(sent.localMoment)).toBe(true);
        expect(received.closingTime).toBeInstanceOf(LocalTime);
        expect(received.closingTime.equals(sent.closingTime)).toBe(true);

        // Fresh values, never the caller's own objects.
        expect(received.at).not.toBe(sent.at);
    });

    test("doubles at both ends of their range, an integer past 2^53, emoji, combining marks and line separators come back exactly", async () =>
    {
        const sent = {
            largest: Number.MAX_VALUE,
            smallest: Number.MIN_VALUE,
            mostNegative: -Number.MAX_VALUE,
            pastSafeIntegers: 2 ** 53 + 2,
            emoji: "\u{1F642}\u{1F30D}",
            decomposedAccent: "e\u0301",
            separators: "line\u2028paragraph\u2029end",
            nested: { list: [1, "two", null, true, { deeper: [] }] },
        };
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, sent);

        const received = payloadOf<typeof sent>(onlyRunOf(observedRuns));

        expect(received).toEqual(sent);
        expect(received.decomposedAccent.length).toBe(2);
        expect(received.emoji.length).toBe(4);
    });
});

describe("SyncQueueDriver: a job runs as a worker runs it", () =>
{
    test("it is found by the class key it was queued under and runs before push() resolves, its context naming the job, queue and connection", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null, { queue: "ledger", connection: "reports" });

        // The run is recorded by the time push() resolves.
        const run = onlyRunOf(observedRuns);

        expect(run.jobName).toBe("RecordingJob");
        expect(run.context).toBeInstanceOf(JobContext);
        expect(run.context).toMatchObject({
            jobName: "RecordingJob",
            attempt: 1,
            maxAttempts: 1,
            queue: "ledger",
            connection: "reports",
            previousErrorMessage: null,
        });
        expect(run.context.queuedAt.equals(QUEUED_AT)).toBe(true);
        expect(run.context.jobId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
        expect(run.context.signal.aborted).toBe(false);
    });

    test("each job class runs as itself: a second class queued on the same connection is loaded by its own key", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null);
        await manager.push(PingJob);

        expect(observedRuns.map((run) => run.jobName)).toEqual(["RecordingJob", "PingJob"]);
        expect(observedRuns.map((run) => run.context.jobName)).toEqual(["RecordingJob", "PingJob"]);
        expect(observedRuns[0]?.context.jobId).not.toBe(observedRuns[1]?.context.jobId);
    });

    test("it runs in a JOB frame of its own, with no parent, even when the push is made inside a request", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        const callerFrames = await runInTestRequestScope(async () =>
        {
            const beforePush = RequestScope.requireFrame();

            await manager.push(RecordingJob, null);

            return { beforePush: beforePush, afterPush: RequestScope.currentFrame() };
        }, { channel: RequestScopeChannel.HTTP });

        const run = onlyRunOf(observedRuns);
        const jobFrame = run.frame;

        expect(jobFrame).not.toBeNull();
        expect(jobFrame?.channel).toBe(RequestScopeChannel.JOB);
        expect(jobFrame?.parentFrame).toBeNull();
        expect(jobFrame?.channelContext).toBe(run.context);
        expect(jobFrame).not.toBe(callerFrames.beforePush);
        expect(jobFrame?.requestScopedInstanceStore).not.toBe(callerFrames.beforePush.requestScopedInstanceStore);

        // The request is not in the job's live chain: the job is a request of its own.
        expect(run.liveFrameCount).toBe(1);

        // Its scope ended with its attempt, and the caller's frame is untouched.
        expect(jobFrame?.requestScopedInstanceStore.isDisposed).toBe(true);
        expect(callerFrames.afterPush).toBe(callerFrames.beforePush);
        expect(callerFrames.beforePush.requestScopedInstanceStore.isDisposed).toBe(false);
    });

    test("it runs in a clean async context: the caller's async-local values are gone, while the chain of sync jobs is carried in", async () =>
    {
        const callerStorage = new AsyncLocalStorage<string>();
        const manager = syncQueueOver();
        const callerValuesInJob: (string | undefined)[] = [];

        const observedRuns = recordEveryRun(() =>
        {
            callerValuesInJob.push(callerStorage.getStore());
        });

        const callerAfterPush = await callerStorage.run("the caller's value", async () =>
        {
            await manager.push(RecordingJob, null);

            return { value: callerStorage.getStore(), chain: [...SyncJobChain.current().jobNames] };
        });

        expect(callerValuesInJob).toEqual([undefined]);
        expect(onlyRunOf(observedRuns).chain).toEqual(["RecordingJob"]);

        // Neither leaks back out to the caller.
        expect(callerAfterPush).toEqual({ value: "the caller's value", chain: [] });
    });

    test("maxAttempts is forced to 1, whatever the call asks for, so a job's context says it has one attempt", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null, { maxAttempts: 5 });

        expect(onlyRunOf(observedRuns).context.maxAttempts).toBe(1);
    });

    test("a runOnce job runs its one time with no start to claim, and push() resolves", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RunOnceJob);

        expect(onlyRunOf(observedRuns)).toMatchObject({ jobName: "RunOnceJob", context: { attempt: 1, maxAttempts: 1 } });
    });

    test("a runOnce job that fails runs once, runs failed() once, and throws its error to the caller", async () =>
    {
        const failure = new LedgerFailure("The one run failed.");
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun(() =>
        {
            throw failure;
        });
        const hookErrors = recordEveryFailedHook();

        expect(await FailureCapture.rejection(async () => await manager.push(RunOnceJob))).toBe(failure);
        expect(observedRuns).toHaveLength(1);
        expect(hookErrors).toEqual([failure]);
    });

    test("a delay cannot be honoured, so the job runs at once and one warning names it", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null, { delay: Duration.ofMinutes(10) });

        const run = onlyRunOf(observedRuns);
        const warning = await onlyQueueChannelRecord();

        expect(warning.level).toBe(LogLevel.WARN);
        expect(warning.message).toBe(DELAY_WARNING);
        expect(warning.context).toEqual({ job: "RecordingJob", jobId: run.context.jobId });

        // The job was queued when the call was made, not when its delay would have ended.
        expect(run.context.queuedAt.equals(QUEUED_AT)).toBe(true);
    });

    test("a delay of zero is no delay and logs nothing, while a delay of one millisecond is one", async () =>
    {
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null, { delay: Duration.ofMilliseconds(0) });

        expect(await queueChannelRecords()).toHaveLength(0);

        await manager.push(RecordingJob, null, { delay: Duration.ofMilliseconds(1) });

        expect(observedRuns).toHaveLength(2);
        expect(await onlyQueueChannelRecord()).toMatchObject({ message: DELAY_WARNING, context: { jobId: observedRuns[1]?.context.jobId } });
    });

    test("the job's timeout applies: a job still running past it fails with JobTimedOutError, through failed(), to the caller", async () =>
    {
        const release = Promise.withResolvers<void>();
        const jobCodeEnded = Promise.withResolvers<void>();
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun(async () =>
        {
            await release.promise;
            jobCodeEnded.resolve();
        });
        const hookErrors = recordEveryFailedHook();

        const failure = await FailureCapture.rejection(
            async () => await manager.push(RecordingJob, null, { timeout: Duration.ofMilliseconds(20) }),
            JobTimedOutError
        );

        expect(failure).toMatchObject({ jobName: "RecordingJob", timeoutMs: 20 });
        expect(failure.message).toBe("Job 'RecordingJob' passed its timeout of 20ms.");
        expect(hookErrors).toEqual([failure]);

        // The job's code was told through its signal, with the same error.
        const run = onlyRunOf(observedRuns);

        expect(run.context.signal.aborted).toBe(true);
        expect(run.context.signal.reason).toBe(failure);

        release.resolve();
        await jobCodeEnded.promise;
    });
});

describe("SyncQueueDriver: a failure reaches the code that queued the job", () =>
{
    test("the very error thrown reaches the caller, after the exception chain reported it once at error and failed() ran", async () =>
    {
        const failure = new LedgerFailure("The ledger could not be balanced.");
        const timeline: string[] = [];
        const manager = syncQueueOver();
        const observedRuns = recordEveryRun(() =>
        {
            timeline.push("handle");

            throw failure;
        });

        SyncJobSteps.whenFailedHookRuns((run) =>
        {
            timeline.push("failed");
            expect(run.error).toBe(failure);
        });

        const caught = await FailureCapture.rejection(async () => await manager.push(RecordingJob, null));

        timeline.push("caught");

        expect(caught).toBe(failure);
        expect(timeline).toEqual(["handle", "failed", "caught"]);

        const report = await onlyQueueChannelRecord();

        expect(report.level).toBe(LogLevel.ERROR);
        expect(report.message).toBe(finalFailureReportOf("RecordingJob", "The ledger could not be balanced."));
        // A sync job runs in the code that queued it, on no worker.
        expect(report.context).toMatchObject({
            job: "RecordingJob",
            jobId: onlyRunOf(observedRuns).context.jobId,
            attempt: 1,
            maxAttempts: 1,
            worker: null,
        });
        expect((report.context.error as Error).message).toBe("The ledger could not be balanced.");
    });

    test("the job's own handler reports and renders first, then failed() runs, then the caller hears the error, and the handler's entry is the only one", async () =>
    {
        const failure = new LedgerFailure("A self-handled job failed.");
        const timeline: string[] = [];
        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            timeline.push("handle");

            throw failure;
        });
        SyncJobSteps.handlerBehaves({
            report: (error) =>
            {
                timeline.push("handler report");
                expect(error).toBe(failure);

                return ExceptionReport.error("The self-handled job's handler reported the failure.");
            },
            render: () =>
            {
                timeline.push("handler render");

                return null;
            },
        });
        SyncJobSteps.whenFailedHookRuns(() =>
        {
            timeline.push("failed");
        });

        expect(await FailureCapture.rejection(async () => await manager.push(SelfHandledJob))).toBe(failure);

        timeline.push("caught");

        expect(timeline).toEqual(["handle", "handler report", "handler render", "failed", "caught"]);
        expect((await onlyQueueChannelRecord()).message).toBe("The self-handled job's handler reported the failure.");
    });

    test("a handler asking for a retry still fails the job, since a sync job has one attempt: failed() runs and the caller hears the error", async () =>
    {
        const failure = new LedgerFailure("Retry me.");
        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            throw failure;
        });
        SyncJobSteps.handlerBehaves({ render: () => JobOutcome.retry(Duration.ofSeconds(5)) });

        const hookErrors = recordEveryFailedHook();

        expect(await FailureCapture.rejection(async () => await manager.push(SelfHandledJob))).toBe(failure);
        expect(hookErrors).toEqual([failure]);
    });

    test("a job a handler drops is no failure to the caller: push() resolves and failed() does not run", async () =>
    {
        const timeline: string[] = [];
        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            timeline.push("handle");

            throw new LedgerFailure("Not worth keeping.");
        });
        SyncJobSteps.handlerBehaves({
            render: () =>
            {
                timeline.push("handler render");

                return JobOutcome.drop();
            },
        });

        const hookErrors = recordEveryFailedHook();

        await manager.push(SelfHandledJob);

        expect(timeline).toEqual(["handle", "handler render"]);
        expect(hookErrors).toEqual([]);
    });

    test("a failed() hook that throws changes nothing: the caller hears the job's own error, and the hook's failure is logged beside it", async () =>
    {
        const failure = new LedgerFailure("The job failed first.");
        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            throw failure;
        });
        SyncJobSteps.whenFailedHookRuns(() =>
        {
            throw new HookFailure("The hook failed too.");
        });

        expect(await FailureCapture.rejection(async () => await manager.push(RecordingJob, null))).toBe(failure);

        const records = await queueChannelRecords();

        expect(records.map((record) => record.message)).toEqual([
            finalFailureReportOf("RecordingJob", "The job failed first."),
            FAILED_HOOK_THREW,
        ]);
        expect(records[1]?.context).toMatchObject({ job: "RecordingJob", error: "The hook failed too." });
    });

    test("a failure inside a request reaches the request's own code, and the request's frame is still live after it", async () =>
    {
        const failure = new LedgerFailure("Failed while a request waited.");
        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            throw failure;
        });

        const outcome = await runInTestRequestScope(async () =>
        {
            const caught = await FailureCapture.rejection(async () => await manager.push(RecordingJob, null));

            return { caught: caught, frameIsLive: RequestScope.hasActiveFrame() };
        }, { channel: RequestScopeChannel.HTTP });

        expect(outcome).toEqual({ caught: failure, frameIsLive: true });
    });
});

describe("SyncQueueDriver: a thrown value that cannot be turned into text", () =>
{
    // Regression: describing a thrown value with String() threw for these,
    // inside the job's exception chain, so the failure crashed the code
    // handling it instead of reaching the caller.

    test("a prototype-less object reaches the caller as itself, through failed(), logged once by its built-in description", async () =>
    {
        const thrown = Object.create(null) as Record<string, unknown>;

        thrown["reason"] = "no prototype";

        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            throw thrown;
        });

        const hookErrors = recordEveryFailedHook();

        expect(await FailureCapture.rejection(async () => await manager.push(RecordingJob, null))).toBe(thrown);
        expect(hookErrors).toHaveLength(1);
        expect(hookErrors[0]).toBe(thrown);

        const report = await onlyQueueChannelRecord();

        expect(report.level).toBe(LogLevel.ERROR);
        expect(report.message).toBe(finalFailureReportOf("RecordingJob", UNREADABLE_OBJECT_TEXT));
        // The context keeps the value itself, as a copy, since it is a plain object.
        expect(report.context).toMatchObject({ job: "RecordingJob", error: {} });
    });

    test("an object whose toString() throws reaches the caller as itself, logged once by its built-in description, its toStringTag included", async () =>
    {
        const thrown = {
            [Symbol.toStringTag]: "LedgerGremlin",
            toString: function(): string
            {
                throw new Error("This value has no text.");
            },
        };
        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            throw thrown;
        });

        const hookErrors = recordEveryFailedHook();

        expect(await FailureCapture.rejection(async () => await manager.push(RecordingJob, null))).toBe(thrown);
        expect(hookErrors).toHaveLength(1);
        expect(hookErrors[0]).toBe(thrown);
        expect((await onlyQueueChannelRecord()).message).toBe(
            finalFailureReportOf("RecordingJob", "[object LedgerGremlin] (its own text could not be read)")
        );
    });

    test("a revoked proxy, of which nothing at all can be read, reaches the caller as itself, logged once by the describer's fixed text", async () =>
    {
        const { proxy: thrown, revoke } = Proxy.revocable({}, {});

        revoke();

        const manager = syncQueueOver();

        recordEveryRun(() =>
        {
            throw thrown;
        });

        const { rejected } = await rejectionHeldInRecord(async () => await manager.push(RecordingJob, null));

        expect(rejected === thrown).toBe(true);
        expect((await onlyQueueChannelRecord()).message).toBe(finalFailureReportOf("RecordingJob", ThrownValueDescriber.UNDESCRIBABLE_VALUE));
    });
});

describe("SyncQueueDriver: the depth guard on nested sync jobs", () =>
{
    test("a chain of exactly MAXIMUM_SYNC_JOB_DEPTH nested jobs runs to its end, each job seeing the chain around it", async () =>
    {
        expect(SyncJobChain.MAXIMUM_SYNC_JOB_DEPTH).toBe(100);

        const manager = syncQueueOver();
        const chainsSeen = queueNestedChainOf(manager, 100);

        await manager.push(RecordingJob, null);

        expect(chainsSeen).toHaveLength(100);
        expect(chainsSeen[0]).toEqual(["RecordingJob"]);
        expect(chainsSeen[1]).toEqual(["RecordingJob", "PingJob"]);
        expect(chainsSeen[2]).toEqual(["RecordingJob", "PingJob", "PongJob"]);
        expect(chainsSeen[99]).toHaveLength(100);
        expect(chainsSeen[99]?.at(-1)).toBe("PingJob");
        expect(await queueChannelRecords()).toHaveLength(0);
    });

    test("the job that would be the 101st is refused before it runs, with SyncJobDepthExceededError naming the ten most recent jobs, oldest first", async () =>
    {
        const manager = syncQueueOver();
        const chainsSeen = queueNestedChainOf(manager, 101);
        const hookErrors = recordEveryFailedHook();

        const failure = await FailureCapture.rejection(async () => await manager.push(RecordingJob, null), SyncJobDepthExceededError);

        // The hundredth job's push was refused, so the 101st never started.
        expect(chainsSeen).toHaveLength(100);

        // The chain is RecordingJob, then PingJob and PongJob in turn, so
        // its 91st to 100th jobs start with PongJob and end with PingJob,
        // the job whose push was refused.
        const expectedRecentJobs = ["PongJob", "PingJob", "PongJob", "PingJob", "PongJob", "PingJob", "PongJob", "PingJob", "PongJob", "PingJob"];

        expect(failure.maximumDepth).toBe(100);
        expect(failure.recentJobNames).toEqual(expectedRecentJobs);
        expect(failure.code).toBe("queue-sync-job-depth-exceeded");
        expect(failure.message).toContain("passed 100 levels, which is almost always a cycle");
        expect(failure.message).toContain(`The most recent jobs, oldest first: ${expectedRecentJobs.join(" → ")}. Break the cycle.`);

        // Every job in the chain failed with that one error and ran
        // failed(), and the caller hears it as itself.
        expect(hookErrors).toHaveLength(100);
        expect(hookErrors.every((hookError) => hookError === failure)).toBe(true);

        // It is reported once, by the hundredth job, whose push was refused:
        // each job further out fails on an error a job it queued reported.
        const report = await onlyQueueChannelRecord();

        expect(report.level).toBe(LogLevel.ERROR);
        expect(report.message).toBe(finalFailureReportOf("PingJob", failure.message));
        expect(report.context["job"]).toBe("PingJob");
    });

    test("the chain is not left behind by a refused cycle: the next job queued from outside starts a chain of one", async () =>
    {
        const manager = syncQueueOver();

        queueNestedChainOf(manager, 101);
        await FailureCapture.rejection(async () => await manager.push(RecordingJob, null), SyncJobDepthExceededError);

        const observedRuns = recordEveryRun();

        await manager.push(PongJob);

        expect(onlyRunOf(observedRuns).chain).toEqual(["PongJob"]);
        expect(SyncJobChain.current().jobNames).toEqual([]);
    });

    test("the guard counts nesting, not jobs: one job queueing more jobs than the limit, one after another, runs them all", async () =>
    {
        const siblingCount = SyncJobChain.MAXIMUM_SYNC_JOB_DEPTH + 50;
        const manager = syncQueueOver();
        const siblingChains: (readonly string[])[] = [];

        SyncJobSteps.whenHandled(async (run) =>
        {
            if (run.jobName === "RecordingJob")
            {
                for (let siblingNumber = 0; siblingNumber < siblingCount; siblingNumber += 1)
                {
                    await manager.push(PingJob);
                }

                return;
            }

            siblingChains.push([...SyncJobChain.current().jobNames]);
        });

        await manager.push(RecordingJob, null);

        expect(siblingChains).toHaveLength(siblingCount);
        expect(siblingChains.every((chain) => chain.length === 2 && chain[0] === "RecordingJob" && chain[1] === "PingJob")).toBe(true);
    });
});

/**
 * A sync job's failure reaches the job that queued it as the error its
 * code threw, and that job usually fails on it too. The sync job's chain
 * has reported it, so the queuing job's chain does not report it again,
 * while each job still runs its failed() hook.
 */
describe("SyncQueueDriver: a failure reported once across nested jobs", () =>
{
    test("a failure that passes out through the job that queued it is reported once, by the job that threw it, and both jobs run failed()", async () =>
    {
        const manager = syncQueueOver();
        const failure = new LedgerFailure("the nested ledger was locked");

        SyncJobSteps.whenHandled(async (run) =>
        {
            if (run.jobName === "RecordingJob")
            {
                await manager.push(PingJob);

                return;
            }

            throw failure;
        });

        const hookErrors = recordEveryFailedHook();

        expect(await FailureCapture.rejection(async () => await manager.push(RecordingJob, null))).toBe(failure);
        expect(hookErrors).toEqual([failure, failure]);

        const report = await onlyQueueChannelRecord();

        expect(report.message).toBe(finalFailureReportOf("PingJob", "the nested ledger was locked"));
        expect(report.context["job"]).toBe("PingJob");
    });

    test("a job that catches its sync job's failure and fails with an error of its own reports its own: each failure is reported once", async () =>
    {
        const manager = syncQueueOver();

        SyncJobSteps.whenHandled(async (run) =>
        {
            if (run.jobName === "RecordingJob")
            {
                try
                {
                    await manager.push(PingJob);
                }
                catch
                {
                    throw new LedgerFailure("the outer ledger gave up");
                }

                return;
            }

            throw new LedgerFailure("the nested ledger was locked");
        });

        await FailureCapture.rejection(async () => await manager.push(RecordingJob, null), LedgerFailure);

        expect((await queueChannelRecords()).map((record) => [record.context["job"], record.message])).toEqual([
            ["PingJob", finalFailureReportOf("PingJob", "the nested ledger was locked")],
            ["RecordingJob", finalFailureReportOf("RecordingJob", "the outer ledger gave up")],
        ]);
    });

    test("the record is each job's own: one error object thrown by two sync jobs a job queues in turn is reported by each of them", async () =>
    {
        const manager = syncQueueOver();
        const sharedFailure = new LedgerFailure("the shared ledger was locked");

        SyncJobSteps.whenHandled(async (run) =>
        {
            if (run.jobName !== "RecordingJob")
            {
                throw sharedFailure;
            }

            for (const nestedJob of [PingJob, PongJob])
            {
                await FailureCapture.rejection(async () => await manager.push(nestedJob), LedgerFailure);
            }
        });

        await manager.push(RecordingJob, null);

        expect((await queueChannelRecords()).map((record) => record.context["job"])).toEqual(["PingJob", "PongJob"]);
    });

    test("a thrown value that is not an object cannot be recognised later, so each job it passes out through reports it", async () =>
    {
        const manager = syncQueueOver();

        SyncJobSteps.whenHandled(async (run) =>
        {
            if (run.jobName === "RecordingJob")
            {
                await manager.push(PingJob);

                return;
            }

            throw "the nested ledger threw a string";
        });

        expect(await FailureCapture.rejection(async () => await manager.push(RecordingJob, null))).toBe("the nested ledger threw a string");
        expect((await queueChannelRecords()).map((record) => [record.context["job"], record.message])).toEqual([
            ["PingJob", finalFailureReportOf("PingJob", "the nested ledger threw a string")],
            ["RecordingJob", finalFailureReportOf("RecordingJob", "the nested ledger threw a string")],
        ]);
    });

    test("the queuing job's own exception handler still decides on such a failure, without reporting it again", async () =>
    {
        const manager = syncQueueOver();
        const failure = new LedgerFailure("the nested ledger was locked");
        const handlerCalls: string[] = [];

        SyncJobSteps.whenHandled(async (run) =>
        {
            if (run.jobName === "SelfHandledJob")
            {
                await manager.push(PingJob);

                return;
            }

            throw failure;
        });
        SyncJobSteps.handlerBehaves({
            report: () =>
            {
                handlerCalls.push("report");

                return ExceptionReport.error("the self-handled job's handler reported it");
            },
            render: (error) =>
            {
                handlerCalls.push(error === failure ? "render the nested failure" : "render something else");

                return JobOutcome.drop();
            },
        });

        // Dropped by its handler, so the job's failure is not the caller's.
        await manager.push(SelfHandledJob, null);

        expect(handlerCalls).toEqual(["render the nested failure"]);
        expect((await onlyQueueChannelRecord()).context["job"]).toBe("PingJob");
    });
});

describe("SyncQueueDriver: the production warning", () =>
{
    test("in production, a connection's first job logs one warning naming the connection and that job, and its later jobs log none", async () =>
    {
        const manager = syncQueueOver({ isProductionEnvironment: true });
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null);
        await manager.push(RecordingJob, null);
        await manager.push(PingJob);

        expect(observedRuns).toHaveLength(3);

        const warning = await onlyQueueChannelRecord();

        expect(warning.level).toBe(LogLevel.WARN);
        expect(warning.message).toContain(productionWarningFor("sync"));
        expect(warning.message).toContain("Logged for this connection's first job only.");
        expect(warning.context).toEqual({ job: "RecordingJob", jobId: observedRuns[0]?.context.jobId });
    });

    test("in production, each sync connection warns once, at its own first job", async () =>
    {
        const manager = syncQueueOver({ isProductionEnvironment: true });
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null);
        await manager.push(PingJob, undefined, { connection: "reports" });
        await manager.push(RecordingJob, null, { connection: "reports" });
        await manager.push(PongJob);

        const warnings = await queueChannelRecords();

        expect(warnings).toHaveLength(2);
        expect(warnings[0]?.message).toContain(productionWarningFor("sync"));
        expect(warnings[0]?.context).toEqual({ job: "RecordingJob", jobId: observedRuns[0]?.context.jobId });
        expect(warnings[1]?.message).toContain(productionWarningFor("reports"));
        expect(warnings[1]?.context).toEqual({ job: "PingJob", jobId: observedRuns[1]?.context.jobId });
    });

    test("outside production, a sync connection's jobs log nothing", async () =>
    {
        const manager = syncQueueOver({ isProductionEnvironment: false });
        const observedRuns = recordEveryRun();

        await manager.push(RecordingJob, null);
        await manager.push(RecordingJob, null, { connection: "reports" });

        expect(observedRuns).toHaveLength(2);
        expect(await queueChannelRecords()).toHaveLength(0);
    });

    test("the warning is logged as the job runs, so a job that fails still warns, ahead of its failure, and is still the connection's first", async () =>
    {
        const manager = syncQueueOver({ isProductionEnvironment: true });
        let runNumber = 0;

        recordEveryRun(() =>
        {
            runNumber += 1;

            if (runNumber === 1)
            {
                throw new LedgerFailure("The first job failed.");
            }
        });

        await FailureCapture.rejection(async () => await manager.push(RecordingJob, null), LedgerFailure);
        await manager.push(RecordingJob, null);

        const records = await queueChannelRecords();

        expect(records.map((record) => record.level)).toEqual([LogLevel.WARN, LogLevel.ERROR]);
        expect(records[0]?.message).toContain(productionWarningFor("sync"));
        expect(records[1]?.message).toBe(finalFailureReportOf("RecordingJob", "The first job failed."));
    });

    test("a push refused before it reaches the driver warns of nothing, and the first job that does run is the one that warns", async () =>
    {
        const manager = syncQueueOver({ isProductionEnvironment: true });
        const observedRuns = recordEveryRun();

        const refusal = await FailureCapture.rejection(
            async () => await manager.push(RecordingJob, { amount: Number.NaN }),
            JobPayloadError
        );

        expect(refusal).toMatchObject({ path: "payload.amount", reason: "not-finite" });
        expect(observedRuns).toHaveLength(0);
        expect(await queueChannelRecords()).toHaveLength(0);

        await manager.push(RecordingJob, null);

        expect(await onlyQueueChannelRecord()).toMatchObject({ context: { jobId: onlyRunOf(observedRuns).context.jobId } });
    });

    test("a push rolled back with its transaction warns of nothing, since its job never ran, and the first job that does run is the one that warns", async () =>
    {
        const fakeDatabase = FakeDatabase.create();

        try
        {
            const manager = syncQueueOver({ isProductionEnvironment: true, container: fixtureContainerOver(fakeDatabase) });
            const observedRuns = recordEveryRun();

            const rollback = await runInTestRequestScope(async () =>
                await FailureCapture.rejection(
                    async () => await fakeDatabase.manager.connection().transaction(async () =>
                    {
                        await manager.push(RecordingJob, null);

                        throw new RollbackRequested();
                    }),
                    RollbackRequested
                ),
            { channel: RequestScopeChannel.HTTP });

            expect(rollback).toBeInstanceOf(RollbackRequested);
            expect(observedRuns).toHaveLength(0);
            expect(await queueChannelRecords()).toHaveLength(0);

            await manager.push(RecordingJob, null);

            expect(await onlyQueueChannelRecord()).toMatchObject({ context: { jobId: onlyRunOf(observedRuns).context.jobId } });
        }
        finally
        {
            await fakeDatabase.release();
        }
    });

    test("a push inside a transaction that commits warns at the COMMIT, when its job runs, never at the push", async () =>
    {
        const fakeDatabase = FakeDatabase.create();

        try
        {
            const manager = syncQueueOver({ isProductionEnvironment: true, container: fixtureContainerOver(fakeDatabase) });
            const observedRuns = recordEveryRun();

            const beforeCommit = await runInTestRequestScope(async () =>
                await fakeDatabase.manager.connection().transaction(async () =>
                {
                    await manager.push(RecordingJob, null);

                    return { jobsRun: observedRuns.length, queueRecords: (await queueChannelRecords()).length };
                }),
            { channel: RequestScopeChannel.HTTP });

            expect(beforeCommit).toEqual({ jobsRun: 0, queueRecords: 0 });
            expect(observedRuns).toHaveLength(1);
            expect(await onlyQueueChannelRecord()).toMatchObject({ context: { jobId: onlyRunOf(observedRuns).context.jobId } });
        }
        finally
        {
            await fakeDatabase.release();
        }
    });
});
