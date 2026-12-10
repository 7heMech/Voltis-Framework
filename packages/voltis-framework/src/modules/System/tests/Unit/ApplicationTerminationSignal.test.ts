import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { Application } from "@voltis/modules/System/Application";
import type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";
import type { ShutdownReport, ShutdownStepRecord } from "@voltis/modules/System/Shutdown/ShutdownReport";
import { ShutdownStepFailedError } from "@voltis/modules/System/Shutdown/ShutdownStepFailedError";
import { TerminationCause } from "@voltis/modules/System/Enums/TerminationCause";
import type { TerminationRequest } from "@voltis/modules/System/Types/TerminationRequest";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { CapturingTransport, flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ProcessSignalListeners } from "@voltis/modules/Testing/Internal/Process/ProcessSignalListeners";
import type { SignalListenerSnapshot, TerminationSignalName } from "@voltis/modules/Testing/Internal/Process/ProcessSignalListeners";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * `Application.onTerminationRequest()`, the seam a long-running command
 * such as `queue:work` hears SIGTERM and SIGINT through: the first press
 * drains the worker, a later one stops it at once.
 *
 * Why each rule matters:
 * - One Ctrl+C reaches the process several times within milliseconds
 *   (the terminal signals the whole process group, and a wrapper process
 *   forwards it again), so deliveries inside the duplicate-delivery window
 *   must count as one press. Without that, one Ctrl+C would skip the
 *   drain and stop the running job at once.
 * - The listeners must stay bound until `shutdown()` settles. A press
 *   during the shutdown that follows the command would otherwise fall to
 *   the runtime's default and end the process with its logs unflushed.
 * - Two owners of the signals would each act on every press, so a second
 *   binding, `run()`'s included, is refused.
 *
 * The process is never sent a real signal. A press is delivered with
 * `process.emit()`, which calls the listeners `process.on()` bound, and
 * only once the process holds no SIGTERM or SIGINT listener but the
 * application's own, so no other suite's handler can run. Time is read
 * through `performance.now()`, which each case replaces with a clock it
 * moves by hand, so the 500 ms window is crossed without waiting.
 * `process.exit()` is replaced with a stub that records the call and
 * returns, so a forced exit ends neither the delivery nor the test runner.
 */

/** Deliveries this close together count as one press: `Application.DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS`. */
const DUPLICATE_DELIVERY_WINDOW_MS = 500;

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-system-termination-signal-",
});

// The copy of the System `app` fixture the running case uses, composed
// for that case alone: a case that boots and runs the application writes
// the server's instance files under the app's storage/ folder, and other
// test files, running at the same time, copy the committed fixture.
let fixtureAppBasePath: string;

const ALREADY_BOUND_MESSAGE =
    "SIGTERM and SIGINT are already handled by this application: run() and onTerminationRequest() each bind " +
    "them once, and never both.";

type Restorable = { readonly mockRestore: () => void };

const installedSpies: Restorable[] = [];

/** A `performance.now()` a case sets and moves by hand, put back after the case. */
class HandMovedClock
{
    private nowMs: number;

    public constructor(startAtMs: number)
    {
        this.nowMs = startAtMs;
        installedSpies.push(spyOn(performance, "now").mockImplementation(() => this.nowMs));
    }

    public set(atMs: number): void
    {
        this.nowMs = atMs;
    }
}

/** A shutdown observer that records the forced exits it is told of. */
class ForcedExitRecorder implements ShutdownObserver
{
    public readonly forcedExits: string[] = [];

    public shutdownStarted(): void
    {
        // Only forced exits are asserted on.
    }

    public drainProgress(pendingRequests: number): void
    {
        void pendingRequests;
    }

    public stepFinished(record: ShutdownStepRecord): void
    {
        void record;
    }

    public shutdownFinished(report: ShutdownReport): void
    {
        void report;
    }

    public forcedExit(signalName: string): void
    {
        this.forcedExits.push(signalName);
    }
}

/** An application under test, the presses its listener heard, and its signal listeners. */
type BoundApplication = {
    readonly application: Application;
    readonly presses: TerminationRequest[];
    readonly listeners: SignalListenerSnapshot;
    readonly logs: CapturingTransport;
};

