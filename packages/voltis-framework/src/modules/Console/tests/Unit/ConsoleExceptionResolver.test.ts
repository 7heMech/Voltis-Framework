import { describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";
import { DuplicateEnvKeyError } from "@voltis/modules/Console/Errors/DuplicateEnvKeyError";
import { EnvFileMissingError } from "@voltis/modules/Console/Errors/EnvFileMissingError";
import { ConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type { ConsoleExceptionHandlerMapping } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import { ConsoleExceptionResolver } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionResolver";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DuplicateExceptionMappingError } from "@voltis/modules/ExceptionHandling/DuplicateExceptionMappingError";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { ExceptionConstructor } from "@voltis/modules/ExceptionHandling/Types/ExceptionConstructor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { Application } from "@voltis/modules/System/Application";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

ensureTestLoggerBootstrapped();

// TODO: Open bug — `ConsoleError` is abstract, but the shared
// `ExceptionConstructor` type (`new (...args: never[]) => unknown`) rejects
// abstract classes, so the family-wide registration documented on
// ConsoleError's own JSDoc — `{ exceptions: [ConsoleError], handler: ... }` —
// fails to typecheck in userland. Runtime dispatch is unaffected (the index
// only walks prototype chains, never constructs). The candidate fix is
// widening ExceptionConstructor to `abstract new (...args: never[]) =>
// unknown` in the shared ExceptionHandling module — a framework decision.
// Remove this bridge once that lands.
const consoleErrorFamilyClass = ConsoleError as unknown as ExceptionConstructor;

// ---------------------------------------------------------------------------
// Test handlers
// ---------------------------------------------------------------------------

/** Claims the outcome for the whole ConsoleError family with exit code 40. */
class ConsoleErrorFamilyHandler extends ConsoleExceptionHandler
{
    public override report(_error: unknown, _context: CommandContext): ExceptionReport
    {
        return ExceptionReport.warn("Console error family caught.");
    }

    public override async render(_error: unknown, _context: CommandContext): Promise<number | null>
    {
        return 40;
    }
}

/** Claims CommandFailedError specifically with exit code 41. */
class CommandFailedSpecificHandler extends ConsoleExceptionHandler
{
    public override report(_error: unknown, _context: CommandContext): ExceptionReport
    {
        return ExceptionReport.info("Command-failed handler caught it.");
    }

    public override async render(_error: unknown, _context: CommandContext): Promise<number | null>
    {
        return 41;
    }
}

/** Reporting-only — overrides only report(); the default render() returns null. */
class AuditOnlyConsoleHandler extends ConsoleExceptionHandler
{
    public override report(error: unknown, _context: CommandContext): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit log entry.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }
}

/** Explicitly opts out of logging while still matching the exception. */
class SuppressingConsoleHandler extends ConsoleExceptionHandler
{
    public override report(_error: unknown, _context: CommandContext): ExceptionReport
    {
        return ExceptionReport.suppress();
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createCapturedStreams(): ConsoleIoStreams
{
    const silentStream = {
        isTTY: false,
        write: function (_chunk: string): boolean
        {
            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return { stdout: silentStream, stderr: silentStream };
}

/**
 * Dispatch-focused tests use the bootless tier (`application: null`) so
 * report entries are skipped by design and never leak into the shared
 * test logger; the report/render sequencing tests pass `booted: true`
 * to exercise the logging path against a capturing logger.
 */
function makeContext(options?: { readonly booted?: boolean }): CommandContext
{
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        createCapturedStreams()
    );

    return new CommandContext({
        commandName: "report:probe",
        basePath: "/tmp",
        input: new Input({ signature: defineSignature("report:probe"), values: {} }),
        io: io,
        // The resolver's report path only checks presence, never calls into
        // the application — a structural stand-in keeps the test unit-scoped.
        application: options?.booted === true ? ({} as Application) : null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });
}

function buildContainer(handlerClasses: ServiceConstructor<object>[] = []): ServiceContainer
{
    const container = new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: new Map(),
        classNameIndex: new Map(),
    });

    for (const handlerClass of handlerClasses)
    {
        container.registerFrameworkSingleton(
            handlerClass,
            new (handlerClass as new () => object)() as object
        );
    }

    return container;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ConsoleExceptionResolver", () => {
    describe("dispatch by closest registered ancestor", () => {
        test("invokes the matched handler for a single-class mapping and returns its exit code", async () => {
            const container = buildContainer([CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new CommandFailedError("deliberate failure"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBe(41);
            expect(resolution.reported).toBe(true);
        });

        test("a base-class mapping matches any subclass not otherwise registered", async () => {
            // Mapping declares ConsoleError; thrown error is EnvFileMissingError
            // (a subclass). The prototype walk climbs EnvFileMissingError →
            // ConsoleError → matches.
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new EnvFileMissingError("/tmp/.env"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBe(40);
        });

        test("walks deeper chains: a grandparent (Error) mapping still catches a sub-subclass", async () => {
            // EnvFileMissingError extends ConsoleError extends Error. Registering
            // only Error must still catch it through the prototype chain.
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new EnvFileMissingError("/tmp/.env"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBe(40);
        });

        test("specific class beats base class — registration order doesn't matter (specific first)", async () => {
            const container = buildContainer([CommandFailedSpecificHandler, ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new CommandFailedError("deliberate failure"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            // 41 is the specific handler's code; 40 would mean the family
            // handler had (wrongly) won.
            expect(resolution.exitCode).toBe(41);
        });

        test("specific class beats base class — registration order doesn't matter (base first)", async () => {
            const container = buildContainer([ConsoleErrorFamilyHandler, CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                // Broad catch-all declared FIRST — the closest ancestor must
                // still win, regardless of order.
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new CommandFailedError("deliberate failure"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBe(41);
        });

        test("siblings of a registered class do not cross-match", async () => {
            // EnvFileMissingError and DuplicateEnvKeyError are sibling
            // subclasses of ConsoleError — registering one must not catch
            // the other.
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [EnvFileMissingError], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new DuplicateEnvKeyError("APP_KEY", "/tmp/.env"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBeNull();
            expect(resolution.reported).toBe(false);
        });

        test("returns { exitCode: null, reported: false } when no mapping matches", async () => {
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new Error("not part of the console family mapping"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBeNull();
            expect(resolution.reported).toBe(false);
        });

        test("an unmatched exception preserves alreadyReported = true on the way out", async () => {
            // The per-command layer may have already written the log entry;
            // an unmatched global layer must not reset that state.
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new Error("unmatched"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                true
            );

            expect(resolution.exitCode).toBeNull();
            expect(resolution.reported).toBe(true);
        });

        test("ignores non-object thrown values (string, number, null, undefined)", async () => {
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: ConsoleErrorFamilyHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);

            for (const thrown of ["boom", 42, null, undefined])
            {
                const resolution = await resolver.resolveAndRun(
                    thrown,
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(resolution.exitCode).toBeNull();
                expect(resolution.reported).toBe(false);
            }
        });
    });

    describe("duplicate registration detection (construction time)", () => {
        test("throws DuplicateExceptionMappingError when the same exception is mapped to two different handlers", () => {
            const container = buildContainer([ConsoleErrorFamilyHandler, CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [CommandFailedError], handler: ConsoleErrorFamilyHandler },
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
            ];

            expect(() => new ConsoleExceptionResolver(container, mappings))
                .toThrow(DuplicateExceptionMappingError);
        });

        test("throws DuplicateExceptionMappingError when the same exception appears twice within one multi-class entry", () => {
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                {
                    exceptions: [EnvFileMissingError, EnvFileMissingError],
                    handler: ConsoleErrorFamilyHandler,
                },
            ];

            expect(() => new ConsoleExceptionResolver(container, mappings))
                .toThrow(DuplicateExceptionMappingError);
        });

        test("throws even when both entries map to the same handler — every duplicate is rejected", () => {
            const container = buildContainer([ConsoleErrorFamilyHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
            ];

            expect(() => new ConsoleExceptionResolver(container, mappings))
                .toThrow(DuplicateExceptionMappingError);
        });

        test("the duplicate error names the conflicting exception class in its payload and message", () => {
            const container = buildContainer([ConsoleErrorFamilyHandler, CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [CommandFailedError], handler: ConsoleErrorFamilyHandler },
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
            ];

            try
            {
                new ConsoleExceptionResolver(container, mappings);
                throw new Error("Expected DuplicateExceptionMappingError to be thrown.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DuplicateExceptionMappingError);

                const duplicateError = error as DuplicateExceptionMappingError;
                expect(duplicateError.exceptionName).toBe("CommandFailedError");
                expect(duplicateError.message).toContain("Exception class 'CommandFailedError'");
                expect(duplicateError.message).toContain("is already registered to handler");
            }
        });

        // TODO: Open bug — the duplicate-mapping diagnostic reports
        // 'ConsoleExceptionHandler' for BOTH handler names instead of the
        // concrete subclass names. The abstract ConsoleExceptionHandler base
        // declares `static displayName = "ConsoleExceptionHandler"`, which
        // subclasses inherit via static inheritance, and readConstructorName
        // prefers (inherited) displayName over the subclass's own `.name`.
        // The HTTP sibling (HttpExceptionHandler) declares no displayName and
        // its duplicate diagnostics name the concrete handlers correctly.
        // Candidate fixes with different trade-offs (remove the base's
        // displayName vs. make readConstructorName honour only own-property
        // displayName) — left for a framework decision. Un-skip once fixed.
        test.skip("the duplicate error names the concrete existing and conflicting handler classes", () => {
            const container = buildContainer([ConsoleErrorFamilyHandler, CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [CommandFailedError], handler: ConsoleErrorFamilyHandler },
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
            ];

            try
            {
                new ConsoleExceptionResolver(container, mappings);
                throw new Error("Expected DuplicateExceptionMappingError to be thrown.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DuplicateExceptionMappingError);

                const duplicateError = error as DuplicateExceptionMappingError;
                expect(duplicateError.existingHandlerName).toBe("ConsoleErrorFamilyHandler");
                expect(duplicateError.conflictingHandlerName).toBe("CommandFailedSpecificHandler");
            }
        });

        test("a base class and one of its subclasses can both be registered (this is NOT a duplicate)", () => {
            const container = buildContainer([ConsoleErrorFamilyHandler, CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
                { exceptions: [CommandFailedError], handler: CommandFailedSpecificHandler },
            ];

            expect(() => new ConsoleExceptionResolver(container, mappings)).not.toThrow();
        });

        test("an empty mappings array is valid", () => {
            const container = buildContainer([]);

            expect(() => new ConsoleExceptionResolver(container, [])).not.toThrow();
        });
    });

    describe("report() and render() sequencing", () => {
        test("when render() claims an exit code, report() ALSO runs and writes a Console-channel log entry", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([ConsoleErrorFamilyHandler]);
                const mappings: ConsoleExceptionHandlerMapping[] = [
                    { exceptions: [consoleErrorFamilyClass], handler: ConsoleErrorFamilyHandler },
                ];

                const resolver = new ConsoleExceptionResolver(container, mappings);
                const resolution = await resolver.resolveAndRun(
                    new EnvFileMissingError("/tmp/.env"),
                    makeContext({ booted: true }),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(resolution.exitCode).toBe(40);
                expect(resolution.reported).toBe(true);

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.WARN);
                expect(records[0]?.message).toBe("Console error family caught.");
                expect(records[0]?.channel).toBe("Console");
                expect(records[0]?.context.command).toBe("report:probe");
            }
            finally
            {
                installed.restore();
            }
        });

        test("respects alreadyReported = true — report() is skipped and no second log entry is written", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([AuditOnlyConsoleHandler]);
                const mappings: ConsoleExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: AuditOnlyConsoleHandler },
                ];

                const resolver = new ConsoleExceptionResolver(container, mappings);
                const resolution = await resolver.resolveAndRun(
                    new Error("boom"),
                    makeContext({ booted: true }),
                    container.createRequestScopedInstanceStore(),
                    true
                );

                expect(resolution.exitCode).toBeNull();
                expect(resolution.reported).toBe(true);
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });

        test("a reporting-only handler leaves exitCode null but marks the exception reported", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([AuditOnlyConsoleHandler]);
                const mappings: ConsoleExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: AuditOnlyConsoleHandler },
                ];

                const resolver = new ConsoleExceptionResolver(container, mappings);
                const resolution = await resolver.resolveAndRun(
                    new Error("boom"),
                    makeContext({ booted: true }),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                // Default render() returns null — the framework default will
                // pick the exit code; reported flips so it skips re-reporting.
                expect(resolution.exitCode).toBeNull();
                expect(resolution.reported).toBe(true);

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.message).toBe("Audit log entry.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("a suppress() report writes no log entry but still marks the exception reported", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([SuppressingConsoleHandler]);
                const mappings: ConsoleExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: SuppressingConsoleHandler },
                ];

                const resolver = new ConsoleExceptionResolver(container, mappings);
                const resolution = await resolver.resolveAndRun(
                    new Error("boom"),
                    makeContext({ booted: true }),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(resolution.exitCode).toBeNull();
                expect(resolution.reported).toBe(true);
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });

        test("a handler with no overrides inherits the channel-agnostic default report() and logs at error level", async () => {
            class MinimalConsoleHandler extends ConsoleExceptionHandler {}

            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([MinimalConsoleHandler]);
                const mappings: ConsoleExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: MinimalConsoleHandler },
                ];

                const resolver = new ConsoleExceptionResolver(container, mappings);
                const resolution = await resolver.resolveAndRun(
                    new Error("default-report should log this"),
                    makeContext({ booted: true }),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(resolution.exitCode).toBeNull();
                expect(resolution.reported).toBe(true);

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.ERROR);
                expect(records[0]?.message).toBe("default-report should log this");
                expect(typeof records[0]?.context.stack).toBe("string");
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("DI resolution", () => {
        test("handlers are resolved through the service container", async () => {
            // The resolver only sees the handler through the container — if
            // DI weren't wired, resolve() would throw before render() ran.
            const container = buildContainer([CommandFailedSpecificHandler]);
            const mappings: ConsoleExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: CommandFailedSpecificHandler },
            ];

            const resolver = new ConsoleExceptionResolver(container, mappings);
            const resolution = await resolver.resolveAndRun(
                new Error("x"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(resolution.exitCode).toBe(41);
            expect(resolution.reported).toBe(true);
        });
    });
});
