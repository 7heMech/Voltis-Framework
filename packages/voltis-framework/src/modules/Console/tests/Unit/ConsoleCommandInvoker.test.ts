import { describe, expect, test } from "bun:test";

import { Command } from "#voltis/modules/Console/Command";
import { InvalidExitCodeError } from "#voltis/modules/Console/Errors/InvalidExitCodeError";
import { CommandContext } from "#voltis/modules/Console/CommandContext";
import { ConsoleExceptionHandler } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import { Input } from "#voltis/modules/Console/Input/Input";
import {
    ConsoleCommandInvoker,
    type ConsoleCommandInvocationOptions,
} from "#voltis/modules/Console/Invocation/ConsoleCommandInvoker";
import { SignalTrapRegistry } from "#voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import type { ParsedArgumentValues } from "#voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature, type AnyCommandSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import type { CommandClass } from "#voltis/modules/Console/Types/CommandClass";
import { CommandValidation } from "#voltis/modules/Console/Validation/CommandValidation";
import { ScopeOutcomeRecorder } from "#voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * A per-test invocation world: one captured `ConsoleIo`, one `Input`,
 * one `CommandContext` (bootless by default — `application: null`,
 * no container), one outcome recorder, and an `invoke` that fills in
 * every invoker option with overridable defaults.
 */
type InvocationHarness = {
    readonly input: Input;
    readonly io: ConsoleIo;
    readonly context: CommandContext;
    readonly scopeOutcomeRecorder: ScopeOutcomeRecorder;
    readonly stdout: () => string;
    readonly stderr: () => string;
    readonly invoke: (
        commandClass: CommandClass,
        overrides?: Partial<ConsoleCommandInvocationOptions>
    ) => Promise<number>;
};

function createInvocationHarness(values: ParsedArgumentValues = {}): InvocationHarness
{
    const captured = CapturedConsoleStreams.create();
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );
    const harnessSignature: AnyCommandSignature = defineSignature("test:run");
    const input = new Input({ signature: harnessSignature, values: values });
    const context = new CommandContext({
        commandName: "test:run",
        basePath: "/tmp",
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });
    const invoker = new ConsoleCommandInvoker();
    const scopeOutcomeRecorder = new ScopeOutcomeRecorder();

    return {
        input: input,
        io: io,
        context: context,
        scopeOutcomeRecorder: scopeOutcomeRecorder,
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
        invoke: (commandClass, overrides) => invoker.invoke({
            commandClass: commandClass,
            createInstance: () => new commandClass(),
            input: input,
            context: context,
            serviceContainer: null,
            requestScopedInstanceStore: null,
            scopeOutcomeRecorder: scopeOutcomeRecorder,
            ...overrides,
        }),
    };
}

function createContainerBackedOverrides(): Pick<
    ConsoleCommandInvocationOptions,
    "serviceContainer" | "requestScopedInstanceStore"
>
{
    const serviceContainer = createTestServiceContainer();

    return {
        serviceContainer: serviceContainer,
        requestScopedInstanceStore: serviceContainer.createRequestScopedInstanceStore(),
    };
}

type SettledInvocation =
    | { readonly resolved: true; readonly exitCode: number }
    | { readonly resolved: false; readonly thrown: unknown };

function settleInvocation(invocation: Promise<number>): Promise<SettledInvocation>
{
    return invocation.then(
        (exitCode) => ({ resolved: true as const, exitCode: exitCode }),
        (thrown) => ({ resolved: false as const, thrown: thrown })
    );
}

class RetriesLimitValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            retries: v.number().required().min(0).max(10),
        });
    }
}

