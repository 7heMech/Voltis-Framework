import { describe, expect, test } from "bun:test";

import { CommandContext } from "#voltis/modules/Console/CommandContext";
import { writeConsoleExceptionReport } from "#voltis/modules/Console/ExceptionHandling/writeConsoleExceptionReport";
import { Input } from "#voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "#voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import {
    getGlobalLogger,
    resetGlobalLogger,
    setGlobalLogger,
} from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { Application } from "#voltis/modules/System/Application";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

ensureTestLoggerBootstrapped();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function silentStream(): NodeJS.WriteStream
{
    return {
        isTTY: false,
        write: function (_chunk: string): boolean
        {
            return true;
        },
    } as unknown as NodeJS.WriteStream;
}

function makeContext(options?: {
    readonly commandName?: string;
    readonly booted?: boolean;
}): CommandContext
{
    const commandName = options?.commandName ?? "email:send";
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        { stdout: silentStream(), stderr: silentStream() }
    );

    return new CommandContext({
        commandName: commandName,
        basePath: "/tmp",
        input: new Input({ signature: defineSignature(commandName), values: {} }),
        io: io,
        // The writer only checks application presence — a structural
        // stand-in keeps the test unit-scoped on the booted tier.
        application: options?.booted === false ? null : ({} as Application),
        signalTrapRegistry: new SignalTrapRegistry(),
    });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("writeConsoleExceptionReport", () => {
    describe("suppressed report", () => {
        test("writes nothing when the report is suppressed, even on the booted tier", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(ExceptionReport.suppress(), makeContext());

                await flushTestLogger();
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("bootless tier (context.application === null)", () => {
        test("writes nothing — the stderr rendering IS the report on the bootless tier", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(
                    ExceptionReport.error("Build failed."),
                    makeContext({ booted: false })
                );

                await flushTestLogger();
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });

        test("never touches the logger at all — safe to call when no global logger exists", () => {
            // The bootless skip must short-circuit BEFORE log() is called:
            // with the global logger slot emptied, any logger interaction
            // would throw. Restore the previous logger afterwards so the
            // shared slot is not left broken for other tests.
            const previousLogger = getGlobalLogger();
            resetGlobalLogger();

            try
            {
                expect(() => writeConsoleExceptionReport(
                    ExceptionReport.error("Build failed."),
                    makeContext({ booted: false })
                )).not.toThrow();
            }
            finally
            {
                setGlobalLogger(previousLogger);
            }
        });
    });

    describe("log level mapping on the booted tier", () => {
        test("an error report writes at ERROR level on the Console channel", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(ExceptionReport.error("Sync exploded."), makeContext());

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.ERROR);
                expect(records[0]?.message).toBe("Sync exploded.");
                expect(records[0]?.channel).toBe("Console");
            }
            finally
            {
                installed.restore();
            }
        });

        test("a warn report writes at WARN level", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(ExceptionReport.warn("Degraded path."), makeContext());

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.WARN);
                expect(records[0]?.message).toBe("Degraded path.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("an info report writes at INFO level", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(ExceptionReport.info("Expected outcome."), makeContext());

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.INFO);
                expect(records[0]?.message).toBe("Expected outcome.");
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("command context enrichment", () => {
        test("every entry carries the invocation's command name so it can be traced", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(
                    ExceptionReport.error("Failed."),
                    makeContext({ commandName: "queue:work" })
                );

                await flushTestLogger();
                expect(installed.transport.records()[0]?.context.command).toBe("queue:work");
            }
            finally
            {
                installed.restore();
            }
        });

        test("merges the report's own context alongside the command name", async () => {
            const installed = installCapturingLogger();

            try
            {
                const report = ExceptionReport.error(
                    "Import failed.",
                    { file: "users.csv", row: 42 }
                );
                writeConsoleExceptionReport(report, makeContext({ commandName: "import:users" }));

                await flushTestLogger();
                const record = installed.transport.records()[0];
                expect(record?.context.command).toBe("import:users");
                expect(record?.context.file).toBe("users.csv");
                expect(record?.context.row).toBe(42);
            }
            finally
            {
                installed.restore();
            }
        });

        test("the command name is present even when the report has no custom context", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeConsoleExceptionReport(
                    ExceptionReport.warn("Degraded."),
                    makeContext({ commandName: "cache:clear" })
                );

                await flushTestLogger();
                expect(installed.transport.records()[0]?.context.command).toBe("cache:clear");
            }
            finally
            {
                installed.restore();
            }
        });
    });
});
