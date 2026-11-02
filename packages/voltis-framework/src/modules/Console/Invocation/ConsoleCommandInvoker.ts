import type { Command } from "@voltis/modules/Console/Command";
import type { CommandContext } from "@voltis/modules/Console/CommandContext";
import { InvalidExitCodeError } from "@voltis/modules/Console/Errors/InvalidExitCodeError";
import type { ConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import { writeConsoleExceptionReport } from "@voltis/modules/Console/ExceptionHandling/writeConsoleExceptionReport";
import type { Input } from "@voltis/modules/Console/Input/Input";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ScopeOutcomeRecorder } from "@voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import { AlreadyReportedError } from "@voltis/modules/ExceptionHandling/AlreadyReportedError";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { log } from "@voltis/modules/Logging/Helpers/log";

const frameworkProvidedTypeNames: ReadonlySet<string> = new Set(["Input", "CommandContext", "ConsoleIo"]);

export type ConsoleCommandInvocationOptions = {
    readonly commandClass: CommandClass;
    /**
     * How the instance comes to exist: the container (userland
     * commands, constructor DI via the dependency map) or an explicit
     * registry factory (framework commands). The invoker stays
     * agnostic; it threads the per-invocation scoped store through so
     * container-constructed commands honour request-scoped lifetimes.
     */
    readonly createInstance: (
        requestScopedInstanceStore: RequestScopedInstanceStore | null
    ) => Promise<Command> | Command;
    readonly input: Input;
    readonly context: CommandContext;
    /** `null` on the bootless tier — handle() then receives `[input, context]`. */
    readonly serviceContainer: ServiceContainer | null;
    readonly requestScopedInstanceStore: RequestScopedInstanceStore | null;
    /**
     * The invocation's outcome recorder. A throw the per-command
     * exception handler renders never reaches the kernel, so the invoker
     * records it here.
     */
    readonly scopeOutcomeRecorder: ScopeOutcomeRecorder;
};

/**
 * Constructs a command instance, method-injects `handle()`, normalises
 * the result to an exit code, and runs the per-command exception
 * handler — the console sibling of `ControllerActionInvoker`: each
 * dispatchable surface owns a dedicated invoker over the shared
 * `InvocationParameterResolver`.
 *
 * Argument resolution mirrors controller actions: when class metadata
 * exists (userland commands inside the scan roots), every `handle()`
 * parameter resolves through `InvocationParameterResolver` with a
 * console `FrameworkParameterProvider` supplying `Input`,
 * `CommandContext`, and `ConsoleIo` by declared type name; remaining
 * parameters resolve from the container. Without metadata (framework
 * commands, inherited methods) the fixed `[input, context]` pair is
 * passed — dropping to an empty list would silently strand every
 * command that expects its input.
 */
export class ConsoleCommandInvoker
{
    public static readonly displayName: string = "ConsoleCommandInvoker";

    public async invoke(options: ConsoleCommandInvocationOptions): Promise<number>
    {
        const command = await options.createInstance(options.requestScopedInstanceStore);
        this.bindConsoleContext(command, options.context);

        try
        {
            // Declared validation runs before handle() — declared means
            // enforced. The run is memoised on the Input, so an explicit
            // input.validate(...) of the same class inside the handler
            // costs nothing extra. A ValidationException from here routes
            // through the same handler chain as one thrown by handle().
            const validationClass = options.commandClass.validation ?? null;

            if (validationClass !== null)
            {
                await options.input.validate(validationClass);
            }

            const handleArguments = await this.resolveHandleArguments(options);
            const handleResult = command.handle(...handleArguments);
            const awaitedResult = handleResult instanceof Promise ? await handleResult : handleResult;

            return this.normaliseExitCode(awaitedResult, options.commandClass);
        }
        catch (error)
        {
            return await this.runPerCommandExceptionHandler(error, options);
        }
        finally
        {
            options.context.signalTrapRegistry.dispose();
        }
    }

    /**
     * Assigns the per-invocation `context` and `io` fields that the
     * `Command` base declares as definitely-assigned protected state.
     * Written through a structural cast so the base class needs no
     * public initialiser — this lifecycle step stays entirely off the
     * userland `Command` API, and this method is its only writer.
     */
    private bindConsoleContext(command: Command, context: CommandContext): void
    {
        const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };

