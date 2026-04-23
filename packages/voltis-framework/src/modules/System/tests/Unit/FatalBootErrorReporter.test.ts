import { describe, expect, spyOn, test } from "bun:test";
import { FatalBootErrorReporter } from "@voltis/modules/System/FatalBootErrorReporter";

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
    });
});
