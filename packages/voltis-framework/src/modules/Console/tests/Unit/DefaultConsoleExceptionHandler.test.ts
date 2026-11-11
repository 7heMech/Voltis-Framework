import { describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";
import { EnvFileMissingError } from "@voltis/modules/Console/Errors/EnvFileMissingError";
import { NonInteractivePromptError } from "@voltis/modules/Console/Errors/NonInteractivePromptError";
import { PromptCancelledError } from "@voltis/modules/Console/Errors/PromptCancelledError";
import { DefaultConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/DefaultConsoleExceptionHandler";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type CapturedConsole = {
    readonly context: CommandContext;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

/**
 * Builds a real CommandContext over captured streams with ANSI forced
 * off, so every assertion below can pin plain, escape-free text. The
 * verbosity parameter is the gate under test for stack-trace rendering.
 */
function createCapturedContext(verbosity: Verbosity = Verbosity.Normal): CapturedConsole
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

    const streams: ConsoleIoStreams = { stdout: stdoutStream, stderr: stderrStream };
    const io = new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: AnsiMode.Never }, streams);

    const context = new CommandContext({
        commandName: "render:probe",
        basePath: "/tmp",
        input: new Input({ signature: defineSignature("render:probe"), values: {} }),
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    return {
        context: context,
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

/**
 * Minimal concrete ConsoleError for exercising the curated-message
 * path with attacker-shaped message text (the shipped subclasses all
 * carry fixed, authored messages).
 */
class ProbeConsoleError extends ConsoleError
{
    public static override readonly displayName: string = "ProbeConsoleError";

    public readonly code = "probe";

    public constructor(message: string)
    {
        super(message);
        this.name = "ProbeConsoleError";
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("DefaultConsoleExceptionHandler", () => {
    describe("render — ValidationException → styled per-field errors, exit 2 (INVALID)", () => {
        test("renders the 'Invalid input:' heading plus one indented line per field message and returns 2", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const error = new ValidationException({
                email: ["The email field is required."],
                "user.age": ["Must be at least 18.", "Must be a whole number."],
            });

            const exitCode = handler.render(error, captured.context);

            expect(exitCode).toBe(2);
            expect(exitCode).toBe(ExitCode.Invalid);
            expect(captured.stderr()).toContain("Invalid input:");
            expect(captured.stderr()).toContain("  email: The email field is required.");
            expect(captured.stderr()).toContain("  user.age: Must be at least 18.");
            expect(captured.stderr()).toContain("  user.age: Must be a whole number.");
            // Field errors belong on stderr; stdout stays clean for pipes.
            expect(captured.stdout()).toBe("");
        });

        test("an empty field-error map still renders the heading and returns 2", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new ValidationException({}), captured.context);

            expect(exitCode).toBe(ExitCode.Invalid);
            expect(captured.stderr()).toBe("Invalid input:\n");
        });

        test("a field path spelt '__proto__' renders as an ordinary field line without corrupting the walk", () => {
            // Object.entries over the error record must treat a
            // prototype-polluted key as plain data, not as an inherited slot.
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const errors: Record<string, string[]> = {};
            Object.defineProperty(errors, "__proto__", {
                value: ["Suspicious key handled as data."],
                enumerable: true,
                configurable: true,
                writable: true,
            });

            const exitCode = handler.render(new ValidationException(errors), captured.context);

            expect(exitCode).toBe(ExitCode.Invalid);
            expect(captured.stderr()).toContain("  __proto__: Suspicious key handled as data.");
        });
    });

    describe("render — CommandFailedError → its message and carried exit code, never a stack trace", () => {
        test("renders exactly the message line to stderr and returns the carried exit code", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new CommandFailedError("Deployment failed.", 7), captured.context);

            expect(exitCode).toBe(7);
            // Exact-equality is the no-stack-trace pin: a deliberate fail()
            // is an outcome, not a crash, so nothing but the message emits.
            expect(captured.stderr()).toBe("Deployment failed.\n");
            expect(captured.stdout()).toBe("");
        });

        test("a default-constructed failure exits 1 (ExitCode.Failure)", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new CommandFailedError("Nope."), captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
        });

        test("stays stack-free even at -v — verbosity never turns a deliberate failure into a crash dump", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext(Verbosity.Verbose);

            const exitCode = handler.render(new CommandFailedError("Deployment failed.", 7), captured.context);

            expect(exitCode).toBe(7);
            expect(captured.stderr()).toBe("Deployment failed.\n");
        });
    });

    describe("render — PromptCancelledError → muted 'Cancelled.' line, exit 130", () => {
        test("writes a muted 'Cancelled.' comment to stdout and returns the POSIX interrupt code 130", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new PromptCancelledError(), captured.context);

            expect(exitCode).toBe(130);
            // comment() is a stdout verb — a cancellation is a user decision,
            // not an error, so stderr stays untouched.
            expect(captured.stdout()).toBe("Cancelled.\n");
            expect(captured.stderr()).toBe("");
        });
    });

    describe("render — other ConsoleError subclasses → curated message only; class name and stack at -v", () => {
        test("at normal verbosity renders only the curated message — no class name, no stack frames", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const error = new EnvFileMissingError("/app/.env");

            const exitCode = handler.render(error, captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            // Exact equality pins both "curated message renders" and "the
            // class name / stack are absent" in one assertion.
            expect(captured.stderr()).toBe(`${error.message}\n`);
            expect(captured.stderr()).not.toContain("EnvFileMissingError");
        });

        test("at -v appends the stack, whose first line names the class for debugging", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext(Verbosity.Verbose);
            const error = new EnvFileMissingError("/app/.env");

            const exitCode = handler.render(error, captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toContain(error.message);
            expect(error.stack).toBeDefined();
            expect(captured.stderr()).toContain(error.stack as string);
            expect(captured.stderr()).toContain("EnvFileMissingError");
        });
    });

    describe("render — unexpected errors → '<name>: <message>' line, exit 1, stack gated behind -v", () => {
        test("a generic Error at normal verbosity renders exactly 'Error: <message>' with no stack", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new Error("something unexpected broke"), captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toBe("Error: something unexpected broke\n");
        });

        test("a generic Error at -v renders the message line followed by the full stack trace", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext(Verbosity.Verbose);
            const error = new Error("something unexpected broke");

            const exitCode = handler.render(error, captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toContain("Error: something unexpected broke");
            expect(error.stack).toBeDefined();
            expect(captured.stderr()).toContain(error.stack as string);
        });

        test("uses the error's own name in the line — a TypeError renders as 'TypeError: <message>'", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new TypeError("x is not a function"), captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toBe("TypeError: x is not a function\n");
        });

        test("a thrown non-Error value renders via String(...) and exits 1", () => {
            const handler = new DefaultConsoleExceptionHandler();

            for (const [thrown, expectedLine] of [
                ["just a string", "just a string\n"],
                [42, "42\n"],
                [null, "null\n"],
            ] as const)
            {
                const captured = createCapturedContext();

                const exitCode = handler.render(thrown, captured.context);

                expect(exitCode).toBe(ExitCode.Failure);
                expect(captured.stderr()).toBe(expectedLine);
            }
        });
    });

    describe("render — error-derived text is defanged before it reaches the terminal", () => {
        test("an escape sequence in an unexpected error's message is stripped; the printable remainder still renders", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new Error("\u001B]0;pwned\u0007boom"), captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toContain("Error: ]0;pwnedboom");
            expect(captured.stderr().includes("\u001B")).toBe(false);
            expect(captured.stderr().includes("\u0007")).toBe(false);
        });

        test("a genuinely multi-line failure message keeps its newlines and tab alignment — defanging never mangles real layout", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(
                new CommandFailedError("Import aborted.\n\t3 rows were invalid.", 3),
                captured.context
            );

            expect(exitCode).toBe(3);
            expect(captured.stderr()).toContain("Import aborted.\n\t3 rows were invalid.");
        });

        test("an injected single-byte C1 CSI in a ConsoleError's curated message is defanged", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const exitCode = handler.render(new ProbeConsoleError("wipe\u009B2Jattempt"), captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toContain("wipe2Jattempt");
            expect(captured.stderr().includes("\u009B")).toBe(false);
        });

        test("a crafted validation message is defanged while the '  field: message' shape survives (exit 2)", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const error = new ValidationException({ year: ["\u001B[31mnot a year"] });

            const exitCode = handler.render(error, captured.context);

            expect(exitCode).toBe(ExitCode.Invalid);
            expect(captured.stderr()).toContain("  year: [31mnot a year");
            expect(captured.stderr().includes("\u001B")).toBe(false);
        });

        test("a stack trace rendered at -v is defanged too — the message inside the stack cannot re-arm the injection", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext(Verbosity.Verbose);

            const exitCode = handler.render(new Error("boom \u001B[31mred"), captured.context);

            expect(exitCode).toBe(ExitCode.Failure);
            // The stack rendered (frame lines survive the defang pass)…
            expect(captured.stderr()).toContain("at ");
            // …and no escape introducer reached stderr anywhere.
            expect(captured.stderr().includes("\u001B")).toBe(false);
        });
    });

    describe("report — deliberate outcomes suppress logging; genuine crashes report at error level", () => {
        test("a ValidationException is suppressed — bad input is a result, not an application failure", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const report = handler.report(new ValidationException({ email: ["required"] }), captured.context);

            expect(report.isSuppressed).toBe(true);
        });

        test("a CommandFailedError is suppressed — a deliberate fail() is an outcome", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const report = handler.report(new CommandFailedError("Nope.", 3), captured.context);

            expect(report.isSuppressed).toBe(true);
        });

        test("a PromptCancelledError is suppressed — cancellation is a user decision", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const report = handler.report(new PromptCancelledError(), captured.context);

            expect(report.isSuppressed).toBe(true);
        });

        test("a NonInteractivePromptError is suppressed — a prompt refused in CI is a usage outcome, not a crash to page on", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const report = handler.report(new NonInteractivePromptError("the 'user' argument"), captured.context);

            expect(report.isSuppressed).toBe(true);
        });

        test("a generic Error reports at error level with the message and stack in context", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const error = new Error("database connection refused");

            const report = handler.report(error, captured.context);

            expect(report.isSuppressed).toBe(false);
            expect(report.level).toBe("error");
            expect(report.message).toBe("database connection refused");
            expect(report.context.error).toBe("database connection refused");
            expect(typeof report.context.stack).toBe("string");
        });

        test("a non-expected ConsoleError still reports at error level — only the four expected outcomes are exempt", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const error = new EnvFileMissingError("/app/.env");

            const report = handler.report(error, captured.context);

            expect(report.isSuppressed).toBe(false);
            expect(report.level).toBe("error");
            expect(report.message).toBe(error.message);
        });

        test("a thrown non-Error value reports its String(...) form with no stack key", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const report = handler.report("boom", captured.context);

            expect(report.isSuppressed).toBe(false);
            expect(report.level).toBe("error");
            expect(report.message).toBe("boom");
            expect("stack" in report.context).toBe(false);
        });

        test("a thrown value String(...) cannot convert is reported and rendered by its built-in description, never throwing", () => {
            // Regression: report() and render() called String() on it, so the
            // handler that should have answered the failure threw instead.
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();

            const report = handler.report(Object.create(null), captured.context);
            const exitCode = handler.render(Object.create(null), captured.context);

            expect(report.message).toBe("[object Object] (its own text could not be read)");
            expect(exitCode).toBe(ExitCode.Failure);
            expect(captured.stderr()).toBe("[object Object] (its own text could not be read)\n");
        });

        test("an Error whose message and stack getters throw is reported by its built-in description, with no stack, never throwing", () => {
            const handler = new DefaultConsoleExceptionHandler();
            const captured = createCapturedContext();
            const error = new Error("unreadable");

            for (const field of ["message", "stack"])
            {
                Object.defineProperty(error, field, {
                    get: function(): string
                    {
                        throw new Error(`${field} getter refused`);
                    },
                });
            }

            const report = handler.report(error, captured.context);

            expect(report.message).toBe("[object Error] (its own text could not be read)");
            expect("stack" in report.context).toBe(false);
        });
    });
});
