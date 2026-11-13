import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { QueueLaunchReport } from "@voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import { QueueLaunchReportRenderer } from "@voltis/modules/Console/QueueControl/QueueLaunchReportRenderer";
import type { QueueStartCheckReport } from "@voltis/modules/Console/QueueControl/QueueStartCheck";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import type { WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * How `queue:start` and `queue:restart` tell the operator how a start
 * went, and the exit code they end with. Only a start with every worker
 * taking jobs exits 0. Every failure is an error line on stderr, which
 * `--quiet` never silences, and a failure never says nothing is left
 * running unless the report says so: a worker left running that the
 * operator is told about can be stopped, one they are not told about
 * takes jobs with no supervisor watching it.
 *
 * Driven over captured, non-TTY streams with ANSI off, so each assertion
 * reads the plain text an operator piping the command sees. The captured
 * output a report carries was written by the supervisor and its workers,
 * other processes, so it is pinned to reach the terminal sanitised.
 */

type RendererHarness = {
    readonly renderer: QueueLaunchReportRenderer;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

type StartFailedReport = Extract<QueueLaunchReport, { outcome: "start-failed" }>;
type ReadinessTimedOutReport = Extract<QueueLaunchReport, { outcome: "readiness-timed-out" }>;
type CannotStartReport = Extract<QueueStartCheckReport, { outcome: "cannot-start" }>;

const CAPTURE_PATH: string = "/srv/app/storage/logs/queue-console.log";

const STATUS_PATH: string = "/srv/app/storage/framework/queue.status.json";

/** Output a crashing worker writes: coloured, retitling the window, and with a line ending a Windows tool wrote. */
const HOSTILE_CAPTURE_TAIL: string =
    "\x1B[31mWorker 1 crashed\x1B[0m\n\x1B]0;owned\x07title changed\nprogress\r\nC1 \x9B2Jcleared";

function createRendererHarness(verbosity: Verbosity = Verbosity.Normal): RendererHarness
{
    const captured = CapturedConsoleStreams.create();
    const io = new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);

    return {
        renderer: new QueueLaunchReportRenderer(io),
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
    };
}

function workerOf(slot: number, pid: number | null): WorkerSlotSnapshot
{
    return { slot: slot, pid: pid, state: WorkerSlotState.Running, restarts: 0, restartsAt: null, lastExit: null };
}

function startFailedReport(overrides: Partial<StartFailedReport> = {}): StartFailedReport
{
    return {
        outcome: "start-failed",
        exitCode: 1,
        survivingWorkerPids: [],
        statusFile: { standing: "accounted-for" },
        captureTail: "",
        capturePath: CAPTURE_PATH,
        ...overrides,
    };
}

function readinessTimedOutReport(overrides: Partial<ReadinessTimedOutReport> = {}): ReadinessTimedOutReport
{
    return {
        outcome: "readiness-timed-out",
        waitedMs: 60_000,
        readyWorkers: 1,
        totalWorkers: 3,
        stoppedEverything: true,
        captureTail: "",
        capturePath: CAPTURE_PATH,
        ...overrides,
    };
}

/** A check that exited with `exitCode`. */
function cannotStartReport(exitCode: number, captureTail: string = ""): CannotStartReport
{
    return { outcome: "cannot-start", ending: { kind: "exited", exitCode: exitCode }, captureTail: captureTail, capturePath: CAPTURE_PATH };
}

/** A check that `signal` ended, so it carries no exit code. */
function signalledCheckReport(signal: NodeJS.Signals): CannotStartReport
{
    return { outcome: "cannot-start", ending: { kind: "signalled", signal: signal }, captureTail: "", capturePath: CAPTURE_PATH };
}

/** The lines written to a stream, each as the operator reads it. */
function linesOf(text: string): readonly string[]
{
    return text.split("\n");
}

/** Asserts the hostile tail reached stderr line by line, every control character gone and the printable rest kept. */
function expectHostileTailSanitised(harness: RendererHarness): void
{
    const stderrLines = linesOf(harness.stderr());

    expect(stderrLines).toContain("Child output:");
    expect(stderrLines).toContain("[31mWorker 1 crashed[0m");
    expect(stderrLines).toContain("]0;ownedtitle changed");
    expect(stderrLines).toContain("progress");
    expect(stderrLines).toContain("C1 2Jcleared");
    expect(harness.stderr()).not.toMatch(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/u);
    expect(harness.stdout()).toContain(`Full output: ${CAPTURE_PATH}`);
}

describe("QueueLaunchReportRenderer", () =>
{
    describe("render — started", () =>
    {
        test("names the supervisor's pid and how many workers it runs, each worker's pid, the entry and the capture log, hints how to manage them, and exits 0", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render({
                outcome: "started",
                pid: 61_000,
                workers: [workerOf(1, 525_252), workerOf(2, 525_253)],
                entryRelativePath: "dist/main.compiled.js",
                capturePath: CAPTURE_PATH,
            }, true);

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Queue workers running — supervisor pid 61000, 2 worker(s)");
            expect(linesOf(harness.stdout())).toContain("Worker 1: pid 525252");
            expect(linesOf(harness.stdout())).toContain("Worker 2: pid 525253");
            expect(harness.stdout()).toContain("Entry: dist/main.compiled.js");
            expect(harness.stdout()).toContain(`Console capture: ${CAPTURE_PATH}`);
            expect(harness.stdout()).toContain("Manage them with");
            expect(harness.stdout()).toContain("bun voltis queue:status");
            expect(harness.stdout()).toContain("bun voltis queue:stop");
            expect(harness.stderr()).toBe("");
        });

        test("a worker the status file records without a pid is shown as pid unknown, never as null", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render({
                outcome: "started",
                pid: 61_000,
                workers: [workerOf(1, null)],
                entryRelativePath: "main.ts",
                capturePath: CAPTURE_PATH,
            }, false);

            expect(linesOf(harness.stdout())).toContain("Worker 1: pid unknown");
            expect(harness.stdout()).not.toContain("null");
        });

        test("the entry, which came from the command line or the status file, is sanitised before it is echoed", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render({
                outcome: "started",
                pid: 61_000,
                workers: [workerOf(1, 525_252)],
                entryRelativePath: "\x1B]0;owned\x07entry\x1B[2J.ts",
                capturePath: CAPTURE_PATH,
            }, false);

            expect(harness.stdout()).toContain("Entry: ]0;ownedentry[2J.ts");
            expect(harness.stdout()).not.toContain("\x1B");
            expect(harness.stdout()).not.toContain("\x07");
        });

        test("regression: the capture path, which comes from the directory the command runs in, is sanitised before it is echoed", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render({
                outcome: "started",
                pid: 61_000,
                workers: [workerOf(1, 525_252)],
                entryRelativePath: "main.ts",
                capturePath: "/srv/app\x1B]0;owned\x07/storage/logs/queue-console.log",
            }, false);

            expect(harness.stdout()).toContain("Console capture: /srv/app]0;owned/storage/logs/queue-console.log");
            expect(harness.stdout()).not.toContain("\x1B");
            expect(harness.stdout()).not.toContain("\x07");
        });
    });

    describe("render — refusals before a spawn", () =>
    {
        test("a running supervisor is an error naming its pid, with hints to inspect or stop it, and exits 1 without claiming a start", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render({ outcome: "already-running", pid: 4_242 }, false);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "Queue workers are already running from this directory (supervisor pid 4242)."
            );
            expect(harness.stdout()).toContain("Inspect or stop them with");
            expect(harness.stdout()).toContain("bun voltis queue:status");
            expect(harness.stdout()).toContain("bun voltis queue:stop");
            expect(harness.stdout()).not.toContain("Queue workers running");
        });

        test("a missing entry is the plain entry message without --dist, its path sanitised, and exits 1", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                { outcome: "entry-missing", attemptedPath: "/srv/app/\x1B[2Jmain.ts" },
                false
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("Entry file not found at '/srv/app/[2Jmain.ts'.");
            expect(harness.stderr()).not.toContain("\x1B");
            expect(harness.stdout()).not.toContain("bun voltis build");
        });

        test("a missing bundle under --dist says the compiled bundle was not found and hints the build", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                { outcome: "entry-missing", attemptedPath: "/srv/app/dist/main.compiled.js" },
                true
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("The compiled bundle was not found at '/srv/app/dist/main.compiled.js'.");
            expect(harness.stdout()).toContain("bun voltis build");
        });
    });

    describe("render — a supervisor that exited during the start", () =>
    {
        test("with nothing left running, one error names the supervisor's exit code and says nothing is left running, and exits 1", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(startFailedReport({ exitCode: 1 }), false);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The queue workers could not start (the supervisor exited with code 1) — nothing is left running."
            );
            expect(harness.stdout()).not.toContain("ps -p");
        });

        test("an exit code of 0 is still named, since only a missing code is left out", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({ exitCode: 0 }), false);

            expect(harness.stderr()).toContain("(the supervisor exited with code 0)");
        });

        test("an exit with no usable code says the workers could not start without inventing a code", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({ exitCode: null }), false);

            expect(harness.stderr()).toContain("The queue workers could not start — nothing is left running.");
            expect(harness.stderr()).not.toContain("exited with code");
        });

        test("regression: workers that could not be stopped are counted and named by pid, with a ps -p hint for each, and nothing is left running is never said", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                startFailedReport({ exitCode: 1, survivingWorkerPids: [525_252, 525_254] }),
                false
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The queue workers could not start (the supervisor exited with code 1), and 2 of the workers the " +
                "supervisor started could not be stopped: pid 525252, pid 525254."
            );
            expect(harness.stdout()).toContain("Inspect them with");
            expect(linesOf(harness.stdout())).toContain("  ps -p 525252");
            expect(linesOf(harness.stdout())).toContain("  ps -p 525254");
            expect(`${harness.stdout()}${harness.stderr()}`).not.toContain("nothing is left running");
        });

        test("one worker that could not be stopped is named alone, with no code when there was none", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({ exitCode: null, survivingWorkerPids: [525_252] }), false);

            expect(harness.stderr()).toContain(
                "The queue workers could not start, and 1 of the workers the supervisor started could not be stopped: pid 525252."
            );
        });

        // Regression: a status file the stop could not read gave it no
        // workers to check, and the report said nothing was left running.
        test("regression: a status file that cannot be read is named with its reason, says the workers could not all be checked and the files were kept, and never says nothing is left running", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(startFailedReport({
                exitCode: 1,
                statusFile: { standing: "unreadable", path: STATUS_PATH, reason: "its contents are not a JSON object" },
            }), false);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(linesOf(harness.stderr())).toContain("The queue workers could not start (the supervisor exited with code 1).");
            expect(harness.stderr()).toContain(
                `The status file at '${STATUS_PATH}' cannot be read: its contents are not a JSON object. The workers the ` +
                "supervisor started could not all be checked, so whether they have stopped is not confirmed, and the " +
                "instance files were kept."
            );
            expect(harness.stdout()).toContain(
                "Check that no queue worker started from this app is still running, then remove the status file."
            );
            expect(`${harness.stdout()}${harness.stderr()}`).not.toContain("nothing is left running");
        });

        test("workers that could not be stopped and a status file that cannot be read are both reported", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({
                survivingWorkerPids: [525_252],
                statusFile: { standing: "unreadable", path: STATUS_PATH, reason: "its contents are not valid UTF-8" },
            }), false);

            expect(harness.stderr()).toContain("could not be stopped: pid 525252.");
            expect(harness.stderr()).toContain(`The status file at '${STATUS_PATH}' cannot be read: its contents are not valid UTF-8.`);
            expect(linesOf(harness.stdout())).toContain("  ps -p 525252");
        });

        test("a status file naming another supervisor names its pid, says this start's workers could not all be checked, points at queue:status, and never says nothing is left running", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(startFailedReport({
                exitCode: null,
                statusFile: { standing: "names-another-supervisor", path: STATUS_PATH, pid: 71_000 },
            }), false);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(linesOf(harness.stderr())).toContain("The queue workers could not start.");
            expect(harness.stderr()).toContain(
                `The status file at '${STATUS_PATH}' names another supervisor, pid 71000, so it was left in place, and the ` +
                "workers the supervisor started could not all be checked."
            );
            expect(harness.stdout()).toContain("See what is still running with");
            expect(harness.stdout()).toContain("bun voltis queue:status");
            expect(`${harness.stdout()}${harness.stderr()}`).not.toContain("nothing is left running");
        });

        test("the status file's path and the reason it cannot be read are sanitised before they are echoed", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({
                statusFile: {
                    standing: "unreadable",
                    path: "/srv/app\x1B]0;owned\x07/storage/framework/queue.status.json",
                    reason: "its 'entryPath' is \x1B[2Jnot a path",
                },
            }), false);

            expect(harness.stderr()).toContain(
                "The status file at '/srv/app]0;owned/storage/framework/queue.status.json' cannot be read: its 'entryPath' is [2Jnot a path."
            );
            expect(harness.stderr()).not.toMatch(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/u);
        });

        test("the captured output is echoed line by line under 'Child output:', each line sanitised, then the path of the full log", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({ captureTail: HOSTILE_CAPTURE_TAIL }), false);

            expectHostileTailSanitised(harness);
        });

        test("with no captured output, no 'Child output:' header is written, but the full log is still pointed at", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(startFailedReport({ captureTail: "" }), false);

            expect(harness.stderr()).not.toContain("Child output:");
            expect(harness.stdout()).toContain(`Full output: ${CAPTURE_PATH}`);
        });

        test("under --quiet the failure and the workers left running still reach stderr, since a failed start is never quiet", () =>
        {
            const harness = createRendererHarness(Verbosity.Quiet);

            const exitCode = harness.renderer.render(
                startFailedReport({ survivingWorkerPids: [525_252], captureTail: "Worker 1 crashed" }),
                false
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("could not be stopped: pid 525252.");
            expect(linesOf(harness.stderr())).toContain("Worker 1 crashed");
        });
    });

    describe("render — a start that did not become ready in time", () =>
    {
        test("stopped again, it names the wait and how many workers were taking jobs, says nothing is left running, and exits 1", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(readinessTimedOutReport({ stoppedEverything: true }), false);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The queue workers did not all become ready within 60000ms (1 of 3 worker(s) were taking jobs) — " +
                "they were stopped again; nothing is left running."
            );
            expect(harness.stdout()).not.toContain("See what is still running with");
        });

        test("not confirmed stopped, it says so, points at queue:status, and never says nothing is left running", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.render(
                readinessTimedOutReport({ stoppedEverything: false, readyWorkers: 0, totalWorkers: 2, waitedMs: 250 }),
                false
            );

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The queue workers did not all become ready within 250ms (0 of 2 worker(s) were taking jobs), and " +
                "they could not be confirmed stopped — check for surviving processes."
            );
            expect(harness.stdout()).toContain("See what is still running with");
            expect(harness.stdout()).toContain("bun voltis queue:status");
            expect(`${harness.stdout()}${harness.stderr()}`).not.toContain("nothing is left running");
        });

        test("its captured output is echoed sanitised, line by line", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.render(readinessTimedOutReport({ captureTail: HOSTILE_CAPTURE_TAIL }), false);

            expectHostileTailSanitised(harness);
        });
    });

    describe("renderStartCheckFailure — a restart refused before anything was stopped", () =>
    {
        test("a check that exited with a code names it, says the running workers were not stopped and keep taking jobs, and exits 1", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.renderStartCheckFailure(cannotStartReport(1));

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The new queue workers could not start (the check exited with code 1), so the running workers were " +
                "not stopped, and keep taking jobs."
            );
        });

        // Regression: a check ended by a signal was reported as only "could
        // not start", hiding that something killed it rather than the app
        // failing to boot.
        test.each(["SIGKILL", "SIGTERM"] as const)("regression: a check ended by %s names the signal, with no exit code invented, and exits 1", (signal) =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.renderStartCheckFailure(signalledCheckReport(signal));

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                `The new queue workers could not start (the check was ended by ${signal}), so the running workers were ` +
                "not stopped, and keep taking jobs."
            );
            expect(harness.stderr()).not.toContain("exited with code");
        });

        test("a check whose ending the runtime did not report still says the workers could not start, with nothing invented", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.renderStartCheckFailure({ ...signalledCheckReport("SIGKILL"), ending: { kind: "unknown" } });

            expect(harness.stderr()).toContain(
                "The new queue workers could not start, so the running workers were not stopped, and keep taking jobs."
            );
        });

        test("a check that timed out names its wait, says it was stopped, and that the running workers were not", () =>
        {
            const harness = createRendererHarness();

            const exitCode = harness.renderer.renderStartCheckFailure({
                outcome: "timed-out",
                waitedMs: 60_000,
                captureTail: "",
                capturePath: CAPTURE_PATH,
            });

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                "The check that the new queue workers can start did not finish within 60000ms, so it was stopped, and " +
                "the running workers were not stopped, and keep taking jobs."
            );
        });

        test("the check's captured output is echoed sanitised, line by line, after the error, and the full log is pointed at", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.renderStartCheckFailure(cannotStartReport(1, HOSTILE_CAPTURE_TAIL));

            expectHostileTailSanitised(harness);
            expect(harness.stderr().indexOf("could not start")).toBeLessThan(harness.stderr().indexOf("Child output:"));
        });

        test("the timed-out check's captured output is echoed too, so the operator sees how far it got", () =>
        {
            const harness = createRendererHarness();

            harness.renderer.renderStartCheckFailure({
                outcome: "timed-out",
                waitedMs: 300,
                captureTail: "Opening the lease thread's connection",
                capturePath: CAPTURE_PATH,
            });

            expect(linesOf(harness.stderr())).toContain("Opening the lease thread's connection");
            expect(harness.stdout()).toContain(`Full output: ${CAPTURE_PATH}`);
        });

        test("under --quiet the refusal still reaches stderr", () =>
        {
            const harness = createRendererHarness(Verbosity.Quiet);

            harness.renderer.renderStartCheckFailure(cannotStartReport(78));

            expect(harness.stderr()).toContain("(the check exited with code 78)");
        });
    });
});
