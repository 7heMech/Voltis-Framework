import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { JobExceptionHandlerMapping } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import type { JobKernel } from "#voltis/modules/Job/JobKernel";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import type { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import type { OldestFinishedJobReader } from "#voltis/modules/Queue/History/Types/OldestFinishedJobReader";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { ScheduleRunner } from "#voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduleEntry } from "#voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { QueueSelection } from "#voltis/modules/Queue/Types/QueueSelection";
import { QueueWorker } from "#voltis/modules/Queue/Worker/QueueWorker";
import type { QueueWorkerEnding } from "#voltis/modules/Queue/Worker/Types/QueueWorkerEnding";
import { clearGlobalConfigState, installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InMemoryQueueDriver } from "#voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { InProcessLeaseThreads } from "#voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { ProbeNote } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import { RecordingScheduleTimers } from "#voltis/modules/Testing/Internal/Queue/RecordingScheduleTimers";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/** What a case states about its worker; everything else takes the harness's defaults. */
export type InProcessQueueWorkerOptions = {
    /** The id the worker reserves jobs under; {@link InProcessQueueWorker.WORKER_ID} when absent. Two workers over one store need two ids. */
    readonly workerId?: string;

    /** The lowest level the captured logger keeps; the default bootstrap's, info, when absent. */
    readonly logLevel?: LogLevel;

    /** `worker.lease`; a minute when absent. */
    readonly leaseMs?: number;

    /** `worker.pollInterval`; 20 milliseconds when absent, so an idle worker looks again soon. */
    readonly pollIntervalMs?: number;

    /** `worker.drainTimeout`; 200 milliseconds when absent. */
    readonly drainTimeoutMs?: number;

    /** `worker.blockedThreadGrace`; the worker's own default, 30 seconds, when absent. */
    readonly blockedThreadGraceMs?: number;

    /** `finishedJobs.enabled`; `true` when absent, as the shipped config sets it. */
    readonly keepsFinishedJobs?: boolean;

    /** What the starting worker reads as the oldest finished job's age; none kept when absent. */
    readonly oldestFinishedJobAgeMs?: () => Promise<number | null>;

    readonly selection?: QueueSelection;
    readonly maxJobs?: number | null;
    readonly maxRuntimeMs?: number | null;

    /** `app.shutdown.timeoutMs`, the shortest a watch of the exit runs, with the grace period; a second when absent. */
    readonly shutdownTimeoutMs?: number;

    /** The kernel's mapped handlers, as an app's `bootstrap/JobKernel.ts` declares them; none when absent. */
    readonly exceptionHandlers?: readonly JobExceptionHandlerMapping[];

    /** The schedule's entries on the worker's connection; none when absent. */
    readonly scheduleEntries?: readonly ScheduleEntry[];

    /** The schedule runner itself, for a case that makes one fail; one over `scheduleEntries` when absent. */
    readonly scheduleRunner?: ScheduleRunner;

    /** The lease threads; fresh in-process ones when absent. */
    readonly threads?: InProcessLeaseThreads;

    /** The store; a fresh `InMemoryQueueDriver` when absent. */
    readonly driver?: InMemoryQueueDriver;
};

/**
 * A `QueueWorker` run in-process, for the suites that test the worker
 * itself: it takes jobs from an `InMemoryQueueDriver`, runs them through a
 * real `JobKernel` over the queue's live fixture (`queue-live-app`), whose
 * Probe jobs write what they did to a note file, and keeps leases through
 * in-process lease threads (`InProcessLeaseThreads`), so a case scripts
 * every renewal and moves the thread's time by hand. Its logs are captured,
 * and it installs the config the worker reads at run time
 * (`datetime.iso.precision`), as a booted app's would.
 *
 * The fixture is scanned once per process; each harness gets a container of
 * its own over that scan. A job that blocks its thread blocks the runner
 * too, so such cases belong to the live tier, through `QueueLiveApp`.
 *
 * Each harness makes a directory of its own for the note files, which
 * {@link removeAll} removes, from a suite's `afterEach`, once every worker
 * still running has stopped, with the logger it installed put back and the
 * global config cleared.
 */
export class InProcessQueueWorker
{
    public static readonly displayName: string = "InProcessQueueWorker";

    /** The worker id a harness runs under unless its options name another. */
    public static readonly WORKER_ID: string = "in-process-host:4242:0197c0ffee42";

    /** How long {@link removeAll} waits for a running worker to stop before it removes the harness anyway. */
    public static readonly STOP_WAIT_MS: number = 5_000;

    private static readonly FIXTURE_ROOT: string = fileURLToPath(
        new URL("../../../Queue/tests/fixtures/queue-live-app", import.meta.url)
    );

    private static scannedFixture: Promise<ScannedFixtureTree> | null = null;

    private static readonly openHarnesses: Set<InProcessQueueWorker> = new Set();

    private running: Promise<QueueWorkerEnding> | null = null;
    private readonly takingJobs: PromiseWithResolvers<void> = Promise.withResolvers<void>();

    private constructor(
        public readonly workerId: string,
        public readonly worker: QueueWorker,
        public readonly driver: InMemoryQueueDriver,
        public readonly threads: InProcessLeaseThreads,
        public readonly kernel: JobKernel,
        public readonly container: ServiceContainer,
        public readonly settings: QueueSettings,
        public readonly logs: CapturingTransport,
        private readonly fixture: ScannedFixtureTree,
        private readonly notesDirectory: string,
        private readonly restoreLogger: () => void
    ) {}

    /** A worker built as `options` says, not yet running. */
    public static async create(options: InProcessQueueWorkerOptions = {}): Promise<InProcessQueueWorker>
    {
        InProcessQueueWorker.scannedFixture ??= ScannedFixtureTree.scan(InProcessQueueWorker.FIXTURE_ROOT);

        const fixture = await InProcessQueueWorker.scannedFixture;
        const workerId = options.workerId ?? InProcessQueueWorker.WORKER_ID;
        const capture = installCapturingLogger();

        if (options.logLevel !== undefined)
        {
            getGlobalLogger().setLevel(options.logLevel);
        }

        const runtimeConfig = new ConfigRepository();

        runtimeConfig.set("datetime.iso.precision", "milliseconds");
        installTestConfigRepository(runtimeConfig);

        const container = fixture.createContainer();
        const kernel = JobKernelHarness.kernelOver(container, { exceptionHandlers: options.exceptionHandlers ?? [] });
        const keepsFinishedJobs = options.keepsFinishedJobs ?? true;
        const driver = options.driver ?? new InMemoryQueueDriver({
            keepsFinishedJobs: keepsFinishedJobs,
            leaseRenewalPlan: (workerId) => InProcessLeaseThreads.planFor(workerId),
        });
        const threads = options.threads ?? new InProcessLeaseThreads();
        const settings = QueueSettings.fromConfig({
            default: "database",
            connections: { database: { driver: "database", connection: "primary" } },
            worker: {
                lease: Duration.ofMilliseconds(options.leaseMs ?? 60_000),
                pollInterval: Duration.ofMilliseconds(options.pollIntervalMs ?? 20),
                drainTimeout: Duration.ofMilliseconds(options.drainTimeoutMs ?? 200),
                blockedThreadGrace: Duration.ofMilliseconds(
                    options.blockedThreadGraceMs ?? QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS
                ),
            },
            finishedJobs: { enabled: keepsFinishedJobs },
        }, false, "UTC");
        const history: OldestFinishedJobReader = {
            oldestFinishedJobAgeMs: options.oldestFinishedJobAgeMs ?? (async () => null),
        };
        const scheduleRunner = options.scheduleRunner ?? new ScheduleRunner({
            workerId: workerId,
            entries: options.scheduleEntries ?? [],
            driver: driver,
            startTimer: new RecordingScheduleTimers().startTimer,
        });
        const worker = new QueueWorker(
            {
                connectionName: "database",
                selection: options.selection ?? { kind: "every-queue" },
                maxJobs: options.maxJobs ?? null,
                maxRuntimeMs: options.maxRuntimeMs ?? null,
                shutdownTimeoutMs: options.shutdownTimeoutMs ?? 1_000,
            },
            {
                workerId: workerId,
                driver: driver,
                jobKernel: kernel,
                history: history,
                scheduleRunner: scheduleRunner,
                settings: settings,
                container: container,
                startLeaseThread: threads.starter,
            }
        );
        const harness = new InProcessQueueWorker(
            workerId,
            worker,
            driver,
            threads,
            kernel,
            container,
            settings,
            capture.transport,
            fixture,
            mkdtempSync(joinPath(tmpdir(), "voltis-in-process-worker-")),
            capture.restore
        );

        InProcessQueueWorker.openHarnesses.add(harness);

        return harness;
    }

    /**
     * Stops every harness's worker and waits, up to {@link STOP_WAIT_MS}
     * each, for the ones still running to return, so none logs after its
     * logger is put back; then removes each harness's note files and puts
     * back the logger it installed, newest first, and clears the global
     * config. A worker that has not returned within the wait is named in
     * the error this rejects with, after the cleanup.
     */
    public static async removeAll(): Promise<void>
    {
        const harnesses = [...InProcessQueueWorker.openHarnesses].reverse();
        const stillRunning: string[] = [];

        InProcessQueueWorker.openHarnesses.clear();

        for (const harness of harnesses)
        {
            harness.worker.stopNow();

            if (harness.running !== null && await harness.hasStoppedWithin(InProcessQueueWorker.STOP_WAIT_MS) === false)
            {
                stillRunning.push(harness.workerId);
            }
        }

        for (const harness of harnesses)
        {
            harness.restoreLogger();
            rmSync(harness.notesDirectory, { recursive: true, force: true });
        }

        clearGlobalConfigState();

        if (stillRunning.length > 0)
        {
            throw new Error(
                `The in-process workers ${stillRunning.join(", ")} had not stopped ${InProcessQueueWorker.STOP_WAIT_MS}ms ` +
                "after being told to stop at once, so a job they ran may still be running."
            );
        }
    }

    /** The key the fixture's job class `jobName` is queued under. */
    public classKeyOf(jobName: string): string
    {
        return this.fixture.classKeyOf(jobName);
    }

    /** The path of the note file named `name`, in the harness's own directory. */
    public noteFile(name: string): string
    {
        return joinPath(this.notesDirectory, `${name}.jsonl`);
    }

    /** Every note written to the note file named `name`, oldest first. */
    public notes(name: string): readonly ProbeNote[]
    {
        return QueueLiveApp.notesIn(this.noteFile(name));
    }

    /**
     * Queues the fixture's job `jobName`, its note file named `noteName`,
     * with the payload's other fields from `extraPayload` and the envelope's
     * from `overrides`, and hands back what was queued. The job class's own
     * statics (`maxAttempts`, `timeout`, `backoff`, `onLeaseLost`,
     * `runOnce`) are not read: the envelope holds `TestJobEnvelopes`'
     * defaults unless `overrides` states them, as a case pushing through
     * the queue manager would never need.
     */
    public async push(
        jobName: string,
        noteName: string,
        extraPayload: Readonly<Record<string, string | number | boolean>> = {},
        overrides: Partial<QueuedJobEnvelope> = {}
    ): Promise<QueuedJobEnvelope>
    {
        const envelope = TestJobEnvelopes.of({
            id: Bun.randomUUIDv7(),
            job: this.classKeyOf(jobName),
            payload: { noteFile: this.noteFile(noteName), ...extraPayload },
            ...overrides,
        });

        await this.driver.push(envelope);

        return envelope;
    }

    /**
     * Whether the running worker returned within `waitMs`. A worker that
     * rejected has stopped too: its failure is the case's to report.
     */
    private async hasStoppedWithin(waitMs: number): Promise<boolean>
    {
        const stopped = (this.running ?? Promise.resolve()).then(
            () => true,
            () => true
        );
        const waitedOut = Bun.sleep(waitMs).then(() => false);

        return await Promise.race([stopped, waitedOut]);
    }

    /** Starts the worker, once, and hands back how it ends. */
    public run(): Promise<QueueWorkerEnding>
    {
        this.running ??= this.worker.run({ onTakingJobs: () => this.takingJobs.resolve() });

        return this.running;
    }

    /** Resolves once the running worker is taking jobs. */
    public async whenTakingJobs(): Promise<void>
    {
        await this.takingJobs.promise;
    }

    /** The records the worker logged on the `Queue` channel, at `level` when one is given. */
    public async queueRecords(level: LogLevel | null = null): Promise<readonly LogRecord[]>
    {
        const records = await recordsCapturedOnChannel(this.logs, "Queue");

        return level === null ? records : records.filter((record) => record.level === level);
    }
}
