import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { Application } from "@voltis/modules/System/Application";
import type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";
import type { ShutdownReport, ShutdownStepRecord } from "@voltis/modules/System/Shutdown/ShutdownReport";
import { ShutdownStepFailedError } from "@voltis/modules/System/Shutdown/ShutdownStepFailedError";
import type { TerminationSignalPress } from "@voltis/modules/System/Types/TerminationSignalPress";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturingTransport, flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * `Application.onTerminationSignal()`, the seam a long-running command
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

const SYSTEM_FIXTURE_APP_PATH = fileURLToPath(new URL("../fixtures/app", import.meta.url));

const ALREADY_BOUND_MESSAGE =
    "SIGTERM and SIGINT are already handled by this application: run() and onTerminationSignal() each bind " +
    "them once, and never both.";

type SignalName = "SIGTERM" | "SIGINT";

type SignalListener = (...listenerArguments: unknown[]) => void;

type SignalListeners = Readonly<Record<SignalName, readonly SignalListener[]>>;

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
    readonly presses: TerminationSignalPress[];
    readonly listeners: SignalListeners;
    readonly logs: CapturingTransport;
};

const applicationsToShutDown = new Set<Application>();
const heldShutdownReleases: (() => void)[] = [];
const exitCalls: (number | undefined)[] = [];
let listenersBeforeCase: SignalListeners = { SIGTERM: [], SIGINT: [] };

function signalListeners(): SignalListeners
{
    return {
        SIGTERM: process.listeners("SIGTERM") as SignalListener[],
        SIGINT: process.listeners("SIGINT") as SignalListener[],
    };
}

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
    const application = new Application({ basePath: SYSTEM_FIXTURE_APP_PATH });
    const logs = new CapturingTransport();

    // The constructor publishes the application's own logger as the global one.
    getGlobalLogger().setTransports([logs]).setProcessors([]);
    applicationsToShutDown.add(application);

    return { application: application, logs: logs };
}

/** Binds `onTerminationSignal()` on a quiet application, recording each press and the listeners it added. */
function boundApplication(): BoundApplication
{
    const { application, logs } = quietApplication();
    const presses: TerminationSignalPress[] = [];
    const before = signalListeners();

    application.onTerminationSignal((press) =>
    {
        presses.push(press);
    });

    const after = signalListeners();

    return {
        application: application,
        presses: presses,
        listeners: {
            SIGTERM: after.SIGTERM.filter((listener) => before.SIGTERM.includes(listener) === false),
            SIGINT: after.SIGINT.filter((listener) => before.SIGINT.includes(listener) === false),
        },
        logs: logs,
    };
}

/**
 * Delivers `signalName` as the process would, through `process.emit()`,
 * once the process holds no listener for it but `bound`'s.
 */
function deliver(bound: BoundApplication, signalName: SignalName): void
{
    const current = signalListeners()[signalName];
    const strangers = current.filter((listener) => bound.listeners[signalName].includes(listener) === false);

    if (strangers.length > 0 || current.length === 0)
    {
        throw new Error(
            `Refusing to emit ${signalName}: the process holds ${strangers.length} listener(s) the application ` +
            `under test did not bind, and ${current.length} in all, so the delivery would not reach it alone.`
        );
    }

    process.emit(signalName);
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
    const current = signalListeners();

    return bound.listeners.SIGTERM.every((listener) => current.SIGTERM.includes(listener))
        && bound.listeners.SIGINT.every((listener) => current.SIGINT.includes(listener));
}

async function messagesLogged(logs: CapturingTransport): Promise<readonly string[]>
{
    await flushTestLogger();

    return logs.records().map((record) => record.message);
}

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
    const current = signalListeners();

    for (const signalName of ["SIGTERM", "SIGINT"] as const)
    {
        for (const listener of current[signalName])
        {
            if (listenersBeforeCase[signalName].includes(listener) === false)
            {
                process.off(signalName, listener);
            }
        }
    }

    await rm(resolvePath(SYSTEM_FIXTURE_APP_PATH, "storage"), { recursive: true, force: true });
    resetFrameworkGlobals();
    listenersBeforeCase = signalListeners();
});

listenersBeforeCase = signalListeners();