const applicationsToShutDown = new Set<Application>();
const heldShutdownReleases: (() => void)[] = [];
const exitCalls: (number | undefined)[] = [];
let listenersBeforeCase: SignalListenerSnapshot = { SIGTERM: [], SIGINT: [], SIGHUP: [] };

/**
 * Replaces `process.exit()` for the case, recording each call. It
 * returns rather than throws: a listener's throw would not reach the
 * caller of `process.emit()`, but the runner, as an uncaught error.
 */
function stubProcessExit(): void
{
    const exitSpy = spyOn(process, "exit").mockImplementation(((exitCode?: number): void =>
    {
        exitCalls.push(exitCode);
    }) as never);

    installedSpies.push(exitSpy);
}

/**
 * A never-booted application whose logger writes to a capturing
 * transport, so neither its shutdown narration nor a signal's log line
 * reaches the terminal.
 */
function quietApplication(): { readonly application: Application; readonly logs: CapturingTransport }
{
    const application = new Application({ basePath: fixtureAppBasePath });
    const logs = new CapturingTransport();

    // The constructor publishes the application's own logger as the global one.
    getGlobalLogger().setTransports([logs]).setProcessors([]);
    applicationsToShutDown.add(application);

    return { application: application, logs: logs };
}

/** Binds `onTerminationRequest()` on a quiet application, recording each press and the listeners it added. */
function boundApplication(): BoundApplication
{
    const { application, logs } = quietApplication();
    const presses: TerminationRequest[] = [];
    const binding = ProcessSignalListeners.boundBy(() =>
    {
        application.onTerminationRequest((press) =>
        {
            presses.push(press);
        });
    });

    return {
        application: application,
        presses: presses,
        listeners: binding.listeners,
        logs: logs,
    };
}

/**
 * Delivers `signalName` as the process would, through `process.emit()`,
 * once the process holds no listener for it but `bound`'s.
 */
function deliver(bound: BoundApplication, signalName: TerminationSignalName): void
{
    ProcessSignalListeners.deliver(signalName, bound.listeners, "the application under test");
}

/** A shutdown held at its app-callbacks step until `release()` is called. */
function heldShutdown(application: Application): { readonly running: Promise<ShutdownReport>; readonly release: () => void }
{
    const gate = Promise.withResolvers<void>();

    application.onShutdown(async () =>
    {
        await gate.promise;
    });
    heldShutdownReleases.push(() => gate.resolve());

    return { running: application.shutdown(), release: () => gate.resolve() };
}

/** Whether every listener `bound` added is still on the process. */
function isStillBound(bound: BoundApplication): boolean
{
    const current = ProcessSignalListeners.current();

    return bound.listeners.SIGTERM.every((listener) => current.SIGTERM.includes(listener))
        && bound.listeners.SIGINT.every((listener) => current.SIGINT.includes(listener));
}

async function messagesLogged(logs: CapturingTransport): Promise<readonly string[]>
{
    await flushTestLogger();

    return logs.records().map((record) => record.message);
}

beforeEach(async () =>
{
    fixtureAppBasePath = await composer.compose("app");
});

afterEach(async () =>
{
    for (const installedSpy of installedSpies.splice(0).reverse())
    {
        installedSpy.mockRestore();
    }

    exitCalls.length = 0;

    for (const releaseShutdown of heldShutdownReleases.splice(0))
    {
        releaseShutdown();
    }

    // A settled shutdown detaches the listeners; a case that already shut
    // its application down gets the same settled sequence back. A shutdown
    // that fails here is a failure the case did not account for, so it
    // fails the case rather than pass unseen.
    const shutdowns = [...applicationsToShutDown].map(async (application) => await application.shutdown());

    applicationsToShutDown.clear();
    await Promise.all(shutdowns);

    // A case that failed before its shutdown settled must still not leave
    // a listener behind for the next suite.
    ProcessSignalListeners.removeBoundSince(listenersBeforeCase);

    await FixtureComposer.removeAll();
    resetFrameworkGlobals();
    listenersBeforeCase = ProcessSignalListeners.current();
});

