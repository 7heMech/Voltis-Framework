import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import type { ConsoleIoStreams } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { DetachedQueueStopper } from "#voltis/modules/Console/QueueControl/DetachedQueueStopper";
import type { QueueStopReport, WorkerStopRecord } from "#voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { QueueStopReportRenderer } from "#voltis/modules/Console/QueueControl/QueueStopReportRenderer";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { QueuePidFile } from "#voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "#voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { TerminationOutcome } from "#voltis/modules/Server/Instance/ProcessTerminator";
import { ScriptedProcessSignaller } from "#voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";
import { TestQueueSnapshots } from "#voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * How `queue:stop` and `queue:restart` show a stop: the exit code, and the
 * lines an operator reads to know whether anything is still running. A stop
 * that leaves a worker running, or a status file whose workers it could not
 * check, fails, and says so first, as an error, so a script reading the
 * exit code and a person reading the first line reach the same conclusion,
 * and `--quiet` cannot hide it. A stop that stopped everything still
 * succeeds, whatever it had to force on the way.
 *
 * Driven over a real `ConsoleIo` on captured, non-TTY streams with ANSI off,
 * so each line reads as an operator piping the command would see it. The
 * streams record every line in the order it was written, with the stream it
 * went to, so a case can say which line came first.
 */

type WrittenLine = { readonly stream: "stdout" | "stderr"; readonly text: string };

type RenderedStop = {
    readonly exitCode: number;
    readonly lines: readonly WrittenLine[];
    readonly text: string;
};

const SUPERVISOR_PID: number = TestQueueSnapshots.SUPERVISOR_PID;
const WORKER_ONE_PID: number = TestQueueSnapshots.FIRST_WORKER_PID;
const WORKER_TWO_PID: number = TestQueueSnapshots.FIRST_WORKER_PID + 1;
const WORKER_THREE_PID: number = TestQueueSnapshots.FIRST_WORKER_PID + 2;

/**
 * Every C0 control, DEL and C1 control: what must never reach the terminal
 * from outside the process.
 */
const CONTROL_CHARACTER_PATTERN: RegExp = /[\u0000-\u001F\u007F-\u009F]/;

const STATUS_PATH: string = "/srv/app/storage/framework/queue.status.json";

const STOPPED_ON_SIGTERM: TerminationOutcome = { outcome: "exited", forced: false, waitedMs: 120 };
const KILL_WITHHELD: TerminationOutcome = { outcome: "kill-withheld", waitedMs: 65_000 };

/**
 * A reason carrying a screen clear, a window retitle, a C1 CSI, a bell, a
 * NUL, a carriage return and a line that pretends the stop succeeded.
 */
const HOSTILE_REASON: string = "EPERM\x1b[2J\x1b]0;owned\x07\x9b31m\x00\rnot permitted\nQueue workers stopped";

/**
 * A non-TTY stream that records each line written to it, and which stream
 * it went to, in one shared list.
 */
function capturingStream(stream: WrittenLine["stream"], lines: WrittenLine[]): NodeJS.WriteStream
{
    return {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            for (const text of chunk.replace(/\n$/, "").split("\n"))
            {
                lines.push({ stream: stream, text: text });
            }

            return true;
        },
    } as unknown as NodeJS.WriteStream;
}

/**
 * Renders the report as the commands do, at the given verbosity, and
 * returns what was written, line by line.
 */
function renderStop(report: QueueStopReport, verbosity: Verbosity = Verbosity.Normal): RenderedStop
{
    const lines: WrittenLine[] = [];
    const streams: ConsoleIoStreams = { stdout: capturingStream("stdout", lines), stderr: capturingStream("stderr", lines) };
    const io = new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: AnsiMode.Never }, streams);
    const exitCode = new QueueStopReportRenderer(io).render(report);

    return { exitCode: exitCode, lines: lines, text: lines.map((line) => line.text).join("\n") };
}

/**
 * The lines that carry a control character. Each line is checked on its
 * own, since the newline that ends a line is the stream's, not the text's.
 */
