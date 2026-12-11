import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SubprocessRun } from "#voltis/modules/Testing/Internal/Process/SubprocessRun";
import type { SubprocessRunRecord } from "#voltis/modules/Testing/Internal/Process/SubprocessRun";

/**
 * A finished run of a fixture's process, as every process suite asserts
 * on it: its exit-code assertion, which must fail for a signal even when
 * the code matches, and must show enough of what the process wrote for
 * a failure in another process to be read from the test's own output.
 * Runs are built here from records, with nothing spawned; spawning and
 * waiting are `SubprocessApp`'s, and its own suite covers them.
 */

const FAILURE_TAIL_CHARACTERS = SubprocessRun.FAILURE_TAIL_CHARACTERS;

function runOf(overrides: Partial<SubprocessRunRecord> = {}): SubprocessRun
{
    return new SubprocessRun({
        pid: 4_242,
        exit: { exitCode: 0, signalCode: null },
        standardOutput: "the command's stdout\n",
        standardError: "the command's stderr\n",
        elapsedMs: 125,
        ...overrides,
    });
}

describe("SubprocessRun", () =>
{
    describe("what it holds", () =>
    {
        test("keeps the record's pid, exit, streams and elapsed time as given", () =>
        {
            const run = runOf({ pid: 31_337, exit: { exitCode: 3, signalCode: null }, elapsedMs: 987.5 });

            expect(run.pid).toBe(31_337);
            expect(run.exit).toEqual({ exitCode: 3, signalCode: null });
            expect(run.standardOutput).toBe("the command's stdout\n");
            expect(run.standardError).toBe("the command's stderr\n");
            expect(run.elapsedMs).toBe(987.5);
        });

        test("terminalText is stdout, a newline, then stderr, as an operator reads both streams on one terminal", () =>
        {
            expect(runOf({ standardOutput: "out", standardError: "err" }).terminalText).toBe("out\nerr");
        });

        test("terminalText keeps an empty stream's place, so a check against it never reads one stream as the other", () =>
        {
            expect(runOf({ standardOutput: "", standardError: "only stderr" }).terminalText).toBe("\nonly stderr");
            expect(runOf({ standardOutput: "only stdout", standardError: "" }).terminalText).toBe("only stdout\n");
        });
    });

    describe("expectExitCode()", () =>
    {
        test("passes for the exit code the process chose, with no signal", () =>
        {
            expect(() => runOf({ exit: { exitCode: 2, signalCode: null } }).expectExitCode(2)).not.toThrow();
        });

        test("fails for another exit code, naming the code expected and the exit the run had", () =>
        {
            const failure = FailureCapture.thrown(() => runOf({ exit: { exitCode: 1, signalCode: null } }).expectExitCode(0), Error);

            expect(failure.message).toStartWith("Expected exit code 0, got {\n");
            expect(failure.message).toContain("exitCode: 1");
            expect(failure.message).toContain("signalCode: null");
        });

        test("fails when a signal ended the process, even with the code it expects, since the process never chose that code", () =>
        {
            // Bun reports both for a process a signal ended: the code is
            // not one the process wrote.
            const failure = FailureCapture.thrown(
                () => runOf({ exit: { exitCode: 0, signalCode: "SIGKILL" } }).expectExitCode(0),
                Error
            );

            expect(failure.message).toContain("signalCode: \"SIGKILL\"");
        });

        test("fails for a process with no exit code at all, such as one a signal ended, when any code is expected", () =>
        {
            const failure = FailureCapture.thrown(
                () => runOf({ exit: { exitCode: null, signalCode: "SIGTERM" } }).expectExitCode(143),
                Error
            );

            expect(failure.message).toContain("exitCode: null");
        });

        test("the failure shows both streams under their headings, stdout first", () =>
        {
            const failure = FailureCapture.thrown(
                () => runOf({ exit: { exitCode: 1, signalCode: null }, standardOutput: "OUT-LINE", standardError: "ERR-LINE" }).expectExitCode(0),
                Error
            );

            expect(failure.message).toEndWith("\nstdout:\nOUT-LINE\nstderr:\nERR-LINE");
        });

        test("the failure shows the end of a long stream, not its start, so the lines before an exit are the ones read", () =>
        {
            const longOutput = `${"s".repeat(FAILURE_TAIL_CHARACTERS)}THE-LAST-LINE`;
            const failure = FailureCapture.thrown(
                () => runOf({ exit: { exitCode: 1, signalCode: null }, standardOutput: longOutput }).expectExitCode(0),
                Error
            );
            const shownOutput = failure.message.slice(failure.message.indexOf("stdout:\n") + "stdout:\n".length, failure.message.indexOf("\nstderr:\n"));

            expect(shownOutput).toHaveLength(FAILURE_TAIL_CHARACTERS);
            expect(shownOutput).toEndWith("THE-LAST-LINE");
        });

        test("each text alsoShow names follows the streams under its own label, cut to its end the same way", () =>
        {
            const longCaptureLog = `${"c".repeat(FAILURE_TAIL_CHARACTERS)}CAPTURE-END`;
            const failure = FailureCapture.thrown(
                () => runOf({ exit: { exitCode: 1, signalCode: null } }).expectExitCode(0, {
                    alsoShow: [
                        { label: "queue capture log", read: () => longCaptureLog },
                        { label: "worker log", read: () => "WORKER-LINE" },
                    ],
                }),
                Error
            );

            expect(failure.message).toContain(`\nstderr:\nthe command's stderr\n\nqueue capture log:\n${longCaptureLog.slice(-FAILURE_TAIL_CHARACTERS)}\nworker log:\nWORKER-LINE`);
            expect(failure.message).not.toContain(longCaptureLog);
        });

        test("an alsoShow text is read only when the assertion fails, so a passing case never reads a file it does not need", () =>
        {
            const readings: string[] = [];
            const diagnostic = {
                label: "queue capture log",
                read: (): string =>
                {
                    readings.push("read");

                    return "capture";
                },
            };

            runOf().expectExitCode(0, { alsoShow: [diagnostic] });

            expect(readings).toEqual([]);

            FailureCapture.thrown(() => runOf().expectExitCode(1, { alsoShow: [diagnostic] }), Error);

            expect(readings).toEqual(["read"]);
        });

        test("a stream holding an emoji and a lone surrogate is shown as it is, so an encoding problem in the output is visible", () =>
        {
            const unusualOutput = "smile \u{1F642} lone \uD800 end";
            const failure = FailureCapture.thrown(
                () => runOf({ exit: { exitCode: 1, signalCode: null }, standardOutput: unusualOutput }).expectExitCode(0),
                Error
            );

            expect(failure.message).toContain(`stdout:\n${unusualOutput}\n`);
        });
    });
});
