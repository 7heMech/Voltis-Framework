import { describe, expect, test } from "bun:test";
import { ShutdownSignalsAppFixture } from "../Support/ShutdownSignalsAppFixture";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * Process-level graceful shutdown, observed from outside the process.
 *
 * Every test here composes the signal-shutdown app and spawns its `main.ts`
 * as a real OS process, sends it real signals, and asserts on the two things
 * only a separate process can show: the exit code the application chose for
 * itself, and the narrative it wrote to stdout / stderr on the way out. The
 * app is spawned directly rather than through `voltis serve` so no
 * wrapper process stands between the signal and the application — a wrapper
 * dies of SIGINT's own default disposition on a second press and would mask
 * exactly the behaviour under test.
 *
 * Two framework details shape the assertions:
 *
 * - The console transport routes WARN and above to stderr and everything
 *   below to stdout, so each line is asserted against the stream it genuinely
 *   lands on ("Application shutting down..." announces at WARN when a LIVE
 *   server is being stopped — this fixture serves, so stderr — while a
 *   never-served process announces the same line at info).
 * - The fixture attaches no shutdown observer, so the framework's own
 *   fallback stderr diagnostics are what these tests see. The console
 *   reporter's output script is pinned at the unit tier.
 *
 * In-process shutdown mechanics — the drain itself, `app.shutdown()` called
 * directly, config validation — belong to the other tiers; this file only
 * covers what a signal and an exit code can prove.
 *
 * No `FeatureTestHarness.installIsolation()` here, deliberately: nothing boots
 * in this process, so there are no framework globals to reset. The isolation
 * this suite needs is `SubprocessApp.installTeardown()`, which guarantees no
 * spawned app outlives its test.
 */

// A signal sent within this many milliseconds of the first is treated by the
// framework as the same operator action echoed through the process group and
// wrapper forwarding. Mirrored from
// `Application.DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS`; the tests below sit
// deliberately either side of it.
const DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS = 500;

const PROCESS_TEST_TIMEOUT_MS = 30_000;

/**
 * Compose the signal-shutdown app and spawn it with only the overrides a
 * test explicitly sets. `SubprocessApp` spawns hermetically — an ambient env
 * var in the runner's shell never reaches the child — so every unset setting
 * resolves to the composed app's own `env.schema.ts` default, no per-test
 * pinning needed.
 */
async function startShutdownSignalsApp(
    envOverrides: Readonly<Record<string, string>> = {}
): Promise<SubprocessApp>
{
    const applicationRoot = await ShutdownSignalsAppFixture.compose();

    return SubprocessApp.start(applicationRoot, {
        env: envOverrides,
    });
}

/**
 * Prove the spawned app is genuinely serving before a signal is sent, so a
 * test that later asserts "the graceful path ran" cannot be passing against
 * an app that never got as far as accepting a request.
 */
async function expectAppIsServing(app: SubprocessApp): Promise<void>
{
    const response = await app.fetch("/hello");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "hello" });
}

/**
 * Issue a request the fixture holds open for `delayMs`, resolving to how it
 * ended: `"completed"` with its parsed body, or `"connection-cut"` when the
 * app tore the socket down before answering. Settled either way so the
 * pending fetch never becomes an unhandled rejection.
 */
function requestHeldOpenFor(
    app: SubprocessApp,
    delayMs: number
): Promise<{ readonly ending: "completed"; readonly body: unknown } | { readonly ending: "connection-cut" }>
{
    return app.fetch(`/slow?ms=${delayMs}`).then(
        async (response) => ({ ending: "completed" as const, body: await response.json() }),
        () => ({ ending: "connection-cut" as const })
    );
}

/**
 * The dispatch handshake: wait for the fixture's `/slow` entry marker, so a
 * signal sent afterwards is guaranteed to land while the request is
 * genuinely in flight. A wall-clock sleep here would race dispatch across
 * the process boundary — on a loaded machine the signal could win, close
 * the listener, and refuse the request outright. Deliberately a separate
 * step from `requestHeldOpenFor` rather than one combined async helper:
 * `await` flattens a returned promise, and awaiting a helper that returns
 * the held-request promise would silently wait for the whole RESPONSE.
 */