describe("ConsoleCommandInvoker", () => {
    describe("exit-code normalisation", () => {
        for (const exitValue of [0, 1, 2, 130])
        {
            test(`a synchronous handle() returning ${exitValue} passes through unchanged`, async () => {
                const harness = createInvocationHarness();

                class FixedExitCommand extends Command
                {
                    public static readonly signature = defineSignature("test:exit");

                    public handle(): number
                    {
                        return exitValue;
                    }
                }

                expect(await harness.invoke(FixedExitCommand)).toBe(exitValue);
            });
        }

        for (const exitValue of [0, 130])
        {
            test(`an async handle() resolving to ${exitValue} passes through unchanged`, async () => {
                const harness = createInvocationHarness();

                class AsyncFixedExitCommand extends Command
                {
                    public static readonly signature = defineSignature("test:exit");

                    public async handle(): Promise<number>
                    {
                        return exitValue;
                    }
                }

                expect(await harness.invoke(AsyncFixedExitCommand)).toBe(exitValue);
            });
        }

        test("a synchronous handle() returning nothing normalises to exit code 0", async () => {
            const harness = createInvocationHarness();

            class VoidCommand extends Command
            {
                public static readonly signature = defineSignature("test:void");

                public handle(): void
                {
                }
            }

            expect(await harness.invoke(VoidCommand)).toBe(0);
        });

        test("an async handle() resolving to nothing normalises to exit code 0", async () => {
            const harness = createInvocationHarness();

            class AsyncVoidCommand extends Command
            {
                public static readonly signature = defineSignature("test:void");

                public async handle(): Promise<void>
                {
                }
            }

            expect(await harness.invoke(AsyncVoidCommand)).toBe(0);
        });

        test("out-of-range and non-integer exit codes are rejected — the POSIX exit byte would truncate them into lies", async () => {
            // process.exit(256) reports 0 — a failure silently becoming
            // success. NaN, fractions, and negatives are equally
            // unrepresentable in the single exit-status byte.
            const harness = createInvocationHarness();
            const invalidNumericReturns = [256, -5, 3.5, Number.NaN];

            for (const numericReturn of invalidNumericReturns)
            {
                class OutOfRangeCommand extends Command
                {
                    public static override readonly displayName: string = "OutOfRangeCommand";

                    public static readonly signature = defineSignature("test:out-of-range");

                    public handle(): number
                    {
                        return numericReturn;
                    }
                }

                const outcome = await settleInvocation(harness.invoke(OutOfRangeCommand));

                expect(outcome.resolved).toBe(false);

                if (outcome.resolved === true)
                {
                    throw new Error("unreachable");
                }

                expect(outcome.thrown).toBeInstanceOf(InvalidExitCodeError);
                expect((outcome.thrown as Error).message).toContain("exit codes must be integers from 0 to 255");
                expect((outcome.thrown as Error).message).toContain(`(${numericReturn})`);
            }
        });

        test("the range boundaries pass — 0, the 130 cancellation convention, and 255 are all valid returns", async () => {
            const harness = createInvocationHarness();
            const validReturns = [0, 130, 255];

            for (const validReturn of validReturns)
            {
                class BoundaryCommand extends Command
                {
                    public static readonly signature = defineSignature("test:boundary");

                    public handle(): number
                    {
                        return validReturn;
                    }
                }

                expect(await harness.invoke(BoundaryCommand)).toBe(validReturn);
            }
        });

        test("a handle() returning a string is rejected with the exit-code contract error naming the command and the received type", async () => {
            const harness = createInvocationHarness();

            class StringExitCommand extends Command
            {
                public static override readonly displayName: string = "StringExitCommand";

                public static readonly signature = defineSignature("test:string");

                public handle(): number
                {
                    // Deliberately lies about its return type — the exact
                    // runtime bug normaliseExitCode exists to catch.
                    return "0" as unknown as number;
                }
            }

            const outcome = await settleInvocation(harness.invoke(StringExitCommand));

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBeInstanceOf(InvalidExitCodeError);
            expect((outcome.thrown as Error).message).toContain(
                "Command 'StringExitCommand.handle()' must return an exit code number or nothing (success)."
            );
            expect((outcome.thrown as Error).message).toContain("Received 'string' instead.");
        });

        test("a handle() returning a boolean is rejected — `return true` is not a success code", async () => {
            const harness = createInvocationHarness();

            class BooleanExitCommand extends Command
            {
                public static readonly signature = defineSignature("test:boolean");

                public handle(): number
                {
                    // Deliberately mistyped at runtime — see StringExitCommand.
                    return true as unknown as number;
                }
            }

            const outcome = await settleInvocation(harness.invoke(BooleanExitCommand));

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect((outcome.thrown as Error).message).toContain("Received 'boolean' instead.");
        });

        test("a handle() returning null is rejected as 'object' — only undefined means success-by-omission", async () => {
            // typeof null === "object" is pinned deliberately: null is
            // not part of the return contract and must fail loud rather
            // than alias to 0.
            const harness = createInvocationHarness();

            class NullExitCommand extends Command
            {
                public static readonly signature = defineSignature("test:null");

                public handle(): number
                {
                    // Deliberately mistyped at runtime — see StringExitCommand.
                    return null as unknown as number;
                }
            }

            const outcome = await settleInvocation(harness.invoke(NullExitCommand));

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect((outcome.thrown as Error).message).toContain("Received 'object' instead.");
        });
    });

    describe("console context binding (this.io / this.context)", () => {
        test("handle() can immediately use this.io and this.context — both are bound to the invocation's instances before it runs", async () => {
            const harness = createInvocationHarness();

            class IoReportingCommand extends Command
            {
                public static readonly signature = defineSignature("test:io");

                public static observedIo: ConsoleIo | null = null;
                public static observedContext: CommandContext | null = null;

                public handle(): void
                {
                    IoReportingCommand.observedIo = this.io;
                    IoReportingCommand.observedContext = this.context;
                    this.io.line(`io bound for ${this.context.commandName}`);
                }
            }

            const exitCode = await harness.invoke(IoReportingCommand);

            expect(exitCode).toBe(0);
            expect(harness.stdout()).toContain("io bound for test:run");
            expect(IoReportingCommand.observedIo).toBe(harness.io);
            expect(IoReportingCommand.observedContext).toBe(harness.context);
        });
    });

    describe("declared static validation", () => {
        test("a failing declared validation stops handle() from ever running, and the rejection is the validator's ValidationException (not a generic error)", async () => {
            const harness = createInvocationHarness({ retries: "not-a-number" });

            class ValidatedNeverRunsCommand extends Command
            {
                public static readonly signature = defineSignature("test:validated");

                public static override readonly validation = RetriesLimitValidation;

                public static handleRan = false;

                public handle(): void
                {
                    ValidatedNeverRunsCommand.handleRan = true;
                }
            }

            const outcome = await settleInvocation(harness.invoke(ValidatedNeverRunsCommand));

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBeInstanceOf(ValidationException);
            expect((outcome.thrown as ValidationException).errors["retries"]).toEqual([
                "The retries field must be a number.",
            ]);
            expect(ValidatedNeverRunsCommand.handleRan).toBe(false);
        });

        test("this.io and this.context are already bound when declared validation rejects — binding precedes validation", async () => {
            const harness = createInvocationHarness({ retries: "not-a-number" });

            class BoundBeforeValidationCommand extends Command
            {
                public static readonly signature = defineSignature("test:validated");

                public static override readonly validation = RetriesLimitValidation;

                public handle(): void
                {
                }
            }

            let constructedCommand: BoundBeforeValidationCommand | null = null;

            const outcome = await settleInvocation(harness.invoke(BoundBeforeValidationCommand, {
                createInstance: () => {
                    const instance = new BoundBeforeValidationCommand();
                    constructedCommand = instance;

                    return instance;
                },
            }));

            expect(outcome.resolved).toBe(false);

            if (constructedCommand === null)
            {
                throw new Error("createInstance never ran — the invoker must construct the command first");
            }

            const boundFields = constructedCommand as unknown as {
                io: ConsoleIo | undefined;
                context: CommandContext | undefined;
            };

            expect(boundFields.io).toBe(harness.io);
            expect(boundFields.context).toBe(harness.context);
        });

        test("a passing declared validation lets handle() run normally", async () => {
            const harness = createInvocationHarness({ retries: "3" });

            class ValidatedRunsCommand extends Command
            {
                public static readonly signature = defineSignature("test:validated");

                public static override readonly validation = RetriesLimitValidation;

                public static handleRan = false;

                public handle(): number
                {
                    ValidatedRunsCommand.handleRan = true;

                    return 0;
                }
            }

            const exitCode = await harness.invoke(ValidatedRunsCommand);

            expect(exitCode).toBe(0);
            expect(ValidatedRunsCommand.handleRan).toBe(true);
        });

        test("a ValidationException from declared validation routes through the per-command exception handler chain, exactly like one thrown inside handle()", async () => {
            const harness = createInvocationHarness({ retries: "not-a-number" });

            class ValidationClaimingHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "ValidationClaimingHandler";

                public override report(_error: unknown, _context: CommandContext): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(error: unknown, _context: CommandContext): Promise<number | null>
                {
                    return error instanceof ValidationException ? 42 : null;
                }
            }

            class ValidatedHandledCommand extends Command
            {
                public static readonly signature = defineSignature("test:validated");

                public static override readonly validation = RetriesLimitValidation;

                public static override readonly exceptionHandler = ValidationClaimingHandler;

                public static handleRan = false;

                public handle(): void
                {
                    ValidatedHandledCommand.handleRan = true;
                }
            }

            const exitCode = await harness.invoke(ValidatedHandledCommand, createContainerBackedOverrides());

            expect(exitCode).toBe(42);
            expect(ValidatedHandledCommand.handleRan).toBe(false);
        });
    });

    describe("handle() argument resolution", () => {
        test("the bootless tier (no container) passes exactly [input, context] to handle()", async () => {
            const harness = createInvocationHarness();

            class ArgumentRecordingCommand extends Command
            {
                public static readonly signature = defineSignature("test:arguments");

                public static received: readonly unknown[] | null = null;

                public handle(...handleArguments: readonly unknown[]): number
                {
                    ArgumentRecordingCommand.received = handleArguments;

                    return 0;
                }
            }

            await harness.invoke(ArgumentRecordingCommand);

            expect(ArgumentRecordingCommand.received).not.toBeNull();
            expect(ArgumentRecordingCommand.received?.length).toBe(2);
            expect(ArgumentRecordingCommand.received?.[0]).toBe(harness.input);
            expect(ArgumentRecordingCommand.received?.[1]).toBe(harness.context);
        });

        test("a container-backed command with no class metadata falls back to [input, context] — never an empty argument list", async () => {
            // Dropping to an empty list here would silently strand every
            // command that expects its input; the fallback pair is the
            // load-bearing behaviour this test pins.
            const harness = createInvocationHarness();

            class UnscannedCommand extends Command
            {
                public static readonly signature = defineSignature("test:unscanned");

                public static received: readonly unknown[] | null = null;

                public handle(...handleArguments: readonly unknown[]): number
                {
                    UnscannedCommand.received = handleArguments;

                    return 0;
                }
            }

            await harness.invoke(UnscannedCommand, createContainerBackedOverrides());

            expect(UnscannedCommand.received?.length).toBe(2);
            expect(UnscannedCommand.received?.[0]).toBe(harness.input);
            expect(UnscannedCommand.received?.[1]).toBe(harness.context);
        });

        test("class metadata without a handle() entry (e.g. handle inherited from an unscanned base) falls back to [input, context]", async () => {
            const harness = createInvocationHarness();

            class InheritedHandleProbeCommand extends Command
            {
                public static readonly signature = defineSignature("test:inherited");

                public static received: readonly unknown[] | null = null;

                public handle(...handleArguments: readonly unknown[]): number
                {
                    InheritedHandleProbeCommand.received = handleArguments;

                    return 0;
                }
            }

            // Metadata exists for the class but records no method
            // parameters at all — the resolver signals that with null
            // and the invoker must apply the framework pair.
            const classMetadata = createTestClassMetadata({
                className: "InheritedHandleProbeCommand",
                classKey: "modules/Probe/InheritedHandleProbeCommand.ts#InheritedHandleProbeCommand",
                filePath: "modules/Probe/InheritedHandleProbeCommand.ts",
            });
            const serviceContainer = createTestServiceContainerWith({ classMetadataEntries: [classMetadata] });

            await harness.invoke(InheritedHandleProbeCommand, {
                serviceContainer: serviceContainer,
                requestScopedInstanceStore: serviceContainer.createRequestScopedInstanceStore(),
            });

            expect(InheritedHandleProbeCommand.received?.length).toBe(2);
            expect(InheritedHandleProbeCommand.received?.[0]).toBe(harness.input);
            expect(InheritedHandleProbeCommand.received?.[1]).toBe(harness.context);
        });

        test("with handle() metadata, Input / CommandContext / ConsoleIo are provided by declared type name in whatever order they appear", async () => {
            const harness = createInvocationHarness();

            class ScrambledParameterCommand extends Command
            {
                public static readonly signature = defineSignature("test:scrambled");

                public static received: readonly unknown[] | null = null;

                public handle(...handleArguments: readonly unknown[]): number
                {
                    ScrambledParameterCommand.received = handleArguments;

                    return 0;
                }
            }

            // Deliberately scrambled declaration order (io, context,
            // input) — a positional provider would hand back the wrong
            // instances; matching must ride on the declared type names.
            const classMetadata = createTestClassMetadata({
                className: "ScrambledParameterCommand",
                classKey: "modules/Probe/ScrambledParameterCommand.ts#ScrambledParameterCommand",
                filePath: "modules/Probe/ScrambledParameterCommand.ts",
                methodParameters: new Map([
                    ["handle", [
                        createTestParameterMetadata({ name: "io", declaredTypeName: "ConsoleIo" }),
                        createTestParameterMetadata({ name: "context", declaredTypeName: "CommandContext" }),
                        createTestParameterMetadata({ name: "input", declaredTypeName: "Input" }),
                    ]],
                ]),
            });
            const serviceContainer = createTestServiceContainerWith({ classMetadataEntries: [classMetadata] });

            await harness.invoke(ScrambledParameterCommand, {
                serviceContainer: serviceContainer,
                requestScopedInstanceStore: serviceContainer.createRequestScopedInstanceStore(),
            });

            expect(ScrambledParameterCommand.received?.length).toBe(3);
            expect(ScrambledParameterCommand.received?.[0]).toBe(harness.io);
            expect(ScrambledParameterCommand.received?.[1]).toBe(harness.context);
            expect(ScrambledParameterCommand.received?.[2]).toBe(harness.input);
        });
    });

    describe("per-command exception handler choreography", () => {
        test("a handler whose render() returns an exit code claims the outcome — report() runs first, then render(), both seeing the original error, and the scope is recorded as failed because the command threw", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("report generation exploded");
            const handlerEvents: string[] = [];
            const seenErrors: unknown[] = [];

            class ClaimingHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "ClaimingHandler";

                public override report(error: unknown, _context: CommandContext): ExceptionReport
                {
                    handlerEvents.push("report");
                    seenErrors.push(error);

                    return ExceptionReport.suppress();
                }

                public override async render(error: unknown, _context: CommandContext): Promise<number | null>
                {
                    handlerEvents.push("render");
                    seenErrors.push(error);

                    return 7;
                }
            }

            class ThrowingCommand extends Command
            {
                public static readonly signature = defineSignature("test:throws");

                public static override readonly exceptionHandler = ClaimingHandler;

                public handle(): void
                {
                    throw originalError;
                }
            }

            const exitCode = await harness.invoke(ThrowingCommand, createContainerBackedOverrides());

            expect(exitCode).toBe(7);
            expect(handlerEvents).toEqual(["report", "render"]);
            expect(seenErrors[0]).toBe(originalError);
            expect(seenErrors[1]).toBe(originalError);

            // The kernel never sees a throw the handler rendered, so the
            // invoker is the one place that can record it.
            expect(harness.scopeOutcomeRecorder.outcome).toEqual({ outcome: "failed", reason: "threw" });
        });

        test("render() returning 0 still claims the outcome — zero is a valid handler exit code, not a pass-through, and the scope still failed because the command threw", async () => {
            const harness = createInvocationHarness();

            class ZeroClaimingHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "ZeroClaimingHandler";

                public override report(_error: unknown, _context: CommandContext): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, _context: CommandContext): Promise<number | null>
                {
                    return 0;
                }
            }

            class RecoverableCommand extends Command
            {
                public static readonly signature = defineSignature("test:recoverable");

                public static override readonly exceptionHandler = ZeroClaimingHandler;

                public handle(): void
                {
                    throw new Error("recoverable failure");
                }
            }

            expect(await harness.invoke(RecoverableCommand, createContainerBackedOverrides())).toBe(0);
            expect(harness.scopeOutcomeRecorder.outcome).toEqual({ outcome: "failed", reason: "threw" });
        });

        test("render() returning null escalates the original error wrapped in AlreadyReportedError — reported once, rendered by a later layer", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("nobody rendered me");

            class ReportingOnlyHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "ReportingOnlyHandler";

                public override report(_error: unknown, _context: CommandContext): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }
            }

            class UnrenderedCommand extends Command
            {
                public static readonly signature = defineSignature("test:unrendered");

                public static override readonly exceptionHandler = ReportingOnlyHandler;

                public handle(): void
                {
                    throw originalError;
                }
            }

            const outcome = await settleInvocation(
                harness.invoke(UnrenderedCommand, createContainerBackedOverrides())
            );

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBeInstanceOf(AlreadyReportedError);
            expect((outcome.thrown as AlreadyReportedError).original).toBe(originalError);

            // The escalated throw reaches the kernel, whose catch records
            // it; the invoker records only the throws it rendered.
            expect(harness.scopeOutcomeRecorder.outcome).toEqual({ outcome: "completed" });
        });

        test("a render() crash after a successful report() escalates the ORIGINAL error wrapped in AlreadyReportedError — the handler's own crash never replaces it", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("the real failure");

            class CrashingRenderHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "CrashingRenderHandler";

                public override report(_error: unknown, _context: CommandContext): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, _context: CommandContext): Promise<number | null>
                {
                    throw new Error("render blew up");
                }
            }

            class RenderCrashCommand extends Command
            {
                public static readonly signature = defineSignature("test:render-crash");

                public static override readonly exceptionHandler = CrashingRenderHandler;

                public handle(): void
                {
                    throw originalError;
                }
            }

            const outcome = await settleInvocation(
                harness.invoke(RenderCrashCommand, createContainerBackedOverrides())
            );

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBeInstanceOf(AlreadyReportedError);
            expect((outcome.thrown as AlreadyReportedError).original).toBe(originalError);

            // Bootless context (application null): the crash surfaces on
            // stderr rather than through the logging pipeline.
            expect(harness.stderr()).toContain("Per-command exception handler 'CrashingRenderHandler' crashed");
            expect(harness.stderr()).toContain("render blew up");
            expect(harness.stderr()).toContain("escalating the original exception");
        });

        test("a report() crash escalates the original error RAW — nothing was logged, so downstream layers must still report it", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("the real failure");

            class CrashingReportHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "CrashingReportHandler";

                public override report(_error: unknown, _context: CommandContext): ExceptionReport
                {
                    throw new Error("report blew up");
                }
            }

            class ReportCrashCommand extends Command
            {
                public static readonly signature = defineSignature("test:report-crash");

                public static override readonly exceptionHandler = CrashingReportHandler;

                public handle(): void
                {
                    throw originalError;
                }
            }

            const outcome = await settleInvocation(
                harness.invoke(ReportCrashCommand, createContainerBackedOverrides())
            );

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBe(originalError);
            expect(harness.stderr()).toContain("Per-command exception handler 'CrashingReportHandler' crashed");
            expect(harness.stderr()).toContain("report blew up");
        });

        test("a handler whose construction crashes escalates the original error raw, with the crash surfaced on stderr", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("the real failure");

            class UnconstructableHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "UnconstructableHandler";

                public constructor()
                {
                    super();
                    throw new Error("handler constructor exploded");
                }
            }

            class ResolutionCrashCommand extends Command
            {
                public static readonly signature = defineSignature("test:resolution-crash");

                public static override readonly exceptionHandler = UnconstructableHandler;

                public handle(): void
                {
                    throw originalError;
                }
            }

            const outcome = await settleInvocation(
                harness.invoke(ResolutionCrashCommand, createContainerBackedOverrides())
            );

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBe(originalError);
            expect(harness.stderr()).toContain("Per-command exception handler 'UnconstructableHandler' crashed");
            expect(harness.stderr()).toContain("handler constructor exploded");
        });

        test("with no per-command handler declared, the exception propagates unchanged to the caller", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("unhandled failure");

            class UnhandledCommand extends Command
            {
                public static readonly signature = defineSignature("test:unhandled");

                public handle(): void
                {
                    throw originalError;
                }
            }

            const outcome = await settleInvocation(
                harness.invoke(UnhandledCommand, createContainerBackedOverrides())
            );

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBe(originalError);
        });

        test("a declared handler is ignored on the bootless tier (no container to resolve it) — the error propagates raw and the handler is never constructed", async () => {
            const harness = createInvocationHarness();
            const originalError = new Error("bootless failure");

            class NeverResolvedHandler extends ConsoleExceptionHandler
            {
                public static override readonly displayName: string = "NeverResolvedHandler";

                public static constructedCount = 0;

                public constructor()
                {
                    super();
                    NeverResolvedHandler.constructedCount += 1;
                }
            }

            class BootlessHandledCommand extends Command
            {
                public static readonly signature = defineSignature("test:bootless");

                public static override readonly exceptionHandler = NeverResolvedHandler;

                public handle(): void
                {
                    throw originalError;
                }
            }

            const outcome = await settleInvocation(harness.invoke(BootlessHandledCommand));

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBe(originalError);
            expect(NeverResolvedHandler.constructedCount).toBe(0);
        });
    });

    describe("signal trap disposal (the invoker's finally guarantee)", () => {
        test("listeners trapped during handle() are removed once a successful invocation settles", async () => {
            const harness = createInvocationHarness();
            const baselineListenerCount = process.listenerCount("SIGUSR2");

            class TrapAndSucceedCommand extends Command
            {
                public static readonly signature = defineSignature("test:trap");

                public static listenerCountWhileRunning: number | null = null;

                public handle(): number
                {
                    this.trap("SIGUSR2", () => {});
                    TrapAndSucceedCommand.listenerCountWhileRunning = process.listenerCount("SIGUSR2");

                    return 0;
                }
            }

            const exitCode = await harness.invoke(TrapAndSucceedCommand);

            expect(exitCode).toBe(0);
            expect(TrapAndSucceedCommand.listenerCountWhileRunning).toBe(baselineListenerCount + 1);
            expect(process.listenerCount("SIGUSR2")).toBe(baselineListenerCount);
        });

        test("listeners are removed even when handle() throws — disposal rides the finally block, not the success path", async () => {
            const harness = createInvocationHarness();
            const baselineListenerCount = process.listenerCount("SIGUSR2");
            const originalError = new Error("failed mid-trap");

            class TrapAndThrowCommand extends Command
            {
                public static readonly signature = defineSignature("test:trap-throw");

                public static listenerCountWhileRunning: number | null = null;

                public handle(): void
                {
                    this.trap("SIGUSR2", () => {});
                    TrapAndThrowCommand.listenerCountWhileRunning = process.listenerCount("SIGUSR2");

                    throw originalError;
                }
            }

            const outcome = await settleInvocation(harness.invoke(TrapAndThrowCommand));

            expect(outcome.resolved).toBe(false);

            if (outcome.resolved === true)
            {
                throw new Error("unreachable");
            }

            expect(outcome.thrown).toBe(originalError);
            expect(TrapAndThrowCommand.listenerCountWhileRunning).toBe(baselineListenerCount + 1);
            expect(process.listenerCount("SIGUSR2")).toBe(baselineListenerCount);
        });
    });
});
