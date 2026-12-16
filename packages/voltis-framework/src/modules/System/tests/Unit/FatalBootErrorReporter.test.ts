import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FatalBootErrorReporter } from "#voltis/modules/System/FatalBootErrorReporter";

describe("FatalBootErrorReporter", () => {
    describe("report", () => {
        test("prints a banner containing the phase name and the Error message", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                reporter.report("application boot", new Error("Boot failed because of X"));

                const joinedOutput = consoleErrorSpy.mock.calls
                    .map((args) => args.join(" "))
                    .join("\n");

                expect(joinedOutput).toContain("Voltis · Fatal error during application boot");
                expect(joinedOutput).toContain("Boot failed because of X");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("prints a stack trace section when the error is a real Error instance", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                reporter.report("application boot", new Error("With stack"));

                const joinedOutput = consoleErrorSpy.mock.calls
                    .map((args) => args.join(" "))
                    .join("\n");

                expect(joinedOutput).toContain("Stack trace:");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("prints the string itself when the error is a plain string, and omits the stack section", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                reporter.report("application boot", "boot failed unexpectedly");

                const joinedOutput = consoleErrorSpy.mock.calls
                    .map((args) => args.join(" "))
                    .join("\n");

                expect(joinedOutput).toContain("boot failed unexpectedly");
                expect(joinedOutput).not.toContain("Stack trace:");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("prints a fallback message for unknown error shapes (objects, numbers, undefined)", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                reporter.report("application boot", { weird: true });

                const joinedOutput = consoleErrorSpy.mock.calls
                    .map((args) => args.join(" "))
                    .join("\n");

                expect(joinedOutput).toContain("An unknown error occurred.");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("does NOT call process.exit (regression: libraries should never exit for callers)", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);
            const processExitSpy = spyOn(process, "exit").mockImplementation(((() => undefined) as unknown) as typeof process.exit);

            try
            {
                reporter.report("application run", new Error("Simulated run failure"));

                expect(processExitSpy).not.toHaveBeenCalled();
            }
            finally
            {
                consoleErrorSpy.mockRestore();
                processExitSpy.mockRestore();
            }
        });

        test("includes the supplied phase name in the banner so users can distinguish boot vs run failures", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                reporter.report("application run", new Error("runtime error"));

                const joinedOutput = consoleErrorSpy.mock.calls
                    .map((args) => args.join(" "))
                    .join("\n");

                expect(joinedOutput).toContain("application run");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("strips control characters from the message and the stack trace, keeping their newlines", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            // A configured value quoted in a boot error, carrying an ANSI
            // colour sequence (ESC [31m), a window-title sequence (ESC ]0;),
            // a carriage return, a C1 CSI and a BEL.
            const hostileValue = "Europe/\x1B[31mLondon\x1B]0;pwned\x07\r\x9B2J";
            const error = new Error(`The zone '${hostileValue}' is not a real one.\nCheck APP_TIMEZONE.`);

            error.stack = `Error: ${hostileValue}\n    at boot (main.ts:1:1)`;

            try
            {
                reporter.report("application boot", error);

                const printedLines = consoleErrorSpy.mock.calls.map((args) => args.join(" "));
                const joinedOutput = printedLines.join("\n");

                expect(joinedOutput).not.toMatch(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/);
                expect(printedLines).toContain("  The zone 'Europe/[31mLondon]0;pwned2J' is not a real one.\nCheck APP_TIMEZONE.");
                expect(printedLines).toContain("Error: Europe/[31mLondon]0;pwned2J\n    at boot (main.ts:1:1)");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("strips control characters from a thrown string, the one shape with no stack", () => {
            const reporter = new FatalBootErrorReporter();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                reporter.report("application boot", "bad value \x1B[2Jhere");

                const printedLines = consoleErrorSpy.mock.calls.map((args) => args.join(" "));

                expect(printedLines).toContain("  bad value [2Jhere");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });
    });
});

describe("FatalBootErrorReporter and the place an error points at", () => {
    /** Everything the reporter printed, one call to a line. */
    function printedBy(error: unknown): readonly string[] {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

        try
        {
            new FatalBootErrorReporter().report("application boot", error);

            return consoleErrorSpy.mock.calls.map((args) => args.join(" "));
        }
        finally
        {
            consoleErrorSpy.mockRestore();
        }
    }

    test("an error with a position is followed, below its message, by the file, line and column, and the line of code with its marker", () => {
        const sourceFolder = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-boot-reporter-")));
        const sourceFile = joinPath(sourceFolder, "CalendarView.ts");

        try
        {
            writeFileSync(sourceFile, "export const a = 1;\nexport const b = (;\n", "utf-8");

            const syntaxError = Object.assign(new Error("Unexpected ;"), {
                position: { file: sourceFile, line: 2, column: 19, lineText: "export const b = (;", length: 1 },
            });
            const printed = printedBy(syntaxError);
            const messageAt = printed.indexOf("  Unexpected ;");

            expect(printed.slice(messageAt, messageAt + 6)).toEqual([
                "  Unexpected ;",
                "",
                `  at ${sourceFile}:2:19`,
                "",
                "  2 | export const b = (;",
                `    | ${" ".repeat(18)}^`,
            ]);
        }
        finally
        {
            rmSync(sourceFolder, { recursive: true, force: true });
        }
    });

    test("an error with no position has no frame, so the message is followed by the stack", () => {
        const printed = printedBy(new Error("Boot failed"));

        expect(printed.some((line) => line.includes(" | "))).toBe(false);
        expect(printed.some((line) => line.startsWith("  at /"))).toBe(false);
    });
});