function waitForSlowRequestDispatch(app: SubprocessApp, delayMs: number): Promise<void>
{
    return app.waitForStandardOutput(`FIXTURE_SLOW_REQUEST_ENTERED:${delayMs}`);
}

describe("Signal-driven graceful shutdown of a spawned application process", () => {
    SubprocessApp.installTeardown();

    describe("SIGTERM and SIGINT both take the graceful path", () => {
        test(
            "SIGTERM runs the shutdown sequence to completion and the process exits 0 of its own accord",
            async () => {
                const app = await startShutdownSignalsApp();
                await expectAppIsServing(app);

                app.signal("SIGTERM");
                const exit = await app.waitForExit();

                // A null signalCode is the load-bearing half: it proves the
                // application chose its own exit code rather than being cut
                // down by SIGTERM's default disposition.
                expect(exit.exitCode).toBe(0);
                expect(exit.signalCode).toBeNull();

                expect(app.standardOutput).toContain("Received SIGTERM; beginning graceful shutdown");
                // Stopping a LIVE server announces at WARN, hence stderr —
                // see the file docblock.
                expect(app.standardError).toContain("Application shutting down...");
                expect(app.standardOutput).toContain("Graceful shutdown steps complete — closing the logger.");
                expect(app.standardError).not.toContain("Forced exit");
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "SIGINT is handled identically to SIGTERM — same sequence, same exit 0, only the announced signal differs",
            async () => {
                const app = await startShutdownSignalsApp();
                await expectAppIsServing(app);

                app.signal("SIGINT");
                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(0);
                expect(exit.signalCode).toBeNull();

                expect(app.standardOutput).toContain("Received SIGINT; beginning graceful shutdown");
                expect(app.standardError).toContain("Application shutting down...");
                expect(app.standardOutput).toContain("Graceful shutdown steps complete — closing the logger.");
                expect(app.standardError).not.toContain("Forced exit");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("In-flight work survives the signal that starts the shutdown", () => {
        test(
            "a request still unanswered when SIGTERM arrives receives its complete response, and the process exits 0 only afterwards",
            async () => {
                const app = await startShutdownSignalsApp();
                const inFlightRequest = requestHeldOpenFor(app, 800);
                await waitForSlowRequestDispatch(app, 800);

                app.signal("SIGTERM");

                const inFlightOutcome = await inFlightRequest;
                // Read at the moment the response landed: the shutdown had
                // already been announced while this request was still
                // unanswered, which is what makes it an in-flight case rather
                // than a request that happened to finish first.
                const narrativeWhenResponseArrived = app.standardOutput;

                expect(inFlightOutcome).toEqual({
                    ending: "completed",
                    body: { completed: true, sleptForMs: 800 },
                });
                expect(narrativeWhenResponseArrived).toContain("Received SIGTERM; beginning graceful shutdown");

                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(0);
                expect(exit.signalCode).toBeNull();
                expect(app.standardOutput).toContain("Graceful shutdown steps complete — closing the logger.");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("Duplicate delivery of a single termination signal", () => {
        test(
            "Regression: one Ctrl+C reaches the process several times — two SIGINT deliveries 50ms apart stay on the graceful path, exit 0, and never announce a forced exit",
            async () => {
                // The bug class this guards: a terminal signals the whole
                // foreground process group AND wrapper processes forward the
                // same press on top, so one operator action lands here more
                // than once within milliseconds. Treating the echo as an
                // escalation would kill in-flight work the operator never
                // asked to abandon.
                const app = await startShutdownSignalsApp();
                const inFlightRequest = requestHeldOpenFor(app, 700);
                await waitForSlowRequestDispatch(app, 700);

                app.signal("SIGINT");
                await Bun.sleep(50);
                app.signal("SIGINT");

                const inFlightOutcome = await inFlightRequest;

                // The narrative already carried the shutdown line while the
                // request was still unanswered — pinning genuine overlap
                // rather than a shutdown that began after the response.
                const narrativeWhenResponseArrived = app.standardOutput;
                expect(narrativeWhenResponseArrived).toContain("Received SIGINT; beginning graceful shutdown");

                const exit = await app.waitForExit();

                expect(inFlightOutcome).toEqual({
                    ending: "completed",
                    body: { completed: true, sleptForMs: 700 },
                });

                expect(exit.exitCode).toBe(0);
                expect(exit.signalCode).toBeNull();

                // The force-quit announcement is emitted by exactly one code
                // path, so its absence pins that the echo was ignored rather
                // than the run merely happening to end well.
                expect(app.standardError).not.toContain("Forced exit");
                expect(app.standardOutput).toContain("Graceful shutdown steps complete — closing the logger.");
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "the duplicate-delivery window is signal-agnostic — a SIGTERM landing milliseconds after a SIGINT is the same delivery, not an escalation",
            async () => {
                // Wrappers and orchestrators do not always forward the signal
                // they received; what marks a delivery as an echo is when it
                // arrived, not which name it carried.
                const app = await startShutdownSignalsApp();
                const inFlightRequest = requestHeldOpenFor(app, 700);
                await waitForSlowRequestDispatch(app, 700);

                app.signal("SIGINT");
                await Bun.sleep(50);
                app.signal("SIGTERM");

                const inFlightOutcome = await inFlightRequest;

                // The narrative already carried the shutdown line while the
                // request was still unanswered — pinning genuine overlap
                // rather than a shutdown that began after the response.
                const narrativeWhenResponseArrived = app.standardOutput;
                expect(narrativeWhenResponseArrived).toContain("Received SIGINT; beginning graceful shutdown");

                const exit = await app.waitForExit();

                expect(inFlightOutcome).toEqual({
                    ending: "completed",
                    body: { completed: true, sleptForMs: 700 },
                });

                expect(exit.exitCode).toBe(0);
                expect(exit.signalCode).toBeNull();
                expect(app.standardError).not.toContain("Forced exit");
                expect(app.standardOutput).toContain("Graceful shutdown steps complete — closing the logger.");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("A deliberate second signal after the duplicate-delivery window", () => {
        test(
            "a second SIGINT sent well after the window forces an immediate exit 1, names the signal on stderr, and abandons in-flight work",
            async () => {
                const app = await startShutdownSignalsApp();
                // Far longer than the whole test needs, so the drain is
                // guaranteed to still be running when the second signal lands.
                const abandonedRequest = requestHeldOpenFor(app, 5_000);
                await waitForSlowRequestDispatch(app, 5_000);

                app.signal("SIGINT");

                await Bun.sleep(DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS + 300);
                app.signal("SIGINT");

                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(1);
                expect(exit.signalCode).toBeNull();

                // Path-unique: only the forced-exit announcement emits this,
                // and it names the signal that triggered it.
                expect(app.standardError).toContain(
                    "Forced exit: second SIGINT received during graceful shutdown"
                );
                // The sequence was cut short rather than allowed to finish.
                expect(app.standardOutput).not.toContain("Graceful shutdown steps complete");
                expect(await abandonedRequest).toEqual({ ending: "connection-cut" });
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "with a progress observer attached, the forced exit is announced THROUGH the observer and the framework's own fallback line is suppressed",
            async () => {
                // This is the shape a real `voltis serve` runs in: the console
                // reporter is attached, so the operator's force-quit feedback
                // comes from the observer. The two branches are mutually
                // exclusive by design, and only asserting BOTH directions
                // proves which one ran — a test that merely checked the
                // observer fired would still pass if the fallback fired too.
                const app = await startShutdownSignalsApp({
                    SHUTDOWN_FIXTURE_ATTACH_OBSERVER: "true",
                });
                const abandonedRequest = requestHeldOpenFor(app, 5_000);
                await waitForSlowRequestDispatch(app, 5_000);

                app.signal("SIGINT");

                await Bun.sleep(DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS + 300);
                app.signal("SIGINT");

                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(1);
                expect(app.standardOutput).toContain("FIXTURE_OBSERVER_SAW_FORCED_EXIT:SIGINT");
                expect(app.standardError).not.toContain("Forced exit: second SIGINT received");
                expect(await abandonedRequest).toEqual({ ending: "connection-cut" });
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "an observer that throws while announcing the forced exit is reported on stderr and does not prevent the exit",
            async () => {
                // The announcement runs microseconds before `process.exit(1)`,
                // so a throwing observer must neither abort the exit nor
                // vanish silently — the notice is written straight to stderr
                // because the logger cannot be trusted at that point.
                const app = await startShutdownSignalsApp({
                    SHUTDOWN_FIXTURE_ATTACH_OBSERVER: "true",
                    SHUTDOWN_FIXTURE_OBSERVER_THROWS: "true",
                });
                const abandonedRequest = requestHeldOpenFor(app, 5_000);
                await waitForSlowRequestDispatch(app, 5_000);

                app.signal("SIGINT");

                await Bun.sleep(DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS + 300);
                app.signal("SIGINT");

                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(1);
                expect(app.standardError).toContain(
                    "A shutdown observer failed while announcing the forced exit"
                );
                expect(app.standardError).toContain("Observer refused to announce SIGINT");
                expect(await abandonedRequest).toEqual({ ending: "connection-cut" });
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("A signal arriving during a programmatic shutdown", () => {
        test(
            "SIGTERM lands while an app-started shutdown() is mid-flight: it joins the running sequence and the process exits 0 with its outcome, rather than the signal being dropped",
            async () => {
                // The slow callback holds the programmatic sequence open so
                // the signal deterministically lands mid-shutdown. Signal
                // handlers are on `process.on`, which suppresses the
                // runtime's default terminate disposition — so if the
                // handler drops this signal instead of joining, nothing
                // ever chains a process exit and an orchestrator would wait
                // for SIGKILL.
                const app = await startShutdownSignalsApp({
                    SHUTDOWN_FIXTURE_PROGRAMMATIC_SHUTDOWN: "true",
                    SHUTDOWN_FIXTURE_SLOW_CALLBACK_MS: "3000",
                });

                await app.waitForStandardOutput("FIXTURE_PROGRAMMATIC_SHUTDOWN_STARTED");

                app.signal("SIGTERM");
                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(0);
                expect(exit.signalCode).toBeNull();

                // Pin the JOIN branch: the signal is announced as joining
                // the in-progress sequence — it neither starts a second one
                // nor escalates to a forced exit.
                expect(app.standardOutput).toContain(
                    "Received SIGTERM during an in-progress shutdown; exiting when it completes"
                );
                expect(app.standardOutput).not.toContain("beginning graceful shutdown");
                expect(app.standardError).not.toContain("Forced exit");
                expect(app.standardError).not.toContain("FIXTURE_PROGRAMMATIC_SHUTDOWN_FAILED");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("The shutdown watchdog when a step never finishes", () => {
        test(
            "a never-resolving onShutdown callback trips the watchdog: exit 1, with the diagnosis naming the 'app-callbacks' step and the offending callback",
            async () => {
                const app = await startShutdownSignalsApp({
                    SHUTDOWN_FIXTURE_HANG_CALLBACK: "true",
                    APP_SHUTDOWN_TIMEOUT_MS: "400",
                    // Kept under the overall ceiling so the only budget this
                    // test blows is the one it means to.
                    APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS: "100",
                });
                await expectAppIsServing(app);

                app.signal("SIGTERM");
                const exit = await app.waitForExit();

                expect(exit.exitCode).toBe(1);
                expect(exit.signalCode).toBeNull();

                // Pins the timed-out path specifically: the message is unique
                // to ShutdownTimedOutError, carries the configured budget, and
                // names both the hung step and the callback within it.
                expect(app.standardError).toContain("Graceful shutdown timed out after 400ms");
                expect(app.standardError).toContain("step 'app-callbacks' (callback #1) was still running");
                expect(app.standardOutput).not.toContain("Graceful shutdown steps complete");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });
});
