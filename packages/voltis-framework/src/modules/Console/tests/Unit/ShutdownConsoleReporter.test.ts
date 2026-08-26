import { describe, expect, spyOn, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import type { SpinnerHandle } from "@voltis/modules/Console/Io/Spinner";
import type { OutputPreferences } from "@voltis/modules/Console/Io/OutputPreferences";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ShutdownConsoleReporter } from "@voltis/modules/Console/Rendering/ShutdownConsoleReporter";
import type { DatabaseShutdownReport } from "@voltis/modules/Database/Types/DatabaseShutdownReport";
import type {
    ShutdownReport,
    ShutdownStepName,
    ShutdownStepRecord,
} from "@voltis/modules/System/Shutdown/ShutdownReport";

/**
 * The operator-facing shutdown script: exactly which lines the reporter
 * writes, to which stream, in which order, and how the run's numbers are
 * rendered. The coordinator that produces these records is covered by its
 * own suite — here the records are hand-built so every branch of the
 * presentation can be driven directly.
 *
 * Every case runs with ANSI disabled and non-TTY streams, so captured
 * output is plain text: no colour escapes, no success glyph, and the
 * spinner degrades to a plain start line. That keeps assertions exact
 * rather than escape-fuzzy.
 */

type CapturedReporter = {
    readonly reporter: ShutdownConsoleReporter;
    readonly stdoutText: () => string;
    readonly stderrText: () => string;
    /** Written stdout lines with the blank spacer lines removed. */
    readonly stdoutLines: () => readonly string[];
    readonly stderrLines: () => readonly string[];
};

type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

function splitWrittenLines(text: string): readonly string[]
{
    return text.split("\n").filter((line) => line.length > 0);
}

function createReporter(
    verbosity: Verbosity = Verbosity.Normal,
    databaseShutdownReport: DatabaseShutdownReport | null = null
): CapturedReporter
{
    const captured = createCapturedStreams();

    const preferences: OutputPreferences = {
        verbosity: verbosity,
        interactive: false,
        ansiMode: AnsiMode.Never,
    };

    return {
        reporter: new ShutdownConsoleReporter(
            new ConsoleIo(preferences, captured.streams),
            () => databaseShutdownReport
        ),
        stdoutText: captured.stdout,
        stderrText: captured.stderr,
        stdoutLines: () => splitWrittenLines(captured.stdout()),
        stderrLines: () => splitWrittenLines(captured.stderr()),
    };
}

function completedStep(step: ShutdownStepName, durationMs: number): ShutdownStepRecord
{
    return { step: step, detail: null, outcome: "completed", durationMs: durationMs };
}

function skippedStep(step: ShutdownStepName, durationMs: number = 0): ShutdownStepRecord
{
    return { step: step, detail: null, outcome: "skipped", durationMs: durationMs };
}

function failedStep(step: ShutdownStepName, durationMs: number, detail: string | null): ShutdownStepRecord
{
    return {
        step: step,
        detail: detail,
        outcome: "failed",
        durationMs: durationMs,
        error: new Error(`${step} blew up`),
    };
}

/**
 * A drain report as `DatabaseManager.shutdown()` records it — one pool,
 * no stragglers unless a case overrides the counts.
 */
function databaseDrainReport(overrides: Partial<DatabaseShutdownReport> = {}): DatabaseShutdownReport
{
    return {
        drainedPoolCount: 1,
        forceClosedCount: 0,
        rejectedWaiterCount: 0,
        durationMs: 3,
        ...overrides,
    };
}

/**
 * The reporter renders a finished run from its outcome and total alone —
 * the per-step records it needs have already arrived through
 * `stepFinished`, so the report builders below leave `steps` empty.
 */
function cleanReport(durationMs: number): ShutdownReport
{
    return { outcome: "clean", durationMs: durationMs, steps: [] };
}

function failedReport(durationMs: number): ShutdownReport
{
    return { outcome: "failed", durationMs: durationMs, steps: [] };
}

function timedOutReport(
    durationMs: number,
    timedOut?: { readonly step: ShutdownStepName; readonly detail: string | null; readonly timeoutMs: number }
): ShutdownReport
{
    if (timedOut === undefined)
    {
        return { outcome: "timed-out", durationMs: durationMs, steps: [] };
    }

    return { outcome: "timed-out", durationMs: durationMs, steps: [], timedOut: timedOut };
}

function countLinesContaining(lines: readonly string[], fragment: string): number
{
    return lines.filter((line) => line.includes(fragment)).length;
}

/**
 * `io.spinner()` is async (its library import is lazy) while the observer
 * contract is synchronous, so the reporter adopts the handle on a later
 * tick. One macrotask turn drains that continuation. Nothing here awaits
 * the reporter's own promise, so a spinner that never settles fails an
 * assertion rather than hanging the run.
 */