describe("Application.onTerminationSignal()", () =>
{
    describe("binding", () =>
    {
        test("binds one listener to SIGTERM and one to SIGINT on the process, and returns the application", () =>
        {
            const { application } = quietApplication();
            const before = signalListeners();
            const returned = application.onTerminationSignal(() => {});
            const after = signalListeners();

            expect(returned).toBe(application);
            expect(after.SIGTERM.length - before.SIGTERM.length).toBe(1);
            expect(after.SIGINT.length - before.SIGINT.length).toBe(1);
        });

        test("a second onTerminationSignal() on the same application is refused, and the first binding goes on hearing presses alone", () =>
        {
            new HandMovedClock(10_000);

            const bound = boundApplication();
            const secondPresses: TerminationSignalPress[] = [];
            const countsBefore = signalListeners();
            const refusal = FailureCapture.thrown(() =>
                bound.application.onTerminationSignal((press) =>
                {
                    secondPresses.push(press);
                }), Error);

            expect(refusal.message).toBe(ALREADY_BOUND_MESSAGE);
            expect(signalListeners().SIGTERM).toEqual(countsBefore.SIGTERM);
            expect(signalListeners().SIGINT).toEqual(countsBefore.SIGINT);

            deliver(bound, "SIGTERM");

            expect(bound.presses).toEqual([{ signalName: "SIGTERM", isRepeat: false }]);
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

            expect(bound.presses).toEqual([{ signalName: "SIGINT", isRepeat: false }]);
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

            expect(bound.presses).toEqual([{ signalName: "SIGINT", isRepeat: false }]);
        });

        test("a delivery exactly at the end of the window is a new press, heard as a repeat", () =>
        {
            const clock = new HandMovedClock(10_000);
            const bound = boundApplication();

            deliver(bound, "SIGINT");
            clock.set(10_000 + DUPLICATE_DELIVERY_WINDOW_MS);
            deliver(bound, "SIGTERM");

            expect(bound.presses).toEqual([
                { signalName: "SIGINT", isRepeat: false },
                { signalName: "SIGTERM", isRepeat: true },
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
                { signalName: "SIGINT", isRepeat: false },
                { signalName: "SIGINT", isRepeat: true },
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
                { signalName: "SIGINT", isRepeat: false },
                { signalName: "SIGINT", isRepeat: true },
                { signalName: "SIGTERM", isRepeat: true },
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
                { signalName: "SIGINT", isRepeat: false },
                { signalName: "SIGINT", isRepeat: true },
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
            const before = { SIGTERM: [...listenersBeforeCase.SIGTERM], SIGINT: [...listenersBeforeCase.SIGINT] };

            deliver(bound, "SIGINT");

            expect(isStillBound(bound)).toBe(true);

            const shutdown = heldShutdown(bound.application);

            expect(isStillBound(bound)).toBe(true);

            shutdown.release();
            await shutdown.running;

            expect(signalListeners().SIGTERM).toEqual(before.SIGTERM);
            expect(signalListeners().SIGINT).toEqual(before.SIGINT);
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
        test("Regression: onTerminationSignal() is refused, since nothing would detach the listeners and SIGTERM would never again end the process", async () =>
        {
            const { application } = quietApplication();
            const before = signalListeners();

            await application.shutdown();

            const refusal = FailureCapture.thrown(() => application.onTerminationSignal(() => {}), Error);

            expect(refusal.message).toBe("Cannot hand termination signals to a command once shutdown has begun.");
            expect(signalListeners()).toEqual(before);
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
            expect(bound.presses).toEqual([{ signalName: "SIGINT", isRepeat: false }]);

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
        test("onTerminationSignal() on an application that run() has bound is refused, leaving run()'s listeners as they were", async () =>
        {
            const { application } = quietApplication();

            await application.boot();
            application.run();

            const afterRun = signalListeners();
            const refusal = FailureCapture.thrown(() => application.onTerminationSignal(() => {}), Error);

            expect(refusal.message).toBe(ALREADY_BOUND_MESSAGE);
            expect(signalListeners()).toEqual(afterRun);
            expect(afterRun.SIGTERM.length - listenersBeforeCase.SIGTERM.length).toBe(1);

            await application.shutdown();

            expect(signalListeners().SIGTERM).toEqual([...listenersBeforeCase.SIGTERM]);
        });

        test("run() on an application onTerminationSignal() has bound is refused, and only the command's listeners stay bound", async () =>
        {
            const fatalBanner = spyOn(console, "error").mockImplementation(() => undefined);

            installedSpies.push(fatalBanner);

            const { application } = quietApplication();

            await application.boot();

            const before = signalListeners();

            application.onTerminationSignal(() => {});

            const afterBinding = signalListeners();
            const refusal = FailureCapture.thrown(() => application.run(), Error);

            expect(refusal.message).toBe(ALREADY_BOUND_MESSAGE);
            expect(signalListeners()).toEqual(afterBinding);
            expect(afterBinding.SIGTERM.length - before.SIGTERM.length).toBe(1);
            expect(afterBinding.SIGINT.length - before.SIGINT.length).toBe(1);

            await application.shutdown();
        });
    });
});
