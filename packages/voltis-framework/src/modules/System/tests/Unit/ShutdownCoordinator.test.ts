import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import type { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { HttpServerStopOptions } from "#voltis/modules/Server/HttpServer";
import type { ResolvedShutdownConfig } from "#voltis/modules/System/Config/ShutdownConfig";
import { MAXIMUM_SHUTDOWN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";
import { ShutdownCoordinator } from "#voltis/modules/System/Shutdown/ShutdownCoordinator";
import { ShutdownError } from "#voltis/modules/System/Shutdown/ShutdownError";
import type { ShutdownObserver } from "#voltis/modules/System/Shutdown/ShutdownObserver";
import type {
    ModuleShutdownFailure,
    ShutdownCallback,
    ShutdownReport,
    ShutdownStepName,
    ShutdownStepRecord,
} from "#voltis/modules/System/Shutdown/ShutdownReport";
import { ShutdownStepFailedError } from "#voltis/modules/System/Shutdown/ShutdownStepFailedError";
import { ShutdownTimedOutError } from "#voltis/modules/System/Shutdown/ShutdownTimedOutError";
import type { ShutdownBudget } from "#voltis/modules/System/Shutdown/ShutdownBudget";
import type { SystemKernel } from "#voltis/modules/System/SystemKernel";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

// Real seconds of waiting (the watchdog's fixed 1s logger grace), so it
// runs under the slow gate — `bun run test:all:slow` / CI executes it.
const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * Unit coverage for the phased graceful-shutdown workflow that
 * `Application.shutdown()` delegates to. The coordinator is driven
 * directly against hand-built fakes — a fake kernel, a fake logger, fake
 * observers — because the contract under test is the PHASE MACHINERY:
 * which steps run, in what order, what a step's outcome is recorded as,
 * how failures accumulate, and when the watchdog cuts the run short.
 *
 * Real `Application` wiring, real modules, the reverse-order mechanics
 * inside `ModuleRegistrar.shutdownAll`, the console reporter's rendering
 * of these events, and boot-time validation of the timings all live
 * elsewhere — this file deliberately stops at the coordinator's edge.
 *
 * Timings are deliberately small (tens of milliseconds) with generous
 * upper bounds: the assertions are about ordering and outcomes, never
 * about wall-clock precision.
 */

const DEFAULT_TEST_TIMINGS: ResolvedShutdownConfig = {
    httpDrainTimeoutMs: 25,
    timeoutMs: 2_000,
};

/** The coordinator's six phases, in the order its docblock documents. */
const ALL_STEPS_IN_ORDER: readonly ShutdownStepName[] = [
    "http-drain",
    "app-callbacks",
    "userland-module-hooks",
    "framework-module-hooks",
    "container-dispose",
    "logger-close",
];

async function waitFor(milliseconds: number): Promise<void>
{
    await new Promise<void>((resolve) =>
    {
        setTimeout(resolve, milliseconds);
    });
}

/**
 * Ordered event log shared by every fake in a test, so a single
 * assertion can pin the sequence across the kernel, the logger, the
 * callbacks and the observers.
 */
class ShutdownEventRecorder
{
    private readonly recordedEvents: string[] = [];

    public record(event: string): void
    {
        this.recordedEvents.push(event);
    }

    public events(): readonly string[]
    {
        return [...this.recordedEvents];
    }

    public positionOf(event: string): number
    {
        return this.recordedEvents.indexOf(event);
    }

    public occurrencesOf(event: string): number
    {
        return this.recordedEvents.filter((recordedEvent) => recordedEvent === event).length;
    }
}

type ModuleHookPass = (onModuleHook: (moduleName: string) => void) => Promise<readonly ModuleShutdownFailure[]>;

type FakeKernelBehaviour = {
    /** Runs inside `stop()`, after the call has been recorded. */
    readonly onStop?: (options: HttpServerStopOptions) => Promise<void>;
    readonly userlandPass?: ModuleHookPass;
    readonly frameworkPass?: ModuleHookPass;
    readonly onDispose?: () => void;
};

/**
 * The narrow slice of `SystemKernel` the coordinator actually touches:
 * `stop()`, the two module-hook passes, and `container.dispose()`.
 */
class FakeSystemKernel
{
    public readonly stopOptionsSeen: HttpServerStopOptions[] = [];

    /** What the framework-hook pass received — null until it runs. */
    public receivedShutdownBudget: ShutdownBudget | null = null;

    private readonly recorder: ShutdownEventRecorder;
    private readonly behaviour: FakeKernelBehaviour;

    public constructor(recorder: ShutdownEventRecorder, behaviour: FakeKernelBehaviour = {})
    {
        this.recorder = recorder;
        this.behaviour = behaviour;
    }

    public get container(): { readonly dispose: () => void }
    {
        return {
            dispose: (): void =>
            {
                this.recorder.record("kernel.container.dispose");
                this.behaviour.onDispose?.();
            },
        };
    }

    public async stop(options: HttpServerStopOptions): Promise<void>
    {
        this.recorder.record("kernel.stop");
        this.stopOptionsSeen.push(options);

        if (this.behaviour.onStop !== undefined)
        {
            await this.behaviour.onStop(options);
        }
    }

    public async shutdownUserlandModules(
        onModuleHook: (moduleName: string) => void
    ): Promise<readonly ModuleShutdownFailure[]>
    {
        this.recorder.record("kernel.shutdownUserlandModules");

        if (this.behaviour.userlandPass === undefined)
        {
            return [];
        }

        return await this.behaviour.userlandPass(onModuleHook);
    }

    public async shutdownFrameworkModules(
        onModuleHook: (moduleName: string) => void,
        shutdownBudget?: ShutdownBudget
    ): Promise<readonly ModuleShutdownFailure[]>
    {
        this.recorder.record("kernel.shutdownFrameworkModules");
        this.receivedShutdownBudget = shutdownBudget ?? null;

        if (this.behaviour.frameworkPass === undefined)
        {
            return [];
        }

        return await this.behaviour.frameworkPass(onModuleHook);
    }

    /** The coordinator only consumes the four members above. */
    public asSystemKernel(): SystemKernel
    {
        return this as unknown as SystemKernel;
    }
}

/** The two Logger members the coordinator uses: `channel()` and `close()`. */
class FakeLogger
{
    public closeCallCount: number = 0;
    /** Every narration line the coordinator wrote through this logger. */
    public readonly loggedMessages: string[] = [];
    /** The same lines tagged with their level, as `"level: message"`. */
    public readonly levelledMessages: string[] = [];

    private readonly recorder: ShutdownEventRecorder;
    private readonly onClose: (() => Promise<void>) | null;

    public constructor(recorder: ShutdownEventRecorder, onClose: (() => Promise<void>) | null = null)
    {
        this.recorder = recorder;
        this.onClose = onClose;
    }

    /**
     * The coordinator narrates through its INJECTED logger (never the
     * global `log()` facade — a second app's boot would repoint that),
     * so the fake records what was written at every level.
     */
    public channel(_channelName: string): Record<"debug" | "info" | "warn" | "error", (message: string) => void>
    {
        const recordAtLevel = (level: "debug" | "info" | "warn" | "error") =>
        {
            return (message: string): void =>
            {
                this.loggedMessages.push(message);
                this.levelledMessages.push(`${level}: ${message}`);
            };
        };

        return {
            debug: recordAtLevel("debug"),
            info: recordAtLevel("info"),
            warn: recordAtLevel("warn"),
            error: recordAtLevel("error"),
        };
    }

    public async close(): Promise<void>
    {
        this.closeCallCount += 1;
        this.recorder.record("logger.close");

        if (this.onClose !== null)
        {
            await this.onClose();
        }
    }

    public asLogger(): Logger
    {
        return this as unknown as Logger;
    }
}

/** Observer implementing every member, including the optional `stepStarted`. */
class RecordingShutdownObserver implements ShutdownObserver
{
    public readonly notifications: string[] = [];
    public readonly drainCounts: number[] = [];
    public readonly finishedReports: ShutdownReport[] = [];
    public readonly finishedRecords: ShutdownStepRecord[] = [];

    private readonly label: string;
    private readonly recorder: ShutdownEventRecorder | null;

    public constructor(label: string = "observer", recorder: ShutdownEventRecorder | null = null)
    {
        this.label = label;
        this.recorder = recorder;
    }

    public shutdownStarted(): void
    {
        this.note("shutdownStarted");
    }

    public stepStarted(step: ShutdownStepName): void
    {
        this.note(`stepStarted:${step}`);
    }

    public drainProgress(pendingRequests: number): void
    {
        this.drainCounts.push(pendingRequests);
        this.note(`drainProgress:${pendingRequests}`);
    }

    public stepFinished(record: ShutdownStepRecord): void
    {
        this.finishedRecords.push(record);
        this.note(`stepFinished:${record.step}:${record.outcome}`);
    }

    public shutdownFinished(report: ShutdownReport): void
    {
        this.finishedReports.push(report);
        this.note(`shutdownFinished:${report.outcome}`);
    }

    public forcedExit(signalName: string): void
    {
        this.note(`forcedExit:${signalName}`);
    }

    private note(notification: string): void
    {
        this.notifications.push(notification);
        this.recorder?.record(`${this.label}.${notification}`);
    }
}

/**
 * Observer that omits the optional `stepStarted` member — the shape most
 * embedders will write, and the one that proves the coordinator's
 * optional-call guard is real.
 */
class StepStartAgnosticShutdownObserver implements ShutdownObserver
{
    public readonly notifications: string[] = [];

    public shutdownStarted(): void
    {
        this.notifications.push("shutdownStarted");
    }

    public drainProgress(pendingRequests: number): void
    {
        this.notifications.push(`drainProgress:${pendingRequests}`);
    }

    public stepFinished(record: ShutdownStepRecord): void
    {
        this.notifications.push(`stepFinished:${record.step}`);
    }

    public shutdownFinished(report: ShutdownReport): void
    {
        this.notifications.push(`shutdownFinished:${report.outcome}`);
    }

    public forcedExit(signalName: string): void
    {
        this.notifications.push(`forcedExit:${signalName}`);
    }
}

/** Observer that fails on every notification it receives. */
class AlwaysThrowingShutdownObserver implements ShutdownObserver
{
    public shutdownStarted(): void
    {
        throw new Error("observer refused to acknowledge the start");
    }

    public stepStarted(step: ShutdownStepName): void
    {
        throw new Error(`observer refused to acknowledge the start of ${step}`);
    }

    public drainProgress(pendingRequests: number): void
    {
        throw new Error(`observer refused to acknowledge ${pendingRequests} pending requests`);
    }

    public stepFinished(record: ShutdownStepRecord): void
    {
        throw new Error(`observer refused to acknowledge the end of ${record.step}`);
    }

    public shutdownFinished(report: ShutdownReport): void
    {
        throw new Error(`observer refused to acknowledge the ${report.outcome} ending`);
    }

    public forcedExit(signalName: string): void
    {
        throw new Error(`observer refused to acknowledge ${signalName}`);
    }
}

/**
 * Redirects `process.stderr.write` into memory. The coordinator writes
 * directly to stderr in the two places the logger cannot be trusted — a
 * throwing observer, and a logger that fails to close on the timed-out
 * path — so capturing it is the only way to assert those notices.
 */
class StderrCapture
{
    private readonly writtenChunks: string[] = [];
    private readonly originalWrite: typeof process.stderr.write;

    private constructor()
    {
        this.originalWrite = process.stderr.write.bind(process.stderr);
    }

    public static install(): StderrCapture
    {
        const capture = new StderrCapture();

        process.stderr.write = ((chunk: unknown): boolean =>
        {
            capture.writtenChunks.push(String(chunk));
            return true;
        }) as unknown as typeof process.stderr.write;

        return capture;
    }

    public text(): string
    {
        return this.writtenChunks.join("");
    }

    public restore(): void
    {
        process.stderr.write = this.originalWrite;
    }
}

type CoordinatorSetup = {
    readonly recorder: ShutdownEventRecorder;
    readonly kernel: FakeSystemKernel | null;
    readonly logger: FakeLogger;
    readonly callbacks?: readonly ShutdownCallback[];
    readonly timings?: ResolvedShutdownConfig;
    readonly observers?: readonly ShutdownObserver[];
    readonly markHttpStopped?: () => void;
    readonly isStoppingLiveServer?: boolean;
};

function createCoordinator(setup: CoordinatorSetup): ShutdownCoordinator
{
    return new ShutdownCoordinator({
        kernel: setup.kernel === null ? null : setup.kernel.asSystemKernel(),
        logger: setup.logger.asLogger(),
        shutdownCallbacks: setup.callbacks ?? [],
        timings: setup.timings ?? DEFAULT_TEST_TIMINGS,
        observers: setup.observers ?? [],
        markHttpStopped: setup.markHttpStopped ?? ((): void =>
        {
            setup.recorder.record("markHttpStopped");
        }),
        // Most cases exercise teardown mechanics where the announcement
        // level is irrelevant; the announcement-level describe overrides.
        isStoppingLiveServer: setup.isStoppingLiveServer ?? false,
    });
}

/** Builds a module-hook pass that announces each module, then reports the given failures. */
function moduleHookPass(
    moduleNames: readonly string[],
    failures: readonly ModuleShutdownFailure[] = []
): ModuleHookPass
{
    return async (onModuleHook: (moduleName: string) => void): Promise<readonly ModuleShutdownFailure[]> =>
    {
        for (const moduleName of moduleNames)
        {
            onModuleHook(moduleName);
        }

        return failures;
    };
}

/** Builds a module-hook pass that announces one module and then stalls. */
function stallingModuleHookPass(moduleName: string, stallForMs: number): ModuleHookPass
{
    return async (onModuleHook: (moduleName: string) => void): Promise<readonly ModuleShutdownFailure[]> =>
    {
        onModuleHook(moduleName);
        await waitFor(stallForMs);

        return [];
    };
}

async function runCapturingRejection(coordinator: ShutdownCoordinator): Promise<unknown>
{
    try
    {
        await coordinator.run();
    }
    catch (error)
    {
        return error;
    }

    throw new Error("Expected the shutdown run to reject, but it resolved.");
}

function expectStepFailedError(caught: unknown): ShutdownStepFailedError
{
    if (caught instanceof ShutdownStepFailedError)
    {
        return caught;
    }

    throw new Error(`Expected a ShutdownStepFailedError, received: ${String(caught)}`);
}

function expectTimedOutError(caught: unknown): ShutdownTimedOutError
{
    if (caught instanceof ShutdownTimedOutError)
    {
        return caught;
    }

    throw new Error(`Expected a ShutdownTimedOutError, received: ${String(caught)}`);
}

function reportFrom(error: ShutdownError): ShutdownReport
{
    if (error.report === null)
    {
        throw new Error("Expected the shutdown error to carry a report.");
    }

    return error.report;
}

function findStepRecord(report: ShutdownReport, step: ShutdownStepName): ShutdownStepRecord
{
    const record = report.steps.find((candidate) => candidate.step === step);

    if (record === undefined)
    {
        throw new Error(`Expected the report to contain a '${step}' record, saw: ${report.steps.map((candidate) => candidate.step).join(", ")}`);
    }

    return record;
}

function stepNamesOf(report: ShutdownReport): readonly ShutdownStepName[]
{
    return report.steps.map((record) => record.step);
}

describe("ShutdownCoordinator", () => {
    let capturedLogging: { readonly transport: CapturingTransport; readonly restore: () => void };
    let recorder: ShutdownEventRecorder;

    beforeEach(() => {
        // The coordinator narrates through its INJECTED FakeLogger, so
        // narration assertions read `loggedMessages` on the instance a
        // test constructed. The global logger is still bootstrapped and
        // captured purely to keep the suite quiet if anything else in the
        // process logs while these tests run.
        ensureTestLoggerBootstrapped();
        capturedLogging = installCapturingLogger();
        getGlobalLogger().setLevel(LogLevel.DEBUG);
        recorder = new ShutdownEventRecorder();
    });

    afterEach(() => {
        capturedLogging.restore();
    });

    describe("the shutdown announcement level", () => {
        test("stopping a live server announces at warn — operationally significant, visible in warn-filtered production logs", async () => {
            const logger = new FakeLogger(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: logger,
                isStoppingLiveServer: true,
            });

            await coordinator.run();

            expect(logger.levelledMessages).toContain("warn: Application shutting down...");
        });

        test("a process that never served announces at info — a one-shot command's teardown is housekeeping, kept below the console channel's WARN floor", async () => {
            const logger = new FakeLogger(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: logger,
                isStoppingLiveServer: false,
            });

            await coordinator.run();

            expect(logger.levelledMessages).toContain("info: Application shutting down...");
            expect(logger.levelledMessages).not.toContain("warn: Application shutting down...");
        });
    });

    describe("phase order", () => {
        test("runs the six phases in the documented order: HTTP drain, app callbacks, userland hooks, framework hooks, container dispose, logger close", async () => {
            const kernel = new FakeSystemKernel(recorder);
            const logger = new FakeLogger(recorder);
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
                callbacks: [(): void => { recorder.record("appCallback"); }],
                observers: [observer],
            });

            const report = await coordinator.run();

            expect(recorder.events()).toEqual([
                "kernel.stop",
                "markHttpStopped",
                "appCallback",
                "kernel.shutdownUserlandModules",
                "kernel.shutdownFrameworkModules",
                "kernel.container.dispose",
                "logger.close",
            ]);
            expect(stepNamesOf(report)).toEqual([...ALL_STEPS_IN_ORDER]);
            expect(observer.notifications.filter((notification) => notification.startsWith("stepStarted:"))).toEqual(
                ALL_STEPS_IN_ORDER.map((step) => `stepStarted:${step}`)
            );
        });

        test("runs app.onShutdown callbacks BEFORE userland module hooks, and userland module hooks BEFORE framework module hooks", async () => {
            // Teardown mirrors boot (framework -> userland -> app runtime):
            // app-level cleanup may still need everything the module hooks
            // are about to tear down, and userland modules may still need
            // framework services during their own teardown.
            const kernel = new FakeSystemKernel(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                callbacks: [(): void => { recorder.record("appCallback"); }],
            });

            await coordinator.run();

            expect(recorder.positionOf("appCallback")).toBeLessThan(recorder.positionOf("kernel.shutdownUserlandModules"));
            expect(recorder.positionOf("kernel.shutdownUserlandModules")).toBeLessThan(
                recorder.positionOf("kernel.shutdownFrameworkModules")
            );
        });

        test("the framework-hook pass receives the run's LIVE shutdown budget — remaining time within the ceiling, shrinking as the run spends it", async () => {
            // A hook that waits (the database drain grace) sizes its
            // wait against remainingMs(); the coordinator must hand it
            // a live read of the watchdog window, not a snapshot.
            const kernel = new FakeSystemKernel(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 9_000 },
            });

            await coordinator.run();

            const receivedBudget = kernel.receivedShutdownBudget;
            expect(receivedBudget).not.toBe(null);

            const remainingMs = receivedBudget?.remainingMs() ?? -1;
            expect(remainingMs).toBeGreaterThan(0);
            expect(remainingMs).toBeLessThanOrEqual(9_000);
        });

        test("closes the logger last of all — every earlier phase still had a working logger", async () => {
            const kernel = new FakeSystemKernel(recorder);
            const logger = new FakeLogger(recorder);
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
                observers: [observer],
            });

            await coordinator.run();

            const recordedEvents = recorder.events();
            expect(recordedEvents[recordedEvents.length - 1]).toBe("logger.close");
            expect(logger.closeCallCount).toBe(1);
            expect(observer.finishedRecords[observer.finishedRecords.length - 1]?.step).toBe("logger-close");
        });
    });

    describe("skipping the kernel-dependent phases when the application never booted", () => {
        test("records http-drain, both module-hook passes and container-dispose as 'skipped' while app callbacks and logger close still run", async () => {
            const logger = new FakeLogger(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: logger,
                callbacks: [(): void => { recorder.record("appCallback"); }],
            });

            const report = await coordinator.run();

            expect(report.outcome).toBe("clean");
            expect(stepNamesOf(report)).toEqual([...ALL_STEPS_IN_ORDER]);
            expect(findStepRecord(report, "http-drain").outcome).toBe("skipped");
            expect(findStepRecord(report, "userland-module-hooks").outcome).toBe("skipped");
            expect(findStepRecord(report, "framework-module-hooks").outcome).toBe("skipped");
            expect(findStepRecord(report, "container-dispose").outcome).toBe("skipped");
            expect(findStepRecord(report, "app-callbacks").outcome).toBe("completed");
            expect(findStepRecord(report, "logger-close").outcome).toBe("completed");
            expect(recorder.events()).toEqual(["appCallback", "logger.close"]);
        });

        test("leaves a skipped step's detail null — a skip has no finer-grained unit to name", async () => {
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
            });

            const report = await coordinator.run();

            expect(findStepRecord(report, "http-drain").detail).toBeNull();
            expect(findStepRecord(report, "container-dispose").detail).toBeNull();
        });

        test("does not invoke markHttpStopped when the HTTP drain is skipped — nothing was ever listening", async () => {
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
            });

            await coordinator.run();

            expect(recorder.occurrencesOf("markHttpStopped")).toBe(0);
        });
    });

    describe("the HTTP drain phase", () => {
        test("threads the resolved httpDrainTimeoutMs through to the kernel's stop() call", async () => {
            const kernel = new FakeSystemKernel(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 37, timeoutMs: 2_000 },
            });

            await coordinator.run();

            expect(kernel.stopOptionsSeen).toHaveLength(1);
            expect(kernel.stopOptionsSeen[0]?.httpDrainTimeoutMs).toBe(37);
        });

        test("threads a zero httpDrainTimeoutMs verbatim — 0 means 'no drain window', never 'unconfigured'", async () => {
            // The kernel falls back to the framework default when the key
            // is absent, so a configured 0 must arrive as 0 rather than
            // being flattened into undefined somewhere on the way down.
            const kernel = new FakeSystemKernel(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 0, timeoutMs: 2_000 },
            });

            await coordinator.run();

            expect(kernel.stopOptionsSeen[0]?.httpDrainTimeoutMs).toBe(0);
            expect(kernel.stopOptionsSeen[0]?.httpDrainTimeoutMs).not.toBeUndefined();
        });

        test("invokes markHttpStopped exactly once, after the kernel's stop() resolves and before the app callbacks run", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { await waitFor(10); },
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                callbacks: [(): void => { recorder.record("appCallback"); }],
            });

            await coordinator.run();

            expect(recorder.occurrencesOf("markHttpStopped")).toBe(1);
            expect(recorder.positionOf("kernel.stop")).toBeLessThan(recorder.positionOf("markHttpStopped"));
            expect(recorder.positionOf("markHttpStopped")).toBeLessThan(recorder.positionOf("appCallback"));
        });

        test("records http-drain as failed and still flips markHttpStopped when the kernel's stop() rejects", async () => {
            // markHttpStopped flips `Application.running` false. It flips
            // even on a failed drain: the HTTP server's own teardown is
            // failure-safe (the listener is released whether or not the
            // drain threw), so leaving `running` true would report a
            // listener that no longer exists.
            const drainError = new Error("the listener refused to stop");
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { throw drainError; },
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));
            const drainRecord = findStepRecord(reportFrom(caught), "http-drain");

            expect(caught.step).toBe("http-drain");
            expect(drainRecord.outcome).toBe("failed");
            expect(drainRecord.error).toBe(drainError);
            expect(recorder.occurrencesOf("markHttpStopped")).toBe(1);
        });

        test("records http-drain as failed when markHttpStopped itself throws, and still runs every later phase", async () => {
            const markError = new Error("the running flag could not be flipped");
            const kernel = new FakeSystemKernel(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                markHttpStopped: (): void => { throw markError; },
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));
            const report = reportFrom(caught);

            expect(caught.step).toBe("http-drain");
            expect(caught.cause).toBe(markError);
            expect(findStepRecord(report, "http-drain").outcome).toBe("failed");
            expect(findStepRecord(report, "logger-close").outcome).toBe("completed");
            expect(recorder.events()).toContain("logger.close");
        });
    });

    describe("the app.onShutdown callback phase", () => {
        test("runs callbacks sequentially in registration order, awaiting each async callback before starting the next", async () => {
            const callbacks: readonly ShutdownCallback[] = [
                async (): Promise<void> =>
                {
                    recorder.record("callback#1:start");
                    await waitFor(15);
                    recorder.record("callback#1:end");
                },
                async (): Promise<void> =>
                {
                    recorder.record("callback#2:start");
                    await waitFor(5);
                    recorder.record("callback#2:end");
                },
                (): void =>
                {
                    recorder.record("callback#3:synchronous");
                },
            ];
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: callbacks,
            });

            await coordinator.run();

            expect(recorder.events()).toEqual([
                "callback#1:start",
                "callback#1:end",
                "callback#2:start",
                "callback#2:end",
                "callback#3:synchronous",
                "logger.close",
            ]);
        });

        test("completes the app-callbacks phase when no callbacks are registered", async () => {
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: [],
            });

            const report = await coordinator.run();

            expect(report.outcome).toBe("clean");
            expect(findStepRecord(report, "app-callbacks").outcome).toBe("completed");
            expect(findStepRecord(report, "app-callbacks").detail).toBeNull();
        });

        test("records a throwing callback as the phase failure by its registration position, while the remaining callbacks still run", async () => {
            const callbackError = new Error("the flush queue was already gone");
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: [
                    (): void => { recorder.record("callback#1"); },
                    (): void => { recorder.record("callback#2"); throw callbackError; },
                    (): void => { recorder.record("callback#3"); },
                ],
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));
            const callbackRecord = findStepRecord(reportFrom(caught), "app-callbacks");

            expect(caught.step).toBe("app-callbacks");
            expect(caught.stepDetail).toBe("callback #2");
            expect(caught.cause).toBe(callbackError);
            expect(caught.message).toContain("failure in step 'app-callbacks' (callback #2)");
            expect(callbackRecord.outcome).toBe("failed");
            expect(callbackRecord.detail).toBe("callback #2");
            expect(recorder.events()).toEqual(["callback#1", "callback#2", "callback#3", "logger.close"]);
        });

        test("keeps the FIRST throwing callback as the phase failure when several throw", async () => {
            const firstCallbackError = new Error("the first cleanup failed");
            const laterCallbackError = new Error("the third cleanup failed too");
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: [
                    (): void => { throw firstCallbackError; },
                    (): void => { recorder.record("callback#2"); },
                    (): void => { throw laterCallbackError; },
                ],
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));

            expect(caught.stepDetail).toBe("callback #1");
            expect(caught.cause).toBe(firstCallbackError);
            expect(caught.cause).not.toBe(laterCallbackError);
            expect(recorder.events()).toContain("callback#2");
        });

        test("carries a non-Error thrown value through as the failure cause verbatim", async () => {
            // Callbacks are userland code: `throw "..."` is legal JavaScript
            // and must not derail the phase machinery or the cause chain.
            const thrownValue = "cleanup exploded \u{1F4A5}";
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: [
                    (): void => { throw thrownValue; },
                    (): void => { recorder.record("callback#2"); },
                ],
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));

            expect(caught.cause).toBe(thrownValue);
            expect(findStepRecord(reportFrom(caught), "app-callbacks").error).toBe(thrownValue);
            expect(recorder.events()).toContain("callback#2");
        });

        test("awaits a rejecting async callback and records it as the failure — an unawaited rejection would escape the phase", async () => {
            const rejectionError = new Error("the async cleanup rejected");
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: [
                    async (): Promise<void> =>
                    {
                        await waitFor(5);
                        throw rejectionError;
                    },
                ],
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));

            expect(caught.step).toBe("app-callbacks");
            expect(caught.stepDetail).toBe("callback #1");
            expect(caught.cause).toBe(rejectionError);
        });
    });

    describe("continue-on-error and first-failure-wins", () => {
        test("runs every later phase after an early phase fails — one bad hook must not leave the rest un-torn-down", async () => {
            const drainError = new Error("the listener refused to stop");
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { throw drainError; },
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                callbacks: [(): void => { recorder.record("appCallback"); }],
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));
            const report = reportFrom(caught);

            expect(stepNamesOf(report)).toEqual([...ALL_STEPS_IN_ORDER]);
            expect(findStepRecord(report, "app-callbacks").outcome).toBe("completed");
            expect(findStepRecord(report, "userland-module-hooks").outcome).toBe("completed");
            expect(findStepRecord(report, "framework-module-hooks").outcome).toBe("completed");
            expect(findStepRecord(report, "container-dispose").outcome).toBe("completed");
            expect(findStepRecord(report, "logger-close").outcome).toBe("completed");
            expect(recorder.events()).toEqual([
                "kernel.stop",
                "markHttpStopped",
                "appCallback",
                "kernel.shutdownUserlandModules",
                "kernel.shutdownFrameworkModules",
                "kernel.container.dispose",
                "logger.close",
            ]);
        });

        test("names the FIRST failing phase on the thrown error while the report's records carry every failure", async () => {
            const drainError = new Error("the listener refused to stop");
            const hookError = new Error("the billing module could not close its queue");
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { throw drainError; },
                userlandPass: moduleHookPass(
                    ["BillingModule"],
                    [{ moduleName: "BillingModule", error: hookError }]
                ),
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));
            const report = reportFrom(caught);

            expect(caught.step).toBe("http-drain");
            expect(caught.stepDetail).toBeNull();
            expect(caught.cause).toBe(drainError);
            expect(caught.message).toContain("failure in step 'http-drain'");
            expect(report.outcome).toBe("failed");
            expect(findStepRecord(report, "http-drain").error).toBe(drainError);
            expect(findStepRecord(report, "userland-module-hooks").outcome).toBe("failed");
            expect(findStepRecord(report, "userland-module-hooks").error).toBe(hookError);
            expect(findStepRecord(report, "userland-module-hooks").detail).toBe("BillingModule");
        });

        test("names the first failing module on a module-hook phase's detail when the pass reports several failures", async () => {
            const firstHookError = new Error("the reporting module hook failed");
            const laterHookError = new Error("the search module hook failed too");
            const kernel = new FakeSystemKernel(recorder, {
                frameworkPass: moduleHookPass(
                    ["ReportingFrameworkModule", "SearchFrameworkModule"],
                    [
                        { moduleName: "ReportingFrameworkModule", error: firstHookError },
                        { moduleName: "SearchFrameworkModule", error: laterHookError },
                    ]
                ),
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));
            const hookRecord = findStepRecord(reportFrom(caught), "framework-module-hooks");

            expect(caught.step).toBe("framework-module-hooks");
            expect(caught.stepDetail).toBe("ReportingFrameworkModule");
            expect(caught.cause).toBe(firstHookError);
            expect(hookRecord.detail).toBe("ReportingFrameworkModule");
            expect(hookRecord.error).toBe(firstHookError);
        });

        test("clears the in-flight module detail once a module-hook phase completes cleanly — a completed record names no unit", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: moduleHookPass(["BillingModule", "CalendarModule"]),
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
            });

            const report = await coordinator.run();

            expect(findStepRecord(report, "userland-module-hooks").outcome).toBe("completed");
            expect(findStepRecord(report, "userland-module-hooks").detail).toBeNull();
        });

        test("records a throwing container dispose as failed, narrates the continuation, and still closes the logger", async () => {
            const disposeError = new Error("a held instance refused to release");
            const kernel = new FakeSystemKernel(recorder, {
                onDispose: (): void => { throw disposeError; },
            });
            const logger = new FakeLogger(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));

            expect(caught.step).toBe("container-dispose");
            expect(caught.cause).toBe(disposeError);
            expect(findStepRecord(reportFrom(caught), "logger-close").outcome).toBe("completed");
            expect(logger.loggedMessages).toContain(
                "Shutdown step 'container-dispose' failed — continuing with the remaining steps."
            );
        });

        test("records a rejecting logger close as failed without narrating it through the logger it has just torn down", async () => {
            // Every other failing step logs "continuing with the remaining
            // steps"; logger-close is the one step that must not, because
            // by then the logger is being closed.
            const loggerCloseError = new Error("the file transport could not flush");
            const logger = new FakeLogger(recorder, async (): Promise<void> => { throw loggerCloseError; });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: logger,
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));

            expect(caught.step).toBe("logger-close");
            expect(caught.cause).toBe(loggerCloseError);
            expect(findStepRecord(reportFrom(caught), "logger-close").outcome).toBe("failed");
            expect(logger.loggedMessages).not.toContain(
                "Shutdown step 'logger-close' failed — continuing with the remaining steps."
            );
        });

        test("emits a completion line for every phase except logger-close — nothing may log once the logger is closed", async () => {
            const logger = new FakeLogger(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: logger,
            });

            await coordinator.run();

            const completionMessages = logger.loggedMessages.filter((message) => message.startsWith("Shutdown step '"));

            expect(completionMessages.some((message) => message.startsWith("Shutdown step 'container-dispose' completed in"))).toBe(true);
            expect(completionMessages.some((message) => message.startsWith("Shutdown step 'logger-close' completed in"))).toBe(false);
        });
    });

    describe("the overall watchdog", () => {
        test("abandons a run that outlives timeoutMs, naming the phase in flight and the module it was inside", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            const caught = expectTimedOutError(await runCapturingRejection(coordinator));
            const report = reportFrom(caught);

            expect(caught.stepInFlight).toBe("userland-module-hooks");
            expect(caught.stepDetail).toBe("SlowBillingModule");
            expect(caught.timeoutMs).toBe(200);
            expect(caught.message).toBe(
                "Graceful shutdown timed out after 200ms while step 'userland-module-hooks' (SlowBillingModule) was still running."
            );
            expect(report.outcome).toBe("timed-out");
            expect(report.timedOut).toEqual({
                step: "userland-module-hooks",
                detail: "SlowBillingModule",
                timeoutMs: 200,
            });
            // The hung phase has no record — it never finished.
            expect(stepNamesOf(report)).toEqual(["http-drain", "app-callbacks"]);
        });

        test("names 'http-drain' with a null detail when the very first phase is already over budget", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { await waitFor(120); },
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 100, timeoutMs: 1 },
            });

            const caught = expectTimedOutError(await runCapturingRejection(coordinator));

            expect(caught.stepInFlight).toBe("http-drain");
            expect(caught.stepDetail).toBeNull();
            expect(caught.message).toContain("while step 'http-drain' was still running");
            expect(reportFrom(caught).steps).toHaveLength(0);
        });

        test("names 'app-callbacks' and the exact callback when an onShutdown callback is the phase that hangs", async () => {
            // A hanging app-level cleanup is the most likely real-world
            // shutdown hang; the diagnosis must name WHICH callback, not
            // just the phase.
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: new FakeLogger(recorder),
                callbacks: [
                    (): void => { recorder.record("quickCallback"); },
                    (): Promise<void> => new Promise<void>(() => {
                        // Never settles — only the watchdog can end the run.
                    }),
                ],
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            const caught = expectTimedOutError(await runCapturingRejection(coordinator));

            expect(caught.stepInFlight).toBe("app-callbacks");
            expect(caught.stepDetail).toBe("callback #2");
        });

        slowTest("bounds the best-effort logger flush — a close() that never settles cannot hold the timed-out rejection open", async () => {
            // The pin: concludeTimedOut races the flush against the fixed
            // 1s watchdog logger grace. Without the race, an unsettled
            // close() would hold the await forever — shutdown() would
            // never reject and the process the watchdog exists to end
            // would hang indefinitely.
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 2_000),
            });
            const logger = new FakeLogger(recorder, () => new Promise<void>(() => {
                // Never settles — the stalling log sink the grace exists for.
            }));
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            const startedAt = performance.now();
            const caught = expectTimedOutError(await runCapturingRejection(coordinator));
            const elapsedMs = performance.now() - startedAt;

            expect(caught.stepInFlight).toBe("userland-module-hooks");
            expect(logger.closeCallCount).toBe(1);
            // Above the grace floor (the flush genuinely got its window)
            // and far below the unbounded hang the race prevents.
            expect(elapsedMs).toBeGreaterThan(900);
            expect(elapsedMs).toBeLessThan(4_000);
        }, 10_000);

        test("flushes the logger best-effort before throwing, so the timed-out diagnosis still reaches the transports", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
            });
            const logger = new FakeLogger(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            expectTimedOutError(await runCapturingRejection(coordinator));

            // Exactly one close so far: the best-effort flush on the
            // watchdog path. The abandoned sequence's own logger-close is
            // still pending behind the stalled module hook.
            expect(recorder.occurrencesOf("logger.close")).toBe(1);
            expect(logger.closeCallCount).toBe(1);
        });

        test("still surfaces ShutdownTimedOutError when the best-effort logger close itself rejects, reporting the logger failure on stderr", async () => {
            const loggerCloseError = new Error("the file transport is already gone");
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
            });
            const logger = new FakeLogger(recorder, async (): Promise<void> => { throw loggerCloseError; });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            const stderrCapture = StderrCapture.install();
            let caught: unknown;

            try
            {
                caught = await runCapturingRejection(coordinator);
            }
            finally
            {
                stderrCapture.restore();
            }

            const timedOutError = expectTimedOutError(caught);

            expect(timedOutError.stepInFlight).toBe("userland-module-hooks");
            expect(stderrCapture.text()).toContain("The logger failed to close during a timed-out shutdown");
            expect(stderrCapture.text()).toContain("the file transport is already gone");
        });

        test("mutes observers once the watchdog has concluded the run — a phase that finishes late cannot narrate past the ending", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
            });
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                observers: [observer],
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            expectTimedOutError(await runCapturingRejection(coordinator));
            const notificationsAtTheEnding = [...observer.notifications];

            await waitFor(700);

            expect(observer.notifications).toEqual(notificationsAtTheEnding);
            expect(notificationsAtTheEnding).toContain("stepStarted:userland-module-hooks");
            expect(notificationsAtTheEnding).not.toContain("stepFinished:userland-module-hooks:completed");
            expect(notificationsAtTheEnding[notificationsAtTheEnding.length - 1]).toBe("shutdownFinished:timed-out");
            expect(observer.finishedReports).toHaveLength(1);
        });

        test("a step finishing INSIDE the timeout logger grace is muted too — the ending is delivered before the flush wait, never contradicted after it", async () => {
            // Regression: the best-effort flush once sat between the
            // watchdog firing and observers being muted, so a step that
            // completed during that window narrated AFTER the run had been
            // declared over. The slow-closing logger holds the grace open
            // while the stalled hook finishes inside it.
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
            });
            const logger = new FakeLogger(recorder, async (): Promise<void> => { await waitFor(500); });
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: logger,
                observers: [observer],
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            expectTimedOutError(await runCapturingRejection(coordinator));

            expect(observer.notifications[observer.notifications.length - 1]).toBe("shutdownFinished:timed-out");
            expect(observer.notifications).not.toContain("stepFinished:userland-module-hooks:completed");
        });

        test("keeps tearing down in the background after the watchdog fires — the abandoned sequence still disposes the container", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            const caught = expectTimedOutError(await runCapturingRejection(coordinator));
            const partialReport = reportFrom(caught);
            const stepsDeliveredAtTheEnding = partialReport.steps.length;

            expect(recorder.events()).not.toContain("kernel.container.dispose");

            await waitFor(700);

            expect(recorder.events()).toContain("kernel.shutdownFrameworkModules");
            expect(recorder.events()).toContain("kernel.container.dispose");
            // The delivered report is a SNAPSHOT: steps the abandoned
            // sequence keeps completing in the background must not grow a
            // report the caller is already holding.
            expect(partialReport.steps).toHaveLength(stepsDeliveredAtTheEnding);
        });

        test("lets a sequence that finishes inside timeoutMs complete cleanly — the watchdog is a ceiling, not a schedule", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { await waitFor(20); },
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 15, timeoutMs: 500 },
            });

            const report = await coordinator.run();

            expect(report.outcome).toBe("clean");
            expect(report.timedOut).toBeUndefined();
        });

        test("arms the watchdog at the largest delay setTimeout can hold without collapsing to an instant timeout", async () => {
            // Regression: a delay beyond the 32-bit `setTimeout` ceiling is
            // clamped by the runtime to 1ms, which would fire the watchdog
            // immediately and report every shutdown as timed out. Boot-time
            // validation now rejects anything above the ceiling
            // (`MAXIMUM_SHUTDOWN_TIMEOUT_MS`), so the coordinator only ever
            // receives arm-able budgets — this pins the largest of them
            // behaving as a budget rather than as an instant expiry.
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (): Promise<void> => { await waitFor(20); },
            });
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 10, timeoutMs: MAXIMUM_SHUTDOWN_TIMEOUT_MS },
            });

            const report = await coordinator.run();

            expect(report.outcome).toBe("clean");
            expect(report.timedOut).toBeUndefined();
        });
    });

    describe("the shutdown report", () => {
        test("reports a clean run with one record per phase, non-negative durations, and no timedOut block", async () => {
            const kernel = new FakeSystemKernel(recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
            });

            const report = await coordinator.run();

            expect(report.outcome).toBe("clean");
            expect(report.timedOut).toBeUndefined();
            expect(stepNamesOf(report)).toEqual([...ALL_STEPS_IN_ORDER]);
            expect(report.steps.every((record) => record.outcome === "completed")).toBe(true);
            expect(Number.isFinite(report.durationMs)).toBe(true);
            expect(report.durationMs).toBeGreaterThanOrEqual(0);

            for (const record of report.steps)
            {
                expect(Number.isFinite(record.durationMs)).toBe(true);
                expect(record.durationMs).toBeGreaterThanOrEqual(0);
                expect(record.durationMs).toBeLessThanOrEqual(report.durationMs);
                expect(record.error).toBeUndefined();
            }
        });

        test("hands observers the very same report object the caller receives", async () => {
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: new FakeLogger(recorder),
                observers: [observer],
            });

            const report = await coordinator.run();

            expect(observer.finishedReports).toHaveLength(1);
            expect(observer.finishedReports[0]).toBe(report);
        });

        test("hands observers the same report the ShutdownStepFailedError carries when a phase fails", async () => {
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                observers: [observer],
                callbacks: [(): void => { throw new Error("cleanup failed"); }],
            });

            const caught = expectStepFailedError(await runCapturingRejection(coordinator));

            expect(observer.finishedReports[0]).toBe(reportFrom(caught));
            expect(observer.notifications).toContain("shutdownFinished:failed");
        });

        test("ShutdownStepFailedError and ShutdownTimedOutError share the ShutdownError base, which carries the run's report", async () => {
            const failingCoordinator = createCoordinator({
                recorder: recorder,
                kernel: null,
                logger: new FakeLogger(recorder),
                callbacks: [(): void => { throw new Error("cleanup failed"); }],
            });
            const stallingCoordinator = createCoordinator({
                recorder: new ShutdownEventRecorder(),
                kernel: new FakeSystemKernel(recorder, {
                    userlandPass: stallingModuleHookPass("SlowBillingModule", 600),
                }),
                logger: new FakeLogger(recorder),
                timings: { httpDrainTimeoutMs: 5, timeoutMs: 200 },
            });

            const stepFailure = expectStepFailedError(await runCapturingRejection(failingCoordinator));
            const timeoutFailure = expectTimedOutError(await runCapturingRejection(stallingCoordinator));

            expect(stepFailure).toBeInstanceOf(ShutdownError);
            expect(stepFailure).toBeInstanceOf(Error);
            expect(stepFailure.name).toBe("ShutdownStepFailedError");
            expect(timeoutFailure).toBeInstanceOf(ShutdownError);
            expect(timeoutFailure).toBeInstanceOf(Error);
            expect(timeoutFailure.name).toBe("ShutdownTimedOutError");
            expect(reportFrom(stepFailure).outcome).toBe("failed");
            expect(reportFrom(timeoutFailure).outcome).toBe("timed-out");
        });
    });

    describe("observers", () => {
        test("delivers the full notification sequence: shutdownStarted, a stepStarted/stepFinished pair per phase, then shutdownFinished", async () => {
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: new FakeLogger(recorder),
                observers: [observer],
            });

            await coordinator.run();

            expect(observer.notifications).toEqual([
                "shutdownStarted",
                "stepStarted:http-drain",
                "stepFinished:http-drain:completed",
                "stepStarted:app-callbacks",
                "stepFinished:app-callbacks:completed",
                "stepStarted:userland-module-hooks",
                "stepFinished:userland-module-hooks:completed",
                "stepStarted:framework-module-hooks",
                "stepFinished:framework-module-hooks:completed",
                "stepStarted:container-dispose",
                "stepFinished:container-dispose:completed",
                "stepStarted:logger-close",
                "stepFinished:logger-close:completed",
                "shutdownFinished:clean",
            ]);
            // `forcedExit` belongs to the signal handler, never to the
            // coordinator's own sequence.
            expect(observer.notifications.some((notification) => notification.startsWith("forcedExit"))).toBe(false);
        });

        test("notifies observers in registration order for every notification of the run", async () => {
            const firstObserver = new RecordingShutdownObserver("first", recorder);
            const secondObserver = new RecordingShutdownObserver("second", recorder);
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: new FakeLogger(recorder),
                observers: [firstObserver, secondObserver],
            });

            await coordinator.run();

            expect(recorder.positionOf("first.shutdownStarted")).toBeLessThan(
                recorder.positionOf("second.shutdownStarted")
            );
            expect(recorder.positionOf("first.stepStarted:http-drain")).toBeLessThan(
                recorder.positionOf("second.stepStarted:http-drain")
            );
            expect(recorder.positionOf("first.stepFinished:logger-close:completed")).toBeLessThan(
                recorder.positionOf("second.stepFinished:logger-close:completed")
            );
            expect(recorder.positionOf("first.shutdownFinished:clean")).toBeLessThan(
                recorder.positionOf("second.shutdownFinished:clean")
            );
        });

        test("forwards the drain's live in-flight request counts through drainProgress, including the final zero", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (options: HttpServerStopOptions): Promise<void> =>
                {
                    options.onDrainProgress?.(3);
                    options.onDrainProgress?.(1);
                    options.onDrainProgress?.(0);
                },
            });
            const observer = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                observers: [observer],
            });

            await coordinator.run();

            expect(observer.drainCounts).toEqual([3, 1, 0]);
            expect(observer.notifications.indexOf("drainProgress:3")).toBeGreaterThan(
                observer.notifications.indexOf("stepStarted:http-drain")
            );
            expect(observer.notifications.indexOf("drainProgress:0")).toBeLessThan(
                observer.notifications.indexOf("stepFinished:http-drain:completed")
            );
        });

        test("runs to completion when an observer omits the optional stepStarted member", async () => {
            const stepStartAgnosticObserver = new StepStartAgnosticShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: new FakeLogger(recorder),
                observers: [stepStartAgnosticObserver],
            });

            const stderrCapture = StderrCapture.install();
            let report: ShutdownReport;

            try
            {
                report = await coordinator.run();
            }
            finally
            {
                stderrCapture.restore();
            }

            // The assertion that makes the optional-call guard falsifiable:
            // without the `?.`, the TypeError is swallowed by the observer
            // containment and surfaces ONLY as its stderr diagnostic — so
            // an empty stderr is what proves the guard, not the clean run.
            expect(stderrCapture.text()).toBe("");
            expect(report.outcome).toBe("clean");
            expect(stepStartAgnosticObserver.notifications).toEqual([
                "shutdownStarted",
                "stepFinished:http-drain",
                "stepFinished:app-callbacks",
                "stepFinished:userland-module-hooks",
                "stepFinished:framework-module-hooks",
                "stepFinished:container-dispose",
                "stepFinished:logger-close",
                "shutdownFinished:clean",
            ]);
        });

        test("keeps the sequence intact when an observer throws on every notification, reporting each observer failure on stderr", async () => {
            const kernel = new FakeSystemKernel(recorder, {
                onStop: async (options: HttpServerStopOptions): Promise<void> =>
                {
                    options.onDrainProgress?.(2);
                },
            });
            const survivingObserver = new RecordingShutdownObserver();
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: kernel,
                logger: new FakeLogger(recorder),
                observers: [new AlwaysThrowingShutdownObserver(), survivingObserver],
            });

            const stderrCapture = StderrCapture.install();
            let report: ShutdownReport;

            try
            {
                report = await coordinator.run();
            }
            finally
            {
                stderrCapture.restore();
            }

            expect(report.outcome).toBe("clean");
            expect(survivingObserver.notifications[0]).toBe("shutdownStarted");
            expect(survivingObserver.drainCounts).toEqual([2]);
            expect(survivingObserver.finishedRecords).toHaveLength(6);
            expect(survivingObserver.notifications[survivingObserver.notifications.length - 1]).toBe("shutdownFinished:clean");
            expect(stderrCapture.text()).toContain("A shutdown observer failed while being notified");
            expect(stderrCapture.text()).toContain("observer refused to acknowledge the start");
        });

        test("runs cleanly with no observers registered — observers are additive presentation, never load-bearing", async () => {
            const coordinator = createCoordinator({
                recorder: recorder,
                kernel: new FakeSystemKernel(recorder),
                logger: new FakeLogger(recorder),
                observers: [],
            });

            const report = await coordinator.run();

            expect(report.outcome).toBe("clean");
            expect(stepNamesOf(report)).toEqual([...ALL_STEPS_IN_ORDER]);
        });
    });
});