async function flushPendingSpinnerWork(): Promise<void>
{
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
}

describe("ShutdownConsoleReporter", () => {
    describe("shutdownStarted", () => {
        test("announces the shutdown on stdout with the force-quit hint the operator needs mid-drain", () => {
            const captured = createReporter();

            captured.reporter.shutdownStarted();

            expect(captured.stdoutLines()).toEqual([
                "  Shutting down — press Ctrl+C again to force quit",
            ]);
            expect(captured.stderrText()).toBe("");
        });

        test("leads with a blank spacer line so the header separates from whatever the command last printed", () => {
            const captured = createReporter();

            captured.reporter.shutdownStarted();

            expect(captured.stdoutText().startsWith("\n")).toBe(true);
        });
    });

    describe("the clean-run output script", () => {
        test("prints header, drained, callbacks, modules and completion lines in that exact order", () => {
            const captured = createReporter();

            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(completedStep("http-drain", 412));
            captured.reporter.stepFinished(completedStep("app-callbacks", 2));
            captured.reporter.stepFinished(completedStep("userland-module-hooks", 3));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 2));
            captured.reporter.stepFinished(completedStep("container-dispose", 1));
            captured.reporter.stepFinished(completedStep("logger-close", 4));
            captured.reporter.shutdownFinished(cleanReport(1_234));

            expect(captured.stdoutLines()).toEqual([
                "  Shutting down — press Ctrl+C again to force quit",
                "HTTP drained (412ms)",
                "Shutdown callbacks complete (2ms)",
                "Modules stopped (5ms)",
                "Shutdown complete in 1.2s",
            ]);
        });

        test("a clean run writes nothing to stderr — stderr is reserved for failures", () => {
            const captured = createReporter();

            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(completedStep("http-drain", 12));
            captured.reporter.stepFinished(completedStep("app-callbacks", 1));
            captured.reporter.stepFinished(completedStep("userland-module-hooks", 1));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 1));
            captured.reporter.stepFinished(completedStep("container-dispose", 0));
            captured.reporter.stepFinished(completedStep("logger-close", 2));
            captured.reporter.shutdownFinished(cleanReport(20));

            expect(captured.stderrText()).toBe("");
        });

        test("the plumbing steps (container-dispose, logger-close) stay off the Normal-verbosity script", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("container-dispose", 1));
            captured.reporter.stepFinished(completedStep("logger-close", 4));

            expect(captured.stdoutText()).toBe("");
            expect(captured.stderrText()).toBe("");
        });
    });

    describe("module step folding", () => {
        test("the userland pass alone prints nothing — it is held back to fold into one modules line", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("userland-module-hooks", 3));

            expect(captured.stdoutText()).toBe("");
        });

        test("one 'Modules stopped' line reports the userland and framework passes summed", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("userland-module-hooks", 7));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 11));

            // 7ms + 11ms on a single line — the operator sees the cost of
            // stopping modules as one figure, not two ticks for one concept.
            expect(captured.stdoutLines()).toEqual(["Modules stopped (18ms)"]);
            expect(captured.stdoutText()).not.toContain("userland");
        });

        test("the summed figure crosses into seconds when the two passes together exceed a second", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("userland-module-hooks", 600));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 700));

            // Each pass alone renders in milliseconds; only the sum reaches
            // the seconds branch, which is exactly what the fold must show.
            expect(captured.stdoutLines()).toEqual(["Modules stopped (1.3s)"]);
        });

        test("a framework pass with no preceding userland record reports its own duration alone", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("framework-module-hooks", 9));

            expect(captured.stdoutLines()).toEqual(["Modules stopped (9ms)"]);
        });

        test("a failed userland pass warns on stderr and still contributes its duration to the folded line", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("userland-module-hooks", 4, "BillingModule"));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 6));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'userland-module-hooks' (BillingModule) failed — continuing (details in the log)",
            ]);
            expect(captured.stdoutLines()).toEqual(["Modules stopped (10ms)"]);
        });
    });

    describe("the database drain line", () => {
        test("a drained pool earns its own tick between the callbacks and modules lines — the database teardown is first-class, not log-only", () => {
            const captured = createReporter(Verbosity.Normal, databaseDrainReport());

            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(completedStep("http-drain", 412));
            captured.reporter.stepFinished(completedStep("app-callbacks", 2));
            captured.reporter.stepFinished(completedStep("userland-module-hooks", 1));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 4));
            captured.reporter.shutdownFinished(cleanReport(430));

            // The drain runs inside the framework hooks pass, so its line
            // sits directly above "Modules stopped" — the true timeline.
            expect(captured.stdoutLines()).toEqual([
                "  Shutting down — press Ctrl+C again to force quit",
                "HTTP drained (412ms)",
                "Shutdown callbacks complete (2ms)",
                "Database drained (3ms) — 1 pool(s)",
                "Modules stopped (5ms)",
                "Shutdown complete in 430ms",
            ]);
        });

        test("stays silent when the source has no report — hooks that never ran (or a reporter serving another channel) add no line", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("framework-module-hooks", 4));

            expect(captured.stdoutLines()).toEqual(["Modules stopped (4ms)"]);
            expect(captured.stdoutText()).not.toContain("Database");
        });

        test("stays silent when zero pools were drained — a configured-but-never-used database performed no teardown work", () => {
            const captured = createReporter(Verbosity.Normal, databaseDrainReport({ drainedPoolCount: 0 }));

            captured.reporter.stepFinished(completedStep("framework-module-hooks", 4));

            expect(captured.stdoutLines()).toEqual(["Modules stopped (4ms)"]);
            expect(captured.stdoutText()).not.toContain("Database");
        });

        test("force-closed connections and rejected waiters are named on the line when non-zero, in the pool's own vocabulary", () => {
            const captured = createReporter(Verbosity.Normal, databaseDrainReport({
                drainedPoolCount: 2,
                forceClosedCount: 1,
                rejectedWaiterCount: 3,
                durationMs: 5_100,
            }));

            captured.reporter.stepFinished(completedStep("framework-module-hooks", 5_104));

            expect(captured.stdoutLines()).toEqual([
                "Database drained (5.1s) — 2 pool(s), 1 in-use connection(s) force-closed, 3 waiting caller(s) rejected",
                "Modules stopped (5.1s)",
            ]);
        });

        test("a failed framework pass still prints the drain line the report proves happened, beside the step's warning", () => {
            const captured = createReporter(Verbosity.Normal, databaseDrainReport());

            // The hooks continue past failures, so another module failing
            // does not un-drain the pools — the tick and the warning are
            // both true and both render.
            captured.reporter.stepFinished(failedStep("framework-module-hooks", 6, "MailFrameworkModule"));

            expect(captured.stdoutLines()).toEqual(["Database drained (3ms) — 1 pool(s)"]);
            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'framework-module-hooks' (MailFrameworkModule) failed — continuing (details in the log)",
            ]);
        });

        test("is silent under --quiet like the rest of the happy-path script", () => {
            const captured = createReporter(Verbosity.Quiet, databaseDrainReport());

            captured.reporter.stepFinished(completedStep("framework-module-hooks", 4));

            expect(captured.stdoutText()).toBe("");
            expect(captured.stderrText()).toBe("");
        });
    });

    describe("drain progress", () => {
        test("a zero in-flight count emits no progress output and claims no requests on the drained line", async () => {
            const captured = createReporter();

            captured.reporter.drainProgress(0);
            captured.reporter.drainProgress(0);
            await flushPendingSpinnerWork();

            expect(captured.stdoutText()).toBe("");

            captured.reporter.stepFinished(completedStep("http-drain", 10));

            expect(captured.stdoutLines()).toEqual(["HTTP drained (10ms)"]);
        });

        test("negative zero takes the same silent path as zero — `-0 === 0` holds in the guard", async () => {
            const captured = createReporter();

            captured.reporter.drainProgress(-0);
            await flushPendingSpinnerWork();
            captured.reporter.stepFinished(completedStep("http-drain", 10));

            expect(Object.is(-0, 0)).toBe(false);
            expect(captured.stdoutLines()).toEqual(["HTTP drained (10ms)"]);
        });

        test("a live in-flight count reaches the terminal — plain-line degradation when the stream cannot animate", async () => {
            const captured = createReporter();

            captured.reporter.drainProgress(3);
            await flushPendingSpinnerWork();

            expect(captured.stdoutText()).toContain("Draining HTTP requests — 3 in flight");
        });

        test("the drained line reports the highest in-flight count seen, not the last tick's", () => {
            const captured = createReporter();

            captured.reporter.drainProgress(1);
            captured.reporter.drainProgress(4);
            captured.reporter.drainProgress(2);
            captured.reporter.stepFinished(completedStep("http-drain", 412));

            // The live progress line above it carries whichever count opened
            // the drain; the summary must carry the peak (4), so an operator
            // reading only the last line learns how much work was in flight.
            expect(captured.stdoutLines().at(-1)).toBe("HTTP drained (412ms) — 4 request(s) were in flight");

            // One progress line only: the first tick opened it, and the
            // later ticks — arriving before the async spinner handle was
            // adopted — are absorbed by the spinner-requested guard. The
            // live update path is pinned by its own case below.
            expect(countLinesContaining(captured.stdoutLines(), "Draining HTTP requests")).toBe(1);
        });

        test("ticks arriving after the spinner handle is adopted update it in place — the live count refreshes without opening another line", async () => {
            const captured = createCapturedStreams();
            const io = new ConsoleIo(
                { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
                captured.streams
            );

            const spinnerUpdates: string[] = [];
            const recordingHandle: SpinnerHandle = {
                update: function (text: string): void
                {
                    spinnerUpdates.push(text);
                },
                succeed: function (): void {},
                fail: function (): void {},
                stop: function (): void {},
            };

            const spinnerSpy = spyOn(io, "spinner").mockResolvedValue(recordingHandle);
            const reporter = new ShutdownConsoleReporter(io, () => null);

            reporter.drainProgress(3);
            // Let the async handle be adopted before the later ticks — the
            // half of the flow the guard-absorption case above cannot reach.
            await flushPendingSpinnerWork();

            reporter.drainProgress(2);
            reporter.drainProgress(1);

            // One spinner opened, and each later tick reached update() on
            // the SAME handle with the live in-flight count.
            expect(spinnerSpy).toHaveBeenCalledTimes(1);
            expect(spinnerUpdates).toEqual([
                "Draining HTTP requests — 2 in flight…",
                "Draining HTTP requests — 1 in flight…",
            ]);

            // The summary still carries the peak seen across all ticks.
            reporter.stepFinished(completedStep("http-drain", 412));
            expect(captured.stdout()).toContain("3 request(s) were in flight");
        });

        test("a spinner that fails to construct is reported as a comment line — never a silent failure, and the drain script still completes", async () => {
            const captured = createCapturedStreams();
            const io = new ConsoleIo(
                { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
                captured.streams
            );

            // Degradation resolves a plain handle, so a REJECTION here is a
            // genuine fault — it must reach the operator, not vanish.
            spyOn(io, "spinner").mockRejectedValue(new Error("spinner library import failed"));
            const reporter = new ShutdownConsoleReporter(io, () => null);

            reporter.drainProgress(2);
            await flushPendingSpinnerWork();

            expect(captured.stdout()).toContain("Progress spinner unavailable — continuing with plain output.");
            expect(captured.stdout()).toContain("spinner library import failed");

            // The rest of the drain script is unaffected by the cosmetic
            // failure — and stderr stays reserved for real step failures.
            reporter.stepFinished(completedStep("http-drain", 412));
            expect(captured.stdout()).toContain("2 request(s) were in flight");
            expect(captured.stderr()).toBe("");
        });

        test("progress ticks arriving after the drain finished are ignored — no resurrected spinner, no throw", async () => {
            const captured = createReporter();

            captured.reporter.stepFinished(completedStep("http-drain", 10));

            expect(() => { captured.reporter.drainProgress(5); }).not.toThrow();

            await flushPendingSpinnerWork();

            expect(captured.stdoutText()).not.toContain("Draining HTTP requests");
            expect(captured.stdoutLines()).toEqual(["HTTP drained (10ms)"]);
        });

        test("a run reported as cut short mid-drain silences every later progress tick", async () => {
            const captured = createReporter();

            // The watchdog can fire while the drain is still counting down,
            // so the finish notification — not just the drain's own record —
            // has to close the progress feed. No tick precedes it here, so a
            // surviving feed would open a fresh progress line after the run
            // has already been reported over.
            captured.reporter.shutdownFinished(timedOutReport(30_000, {
                step: "http-drain",
                detail: null,
                timeoutMs: 30_000,
            }));

            captured.reporter.drainProgress(6);
            await flushPendingSpinnerWork();

            expect(captured.stdoutText()).not.toContain("Draining HTTP requests");
        });

        test("a spinner already running when the run is reported over is stopped, leaving one progress line", async () => {
            const captured = createReporter();

            captured.reporter.drainProgress(2);
            await flushPendingSpinnerWork();
            captured.reporter.shutdownFinished(timedOutReport(30_000, {
                step: "http-drain",
                detail: null,
                timeoutMs: 30_000,
            }));

            captured.reporter.drainProgress(6);
            await flushPendingSpinnerWork();

            expect(countLinesContaining(captured.stdoutLines(), "Draining HTTP requests")).toBe(1);
        });

        test("a non-numeric in-flight count never fabricates an in-flight claim on the drained line", async () => {
            const captured = createReporter();

            // NaN survives Math.max, but `NaN > 0` is false — the summary
            // omits the suffix rather than claiming "NaN request(s)".
            captured.reporter.drainProgress(Number.NaN);
            await flushPendingSpinnerWork();
            captured.reporter.stepFinished(completedStep("http-drain", 25));

            expect(captured.stdoutLines().at(-1)).toBe("HTTP drained (25ms)");
            expect(captured.stdoutText()).not.toContain("request(s) were in flight");
        });

        test("a negative in-flight count never fabricates an in-flight claim on the drained line", async () => {
            const captured = createReporter();

            captured.reporter.drainProgress(-3);
            await flushPendingSpinnerWork();
            captured.reporter.stepFinished(completedStep("http-drain", 25));

            expect(captured.stdoutLines().at(-1)).toBe("HTTP drained (25ms)");
            expect(captured.stdoutText()).not.toContain("request(s) were in flight");
        });
    });

    describe("skipped steps", () => {
        test("a skipped HTTP drain prints no drained line — the drain branch, not the failure branch", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(skippedStep("http-drain"));

            expect(captured.stdoutText()).toBe("");
            expect(captured.stderrText()).toBe("");
        });

        test("skipped callback and module steps print no completion lines", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(skippedStep("app-callbacks"));
            captured.reporter.stepFinished(skippedStep("userland-module-hooks"));
            captured.reporter.stepFinished(skippedStep("framework-module-hooks"));

            expect(captured.stdoutText()).toBe("");
            expect(captured.stderrText()).toBe("");
        });

        test("the never-booted shape — every kernel step skipped — still reports the run's completion", () => {
            const captured = createReporter();

            // An application that never booted has no kernel, so the drain,
            // both module passes and the container dispose are all skipped;
            // only the app callbacks and the logger close actually run.
            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(skippedStep("http-drain"));
            captured.reporter.stepFinished(completedStep("app-callbacks", 1));
            captured.reporter.stepFinished(skippedStep("userland-module-hooks"));
            captured.reporter.stepFinished(skippedStep("framework-module-hooks"));
            captured.reporter.stepFinished(skippedStep("container-dispose"));
            captured.reporter.stepFinished(completedStep("logger-close", 2));
            captured.reporter.shutdownFinished(cleanReport(5));

            expect(captured.stdoutLines()).toEqual([
                "  Shutting down — press Ctrl+C again to force quit",
                "Shutdown callbacks complete (1ms)",
                "Shutdown complete in 5ms",
            ]);
        });
    });

    describe("failed steps", () => {
        test("a userland module name carrying terminal escape sequences is defanged — control characters are stripped from the failure line at the echo boundary", () => {
            // ESC (U+001B) introduces ANSI/CSI/OSC sequences (recolour the
            // terminal, retitle the window, move the cursor), BEL (U+0007)
            // terminates an OSC payload, and a raw newline would let a
            // crafted module name spoof a whole extra output line. The
            // sanitiser strips the control characters; the printable
            // remainder stays visible so the log still shows what was sent.
            const hostileModuleName = "Billing\u001B[31m\u001B]0;pwned\u0007\nFAKE LINE";

            // Drift guards: the escapes really are the control bytes this
            // case exists to exercise.
            expect(hostileModuleName.charCodeAt(7)).toBe(0x1b);
            expect(hostileModuleName.charCodeAt(12)).toBe(0x1b);
            expect(hostileModuleName.charCodeAt(21)).toBe(0x07);
            expect(hostileModuleName.charCodeAt(22)).toBe(0x0a);

            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("userland-module-hooks", 4, hostileModuleName));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'userland-module-hooks' (Billing[31m]0;pwnedFAKE LINE) failed — continuing (details in the log)",
            ]);
            expect(captured.stderrText().includes("\u001B")).toBe(false);
            expect(captured.stderrText().includes("\u0007")).toBe(false);
        });

        test("a failed drain warns on stderr naming the step and prints no drained line", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("http-drain", 88, null));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'http-drain' failed — continuing (details in the log)",
            ]);
            expect(captured.stdoutText()).not.toContain("HTTP drained");
        });

        test("a failed callback pass names the offending callback in the warning and suppresses its success line", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("app-callbacks", 3, "callback #2"));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'app-callbacks' (callback #2) failed — continuing (details in the log)",
            ]);
            expect(captured.stdoutText()).not.toContain("Shutdown callbacks complete");
        });

        test("a failure with no sub-unit detail omits the parenthetical rather than rendering a null", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("framework-module-hooks", 5, null));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'framework-module-hooks' failed — continuing (details in the log)",
            ]);
            expect(captured.stderrText()).not.toContain("null");
        });

        test("a failed plumbing step warns at Normal verbosity even though its detail line is verbose-only", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("container-dispose", 2, null));

            // The verbose detail line is gated; the failure warning is not —
            // a teardown failure must never be verbosity-gated into silence.
            expect(captured.stdoutText()).toBe("");
            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'container-dispose' failed — continuing (details in the log)",
            ]);
        });

        test("the sequence keeps narrating after a failed step — teardown is best-effort, not fail-fast", () => {
            const captured = createReporter();

            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(failedStep("app-callbacks", 3, "callback #1"));
            captured.reporter.stepFinished(completedStep("userland-module-hooks", 2));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 2));
            captured.reporter.shutdownFinished(failedReport(1_500));

            expect(captured.stdoutLines()).toEqual([
                "  Shutting down — press Ctrl+C again to force quit",
                "Modules stopped (4ms)",
            ]);
            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'app-callbacks' (callback #1) failed — continuing (details in the log)",
                "Shutdown completed with failures in 1.5s — exiting with code 1 (see logs)",
            ]);
        });
    });

    describe("shutdownFinished — timed-out", () => {
        test("names the hung step and its sub-unit, and reports the blown budget from the timedOut record", () => {
            const captured = createReporter();

            // The budget on the line must come from `timedOut.timeoutMs`
            // (30.0s), never from the run's elapsed total (30.5s).
            captured.reporter.shutdownFinished(timedOutReport(30_500, {
                step: "userland-module-hooks",
                detail: "BillingModule",
                timeoutMs: 30_000,
            }));

            expect(captured.stderrLines()).toEqual([
                "Shutdown timed out after 30.0s during 'userland-module-hooks' (BillingModule) — forcing exit",
            ]);
            expect(captured.stderrText()).not.toContain("30.5s");
            expect(captured.stdoutText()).toBe("");
        });

        test("a userland module name in the timed-out detail is defanged — escape introducers never reach the summary line", () => {
            const hostileDetail = "Billing\u001B]0;pwned\u0007Module";

            // Drift guard: the literal really carries ESC and BEL.
            expect(hostileDetail.charCodeAt(7)).toBe(0x1b);
            expect(hostileDetail.charCodeAt(16)).toBe(0x07);

            const captured = createReporter();

            captured.reporter.shutdownFinished(timedOutReport(30_000, {
                step: "userland-module-hooks",
                detail: hostileDetail,
                timeoutMs: 30_000,
            }));

            expect(captured.stderrLines()).toEqual([
                "Shutdown timed out after 30.0s during 'userland-module-hooks' (Billing]0;pwnedModule) — forcing exit",
            ]);
            expect(captured.stderrText().includes("\u001B")).toBe(false);
            expect(captured.stderrText().includes("\u0007")).toBe(false);
        });

        test("a hung step with no sub-unit detail is quoted alone, with no empty parenthetical", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(timedOutReport(30_500, {
                step: "http-drain",
                detail: null,
                timeoutMs: 30_000,
            }));

            expect(captured.stderrLines()).toEqual([
                "Shutdown timed out after 30.0s during 'http-drain' — forcing exit",
            ]);
        });

        test("a timed-out report with no timedOut record falls back to 'an unknown step' and the run's elapsed total", () => {
            const captured = createReporter();

            // No step was attributable, so the elapsed total (31.2s) stands
            // in for the budget — the branch the missing record selects.
            captured.reporter.shutdownFinished(timedOutReport(31_234));

            expect(captured.stderrLines()).toEqual([
                "Shutdown timed out after 31.2s during an unknown step — forcing exit",
            ]);
            expect(captured.stderrText()).not.toContain("undefined");
        });
    });

    describe("shutdownFinished — failed", () => {
        test("reports the failing exit code and points at the log, distinct from the timed-out line", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(failedReport(1_234));

            expect(captured.stderrLines()).toEqual([
                "Shutdown completed with failures in 1.2s — exiting with code 1 (see logs)",
            ]);
            expect(captured.stderrText()).not.toContain("timed out");
            expect(captured.stdoutText()).toBe("");
        });

        test("a clean run never mentions failures or an exit code", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(1_234));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 1.2s"]);
            expect(captured.stderrText()).toBe("");
        });
    });

    describe("forcedExit", () => {
        test("names the repeated signal on stderr so the operator knows why the process died mid-teardown", () => {
            const captured = createReporter();

            captured.reporter.forcedExit("SIGINT");

            expect(captured.stderrLines()).toEqual([
                "Force quit — second SIGINT received during shutdown; exiting immediately.",
            ]);
            expect(captured.stdoutText()).toBe("");
        });

        test("carries whichever signal name the coordinator reports", () => {
            const captured = createReporter();

            captured.reporter.forcedExit("SIGTERM");

            expect(captured.stderrLines()).toEqual([
                "Force quit — second SIGTERM received during shutdown; exiting immediately.",
            ]);
        });

        test("closes the drain progress feed — no progress line opens after the force quit", async () => {
            const captured = createReporter();

            captured.reporter.forcedExit("SIGINT");
            captured.reporter.drainProgress(9);
            await flushPendingSpinnerWork();

            expect(captured.stdoutText()).not.toContain("Draining HTTP requests");
        });

        test("stops a spinner that was already running, leaving one progress line behind", async () => {
            const captured = createReporter();

            captured.reporter.drainProgress(2);
            await flushPendingSpinnerWork();
            captured.reporter.forcedExit("SIGINT");
            captured.reporter.drainProgress(9);
            await flushPendingSpinnerWork();

            expect(countLinesContaining(captured.stdoutLines(), "Draining HTTP requests")).toBe(1);
        });

        test("force quitting before any drain tick is safe — nothing to stop, still reports", () => {
            const captured = createReporter();

            expect(() => { captured.reporter.forcedExit("SIGINT"); }).not.toThrow();
            expect(captured.stderrLines()).toEqual([
                "Force quit — second SIGINT received during shutdown; exiting immediately.",
            ]);
        });
    });

    describe("quiet mode", () => {
        test("the whole happy-path script is silent under --quiet", () => {
            const captured = createReporter(Verbosity.Quiet);

            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(completedStep("http-drain", 412));
            captured.reporter.stepFinished(completedStep("app-callbacks", 2));
            captured.reporter.stepFinished(completedStep("userland-module-hooks", 3));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 2));
            captured.reporter.shutdownFinished(cleanReport(1_234));

            expect(captured.stdoutText()).toBe("");
            expect(captured.stderrText()).toBe("");
        });

        test("a timed-out run still reports on stderr — quiet silences noise, never failures", () => {
            const captured = createReporter(Verbosity.Quiet);

            captured.reporter.shutdownFinished(timedOutReport(30_500, {
                step: "framework-module-hooks",
                detail: "LoggingFrameworkModule",
                timeoutMs: 30_000,
            }));

            expect(captured.stderrLines()).toEqual([
                "Shutdown timed out after 30.0s during 'framework-module-hooks' (LoggingFrameworkModule) — forcing exit",
            ]);
        });

        test("a failed run still reports on stderr under --quiet", () => {
            const captured = createReporter(Verbosity.Quiet);

            captured.reporter.shutdownFinished(failedReport(400));

            expect(captured.stderrLines()).toEqual([
                "Shutdown completed with failures in 400ms — exiting with code 1 (see logs)",
            ]);
        });

        test("a force quit still reports on stderr under --quiet", () => {
            const captured = createReporter(Verbosity.Quiet);

            captured.reporter.forcedExit("SIGINT");

            expect(captured.stderrLines()).toEqual([
                "Force quit — second SIGINT received during shutdown; exiting immediately.",
            ]);
        });

        test("per-step failure warnings follow the console's warn gating and stay silent under --quiet", () => {
            const captured = createReporter(Verbosity.Quiet);

            // The run-level error line above is what surfaces the failure to
            // a quiet operator; the per-step warnings are the detail track,
            // and the log keeps the full record either way.
            captured.reporter.stepFinished(failedStep("app-callbacks", 3, "callback #1"));

            expect(captured.stderrText()).toBe("");
            expect(captured.stdoutText()).toBe("");
        });

        test("drain progress writes nothing under --quiet, however many requests are in flight", async () => {
            const captured = createReporter(Verbosity.Quiet);

            captured.reporter.drainProgress(4);
            await flushPendingSpinnerWork();

            expect(captured.stdoutText()).toBe("");
        });
    });

    describe("verbose mode", () => {
        test("-v surfaces the container-dispose and logger-close plumbing lines with their outcomes", () => {
            const captured = createReporter(Verbosity.Verbose);

            captured.reporter.stepFinished(completedStep("container-dispose", 3));
            captured.reporter.stepFinished(completedStep("logger-close", 12));

            expect(captured.stdoutLines()).toEqual([
                "  container-dispose completed (3ms)",
                "  logger-close completed (12ms)",
            ]);
        });

        test("-v reports a skipped plumbing step verbatim rather than hiding it", () => {
            const captured = createReporter(Verbosity.Verbose);

            captured.reporter.stepFinished(skippedStep("container-dispose", 0));

            expect(captured.stdoutLines()).toEqual(["  container-dispose skipped (0ms)"]);
        });

        test("-v adds the plumbing lines to the ordinary script without disturbing it", () => {
            const captured = createReporter(Verbosity.Verbose);

            captured.reporter.shutdownStarted();
            captured.reporter.stepFinished(completedStep("http-drain", 12));
            captured.reporter.stepFinished(completedStep("app-callbacks", 1));
            captured.reporter.stepFinished(completedStep("userland-module-hooks", 1));
            captured.reporter.stepFinished(completedStep("framework-module-hooks", 1));
            captured.reporter.stepFinished(completedStep("container-dispose", 0));
            captured.reporter.stepFinished(completedStep("logger-close", 2));
            captured.reporter.shutdownFinished(cleanReport(20));

            expect(captured.stdoutLines()).toEqual([
                "  Shutting down — press Ctrl+C again to force quit",
                "HTTP drained (12ms)",
                "Shutdown callbacks complete (1ms)",
                "Modules stopped (2ms)",
                "  container-dispose completed (0ms)",
                "  logger-close completed (2ms)",
                "Shutdown complete in 20ms",
            ]);
        });

        test("a failed plumbing step at -v prints both its detail line and its warning", () => {
            const captured = createReporter(Verbosity.Verbose);

            captured.reporter.stepFinished(failedStep("logger-close", 7, null));

            expect(captured.stdoutLines()).toEqual(["  logger-close failed (7ms)"]);
            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'logger-close' failed — continuing (details in the log)",
            ]);
        });
    });

    describe("duration formatting", () => {
        test("sub-second durations render in whole milliseconds", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(999));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 999ms"]);
        });

        test("exactly one second is the boundary at which the seconds form takes over", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(1_000));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 1.0s"]);
        });

        test("durations above a second render to one decimal place", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(1_500));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 1.5s"]);
        });

        test("a zero-length run renders as 0ms rather than an empty or fractional figure", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(0));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 0ms"]);
        });

        test("a sub-millisecond duration rounds to 0ms — the reporter never shows fractional milliseconds", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(0.4));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 0ms"]);
        });

        test("a fractional duration just below the second boundary stays in the millisecond form", () => {
            const captured = createReporter();

            // The threshold is tested before rounding, so 999.5ms rounds up
            // within the millisecond branch instead of crossing to "1.0s".
            captured.reporter.shutdownFinished(cleanReport(999.5));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 1000ms"]);
        });

        test("a long-running teardown renders in seconds without switching to another unit", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(3_600_000));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 3600.0s"]);
        });

        test("a duration at the edge of exact integer precision still renders a single line", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(Number.MAX_SAFE_INTEGER));

            expect(captured.stdoutLines()).toHaveLength(1);
            expect(captured.stdoutLines()[0]).toStartWith("Shutdown complete in ");
        });

        test("a negative duration from clock skew is reported verbatim rather than floored to zero", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(-5));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in -5ms"]);
        });
    });

    describe("degenerate inputs", () => {
        test("a completion report arriving with no preceding steps still prints the completion line", () => {
            const captured = createReporter();

            captured.reporter.shutdownFinished(cleanReport(42));

            expect(captured.stdoutLines()).toEqual(["Shutdown complete in 42ms"]);
            expect(captured.stderrText()).toBe("");
        });

        test("a non-finite duration is rendered without throwing — presentation never breaks teardown", () => {
            const captured = createReporter();

            expect(() => { captured.reporter.shutdownFinished(cleanReport(Number.NaN)); }).not.toThrow();
            expect(captured.stdoutLines()).toHaveLength(1);
            expect(captured.stdoutLines()[0]).toStartWith("Shutdown complete in ");
        });

        test("an infinite duration is rendered without throwing", () => {
            const captured = createReporter();

            expect(() => {
                captured.reporter.shutdownFinished(cleanReport(Number.POSITIVE_INFINITY));
            }).not.toThrow();
            expect(captured.stdoutLines()).toHaveLength(1);
        });

        test("a step name the reporter has no branch for is rendered as a generic completion line — a future coordinator step stays visible instead of vanishing", () => {
            const captured = createReporter();

            // Guards the observer contract if a seventh coordinator step is
            // ever added: the operator still sees the step (generically
            // rendered), and the reporter never crashes the shutdown path
            // it is only observing.
            const unknownStep = { step: "quantum-flush", detail: null, outcome: "completed", durationMs: 1 };

            expect(() => {
                captured.reporter.stepFinished(unknownStep as unknown as ShutdownStepRecord);
            }).not.toThrow();
            expect(captured.stdoutLines()).toEqual(["quantum-flush complete (1ms)"]);
            expect(captured.stderrText()).toBe("");
        });

        test("a failure detail carrying astral characters is rendered without truncation", () => {
            const captured = createReporter();

            // A module name is userland-authored, so it can be any string —
            // surrogate pairs must survive the interpolation intact.
            captured.reporter.stepFinished(failedStep("userland-module-hooks", 2, "Billing🙂Module"));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'userland-module-hooks' (Billing🙂Module) failed — continuing (details in the log)",
            ]);
        });

        test("an empty failure detail still renders the parenthetical, distinguishing it from a null detail", () => {
            const captured = createReporter();

            captured.reporter.stepFinished(failedStep("app-callbacks", 2, ""));

            expect(captured.stderrLines()).toEqual([
                "Shutdown step 'app-callbacks' () failed — continuing (details in the log)",
            ]);
        });

        test("a second shutdownFinished after a force quit still reports rather than throwing", () => {
            const captured = createReporter();

            captured.reporter.forcedExit("SIGINT");
            captured.reporter.shutdownFinished(failedReport(120));

            expect(captured.stderrLines()).toEqual([
                "Force quit — second SIGINT received during shutdown; exiting immediately.",
                "Shutdown completed with failures in 120ms — exiting with code 1 (see logs)",
            ]);
        });
    });
});
