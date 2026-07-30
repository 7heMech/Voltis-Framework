import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { resolve as resolvePath } from "node:path";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { ConsoleFrameworkModule } from "@voltis/modules/Console/ConsoleFrameworkModule";
import { ContainerDisposedError } from "@voltis/modules/Container/ContainerDisposedError";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { resetGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { resetGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LoggingFrameworkModule } from "@voltis/modules/Logging/LoggingFrameworkModule";
import { Application } from "@voltis/modules/System/Application";
import { resetCompiledArtefactsForTesting } from "@voltis/modules/System/CompiledArtefacts";
import type { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { frameworkModules } from "@voltis/modules/System/FrameworkModules";
import { resetGlobalApplication } from "@voltis/modules/System/GlobalApplicationAccessor";
import type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";
import type {
    ShutdownReport,
    ShutdownStepName,
    ShutdownStepOutcome,
    ShutdownStepRecord,
} from "@voltis/modules/System/Shutdown/ShutdownReport";
import { ShutdownStepFailedError } from "@voltis/modules/System/Shutdown/ShutdownStepFailedError";
import { clearGlobalConfigState } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { resetGlobalRuleRegistry } from "@voltis/modules/Validation/Internal/GlobalRuleRegistryAccessor";
import { resetGlobalNamedRuleResolver } from "@voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";
import { resetGlobalValidationConfig } from "@voltis/modules/Validation/Internal/ValidationConfigAccessor";
import { AlphaModule } from "../fixtures/shutdown-lifecycle/modules/Alpha/AlphaModule";
import { BetaModule } from "../fixtures/shutdown-lifecycle/modules/Beta/BetaModule";
import { GammaModule } from "../fixtures/shutdown-lifecycle/modules/Gamma/GammaModule";
import { ShutdownHookLog } from "../fixtures/shutdown-lifecycle/shared/Support/ShutdownHookLog";

/**
 * The assembled graceful-shutdown path: a REAL `Application.boot()` over a
 * fixture app, then `Application.shutdown()` driving the whole sequence
 * through the real kernel, the real userland modules, and the real framework
 * module set.
 *
 * What this file pins is the WIRING — that `Application` hands the coordinator
 * a live kernel, callback list and observer list; that `SystemKernel`'s two
 * reverse-order teardown passes reach the real modules; that the container is
 * genuinely disposed and the running flag genuinely flips. The coordinator's
 * own phase machinery (watchdog, observer muting, report construction) is
 * exercised against fakes elsewhere and is deliberately not re-tested here.
 *
 * Fixture: `tests/fixtures/shutdown-lifecycle` — three userland modules
 * (Alpha / Beta / Gamma) that append every lifecycle hook they run to a shared
 * `ShutdownHookLog`, plus config files for every required namespace. Module
 * discovery order is filesystem order, NOT alphabetical (this fixture
 * registers Alpha, Gamma, Beta), so every ordering assertion below derives its
 * expectation from the observed registration order rather than assuming one.
 */
const fixtureBasePath = fileURLToPath(new URL("../fixtures/shutdown-lifecycle", import.meta.url));

const EXPECTED_STEP_SEQUENCE: readonly ShutdownStepName[] = [
    "http-drain",
    "app-callbacks",
    "userland-module-hooks",
    "framework-module-hooks",
    "container-dispose",
    "logger-close",
];

const FIXTURE_MODULE_LABELS: readonly string[] = [
    AlphaModule.moduleLabel,
    BetaModule.moduleLabel,
    GammaModule.moduleLabel,
];

// Log entries the framework-module recorder writes, so the interleaved
// transcript can prove userland hooks all ran before the first framework hook.
const FRAMEWORK_HOOK_ENTRY_PREFIX = "framework-shutdown:";

// Only mockRestore() is needed from the installed spies; keeping the stored
// type structural avoids naming bun:test's Mock generic at every call site.
type RestorableSpy = { readonly mockRestore: () => void };

// Every application a test booted, so the afterEach can guarantee teardown even
// when a test fails midway — a leaked app holds a bound port and an open logger.
const applicationsAwaitingTeardown = new Set<Application>();
const installedSpies: RestorableSpy[] = [];

/**
 * Reset every framework global a real boot mutates. Mirrors the feature
 * harness's `resetFrameworkGlobals()` — without it, one boot's config tree,
 * logger, managers, clock and validation registries bleed into the next test
 * (and into unrelated suites sharing the process).
 */
function resetFrameworkGlobals(): void
{
    clearGlobalConfigState();
    resetGlobalLogger();
    resetGlobalHashManager();
    resetGlobalEncryptionManager();
    resetBoundClock();
    resetGlobalRuleRegistry();
    resetGlobalNamedRuleResolver();
    resetGlobalValidationConfig();
    resetGlobalApplication();
    resetCompiledArtefactsForTesting();
}

async function bootFixtureApplication(): Promise<Application>
{
    const application = new Application({ basePath: fixtureBasePath });

    applicationsAwaitingTeardown.add(application);
    await application.boot();

    return application;
}

async function bootAndRunFixtureApplication(): Promise<Application>
{
    const application = await bootFixtureApplication();

    application.run();

    return application;
}

/** Drop an application the test has already torn down (or expects to fail). */
function forgetApplication(application: Application): void
{
    applicationsAwaitingTeardown.delete(application);
}

async function tearDownBootedApplications(): Promise<void>
{
    const pendingTeardowns = [...applicationsAwaitingTeardown].map(
        (application) => application.shutdown()
    );

    applicationsAwaitingTeardown.clear();

    // Deliberately not swallowed: a teardown that rejects here means a test
    // left an application in a state it did not account for, and that should
    // fail the test rather than leak silently into the next one.
    await Promise.all(pendingTeardowns);
}

function labelsRecordedFor(hookName: "register" | "shutdown"): readonly string[]
{
    const entryPrefix = `${hookName}:`;

    return ShutdownHookLog.entries
        .filter((entry) => entry.startsWith(entryPrefix))
        .map((entry) => entry.slice(entryPrefix.length));
}

function countRecordedEntries(entry: string): number
{
    return ShutdownHookLog.entries.filter((recordedEntry) => recordedEntry === entry).length;
}

function stepOutcomePairs(report: ShutdownReport): ReadonlyArray<readonly [ShutdownStepName, ShutdownStepOutcome]>
{
    return report.steps.map((stepRecord) => [stepRecord.step, stepRecord.outcome] as const);
}

function everyStepCompleted(): ReadonlyArray<readonly [ShutdownStepName, ShutdownStepOutcome]>
{
    return EXPECTED_STEP_SEQUENCE.map((stepName) => [stepName, "completed"] as const);
}

/**
 * Record the order the real framework modules' `shutdown()` hooks run in.
 *
 * All seven hooks are documented no-ops, so replacing them with a recorder is
 * behaviour-preserving. Instances (not names) are recorded so the assertions
 * identify each module by reference rather than by a manglable class name.
 * Each hook also writes into the shared log, which is what lets a test place
 * the framework pass relative to the userland pass.
 */
function recordFrameworkModuleShutdownOrder(): FrameworkModule[]
{
    const observedShutdownOrder: FrameworkModule[] = [];

    for (const [moduleIndex, frameworkModule] of frameworkModules.entries())
    {
        const shutdownSpy = spyOn(frameworkModule, "shutdown");

        shutdownSpy.mockImplementation(() =>
        {
            observedShutdownOrder.push(frameworkModule);
            ShutdownHookLog.record(`${FRAMEWORK_HOOK_ENTRY_PREFIX}${moduleIndex}`);
        });

        installedSpies.push(shutdownSpy);
    }

    return observedShutdownOrder;
}

/**
 * Replace `process.exit` with a throwing stub for the duration of a test.
 * `shutdown()` must never exit the process — the caller owns the exit code —
 * so a regression that called it would surface here as a thrown error rather
 * than as a silently vanishing test run.
 */
function forbidProcessExit(): RestorableSpy & { readonly callCount: () => number }
{
    const processExitSpy = spyOn(process, "exit").mockImplementation(((exitCode?: number): never =>
    {
        throw new Error(`process.exit(${String(exitCode)}) was called during graceful shutdown.`);
    }) as never);

    installedSpies.push(processExitSpy);

    return {
        mockRestore: () => processExitSpy.mockRestore(),
        callCount: () => processExitSpy.mock.calls.length,
    };
}

function restoreInstalledSpies(): void
{
    for (const installedSpy of installedSpies)
    {
        installedSpy.mockRestore();
    }

    installedSpies.length = 0;
}

/**
 * A progress observer that records everything it is notified of, so a test can
 * assert what the real application actually fed it. `stepStarted` is the one
 * optional method on the interface and is implemented here deliberately — its
 * leading edge is what places the notifications against the step records.
 */
class RecordingShutdownObserver implements ShutdownObserver
{
    public readonly startedSteps: ShutdownStepName[] = [];
    public readonly finishedSteps: ShutdownStepRecord[] = [];
    public readonly finishedReports: ShutdownReport[] = [];
    public startCount: number = 0;

    public shutdownStarted(): void
    {
        this.startCount = this.startCount + 1;
    }

    public stepStarted(step: ShutdownStepName): void
    {
        this.startedSteps.push(step);
    }

    public drainProgress(pendingRequests: number): void
    {
        void pendingRequests;
    }

    public stepFinished(record: ShutdownStepRecord): void
    {
        this.finishedSteps.push(record);
    }

    public shutdownFinished(report: ShutdownReport): void
    {
        this.finishedReports.push(report);
    }

    public forcedExit(signalName: string): void
    {
        void signalName;
    }
}

describe("Application graceful shutdown lifecycle over a real boot", () => {
    beforeEach(() => {
        resetFrameworkGlobals();
        ShutdownHookLog.reset();
    });

    // No signal-listener sweep here: a settled `shutdown()` detaches the
    // SIGTERM/SIGINT listeners `run()` bound (pinned by the listener
    // lifecycle tests below), and `tearDownBootedApplications()` settles a
    // shutdown for every app a test booted.
    afterEach(async () => {
        restoreInstalledSpies();

        try
        {
            await tearDownBootedApplications();
        }
        finally
        {
            await rm(resolvePath(fixtureBasePath, "storage"), { recursive: true, force: true });
            resetFrameworkGlobals();
        }
    });

    describe("a clean shutdown of a booted, running application", () => {
        test("resolves a report listing the six phases in coordinator order, every one completed, with outcome 'clean'", async () => {
            const application = await bootAndRunFixtureApplication();

            const report = await application.shutdown();

            // The exact ordered pairs pin BOTH the phase order and each
            // outcome — a reordered sequence or a step that silently reported
            // "skipped" against a live kernel would fail this.
            expect(stepOutcomePairs(report)).toEqual(everyStepCompleted());
            expect(report.outcome).toBe("clean");
            expect(report.timedOut).toBeUndefined();
        });

        test("reports a finite, non-negative duration for the run and for every step", async () => {
            const application = await bootAndRunFixtureApplication();

            const report = await application.shutdown();

            expect(Number.isFinite(report.durationMs)).toBe(true);
            expect(report.durationMs).toBeGreaterThanOrEqual(0);

            for (const stepRecord of report.steps)
            {
                expect(Number.isFinite(stepRecord.durationMs)).toBe(true);
                expect(stepRecord.durationMs).toBeGreaterThanOrEqual(0);
            }
        });

        test("flips the application out of the running state — serverPort and serverUrl throw once the drain has completed", async () => {
            const application = await bootAndRunFixtureApplication();

            // Both read from the bound listener, so they must work while the
            // app is running and fail afterwards; asserting only the second
            // half would pass even if they had never worked at all.
            expect(application.serverPort).toBeGreaterThan(0);
            expect(application.serverUrl).toContain("127.0.0.1");

            await application.shutdown();

            expect(() => application.serverPort).toThrow(
                "Cannot read the server port before the application has booted and run."
            );
            expect(() => application.serverUrl).toThrow(
                "Cannot read the server URL before the application has booted and run."
            );
        });

        test("the running state is already false by the time app callbacks run — the HTTP drain precedes them", async () => {
            const application = await bootAndRunFixtureApplication();
            const callbackObservation: { serverPortFailure: string | null } = { serverPortFailure: null };

            application.onShutdown(() => {
                try
                {
                    void application.serverPort;
                }
                catch (serverPortError)
                {
                    callbackObservation.serverPortFailure = (serverPortError as Error).message;
                }
            });

            await application.shutdown();

            // The drain is phase 1 and flips `running` as its last act, so a
            // callback (phase 2) must already see a stopped server. If the
            // flag were flipped after the whole sequence instead, this read
            // would have succeeded and left the capture null.
            expect(callbackObservation.serverPortFailure).toBe(
                "Cannot read the server port before the application has booted and run."
            );
        });

        test("never calls process.exit — the framework stays embeddable and the caller owns the exit code", async () => {
            const application = await bootAndRunFixtureApplication();
            const processExitGuard = forbidProcessExit();

            const report = await application.shutdown();

            // A regression that exited would have thrown out of shutdown()
            // (the stub throws) rather than reaching these assertions.
            expect(processExitGuard.callCount()).toBe(0);
            expect(report.outcome).toBe("clean");
        });
    });

    describe("userland module shutdown hooks", () => {
        test("every discovered module's shutdown() hook runs exactly once, in reverse registration order", async () => {
            const application = await bootFixtureApplication();

            await application.shutdown();

            const registrationOrder = labelsRecordedFor("register");
            const shutdownOrder = labelsRecordedFor("shutdown");

            // All three modules were actually discovered — otherwise "reverse
            // order" could be trivially satisfied by an empty or partial pass.
            expect([...registrationOrder].sort()).toEqual([...FIXTURE_MODULE_LABELS].sort());
            expect(shutdownOrder).toEqual([...registrationOrder].reverse());

            for (const moduleLabel of FIXTURE_MODULE_LABELS)
            {
                expect(countRecordedEntries(`shutdown:${moduleLabel}`)).toBe(1);
            }
        });

        test("each hook is handed the application's own service container, not a substitute", async () => {
            const application = await bootFixtureApplication();
            const applicationContainer = application.container;

            await application.shutdown();

            for (const moduleLabel of FIXTURE_MODULE_LABELS)
            {
                expect(ShutdownHookLog.shutdownContainerFor(moduleLabel)).toBe(applicationContainer);
            }
        });
    });

    describe("framework module shutdown hooks", () => {
        test("every framework module's shutdown() hook runs exactly once, in reverse array order — Console first, Logging last", async () => {
            const application = await bootFixtureApplication();
            const observedShutdownOrder = recordFrameworkModuleShutdownOrder();

            await application.shutdown();

            const observedArrayPositions = observedShutdownOrder.map(
                (frameworkModule) => frameworkModules.indexOf(frameworkModule)
            );

            expect(observedShutdownOrder).toHaveLength(frameworkModules.length);
            expect(observedArrayPositions).toEqual([...frameworkModules.keys()].reverse());
            // The documented endpoints of the reverse pass, pinned by class
            // identity rather than by a manglable name: Console tears down
            // first, and Logging last so every other hook could still log.
            expect(observedShutdownOrder[0]).toBeInstanceOf(ConsoleFrameworkModule);
            expect(observedShutdownOrder.at(-1)).toBeInstanceOf(LoggingFrameworkModule);
        });

        test("every userland module hook has run before the first framework module hook", async () => {
            const application = await bootFixtureApplication();

            recordFrameworkModuleShutdownOrder();

            await application.shutdown();

            const transcript = ShutdownHookLog.entries;
            const lastUserlandHookIndex = transcript.findLastIndex((entry) => entry.startsWith("shutdown:"));
            const firstFrameworkHookIndex = transcript.findIndex(
                (entry) => entry.startsWith(FRAMEWORK_HOOK_ENTRY_PREFIX)
            );

            expect(lastUserlandHookIndex).toBeGreaterThanOrEqual(0);
            expect(firstFrameworkHookIndex).toBeGreaterThan(lastUserlandHookIndex);
        });

        test("a framework module whose shutdown() throws is collected by name, and every remaining module still tears down", async () => {
            // SystemKernel.shutdownFrameworkModules runs its own reverse loop
            // with its own per-hook try/catch, independently of
            // ModuleRegistrar.shutdownAll — so the registrar's
            // continue-on-error coverage protects none of this path. Without
            // it, one throwing framework module would abort the pass and
            // leave every earlier-registered module (Logging last of all)
            // un-torn-down.
            const application = await bootFixtureApplication();
            const observedShutdownOrder = recordFrameworkModuleShutdownOrder();

            // Console sits last in the array, so it is the FIRST hook the
            // reverse pass reaches — the worst position for a failure, since
            // every other module's teardown depends on the pass surviving it.
            const failingModule = frameworkModules.find(
                (frameworkModule) => frameworkModule instanceof ConsoleFrameworkModule
            );

            if (failingModule === undefined)
            {
                throw new Error("Expected a ConsoleFrameworkModule in the framework module array.");
            }

            const hookFailure = new Error("Console framework module failed to tear down.");
            const failingHook = spyOn(failingModule, "shutdown").mockImplementation(() => {
                throw hookFailure;
            });

            try
            {
                const rejection = await application.shutdown().catch((error: unknown) => error);

                expect(rejection).toBeInstanceOf(ShutdownStepFailedError);

                if (rejection instanceof ShutdownStepFailedError === false)
                {
                    throw new Error("Expected the shutdown to reject with ShutdownStepFailedError.");
                }

                // Pin the FRAMEWORK step specifically: a userland hook failure
                // produces the same error class from a different step, so the
                // step name is what proves this pass reported it.
                expect(rejection.step).toBe("framework-module-hooks");
                expect(rejection.stepDetail).toBe("ConsoleFrameworkModule");
                expect(rejection.cause).toBe(hookFailure);

                // The pass continued: every module after the failing one
                // still ran, ending at Logging.
                expect(observedShutdownOrder).toHaveLength(frameworkModules.length - 1);
                expect(observedShutdownOrder.at(-1)).toBeInstanceOf(LoggingFrameworkModule);

                // This application has already shut down, and its memoised
                // promise is rejected — the shared teardown must not await it
                // again and re-surface a failure this test has accounted for.
                forgetApplication(application);
            }
            finally
            {
                failingHook.mockRestore();
            }
        });
    });

    describe("app.onShutdown callbacks", () => {
        test("callbacks run in registration order — including one registered after boot and the same function registered twice", async () => {
            const application = await bootFixtureApplication();
            const recordSecondCallback = (): void => {
                ShutdownHookLog.record("callback:second");
            };

            application.onShutdown(() => {
                ShutdownHookLog.record("callback:first");
            });

            // Registering the identical function twice is two registrations,
            // not one: the list is positional, never de-duplicated.
            const chainedApplication = application
                .onShutdown(recordSecondCallback)
                .onShutdown(recordSecondCallback)
                .onShutdown(() => {
                    ShutdownHookLog.record("callback:third");
                });

            expect(chainedApplication).toBe(application);

            await application.shutdown();

            const callbackTranscript = ShutdownHookLog.entries.filter((entry) => entry.startsWith("callback:"));

            expect(callbackTranscript).toEqual([
                "callback:first",
                "callback:second",
                "callback:second",
                "callback:third",
            ]);
        });

        test("a callback registered before boot survives the boot and still runs", async () => {
            // The registration list is built on the Application, not on the
            // kernel, so booting must neither clear it nor be a precondition
            // for registering. An entry point that wires cleanup before boot
            // relies on exactly this.
            const application = new Application({ basePath: fixtureBasePath });

            applicationsAwaitingTeardown.add(application);
            application.onShutdown(() => {
                ShutdownHookLog.record("callback:registered-before-boot");
            });

            await application.boot();
            await application.shutdown();

            expect(countRecordedEntries("callback:registered-before-boot")).toBe(1);
        });

        test("callbacks run BEFORE any module shutdown hook — app-level cleanup can still use everything the modules provide", async () => {
            const application = await bootFixtureApplication();

            recordFrameworkModuleShutdownOrder();

            application.onShutdown(() => {
                ShutdownHookLog.record("callback:only");
            });

            await application.shutdown();

            const transcript = ShutdownHookLog.entries;
            const callbackIndex = transcript.indexOf("callback:only");
            const firstUserlandHookIndex = transcript.findIndex((entry) => entry.startsWith("shutdown:"));
            const firstFrameworkHookIndex = transcript.findIndex(
                (entry) => entry.startsWith(FRAMEWORK_HOOK_ENTRY_PREFIX)
            );

            // A naive reading of "teardown mirrors boot" would put app
            // callbacks last; the coordinator deliberately runs them second,
            // straight after the drain, so this ordering is load-bearing.
            expect(callbackIndex).toBeGreaterThanOrEqual(0);
            expect(callbackIndex).toBeLessThan(firstUserlandHookIndex);
            expect(callbackIndex).toBeLessThan(firstFrameworkHookIndex);
        });
    });

    describe("progress observers attached with onShutdownProgress", () => {
        test("an attached observer is threaded into the run and sees every step finish, ending with the report the promise resolves with", async () => {
            const application = await bootFixtureApplication();
            const progressObserver = new RecordingShutdownObserver();

            expect(application.onShutdownProgress(progressObserver)).toBe(application);

            const report = await application.shutdown();

            expect(progressObserver.startCount).toBe(1);
            expect(progressObserver.startedSteps).toEqual([...EXPECTED_STEP_SEQUENCE]);
            expect(progressObserver.finishedSteps.map((stepRecord) => stepRecord.step))
                .toEqual([...EXPECTED_STEP_SEQUENCE]);
            // Report identity, not just shape: the observer must be handed the
            // very report the caller receives, never a separate copy — and
            // exactly once, since one run has one ending.
            expect(progressObserver.finishedReports).toHaveLength(1);
            expect(progressObserver.finishedReports[0]).toBe(report);
        });
    });

    describe("container disposal", () => {
        test("services resolve right up to shutdown and every resolution afterwards fails with ContainerDisposedError", async () => {
            const application = await bootFixtureApplication();
            const applicationContainer = application.container;

            // Proof the container was working before disposal — without this,
            // a container that could never resolve would pass the assertion
            // below for entirely the wrong reason.
            expect(await applicationContainer.resolve(ConfigRepository)).toBeInstanceOf(ConfigRepository);

            await application.shutdown();

            const resolutionFailure = await applicationContainer
                .resolve(ConfigRepository)
                .then(() => null, (error: unknown) => error);

            expect(resolutionFailure).toBeInstanceOf(ContainerDisposedError);
            expect((resolutionFailure as Error).message).toContain(
                "Cannot resolve a service on a disposed service container"
            );
            expect(applicationContainer.isDisposed).toBe(true);
        });
    });

    describe("repeated and re-entrant shutdown calls", () => {
        test("a second concurrent shutdown() coalesces onto the running sequence — hooks fire once and both calls settle with the same report", async () => {
            const application = await bootFixtureApplication();

            const firstShutdownRun = application.shutdown();
            const secondShutdownRun = application.shutdown();

            const [firstReport, secondReport] = await Promise.all([firstShutdownRun, secondShutdownRun]);

            // Report identity is the observable proof of coalescing: two
            // sequences would have built two report objects.
            expect(secondReport).toBe(firstReport);

            for (const moduleLabel of FIXTURE_MODULE_LABELS)
            {
                expect(countRecordedEntries(`shutdown:${moduleLabel}`)).toBe(1);
            }
        });

        test("shutting down again after the sequence has settled returns the same report without re-running a single hook", async () => {
            const application = await bootFixtureApplication();

            const firstReport = await application.shutdown();
            const transcriptAfterFirstRun = ShutdownHookLog.entries;

            const secondReport = await application.shutdown();

            expect(secondReport).toBe(firstReport);
            expect(ShutdownHookLog.entries).toEqual([...transcriptAfterFirstRun]);
        });

        test("calling shutdown() from inside an onShutdown callback joins the in-flight run instead of starting a second one", async () => {
            const application = await bootFixtureApplication();
            const reentrantCall: { run: Promise<ShutdownReport> | null } = { run: null };

            application.onShutdown(() => {
                // Deliberately NOT awaited: the in-flight sequence is what is
                // running this very callback, so awaiting it here would
                // deadlock. Capturing it is enough to prove no second run.
                reentrantCall.run = application.shutdown();
            });

            const report = await application.shutdown();
            const reentrantReport = reentrantCall.run === null ? null : await reentrantCall.run;

            expect(reentrantReport).toBe(report);

            for (const moduleLabel of FIXTURE_MODULE_LABELS)
            {
                expect(countRecordedEntries(`shutdown:${moduleLabel}`)).toBe(1);
            }
        });
    });

    describe("shutting down an application that never bound a listener", () => {
        test("a booted-but-never-run application still tears its modules down and disposes its container, with nothing to drain", async () => {
            const application = await bootFixtureApplication();
            const applicationContainer = application.container;

            const report = await application.shutdown();

            // No listener was ever bound, so the drain has nothing to do — but
            // the step still RAN against a live kernel (only a never-booted
            // application skips kernel-owned steps).
            expect(stepOutcomePairs(report)).toEqual(everyStepCompleted());
            expect(report.outcome).toBe("clean");
            expect(labelsRecordedFor("shutdown")).toHaveLength(FIXTURE_MODULE_LABELS.length);
            expect(applicationContainer.isDisposed).toBe(true);
        });

        test("a never-booted application skips every kernel-owned step and still resolves clean", async () => {
            // No kernel exists, so the coordinator is handed `null` and states
            // each kernel-owned step as skipped rather than pretending it ran.
            // The app callbacks and the logger close regardless — both are
            // owned by Application itself, not by the kernel.
            const application = new Application({ basePath: fixtureBasePath });

            application.onShutdown(() => {
                ShutdownHookLog.record("callback:never-booted");
            });

            const report = await application.shutdown();

            expect(stepOutcomePairs(report)).toEqual([
                ["http-drain", "skipped"],
                ["app-callbacks", "completed"],
                ["userland-module-hooks", "skipped"],
                ["framework-module-hooks", "skipped"],
                ["container-dispose", "skipped"],
                ["logger-close", "completed"],
            ]);
            expect(report.outcome).toBe("clean");
            expect(countRecordedEntries("callback:never-booted")).toBe(1);
            // Nothing was ever registered, so no module hook could have run.
            expect(labelsRecordedFor("shutdown")).toEqual([]);
        });
    });

    describe("the SIGTERM/SIGINT listeners run() binds", () => {
        test("are detached once the shutdown sequence resolves — repeated boots in one process cannot accumulate listeners over disposed applications", async () => {
            const terminationListenersBeforeRun = process.listeners("SIGTERM").length;
            const interruptListenersBeforeRun = process.listeners("SIGINT").length;

            const application = await bootAndRunFixtureApplication();

            expect(process.listeners("SIGTERM").length).toBe(terminationListenersBeforeRun + 1);
            expect(process.listeners("SIGINT").length).toBe(interruptListenersBeforeRun + 1);

            await application.shutdown();

            expect(process.listeners("SIGTERM").length).toBe(terminationListenersBeforeRun);
            expect(process.listeners("SIGINT").length).toBe(interruptListenersBeforeRun);
        });

        test("are detached even when the sequence rejects — a failed teardown must not strand listeners either", async () => {
            const terminationListenersBeforeRun = process.listeners("SIGTERM").length;
            const interruptListenersBeforeRun = process.listeners("SIGINT").length;

            const application = await bootAndRunFixtureApplication();

            ShutdownHookLog.scheduleShutdownFailure(
                AlphaModule.moduleLabel,
                new Error("Fixture module teardown failed deliberately.")
            );

            const shutdownFailure = await application.shutdown().then(() => null, (error: unknown) => error);
            forgetApplication(application);

            expect(shutdownFailure).toBeInstanceOf(ShutdownStepFailedError);
            expect(process.listeners("SIGTERM").length).toBe(terminationListenersBeforeRun);
            expect(process.listeners("SIGINT").length).toBe(interruptListenersBeforeRun);
        });
    });

    describe("registering shutdown participants once shutdown has begun", () => {
        test("onShutdown throws while a shutdown is in flight", async () => {
            const application = await bootFixtureApplication();

            const shutdownRun = application.shutdown();

            expect(() => application.onShutdown(() => undefined)).toThrow(
                "Cannot register a shutdown callback once shutdown has begun."
            );

            await shutdownRun;
        });

        test("onShutdownProgress throws while a shutdown is in flight", async () => {
            const application = await bootFixtureApplication();

            const shutdownRun = application.shutdown();

            // A distinct message from onShutdown's, so this assertion cannot
            // pass on the callback guard by accident.
            expect(() => application.onShutdownProgress(new RecordingShutdownObserver())).toThrow(
                "Cannot attach a shutdown observer once shutdown has begun."
            );

            await shutdownRun;
        });

        test("registration is still refused after the sequence has completed — the shutdown latch never reopens", async () => {
            const application = await bootFixtureApplication();

            await application.shutdown();

            expect(() => application.onShutdown(() => undefined)).toThrow(
                "Cannot register a shutdown callback once shutdown has begun."
            );
            expect(() => application.onShutdownProgress(new RecordingShutdownObserver())).toThrow(
                "Cannot attach a shutdown observer once shutdown has begun."
            );
        });

        test("onShutdown called from inside a running shutdown callback is refused too", async () => {
            const application = await bootFixtureApplication();
            const reentrantRegistration: { failureMessage: string | null } = { failureMessage: null };

            application.onShutdown(() => {
                try
                {
                    application.onShutdown(() => undefined);
                }
                catch (registrationError)
                {
                    reentrantRegistration.failureMessage = (registrationError as Error).message;
                }
            });

            await application.shutdown();

            expect(reentrantRegistration.failureMessage).toBe(
                "Cannot register a shutdown callback once shutdown has begun."
            );
        });
    });

    describe("a userland module whose shutdown() hook throws", () => {
        /**
         * Arm the module sitting in the MIDDLE of the teardown pass. Picking it
         * from the observed order (rather than naming one) is what makes the
         * "the pass continued past the failure" assertions meaningful whatever
         * order the filesystem hands the modules over in: there is always a
         * module scheduled after the failing one.
         */
        function scheduleMiddleModuleFailure(): { readonly label: string; readonly failure: Error }
        {
            const teardownOrder = [...labelsRecordedFor("register")].reverse();
            const failingModuleLabel = teardownOrder[1];

            if (failingModuleLabel === undefined)
            {
                throw new Error("The shutdown-lifecycle fixture must register at least two userland modules.");
            }

            const scheduledFailure = new Error("Fixture module teardown failed deliberately.");

            ShutdownHookLog.scheduleShutdownFailure(failingModuleLabel, scheduledFailure);

            return { label: failingModuleLabel, failure: scheduledFailure };
        }

        test("the teardown pass continues past the failure — every remaining module still tears down, in reverse order", async () => {
            const application = await bootFixtureApplication();
            const { label: failingModuleLabel } = scheduleMiddleModuleFailure();

            const shutdownFailure = await application.shutdown().then(() => null, (error: unknown) => error);
            forgetApplication(application);

            expect(shutdownFailure).toBeInstanceOf(ShutdownStepFailedError);

            const registrationOrder = labelsRecordedFor("register");
            const shutdownOrder = labelsRecordedFor("shutdown");

            expect(shutdownOrder).toEqual([...registrationOrder].reverse());
            // The failing module is not last in the pass, so a module ran
            // after it — that is the continue-on-error contract, and a pass
            // that aborted on the first throw would stop short here.
            expect(shutdownOrder.indexOf(failingModuleLabel)).toBeLessThan(shutdownOrder.length - 1);
        });

        test("shutdown() rejects with ShutdownStepFailedError naming the userland-module-hooks step, the failing module, and the thrown error as cause", async () => {
            const application = await bootFixtureApplication();
            const { label: failingModuleLabel, failure: scheduledFailure } = scheduleMiddleModuleFailure();

            const shutdownFailure = await application.shutdown().then(() => null, (error: unknown) => error);
            forgetApplication(application);

            expect(shutdownFailure).toBeInstanceOf(ShutdownStepFailedError);

            if (!(shutdownFailure instanceof ShutdownStepFailedError))
            {
                throw new Error("Unreachable — the assertion above pins the error type.");
            }

            // Pinning the step AND the detail is what distinguishes this
            // failure path from the other four steps that can also fail: a
            // rejection alone would be satisfied by any of them.
            expect(shutdownFailure.step).toBe("userland-module-hooks");
            expect(shutdownFailure.stepDetail).toContain(failingModuleLabel);
            expect(shutdownFailure.message).toContain("'userland-module-hooks'");
            expect(shutdownFailure.cause).toBe(scheduledFailure);
        });

        test("every later step still runs and the attached report records the failure against the userland pass", async () => {
            const application = await bootFixtureApplication();
            const { label: failingModuleLabel, failure: scheduledFailure } = scheduleMiddleModuleFailure();
            const applicationContainer = application.container;

            const shutdownFailure = await application.shutdown().then(() => null, (error: unknown) => error);
            forgetApplication(application);

            if (!(shutdownFailure instanceof ShutdownStepFailedError))
            {
                throw new Error("Expected the deliberate module failure to surface as a ShutdownStepFailedError.");
            }

            const report = shutdownFailure.report;

            // `ShutdownError.report` is declared nullable on the base class, so
            // a failed run carrying its report is itself part of the contract
            // worth asserting rather than assuming.
            if (report === null)
            {
                throw new Error("A ShutdownStepFailedError must carry the report of the run that failed.");
            }

            expect(stepOutcomePairs(report)).toEqual([
                ["http-drain", "completed"],
                ["app-callbacks", "completed"],
                ["userland-module-hooks", "failed"],
                ["framework-module-hooks", "completed"],
                ["container-dispose", "completed"],
                ["logger-close", "completed"],
            ]);
            expect(report.outcome).toBe("failed");

            const failedStepRecord = report.steps.find((stepRecord) => stepRecord.outcome === "failed");

            expect(failedStepRecord?.detail).toContain(failingModuleLabel);
            expect(failedStepRecord?.error).toBe(scheduledFailure);
            // Best-effort teardown is only real if the resources still get
            // released: the container must be disposed despite the failure.
            expect(applicationContainer.isDisposed).toBe(true);
        });
    });
});