listenersBeforeCase = ProcessSignalListeners.current();

describe("Application.onTerminationRequest()", () =>
{
    describe("binding", () =>
    {
        test("binds one listener to SIGTERM and one to SIGINT on the process, and returns the application", () =>
        {
            const { application } = quietApplication();
            const before = ProcessSignalListeners.current();
            const returned = application.onTerminationRequest(() => {});
            const after = ProcessSignalListeners.current();

            expect(returned).toBe(application);
            expect(after.SIGTERM.length - before.SIGTERM.length).toBe(1);
            expect(after.SIGINT.length - before.SIGINT.length).toBe(1);
        });

        test("a second onTerminationRequest() on the same application is refused, and the first binding goes on hearing presses alone", () =>
        {
            new HandMovedClock(10_000);

            const bound = boundApplication();
            const secondPresses: TerminationRequest[] = [];
            const countsBefore = ProcessSignalListeners.current();
            const refusal = FailureCapture.thrown(() =>
                bound.application.onTerminationRequest((press) =>
                {
                    secondPresses.push(press);
                }), Error);

            expect(refusal.message).toBe(ALREADY_BOUND_MESSAGE);
            expect(ProcessSignalListeners.current().SIGTERM).toEqual(countsBefore.SIGTERM);
            expect(ProcessSignalListeners.current().SIGINT).toEqual(countsBefore.SIGINT);

            deliver(bound, "SIGTERM");

            expect(bound.presses).toEqual([{ cause: TerminationCause.Signal, signalName: "SIGTERM", isRepeat: false }]);
            expect(secondPresses).toEqual([]);
        });
    });

    describe("one press, however many times it is delivered", () =>
    {
        test("the first press reaches the listener, naming its signal, and is not a repeat", () =>
        {
            new HandMovedClock(10_000);

            const bound = boundApplication();

            deliver(bound, "SIGINT");

            expect(bound.presses).toEqual([{ cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false }]);
        });

        test("deliveries inside the window are one press, whichever of the two signals each one is", () =>
        {
            // One Ctrl+C: the terminal's SIGINT, the wrapper's forwarded
            // SIGINT, and a supervisor's SIGTERM, all within the window.
            const clock = new HandMovedClock(10_000);
            const bound = boundApplication();

            deliver(bound, "SIGINT");
            deliver(bound, "SIGINT");
            clock.set(10_000 + 1);
            deliver(bound, "SIGTERM");
            clock.set(10_000 + DUPLICATE_DELIVERY_WINDOW_MS - 1);
            deliver(bound, "SIGINT");

            expect(bound.presses).toEqual([{ cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false }]);
        });

        test("a delivery exactly at the end of the window is a new press, heard as a repeat", () =>
        {
            const clock = new HandMovedClock(10_000);
            const bound = boundApplication();

            deliver(bound, "SIGINT");
            clock.set(10_000 + DUPLICATE_DELIVERY_WINDOW_MS);
            deliver(bound, "SIGTERM");

            expect(bound.presses).toEqual([
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false },
                { cause: TerminationCause.Signal, signalName: "SIGTERM", isRepeat: true },
            ]);
        });

        test("an echo the window ignored does not move the window on: a press 500 ms after the first is heard, though an echo came between", () =>
        {
            const clock = new HandMovedClock(10_000);
            const bound = boundApplication();

            deliver(bound, "SIGINT");
            clock.set(10_400);
            deliver(bound, "SIGINT");
            clock.set(10_500);
            deliver(bound, "SIGINT");

            expect(bound.presses).toEqual([
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false },
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: true },
            ]);
        });

        test("the window follows the last press heard, so the echo of a second press is ignored too, and every later press is a repeat", () =>
        {
            const clock = new HandMovedClock(10_000);
            const bound = boundApplication();

            deliver(bound, "SIGINT");
            clock.set(12_000);
            deliver(bound, "SIGINT");
            clock.set(12_300);
            deliver(bound, "SIGINT");
            clock.set(12_500);
            deliver(bound, "SIGTERM");

            expect(bound.presses).toEqual([
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false },
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: true },
                { cause: TerminationCause.Signal, signalName: "SIGTERM", isRepeat: true },
            ]);
        });

        test("a first press at time zero still counts as a press: its echo is ignored and the next press is a repeat", () =>
        {
            // performance.now() can read 0; a press recorded at 0 must not
            // read as no press at all.
            const clock = new HandMovedClock(0);
            const bound = boundApplication();

            deliver(bound, "SIGINT");
            deliver(bound, "SIGINT");
            clock.set(DUPLICATE_DELIVERY_WINDOW_MS);
            deliver(bound, "SIGINT");

            expect(bound.presses).toEqual([
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false },
                { cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: true },
            ]);
        });
    });

    describe("the listeners stay bound until shutdown() settles", () =>
    {
        test("they stay through every press and through a running shutdown, and are gone once it has settled", async () =>
        {
            new HandMovedClock(10_000);
            stubProcessExit();

            const bound = boundApplication();
            const before = { SIGTERM: [...listenersBeforeCase.SIGTERM], SIGINT: [...listenersBeforeCase.SIGINT], SIGHUP: [...listenersBeforeCase.SIGHUP] };

            deliver(bound, "SIGINT");

            expect(isStillBound(bound)).toBe(true);

            const shutdown = heldShutdown(bound.application);

            expect(isStillBound(bound)).toBe(true);

            shutdown.release();
            await shutdown.running;

            expect(ProcessSignalListeners.current().SIGTERM).toEqual(before.SIGTERM);
            expect(ProcessSignalListeners.current().SIGINT).toEqual(before.SIGINT);
        });

        test("they are gone once a shutdown that failed has settled, too", async () =>
        {
            const bound = boundApplication();

            bound.application.onShutdown(() =>
            {
                throw new Error("A shutdown callback failed deliberately.");
            });

            await FailureCapture.rejection(async () => await bound.application.shutdown(), ShutdownStepFailedError);
            // Its shutdown failed by design, so the teardown does not ask for it again.
            applicationsToShutDown.delete(bound.application);

            expect(isStillBound(bound)).toBe(false);
            expect(bound.listeners.SIGTERM).toHaveLength(1);
            expect(bound.listeners.SIGINT).toHaveLength(1);
        });
    });

    describe("once shutdown has begun", () =>
    {
        test("Regression: onTerminationRequest() is refused, since nothing would detach the listeners and SIGTERM would never again end the process", async () =>
        {
            const { application } = quietApplication();
            const before = ProcessSignalListeners.current();

            await application.shutdown();

            const refusal = FailureCapture.thrown(() => application.onTerminationRequest(() => {}), Error);

            expect(refusal.message).toBe("Cannot hand termination requests to a command once shutdown has begun.");
            expect(ProcessSignalListeners.current()).toEqual(before);
        });
    });

    describe("a press during the shutdown that follows the command", () =>
    {
        const WAITING_MESSAGE = "during an in-progress shutdown; exiting when it completes...";

        /** A bound application whose shutdown observers record forced exits, so none is written to stderr. */
        function observedApplication(): { readonly bound: BoundApplication; readonly observer: ForcedExitRecorder }
        {
            const bound = boundApplication();
            const observer = new ForcedExitRecorder();

            bound.application.onShutdownProgress(observer);

            return { bound: bound, observer: observer };
        }

        async function waitingLinesLogged(bound: BoundApplication): Promise<number>
        {
            return (await messagesLogged(bound.logs)).filter((message) => message.endsWith(WAITING_MESSAGE)).length;
        }

        test("a first press during it waits for the shutdown: the listener is not told, nothing exits, and the wait is logged", async () =>
        {
            new HandMovedClock(10_000);
            stubProcessExit();

            const { bound, observer } = observedApplication();
            const shutdown = heldShutdown(bound.application);

            deliver(bound, "SIGTERM");

            expect(bound.presses).toEqual([]);
            expect(exitCalls).toEqual([]);
            expect(observer.forcedExits).toEqual([]);
            expect(await messagesLogged(bound.logs)).toContain(`Received SIGTERM ${WAITING_MESSAGE}`);

            shutdown.release();
            await shutdown.running;

            expect(exitCalls).toEqual([]);
        });

        test("a press during it, after a press before it, forces the exit with code 1 and tells the shutdown's observers", async () =>
        {
            const clock = new HandMovedClock(10_000);

            stubProcessExit();

            const { bound, observer } = observedApplication();

            deliver(bound, "SIGINT");

            const shutdown = heldShutdown(bound.application);

            clock.set(10_000 + DUPLICATE_DELIVERY_WINDOW_MS);
            deliver(bound, "SIGINT");

            expect(exitCalls).toEqual([1]);
            expect(observer.forcedExits).toEqual(["SIGINT"]);
            expect(bound.presses).toEqual([{ cause: TerminationCause.Signal, signalName: "SIGINT", isRepeat: false }]);

            shutdown.release();
            await shutdown.running;
        });

        test("the echo of the press that came before the shutdown is still ignored during it: nothing exits and nothing is logged", async () =>
        {
            const clock = new HandMovedClock(10_000);

            stubProcessExit();

            const { bound, observer } = observedApplication();

            deliver(bound, "SIGINT");

            const shutdown = heldShutdown(bound.application);

            clock.set(10_000 + DUPLICATE_DELIVERY_WINDOW_MS - 1);
            deliver(bound, "SIGINT");

            expect(exitCalls).toEqual([]);
            expect(observer.forcedExits).toEqual([]);
            expect(await waitingLinesLogged(bound)).toBe(0);

            shutdown.release();
            await shutdown.running;
        });

        test("after a first press during it that only waited, its echo is ignored and a later press forces the exit", async () =>
        {
            const clock = new HandMovedClock(10_000);

            stubProcessExit();

            const { bound, observer } = observedApplication();
            const shutdown = heldShutdown(bound.application);

            deliver(bound, "SIGTERM");
            clock.set(10_100);
            deliver(bound, "SIGTERM");

            expect(exitCalls).toEqual([]);
            expect(await waitingLinesLogged(bound)).toBe(1);

            clock.set(10_000 + DUPLICATE_DELIVERY_WINDOW_MS);
            deliver(bound, "SIGTERM");

            expect(exitCalls).toEqual([1]);
            expect(observer.forcedExits).toEqual(["SIGTERM"]);
            expect(bound.presses).toEqual([]);

            shutdown.release();
            await shutdown.running;
        });
    });

    describe("never beside run()'s own handlers", () =>
    {
        test("onTerminationRequest() on an application that run() has bound is refused, leaving run()'s listeners as they were", async () =>
        {
            const { application } = quietApplication();

            await application.boot();
            application.run();

            const afterRun = ProcessSignalListeners.current();
            const refusal = FailureCapture.thrown(() => application.onTerminationRequest(() => {}), Error);

            expect(refusal.message).toBe(ALREADY_BOUND_MESSAGE);
            expect(ProcessSignalListeners.current()).toEqual(afterRun);
            expect(afterRun.SIGTERM.length - listenersBeforeCase.SIGTERM.length).toBe(1);

            await application.shutdown();

            expect(ProcessSignalListeners.current().SIGTERM).toEqual([...listenersBeforeCase.SIGTERM]);
        });

        test("run() on an application onTerminationRequest() has bound is refused, and only the command's listeners stay bound", async () =>
        {
            const fatalBanner = spyOn(console, "error").mockImplementation(() => undefined);

            installedSpies.push(fatalBanner);

            const { application } = quietApplication();

            await application.boot();

            const before = ProcessSignalListeners.current();

            application.onTerminationRequest(() => {});

            const afterBinding = ProcessSignalListeners.current();
            const refusal = FailureCapture.thrown(() => application.run(), Error);

            expect(refusal.message).toBe(ALREADY_BOUND_MESSAGE);
            expect(ProcessSignalListeners.current()).toEqual(afterBinding);
            expect(afterBinding.SIGTERM.length - before.SIGTERM.length).toBe(1);
            expect(afterBinding.SIGINT.length - before.SIGINT.length).toBe(1);

            await application.shutdown();
        });
    });
});