        consoleFields.context = context;
        consoleFields.io = context.io;
    }

    private async resolveHandleArguments(options: ConsoleCommandInvocationOptions): Promise<readonly unknown[]>
    {
        if (options.serviceContainer === null || options.requestScopedInstanceStore === null)
        {
            // Bootless tier: no metadata to resolve against, so pass the fixed
            // handle(input, context) pair every command is guaranteed.
            return [options.input, options.context];
        }

        const commandClassMetadata = options.serviceContainer.findClassMetadataByConstructor(
            options.commandClass
        );

        // No metadata (or handle() missing from it — e.g. inherited from a
        // base the extractor did not scan) falls back to the framework
        // pair rather than an empty list, exactly like controller actions
        // fall back to [context].
        if (commandClassMetadata === null)
        {
            return [options.input, options.context];
        }

        const invocationParameterResolver = options.serviceContainer.getInvocationParameterResolver();

        const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
            owningClassMetadata: commandClassMetadata,
            methodName: "handle",
            frameworkParameterProvider: (parameterMetadata) => this.provideFrameworkParameter(
                parameterMetadata,
                options
            ),
            requestScopedInstanceStore: options.requestScopedInstanceStore,
        });

        return resolvedArguments ?? [options.input, options.context];
    }

    private provideFrameworkParameter(
        parameterMetadata: ParameterMetadata,
        options: ConsoleCommandInvocationOptions
    ): unknown
    {
        if (parameterMetadata.declaredTypeName === null)
        {
            return undefined;
        }

        if (frameworkProvidedTypeNames.has(parameterMetadata.declaredTypeName) === false)
        {
            return undefined;
        }

        if (parameterMetadata.declaredTypeName === "Input")
        {
            return options.input;
        }

        if (parameterMetadata.declaredTypeName === "ConsoleIo")
        {
            return options.context.io;
        }

        return options.context;
    }

    private normaliseExitCode(handleResult: unknown, commandClass: CommandClass): number
    {
        if (handleResult === undefined)
        {
            return ExitCode.Success;
        }

        if (typeof handleResult === "number")
        {
            // Exit statuses are a single POSIX byte — process.exit(256)
            // truncates to 0 and a failure silently reports success.
            if (Number.isInteger(handleResult) === false || handleResult < 0 || handleResult > 255)
            {
                throw new InvalidExitCodeError(
                    `Command '${readConstructorName(commandClass)}.handle()' returned an invalid exit code ` +
                    `(${handleResult}) — exit codes must be integers from 0 to 255.`
                );
            }

            return handleResult;
        }

        throw new InvalidExitCodeError(
            `Command '${readConstructorName(commandClass)}.handle()' must return an exit code number ` +
            `or nothing (success). Received '${typeof handleResult}' instead.`
        );
    }

    /**
     * Per-command handler safety net — the console mirror of the
     * per-controller net in `ControllerActionInvoker`, with the same
     * non-negotiable property: a crashing (or crash-resolving) handler
     * must never replace the ORIGINAL exception, which always escalates
     * to the global console handlers and the framework default.
     *
     * The `reportCompleted` flag decides how it escalates:
     * resolution or `report()` crashed → the original was never
     * reported, so it rethrows raw; `report()` succeeded but `render()`
     * crashed or returned null → it rethrows wrapped in
     * `AlreadyReportedError` so downstream layers skip re-reporting
     * (the single-log-entry rule).
     */
    private async runPerCommandExceptionHandler(
        error: unknown,
        options: ConsoleCommandInvocationOptions
    ): Promise<number>
    {
        const HandlerClass = options.commandClass.exceptionHandler ?? null;

        if (HandlerClass === null || options.serviceContainer === null || options.requestScopedInstanceStore === null)
        {
            throw error;
        }

        let reportCompleted = false;

        try
        {
            const handler: ConsoleExceptionHandler = await options.serviceContainer.resolve(
                HandlerClass,
                options.requestScopedInstanceStore
            );

            const report = handler.report(error, options.context);
            writeConsoleExceptionReport(report, options.context);
            reportCompleted = true;

            const handlerExitCode = await handler.render(error, options.context);

            if (handlerExitCode !== null)
            {
                options.scopeOutcomeRecorder.recordFailure("threw");
                return handlerExitCode;
            }

            throw new AlreadyReportedError(error);
        }
        catch (handlerCrashError)
        {
            // The normal "render returned null" path throws an
            // AlreadyReportedError above — propagate it unchanged; it
            // is control flow, not a crash.
            if (handlerCrashError instanceof AlreadyReportedError)
            {
                throw handlerCrashError;
            }

            this.reportHandlerCrash(HandlerClass, error, handlerCrashError, options.context);

            if (reportCompleted)
            {
                throw new AlreadyReportedError(error);
            }

            throw error;
        }
    }

    /**
     * A buggy handler must be visible to operators without hijacking
     * the invocation: booted runs log at ERROR on the Console channel;
     * bootless runs (no logging pipeline by design) surface it on
     * stderr instead.
     */
    private reportHandlerCrash(
        HandlerClass: NonNullable<CommandClass["exceptionHandler"]>,
        originalError: unknown,
        handlerCrashError: unknown,
        context: CommandContext
    ): void
    {
        const crashSummary = handlerCrashError instanceof Error
            ? handlerCrashError.message
            : String(handlerCrashError);

        if (context.application === null)
        {
            context.io.error(
                `Per-command exception handler '${readConstructorName(HandlerClass)}' crashed (${crashSummary}) — ` +
                "escalating the original exception."
            );

            return;
        }

        log().channel("Console").error(
            "Per-command exception handler crashed — escalating the original exception.",
            {
                handler: readConstructorName(HandlerClass),
                originalError: originalError instanceof Error ? originalError.message : String(originalError),
                originalStack: originalError instanceof Error ? originalError.stack : undefined,
                handlerCrash: crashSummary,
                handlerStack: handlerCrashError instanceof Error ? handlerCrashError.stack : undefined,
            }
        );
    }
}