function linesCarryingControlCharacters(rendered: RenderedStop): WrittenLine[]
{
    return rendered.lines.filter((line) => CONTROL_CHARACTER_PATTERN.test(line.text));
}

/**
 * The lines that say something, without the blank lines a command hint is
 * set off with.
 */
function wordedLinesOf(rendered: RenderedStop): WrittenLine[]
{
    return rendered.lines.filter((line) => line.text.trim() !== "");
}

function workerRecord(slot: number, termination: TerminationOutcome): WorkerStopRecord
{
    return { slot: slot, pid: TestQueueSnapshots.FIRST_WORKER_PID + slot - 1, termination: termination };
}

/**
 * A supervisor that drained and stopped on SIGTERM, with the workers and
 * outcome a case names over that.
 */
function reportOf(overrides: Partial<QueueStopReport> = {}): QueueStopReport
{
    return {
        supervisorPid: SUPERVISOR_PID,
        supervisor: { outcome: "exited", forced: false, waitedMs: 310 },
        workers: [],
        cleanedStaleFiles: false,
        statusFile: { standing: "accounted-for" },
        ...overrides,
    };
}

describe("QueueStopReportRenderer", () =>
{
    describe("a stop that leaves a worker running", () =>
    {
        test("exits 1, and its first line, an error, says the stop did not finish before any worker is named", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, STOPPED_ON_SIGTERM), workerRecord(2, KILL_WITHHELD)] }));
            const firstLine = wordedLinesOf(rendered)[0]!;

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(firstLine).toEqual({
                stream: "stderr",
                text: `The queue supervisor (pid ${SUPERVISOR_PID}) has stopped, but 1 of the workers it started could not be stopped, so ` +
                    "the queue is not fully stopped. The instance files were kept, so 'queue:status' still shows those workers.",
            });
            expect(rendered.text).toContain(`Worker 1 (pid ${WORKER_ONE_PID}) outlived its supervisor, and was stopped.`);
            expect(rendered.text).toContain(`Worker 2 (pid ${WORKER_TWO_PID}) outlived its supervisor and survived SIGTERM`);
        });

        test("never prints a line saying the workers stopped beside a survivor", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, STOPPED_ON_SIGTERM), workerRecord(2, KILL_WITHHELD)] }));

            expect(rendered.text).not.toContain("Queue workers stopped");
            expect(rendered.lines.filter((line) => line.stream === "stdout" && line.text.includes("stopped"))).toEqual([]);
        });

        test("its failure lines are errors, so --quiet still prints them, while the warning about the worker that was stopped is dropped", () =>
        {
            const rendered = renderStop(
                reportOf({ workers: [workerRecord(1, STOPPED_ON_SIGTERM), workerRecord(2, KILL_WITHHELD)] }),
                Verbosity.Quiet
            );

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered).map((line) => line.text)).toEqual([
                expect.stringContaining("but 1 of the workers it started could not be stopped"),
                expect.stringContaining(`Worker 2 (pid ${WORKER_TWO_PID}) outlived its supervisor and survived SIGTERM`),
            ]);
        });

        test("with the supervisor already not running, it never says the workers are not running", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "not-running" }, workers: [workerRecord(1, KILL_WITHHELD)] }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)[0]).toEqual({
                stream: "stderr",
                text: expect.stringMatching(/^The queue supervisor is not running, but 1 of the workers it started could not be stopped/),
            });
            expect(rendered.text).not.toContain("Queue workers are not running");
            expect(rendered.text).not.toContain("removed the files");
        });

        test("counts only the workers still running, not every worker it had to stop", () =>
        {
            const rendered = renderStop(reportOf({
                workers: [
                    workerRecord(1, { outcome: "survived-kill", waitedMs: 67_000 }),
                    workerRecord(2, STOPPED_ON_SIGTERM),
                    workerRecord(3, { outcome: "unsignallable", reason: "EPERM: operation not permitted" }),
                ],
            }));

            expect(wordedLinesOf(rendered)[0]!.text).toContain("but 2 of the workers it started could not be stopped");
        });

        test.each([
            ["survived SIGTERM unvouched for", KILL_WITHHELD],
            ["survived SIGKILL", { outcome: "survived-kill", waitedMs: 67_000 } as const],
            ["could not be signalled", { outcome: "unsignallable", reason: "EPERM: operation not permitted" } as const],
        ])("a worker that %s fails the stop, under the same first line", (_, termination) =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "exited", forced: false, waitedMs: 310 }, workers: [workerRecord(1, termination)] }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)[0]!.text).toContain("has stopped, but 1 of the workers it started could not be stopped");
        });

        // Regression: the line beside a survivor replaced the supervisor's
        // own, so a force-kill went unreported.
        test("regression: a supervisor that was force-killed is said to have been, in the same first line, beside the worker that survived it", () =>
        {
            const rendered = renderStop(reportOf({
                supervisor: { outcome: "exited", forced: true, waitedMs: 72_010 },
                workers: [workerRecord(1, KILL_WITHHELD)],
            }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)[0]).toEqual({
                stream: "stderr",
                text: `The queue supervisor (pid ${SUPERVISOR_PID}) did not stop within the wait and was force-killed after 72010ms, ` +
                    "but 1 of the workers it started could not be stopped, so the queue is not fully stopped. The instance files " +
                    "were kept, so 'queue:status' still shows those workers.",
            });
        });
    });

    describe("a stop that leaves nothing running", () =>
    {
        test("succeeds, saying the workers stopped with the supervisor's pid and wait, then naming each worker it stopped itself", () =>
        {
            const rendered = renderStop(reportOf({
                workers: [workerRecord(1, STOPPED_ON_SIGTERM), workerRecord(2, { outcome: "exited", forced: true, waitedMs: 2_040 })],
            }));

            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(wordedLinesOf(rendered)).toEqual([
                { stream: "stdout", text: `Queue workers stopped — supervisor pid ${SUPERVISOR_PID}, 310ms.` },
                { stream: "stderr", text: `Worker 1 (pid ${WORKER_ONE_PID}) outlived its supervisor, and was stopped.` },
                { stream: "stderr", text: `Worker 2 (pid ${WORKER_TWO_PID}) outlived its supervisor, and was force-killed after 2040ms.` },
            ]);
        });

        test("a supervisor that had already gone when it was signalled is a success", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "already-gone" } }));

            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(wordedLinesOf(rendered)).toEqual([{ stream: "stdout", text: `Queue workers stopped — supervisor pid ${SUPERVISOR_PID}.` }]);
        });

        test("a supervisor that had to be force-killed is a warning, not a success line, and still exits 0 since nothing is left running", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "exited", forced: true, waitedMs: 72_010 } }));

            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(wordedLinesOf(rendered)).toEqual([{
                stream: "stderr",
                text: `The supervisor (pid ${SUPERVISOR_PID}) did not stop within the wait, so it was force-killed after 72010ms.`,
            }]);
        });

        test.each([
            [false, "Queue workers are not running."],
            [true, "Queue workers are not running — removed the files a supervisor that was killed or crashed left behind."],
        ])("with no supervisor running and cleanedStaleFiles %p, it is a success that says so", (cleanedStaleFiles, expectedLine) =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "not-running" }, cleanedStaleFiles: cleanedStaleFiles }));

            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(wordedLinesOf(rendered)).toEqual([{ stream: "stdout", text: expectedLine }]);
        });

        test("with no supervisor running and its workers stopped by the command, it succeeds and names each of them", () =>
        {
            const rendered = renderStop(reportOf({
                supervisor: { outcome: "not-running" },
                workers: [workerRecord(1, STOPPED_ON_SIGTERM)],
                cleanedStaleFiles: true,
            }));

            // Regression: the first line said the workers were not running,
            // and the next named a worker the stop had just stopped.
            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(wordedLinesOf(rendered)).toEqual([
                {
                    stream: "stdout",
                    text: "The queue supervisor is not running, as it was killed or crashed, so the workers it left running were " +
                        "stopped, and the files it left behind removed.",
                },
                { stream: "stderr", text: `Worker 1 (pid ${WORKER_ONE_PID}) outlived its supervisor, and was stopped.` },
            ]);
            expect(rendered.text).not.toContain("Queue workers are not running");
            expect(rendered.text).not.toContain("could not be stopped");
        });

        test("with no supervisor running, workers it stopped and files it could not remove, it never says the files were removed", () =>
        {
            const rendered = renderStop(reportOf({
                supervisor: { outcome: "not-running" },
                workers: [workerRecord(1, STOPPED_ON_SIGTERM)],
                cleanedStaleFiles: false,
            }));

            expect(wordedLinesOf(rendered)[0]!.text).toBe(
                "The queue supervisor is not running, as it was killed or crashed, so the workers it left running were stopped."
            );
        });

        test("with no supervisor running and a recorded worker that had already gone, it says the workers are not running, since it stopped none", () =>
        {
            const rendered = renderStop(reportOf({
                supervisor: { outcome: "not-running" },
                workers: [workerRecord(1, { outcome: "already-gone" })],
                cleanedStaleFiles: true,
            }));

            expect(wordedLinesOf(rendered)).toEqual([{
                stream: "stdout",
                text: "Queue workers are not running — removed the files a supervisor that was killed or crashed left behind.",
            }]);
        });

        test("a worker that had already gone when it was signalled is not named, since there was nothing to stop", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, { outcome: "already-gone" })] }));

            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(rendered.text).not.toContain("Worker 1");
        });

        test("under --quiet a stop that stopped everything prints nothing and still exits 0", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, STOPPED_ON_SIGTERM)] }), Verbosity.Quiet);

            expect(rendered.exitCode).toBe(ExitCode.Success);
            expect(rendered.lines).toEqual([]);
        });
    });

    describe("a supervisor that could not be stopped", () =>
    {
        test("one that survived SIGTERM unvouched for fails, explains why no SIGKILL was sent, and hints at the command to end it", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "kill-withheld", waitedMs: 72_000 } }));
            const wordedLines = wordedLinesOf(rendered);

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLines[0]).toEqual({
                stream: "stderr",
                text: `The supervisor (pid ${SUPERVISOR_PID}) survived SIGTERM for 72000ms, and its status file could not vouch for its pid, ` +
                    "so SIGKILL was not sent: the pid may now belong to an unrelated process.",
            });
            expect(wordedLines.slice(1).map((line) => line.text.trim())).toEqual([
                "If you are certain it is the supervisor, end it with",
                `kill -9 ${SUPERVISOR_PID}`,
            ]);
        });

        test("one that survived SIGKILL fails, pointing at ps to inspect it", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "survived-kill", waitedMs: 74_000 } }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)).toEqual([{
                stream: "stderr",
                text: `The supervisor (pid ${SUPERVISOR_PID}) survived SIGKILL after 74000ms — inspect it with 'ps -p ${SUPERVISOR_PID}'.`,
            }]);
        });

        test("one that could not be signalled fails, with the reason and the likely cause", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "unsignallable", reason: "EPERM: operation not permitted" } }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)).toEqual([{
                stream: "stderr",
                text: `Cannot signal the supervisor (pid ${SUPERVISOR_PID}): EPERM: operation not permitted — the process may belong to another user.`,
            }]);
        });
    });

    describe("a status file the stop could not check", () =>
    {
        const UNREADABLE = { standing: "unreadable", path: STATUS_PATH, reason: "its contents are not valid JSON" } as const;
        const ANOTHER_SUPERVISORS = { standing: "names-another-supervisor", path: STATUS_PATH, pid: 111_111 } as const;

        // Regression: an unreadable status file read as a missing one, so the
        // stop said the workers had stopped beside workers it never checked.
        test("regression: an unreadable one beside a supervisor that stopped fails, says the stop is not confirmed and why, and never that the workers stopped", () =>
        {
            const rendered = renderStop(reportOf({ statusFile: UNREADABLE }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)).toEqual([
                {
                    stream: "stderr",
                    text: `The queue supervisor (pid ${SUPERVISOR_PID}) has stopped, but the status file at '${STATUS_PATH}' cannot ` +
                        "be read: its contents are not valid JSON. The workers it records could not be found, so whether they " +
                        "have stopped is not confirmed, and the instance files were kept.",
                },
                {
                    stream: "stdout",
                    text: "Check that no queue worker started from this app is still running, then remove the status file and " +
                        "run 'queue:stop' again.",
                },
            ]);
            expect(rendered.text).not.toContain("Queue workers stopped");
        });

        test("an unreadable one with no lock says the lock names no running supervisor, and still fails", () =>
        {
            const rendered = renderStop(reportOf({ supervisorPid: null, supervisor: { outcome: "not-running" }, statusFile: UNREADABLE }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered)[0]!.text).toStartWith(
                `The queue supervisor lock names no running supervisor, but the status file at '${STATUS_PATH}' cannot be read`
            );
            expect(rendered.text).not.toContain("Queue workers are not running");
        });

        test("an unreadable one beside a force-killed supervisor says it was force-killed, in the same first line", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "exited", forced: true, waitedMs: 72_010 }, statusFile: UNREADABLE }));

            expect(wordedLinesOf(rendered)[0]!.text).toStartWith(
                `The queue supervisor (pid ${SUPERVISOR_PID}) did not stop within the wait and was force-killed after 72010ms, but the status file`
            );
        });

        // Regression: a status file naming another supervisor was removed
        // without a word, and the stop reported the workers not running.
        test("regression: one naming another supervisor beside the lock's dead one fails, names that supervisor's pid, and points at queue:status and queue:stop", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "not-running" }, statusFile: ANOTHER_SUPERVISORS }));

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLinesOf(rendered).map((line) => line.text.trim())).toEqual([
                `The queue supervisor the lock names (pid ${SUPERVISOR_PID}) is not running, but the status file at ` +
                    `'${STATUS_PATH}' names another supervisor, pid 111111, so it was left in place, and the workers it ` +
                    "records were neither checked nor stopped.",
                "See that supervisor, then stop it, with",
                "bun voltis queue:status",
                "bun voltis queue:stop",
            ]);
            expect(rendered.text).not.toContain("Queue workers are not running");
        });

        test("beside a supervisor that could not be stopped, the supervisor's line comes first, then the status file's", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "kill-withheld", waitedMs: 72_000 }, statusFile: UNREADABLE }));
            const errorLines = rendered.lines.filter((line) => line.stream === "stderr").map((line) => line.text);

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(errorLines[0]).toStartWith(`The supervisor (pid ${SUPERVISOR_PID}) survived SIGTERM for 72000ms`);
            expect(errorLines[1]).toBe(
                `The status file at '${STATUS_PATH}' cannot be read: its contents are not valid JSON, so the workers it records ` +
                "could not be checked."
            );

            const anotherRendered = renderStop(reportOf({ supervisor: { outcome: "kill-withheld", waitedMs: 72_000 }, statusFile: ANOTHER_SUPERVISORS }));

            expect(anotherRendered.text).toContain(
                `The status file at '${STATUS_PATH}' names another supervisor, pid 111111, so it was left in place, and the workers ` +
                "it records were not checked."
            );
        });

        test("the path and the reason come from outside the process, so every control character is stripped from them", () =>
        {
            const rendered = renderStop(reportOf({
                statusFile: { standing: "unreadable", path: "/srv/app\x1b]0;owned\x07/queue.status.json", reason: HOSTILE_REASON },
            }));

            expect(linesCarryingControlCharacters(rendered)).toEqual([]);
            expect(rendered.text).not.toContain("\x1b");
            expect(wordedLinesOf(rendered)[0]!.text).toContain("'/srv/app]0;owned/queue.status.json' cannot be read: EPERM[2J]0;owned");
        });
    });

    describe("a supervisor found through its status file whose heartbeat could not vouch for its pid", () =>
    {
        test("fails, says nothing was signalled and why, and hints at ps to check the pid and kill to stop it", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "not-signalled" } }));
            const wordedLines = wordedLinesOf(rendered);

            expect(rendered.exitCode).toBe(ExitCode.Failure);
            expect(wordedLines[0]).toEqual({
                stream: "stderr",
                text: `The queue supervisor lock is missing or does not name a pid, and the status file names pid ${SUPERVISOR_PID}, ` +
                    `which is running, but its heartbeat is too old to vouch that pid ${SUPERVISOR_PID} is still the supervisor. ` +
                    "Nothing was signalled and the instance files were kept, since the pid may now belong to an unrelated process.",
            });
            expect(wordedLines.slice(1).map((line) => line.text.trim())).toEqual([
                "Check what the pid is with",
                `ps -p ${SUPERVISOR_PID}`,
                "If it is the supervisor, stop it, letting its workers finish their jobs, with",
                `kill ${SUPERVISOR_PID}`,
            ]);
        });
    });

    describe("each worker that outlived its supervisor", () =>
    {
        test("one that survived SIGTERM unvouched for is an error, with a hint naming its own pid", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(2, KILL_WITHHELD)] }));

            expect(wordedLinesOf(rendered).slice(1).map((line) => [line.stream, line.text.trim()])).toEqual([
                ["stderr", `Worker 2 (pid ${WORKER_TWO_PID}) outlived its supervisor and survived SIGTERM, and the status file is too old ` +
                    "to vouch for its pid, so SIGKILL was not sent."],
                ["stdout", "If you are certain it is the worker, end it with"],
                ["stdout", `kill -9 ${WORKER_TWO_PID}`],
            ]);
        });

        test("one that survived SIGKILL is an error pointing at ps", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(3, { outcome: "survived-kill", waitedMs: 67_000 })] }));

            expect(wordedLinesOf(rendered)[1]).toEqual({
                stream: "stderr",
                text: `Worker 3 (pid ${WORKER_THREE_PID}) survived SIGKILL — inspect it with 'ps -p ${WORKER_THREE_PID}'.`,
            });
        });

        test("one that could not be signalled is an error with the reason", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, { outcome: "unsignallable", reason: "EPERM: operation not permitted" })] }));

            expect(wordedLinesOf(rendered)[1]).toEqual({
                stream: "stderr",
                text: `Cannot signal Worker 1 (pid ${WORKER_ONE_PID}): EPERM: operation not permitted.`,
            });
        });
    });

    describe("text from outside the process, echoed at the terminal", () =>
    {
        test("a supervisor's signalling failure is echoed with every control character removed, so it cannot clear, retitle or spoof a line", () =>
        {
            const rendered = renderStop(reportOf({ supervisor: { outcome: "unsignallable", reason: HOSTILE_REASON } }));

            expect(linesCarryingControlCharacters(rendered)).toEqual([]);
            expect(wordedLinesOf(rendered)).toEqual([{
                stream: "stderr",
                text: `Cannot signal the supervisor (pid ${SUPERVISOR_PID}): EPERM[2J]0;owned31mnot permittedQueue workers stopped — ` +
                    "the process may belong to another user.",
            }]);
        });

        test("a worker's signalling failure is echoed with every control character removed, on its own single line", () =>
        {
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, { outcome: "unsignallable", reason: HOSTILE_REASON })] }));

            expect(linesCarryingControlCharacters(rendered)).toEqual([]);
            expect(wordedLinesOf(rendered)).toEqual([
                { stream: "stderr", text: expect.stringContaining("but 1 of the workers it started could not be stopped") },
                { stream: "stderr", text: `Cannot signal Worker 1 (pid ${WORKER_ONE_PID}): EPERM[2J]0;owned31mnot permittedQueue workers stopped.` },
            ]);
        });

        test("printable text in a reason, an emoji, a right-to-left mark and a lone surrogate among it, is echoed as it was written", () =>
        {
            const reason = "EPERM \u{1F642} \u200F\u05E9\u05DC\u05D5\u05DD \uD800 owner";
            const rendered = renderStop(reportOf({ workers: [workerRecord(1, { outcome: "unsignallable", reason: reason })] }));

            expect(rendered.text).toContain(`Cannot signal Worker 1 (pid ${WORKER_ONE_PID}): ${reason}.`);
        });

        describe("from the instance files, through the stopper", () =>
        {
            let basePath: string;

            beforeEach(async () =>
            {
                basePath = await mkdtemp(joinPath(tmpdir(), "voltis-queue-stop-render-"));
                Clock.bind(new FrozenClock(Instant.fromIso("2026-11-12T10:00:00.000Z")));
            });

            afterEach(async () =>
            {
                Clock.bind(new SystemClock());
                await rm(basePath, { recursive: true, force: true });
            });

            function writeRawFile(absolutePath: string, contents: string): void
            {
                mkdirSync(dirname(absolutePath), { recursive: true });
                writeFileSync(absolutePath, contents, "utf-8");
            }

            test("a lock and a status file carrying escape sequences put no control character on the terminal, and only judged pids are named", async () =>
            {
                // The lock is not a plain pid, so it is no lock. The status file's
                // text fields carry escapes the reader does not judge, and its one
                // worker's pid is a plain integer: that pid, and nothing from the
                // text fields, is what the report can name.
                const statusFile = new QueueStatusFile(basePath);
                const snapshot = TestQueueSnapshots.of({
                    stopBudgetMs: 40,
                    entry: "main.ts\x1b]0;owned\x07",
                    startedAt: "2026-11-12T09:59:00.000Z\x1b[2J",
                    heartbeatAt: "\x9b31m2026-11-12T10:00:00.000Z",
                });
                const signaller = new ScriptedProcessSignaller().script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

                writeRawFile(new QueuePidFile(basePath).path, `${SUPERVISOR_PID}\x1b]0;owned\x07\n`);
                statusFile.write(snapshot);
                expect(statusFile.read().outcome).toBe("read");

                const report = await new DetachedQueueStopper({ basePath: basePath, signaller: signaller }).stop();
                const rendered = renderStop(report);

                // No usable lock, so the status file's pid stands for the
                // supervisor, which is not alive.
                expect(report.supervisor).toEqual({ outcome: "not-running" });
                expect(linesCarryingControlCharacters(rendered)).toEqual([]);
                expect(rendered.text).not.toContain("owned");
                expect(rendered.text).toContain(`Worker 1 (pid ${WORKER_ONE_PID}) outlived its supervisor and survived SIGTERM`);
                expect(rendered.exitCode).toBe(ExitCode.Failure);
            });

            test("regression: a status file whose worker pid is text carrying an escape is not read, nothing from it is named or signalled, and the stop fails saying why", async () =>
            {
                // A file that could not be read was taken for a missing one,
                // and the stop succeeded with the worker it recorded running.
                const statusFile = new QueueStatusFile(basePath);

                new QueuePidFile(basePath).write(SUPERVISOR_PID);
                statusFile.write(TestQueueSnapshots.of());
                writeRawFile(
                    statusFile.path,
                    JSON.stringify(TestQueueSnapshots.of(), null, 4).replace(`"pid": ${WORKER_ONE_PID}`, `"pid": "${WORKER_ONE_PID}\\u001b[2J"`)
                );
                expect(statusFile.read().outcome).toBe("unreadable");

                const signaller = new ScriptedProcessSignaller().script(WORKER_ONE_PID, { liveness: "always-alive" });
                const report = await new DetachedQueueStopper({ basePath: basePath, signaller: signaller }).stop();
                const rendered = renderStop(report);

                expect(report.workers).toEqual([]);
                expect(signaller.terminatedPids).toEqual([]);
                expect(linesCarryingControlCharacters(rendered)).toEqual([]);
                expect(rendered.text).not.toContain("Worker");
                expect(rendered.text).toContain(
                    `cannot be read: its 'workers[0].pid' must be null or a process id: a whole number from 1 to 9007199254740991.`
                );
                expect(rendered.exitCode).toBe(ExitCode.Failure);
            });
        });
    });
});
