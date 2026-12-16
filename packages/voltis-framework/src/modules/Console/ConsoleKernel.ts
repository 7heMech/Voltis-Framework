import packageDefinition from "../../../package.json" with { type: "json" };

import type { Command } from "#voltis/modules/Console/Command";
import { CommandContext } from "#voltis/modules/Console/CommandContext";
import type { ConsoleConfigShape } from "#voltis/modules/Console/Config/ConsoleConfig";
import type { ConsoleExceptionHandlerMapping } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import { ConsoleExceptionResolver } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionResolver";
import { DuplicateCommandNameError } from "#voltis/modules/Console/Errors/DuplicateCommandNameError";
import { DefaultConsoleExceptionHandler } from "#voltis/modules/Console/ExceptionHandling/DefaultConsoleExceptionHandler";
import { writeConsoleExceptionReport } from "#voltis/modules/Console/ExceptionHandling/writeConsoleExceptionReport";
import { Input } from "#voltis/modules/Console/Input/Input";
import { CommandClassLoader } from "#voltis/modules/Console/Invocation/CommandClassLoader";
import { ConsoleCommandInvoker } from "#voltis/modules/Console/Invocation/ConsoleCommandInvoker";
import { MissingInputResolver } from "#voltis/modules/Console/Invocation/MissingInputResolver";
import { CommandManifest } from "#voltis/modules/Console/Manifest/CommandManifest";
import { ConsoleEnvironmentPolicy } from "#voltis/modules/Console/Invocation/ConsoleEnvironmentPolicy";
import { SignalTrapRegistry } from "#voltis/modules/Console/Invocation/SignalTrapRegistry";
import { ConsoleIo, type ConsoleIoStreams } from "#voltis/modules/Console/Io/ConsoleIo";
import { GlobalFlagExtractor, type GlobalFlagExtraction } from "#voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { SignatureArgvParser } from "#voltis/modules/Console/Parsing/SignatureArgvParser";
import type { SignatureParseIssue } from "#voltis/modules/Console/Parsing/SignatureParseIssue";
import {
    FrameworkCommandRegistry,
    FrameworkCommandTier,
} from "#voltis/modules/Console/Registry/FrameworkCommandRegistry";
import { CommandHelpRenderer } from "#voltis/modules/Console/Rendering/CommandHelpRenderer";
import { CommandListRenderer, type CommandListEntry } from "#voltis/modules/Console/Rendering/CommandListRenderer";
import { DidYouMean } from "#voltis/modules/Console/Rendering/DidYouMean";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import type { SignatureGrammarView } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { SignatureUsageComposer } from "#voltis/modules/Console/Signature/SignatureUsageComposer";
import type { CommandClass } from "#voltis/modules/Console/Types/CommandClass";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { ScopeOutcomeRecorder } from "#voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { Application } from "#voltis/modules/System/Application";

export type ConsoleKernelOptions = {
    readonly basePath: string;
    readonly frameworkCommandRegistry: FrameworkCommandRegistry;
    readonly consoleConfig: ConsoleConfigShape;
    /** Application tier only — absent on the bootless tier. */
    readonly serviceContainer?: ServiceContainer;
    readonly application?: Application;
    /** Explicitly registered command classes (outside the scan roots). */
    readonly explicitCommands?: readonly CommandClass[];
    readonly exceptionHandlers?: readonly ConsoleExceptionHandlerMapping[];
    readonly aliases?: Readonly<Record<string, string>>;
    /** Discovered userland commands (compiled or cached manifest). */
    readonly commandManifest?: CommandManifest;
    /** Set when a compiled bundle is installed without an embedded manifest — userland commands are unavailable. */
    readonly compiledBundleLacksManifest?: boolean;
    /** Test seam — defaults to the real process streams. */
    readonly streams?: ConsoleIoStreams;
};

type ResolvedCommand = {
    readonly commandClass: CommandClass;
    readonly createInstance: (
        requestScopedInstanceStore: RequestScopedInstanceStore | null
    ) => Promise<Command> | Command;
};

type CommandResolution =
    | { readonly kind: "resolved"; readonly resolved: ResolvedCommand }
    | { readonly kind: "needs-application" }
    | { readonly kind: "unknown" };

type CommandGrammarSummary = {
    readonly grammar: SignatureGrammarView;
    readonly description: string | null;
};

/**
 * Voltis's console **runtime kernel** — turns one argv into one exit
 * code: global-flag extraction → command resolution → help or parse →
 * input construction → DI-invoked `handle()` → exception chain. This
 * is the authoritative class for the console channel.
 *
 * The kernel is a pure function of argv: it never reads
 * `process.argv` and never calls `process.exit()` — only the
 * outermost entry (`bin/voltis.ts`, or the app's `main.ts`) exits,
 * once, with the returned code. That discipline is what makes
 * programmatic invocation (`call()`) and direct testing cheap.
 *
 * Framework-internal naming note (collision with userland)
 * --------------------------------------------------------
 * Userland scaffolds a class also called `ConsoleKernel` in
 * `bootstrap/ConsoleKernel.ts` — but it extends
 * `ConsoleKernelDefinition` and is a declarative configuration
 * container, not this runtime kernel. The two classes live in separate
 * namespaces and never need to be imported by the same userland file.
 * If framework-internal code ever needs both in one file, follow the
 * documented HTTP convention: the runtime class keeps the unaliased
 * name; the userland fixture is aliased as `BootstrapConsoleKernel`.
 */
export class ConsoleKernel
{
    public static readonly displayName: string = "ConsoleKernel";

    /**
     * Placeholder signature for the context handed to the exception
     * chain when dispatch fails before any command's input was parsed.
     */
    private static readonly dispatchFailureSignature = defineSignature("voltis");

    /** The command the kernel answers itself, before it looks for any other. */
    private static readonly LIST_COMMAND_NAME: string = "list";

    private readonly basePath: string;
    private readonly frameworkCommandRegistry: FrameworkCommandRegistry;
    private readonly consoleConfig: ConsoleConfigShape;
    private readonly serviceContainer: ServiceContainer | null;
    private readonly application: Application | null;
    private readonly aliases: Readonly<Record<string, string>>;
    private readonly commandManifest: CommandManifest;
    private readonly compiledBundleLacksManifest: boolean;
    private readonly explicitCommandsByName: ReadonlyMap<string, CommandClass>;
    private readonly streams: ConsoleIoStreams | undefined;
    private readonly consoleExceptionResolver: ConsoleExceptionResolver | null;

    private readonly globalFlagExtractor = new GlobalFlagExtractor();
    private readonly environmentPolicy = new ConsoleEnvironmentPolicy();
    private readonly argvParser = new SignatureArgvParser();
    private readonly usageComposer = new SignatureUsageComposer();
    private readonly invoker = new ConsoleCommandInvoker();
    private readonly missingInputResolver = new MissingInputResolver();

    public constructor(options: ConsoleKernelOptions)
    {
        this.basePath = options.basePath;
        this.frameworkCommandRegistry = options.frameworkCommandRegistry;
        this.consoleConfig = options.consoleConfig;
        this.serviceContainer = options.serviceContainer ?? null;
        this.application = options.application ?? null;
        // Null-prototype copy: a raw argv token indexes this map, so
        // inherited object members (__proto__, constructor, toString)
        // must never resolve as if they were aliases.
        this.aliases = Object.assign(Object.create(null) as Record<string, string>, options.aliases ?? {});
        this.commandManifest = options.commandManifest ?? CommandManifest.empty();
        this.compiledBundleLacksManifest = options.compiledBundleLacksManifest ?? false;
        this.explicitCommandsByName = this.indexExplicitCommands(options.explicitCommands ?? []);
        this.streams = options.streams;

        this.consoleExceptionResolver = this.serviceContainer !== null
            && options.exceptionHandlers !== undefined
            && options.exceptionHandlers.length > 0
            ? new ConsoleExceptionResolver(this.serviceContainer, options.exceptionHandlers)
            : null;

        // A scanned command named like one of the framework's would never run,
        // so the kernel refuses to build rather than hide it.
        this.requireNoScannedCommandTakesAFrameworkName();
    }

    public async handle(argumentVector: readonly string[]): Promise<number>
    {
        const extraction = this.globalFlagExtractor.extract(argumentVector);
        const preferences = this.environmentPolicy.resolve(extraction.flags, this.consoleConfig);
        const io = new ConsoleIo(preferences, this.streams);

        try
        {
            return await this.dispatch(extraction, io);
        }
        catch (thrown)
        {
            return this.renderDispatchFailure(thrown, extraction, io);
        }
    }

    /**
     * Everything between io construction and the exit code: the
     * list/help views, alias expansion, command resolution (including
     * dynamic class loading), argv parsing, auto-prompting, and the
     * invocation itself.
     */
    private async dispatch(extraction: GlobalFlagExtraction, io: ConsoleIo): Promise<number>
    {
        const requestedCommandName = extraction.remainingArgv[0];

        if (requestedCommandName === undefined || requestedCommandName === ConsoleKernel.LIST_COMMAND_NAME)
        {
            await this.renderCommandList(io);

            return ExitCode.Success;
        }

        const commandName = this.aliases[requestedCommandName] ?? requestedCommandName;

        // Help renders from the grammar summary (framework statics or the
        // manifest) — a manifest command's class is never loaded for --help.
        if (extraction.flags.help)
        {
            const grammarSummary = this.findCommandGrammarSummary(commandName);

            if (grammarSummary === null)
            {
                return this.renderUnknownCommand(commandName, io);
            }

            this.renderCommandHelp(commandName, grammarSummary, io);

            return ExitCode.Success;
        }

        const resolution = await this.resolveCommand(commandName);

        if (resolution.kind === "unknown")
        {
            return this.renderUnknownCommand(commandName, io);
        }

        if (resolution.kind === "needs-application")
        {
            io.error(
                `Command '${io.sanitise(commandName)}' needs a booted Voltis application — ` +
                "run it from inside a Voltis project directory."
            );

            return ExitCode.Failure;
        }

        const resolvedCommand = resolution.resolved;

        let parseOutcome = this.argvParser.parse(
            resolvedCommand.commandClass.signature,
            extraction.remainingArgv.slice(1)
        );

        if (parseOutcome.issues.length > 0)
        {
            // The auto-prompt window: repairable interactively only when
            // every issue is a missing required argument, the command
            // opted in, and the run is genuinely interactive.
            if (this.missingInputResolver.shouldPrompt(parseOutcome, resolvedCommand.commandClass, io))
            {
                parseOutcome = await this.missingInputResolver.resolve(
                    parseOutcome,
                    resolvedCommand.commandClass,
                    io
                );
            }

            if (parseOutcome.issues.length > 0)
            {
                return this.renderParseIssues(resolvedCommand.commandClass, parseOutcome.issues, io);
            }
        }

        const input = new Input({
            signature: resolvedCommand.commandClass.signature,
            values: parseOutcome.values,
        });

        const context = new CommandContext({
            commandName: resolvedCommand.commandClass.signature.commandName,
            basePath: this.basePath,
            input: input,
            io: io,
            application: this.application,
            signalTrapRegistry: new SignalTrapRegistry(),
        });

        // A command that declares itself outside the request scope (a
        // long-running host like `serve`, whose handle() never settles)
        // gets no store and no frame at all — a scope opened around a
        // never-returning handler would stay active, its store never
        // disposed, for the entire process.
        const commandRunsInRequestScope = resolvedCommand.commandClass.runsInRequestScope !== false;

        // The container factory (not a direct construction) so a disposed
        // container fails loud here, at scope creation, exactly as it does
        // on the HTTP channel.
        const requestScopedInstanceStore = this.serviceContainer !== null && commandRunsInRequestScope
            ? this.serviceContainer.createRequestScopedInstanceStore()
            : null;

        // No store means no scope, for either reason — the bootless tier
        // has no container, and a command declaring runsInRequestScope
        // false opts out. The invocation runs frameless, outside any
        // frame it inherited — an HTTP handler or a command calling it
        // in-process runs in one — and request-scoped reads inside it
        // fail loud with their no-active-scope error.
        if (requestScopedInstanceStore === null)
        {
            return await RequestScope.runOutside(() => this.invokeWithinRequestScope(resolvedCommand, input, context, null));
        }

        // One command invocation is the console channel's "request": the
        // frame spans the command handler and its exception chain, so both
        // can reach the per-invocation store and this CommandContext
        // ambiently, exactly as HTTP handlers reach theirs. Called
        // in-process, the command belongs to its caller's request, so its
        // frame names the caller's as its parent; from the command line
        // there is none.
        return await RequestScope.run(
            {
                requestScopedInstanceStore: requestScopedInstanceStore,
                channel: RequestScopeChannel.CONSOLE,
                channelContext: context,
                parentFrame: RequestScope.currentFrame(),
            },
            () => this.invokeWithinRequestScope(resolvedCommand, input, context, requestScopedInstanceStore)
        );
    }

    /**
     * The invocation body of {@link dispatch} — the console mirror of
     * `HttpKernel.dispatchWithinRequestScope`. Runs inside the
     * invocation's frame on the application tier (and frameless, with a
     * `null` store, for the bootless tier and `runsInRequestScope`
     * opt-outs). Disposing the store in the `finally` is what ends the
     * scope's validity — on every path, a thrown exception chain
     * included — so a callback that outlives the invocation meets a
     * disposed store and fails loud rather than silently spanning
     * invocations. The store is disposed with the invocation's outcome:
     * failed with `threw` when the command threw, whether the command's
     * own exception handler rendered the throw or the chain here did,
     * and completed otherwise, whatever exit code the command returned.
     */
    private async invokeWithinRequestScope(
        resolvedCommand: ResolvedCommand,
        input: Input,
        context: CommandContext,
        requestScopedInstanceStore: RequestScopedInstanceStore | null
    ): Promise<number>
    {
        const scopeOutcomeRecorder = new ScopeOutcomeRecorder();

        try
        {
            return await this.invoker.invoke({
                commandClass: resolvedCommand.commandClass,
                createInstance: resolvedCommand.createInstance,
                input: input,
                context: context,
                serviceContainer: this.serviceContainer,
                requestScopedInstanceStore: requestScopedInstanceStore,
                scopeOutcomeRecorder: scopeOutcomeRecorder,
            });
        }
        catch (thrown)
        {
            scopeOutcomeRecorder.recordFailure("threw");
            return await this.runExceptionChain(thrown, context, requestScopedInstanceStore);
        }
        finally
        {
            requestScopedInstanceStore?.dispose(scopeOutcomeRecorder.outcome);
        }
    }

    /**
     * The dispatch pipeline's outer belt. Resolution, class loading
     * (a command file with a broken import), parsing, and the
     * list/help renderers all run before a `CommandContext` exists,
     * so the per-invocation catch cannot cover them. A throw from any
     * of those phases still renders through the default handler (with
     * its report/logging semantics) and resolves to an exit code —
     * `handle()` never rejects for a dispatch failure.
     *
     * Userland exception handlers are deliberately not consulted here
     * (the resolver is bypassed by the `null` store): they interpret
     * failures of a running command, and no command was running yet.
     * For the same reason no request scope is opened — dispatch
     * failures render outside any frame.
     */
    private async renderDispatchFailure(
        thrown: unknown,
        extraction: GlobalFlagExtraction,
        io: ConsoleIo
    ): Promise<number>
    {
        const context = new CommandContext({
            commandName: extraction.remainingArgv[0] ?? "voltis",
            basePath: this.basePath,
            input: new Input({ signature: ConsoleKernel.dispatchFailureSignature, values: {} }),
            io: io,
            application: this.application,
            signalTrapRegistry: new SignalTrapRegistry(),
        });

        return this.runExceptionChain(thrown, context, null);
    }

    /**
     * Programmatic invocation — re-enters the same pipeline with a
     * synthesised argv and returns the exit code instead of printing
     * and exiting. Usable from application code: a route handler, a
     * controller, another command.
     */
    public async call(
        commandName: string,
        parameters: readonly string[] = []
    ): Promise<{ readonly exitCode: number }>
    {
        const exitCode = await this.handle([commandName, ...parameters]);

        return { exitCode: exitCode };
    }

    /**
     * Fails loud at construction when an explicitly-registered command
     * collides with another explicit registration or a name the framework
     * answers itself — "which class runs?" must never depend on lookup
     * order.
     */
    private indexExplicitCommands(explicitCommands: readonly CommandClass[]): ReadonlyMap<string, CommandClass>
    {
        const commandsByName = new Map<string, CommandClass>();

        for (const commandClass of explicitCommands)
        {
            const commandName = commandClass.signature.commandName;

            if (this.isFrameworkCommandName(commandName))
            {
                throw new DuplicateCommandNameError(commandName, "the Voltis framework", "an explicit kernel registration");
            }

            const existing = commandsByName.get(commandName);

            if (existing !== undefined)
            {
                throw new DuplicateCommandNameError(
                    commandName,
                    "an explicit kernel registration",
                    "another explicit kernel registration"
                );
            }

            commandsByName.set(commandName, commandClass);
        }

        return commandsByName;
    }

    /**
     * Fails loud at construction when a command the scan found takes a
     * name the framework answers itself. The framework's command is
     * looked up first, so the scanned one would otherwise never run, and
     * nothing would say so.
     */
    private requireNoScannedCommandTakesAFrameworkName(): void
    {
        for (const manifestCommand of this.commandManifest.allCommands())
        {
            if (this.isFrameworkCommandName(manifestCommand.commandName))
            {
                throw new DuplicateCommandNameError(
                    manifestCommand.commandName,
                    "the Voltis framework",
                    `${manifestCommand.className} (${ConsoleKernel.fileOfClassKey(manifestCommand.classKey)})`
                );
            }
        }
    }

    /** One of the framework's own commands, or `list`, which the kernel answers itself. */
    private isFrameworkCommandName(commandName: string): boolean
    {
        return commandName === ConsoleKernel.LIST_COMMAND_NAME || this.frameworkCommandRegistry.find(commandName) !== null;
    }

    /** The file a class key (`path#ClassName`) names. */
    private static fileOfClassKey(classKey: string): string
    {
        const separatorIndex = classKey.lastIndexOf("#");

        return separatorIndex === -1 ? classKey : classKey.slice(0, separatorIndex);
    }

    private async resolveCommand(commandName: string): Promise<CommandResolution>
    {
        const frameworkEntry = this.frameworkCommandRegistry.find(commandName);

        if (frameworkEntry !== null)
        {
            if (frameworkEntry.tier === FrameworkCommandTier.Application && this.application === null)
            {
                return { kind: "needs-application" };
            }

            return {
                kind: "resolved",
                resolved: {
                    commandClass: frameworkEntry.commandClass,
                    createInstance: () => frameworkEntry.create({
                        serviceContainer: this.serviceContainer,
                        application: this.application,
                        basePath: this.basePath,
                    }),
                },
            };
        }

        const explicitCommandClass = this.explicitCommandsByName.get(commandName);

        if (explicitCommandClass !== undefined)
        {
            if (this.serviceContainer === null)
            {
                return { kind: "needs-application" };
            }

            const serviceContainer = this.serviceContainer;

            return {
                kind: "resolved",
                resolved: {
                    commandClass: explicitCommandClass,
                    createInstance: (requestScopedInstanceStore) => serviceContainer.resolve(
                        explicitCommandClass,
                        requestScopedInstanceStore ?? undefined
                    ),
                },
            };
        }

        const manifestCommand = this.commandManifest.findByName(commandName);

        if (manifestCommand !== null)
        {
            // Manifest commands are userland classes — dispatching one
            // requires the booted application tier for DI construction.
            // The class loads here (not earlier) because the parse step
            // needs the class's own signature as the authoritative grammar.
            if (this.serviceContainer === null)
            {
                return { kind: "needs-application" };
            }

            const serviceContainer = this.serviceContainer;
            const commandClass = await new CommandClassLoader(serviceContainer).load(manifestCommand);

            return {
                kind: "resolved",
                resolved: {
                    commandClass: commandClass,
                    createInstance: (requestScopedInstanceStore) => serviceContainer.resolve(
                        commandClass,
                        requestScopedInstanceStore ?? undefined
                    ),
                },
            };
        }

        return { kind: "unknown" };
    }

    private findCommandGrammarSummary(commandName: string): CommandGrammarSummary | null
    {
        const frameworkEntry = this.frameworkCommandRegistry.find(commandName);

        if (frameworkEntry !== null)
        {
            return {
                grammar: frameworkEntry.commandClass.signature,
                description: frameworkEntry.commandClass.description ?? null,
            };
        }

        const explicitCommandClass = this.explicitCommandsByName.get(commandName);

        if (explicitCommandClass !== undefined)
        {
            return {
                grammar: explicitCommandClass.signature,
                description: explicitCommandClass.description ?? null,
            };
        }

        const manifestCommand = this.commandManifest.findByName(commandName);

        if (manifestCommand !== null)
        {
            return {
                grammar: CommandManifest.grammarViewFor(manifestCommand),
                description: manifestCommand.description,
            };
        }

        return null;
    }

    private knownCommandNames(): readonly string[]
    {
        return [
            ConsoleKernel.LIST_COMMAND_NAME,
            ...this.frameworkCommandRegistry.listCommandNames(),
            ...this.explicitCommandsByName.keys(),
            ...this.commandManifest.commandNames(),
            ...Object.keys(this.aliases),
        ];
    }

    private async renderCommandList(io: ConsoleIo): Promise<void>
    {
        const entries: CommandListEntry[] = this.frameworkCommandRegistry.listEntries().map((entry) => ({
            name: entry.commandClass.signature.commandName,
            description: entry.commandClass.description ?? "",
        }));

        entries.push({ name: ConsoleKernel.LIST_COMMAND_NAME, description: "List all available commands" });

        for (const explicitCommandClass of this.explicitCommandsByName.values())
        {
            entries.push({
                name: explicitCommandClass.signature.commandName,
                description: explicitCommandClass.description ?? "",
            });
        }

        for (const manifestCommand of this.commandManifest.allCommands())
        {
            entries.push({
                name: manifestCommand.commandName,
                description: manifestCommand.description ?? "",
            });
        }

        const renderer = new CommandListRenderer(io);

        await renderer.render({
            entries: entries,
            frameworkVersion: packageDefinition.version,
            showBanner: this.consoleConfig.banner,
        });
    }

    private renderCommandHelp(commandName: string, grammarSummary: CommandGrammarSummary, io: ConsoleIo): void
    {
        const renderer = new CommandHelpRenderer(io);

        renderer.render({
            commandName: commandName,
            description: grammarSummary.description,
            helpText: this.usageComposer.composeCommandHelp(grammarSummary.grammar),
        });
    }

    private renderUnknownCommand(commandName: string, io: ConsoleIo): number
    {
        io.error(`Command "${io.sanitise(commandName)}" is not defined.`);

        if (this.compiledBundleLacksManifest === true)
        {
            io.warn(
                "This production bundle embeds no command manifest — userland commands are " +
                "unavailable until the app is rebuilt with a current 'voltis build'."
            );
        }

        const suggestions = DidYouMean.suggest(commandName, this.knownCommandNames());

        if (suggestions.length > 0)
        {
            io.newline();
            io.comment("Did you mean:");

            for (const suggestion of suggestions)
            {
                io.line(`  ${io.styles.commandName(suggestion)}`);
            }
        }

        return ExitCode.Failure;
    }

    private renderParseIssues(
        commandClass: CommandClass,
        issues: readonly SignatureParseIssue[],
        io: ConsoleIo
    ): number
    {
        for (const issue of issues)
        {
            // Issue messages embed raw argv tokens — sanitise the whole
            // single-line message at the echo boundary so every current
            // and future issue kind is covered by one choke point.
            io.error(io.sanitise(issue.message));
        }

        io.newline();
        io.comment(`Usage: ${this.usageComposer.composeUsageLine(commandClass.signature)}`);

        return ExitCode.Invalid;
    }

    /**
     * The kernel's outermost catch: unwraps the single-log-entry
     * marker, gives the userland global handlers their chance (their
     * own crashes are contained — the original error always reaches
     * the floor), then lets `DefaultConsoleExceptionHandler` guarantee
     * an exit code.
     */
    private async runExceptionChain(
        thrown: unknown,
        context: CommandContext,
        requestScopedInstanceStore: RequestScopedInstanceStore | null
    ): Promise<number>
    {
        let error = thrown;
        let alreadyReported = false;

        if (thrown instanceof AlreadyReportedError)
        {
            error = thrown.original;
            alreadyReported = true;
        }

        if (this.consoleExceptionResolver !== null && requestScopedInstanceStore !== null)
        {
            try
            {
                const resolution = await this.consoleExceptionResolver.resolveAndRun(
                    error,
                    context,
                    requestScopedInstanceStore,
                    alreadyReported
                );

                alreadyReported = resolution.reported;

                if (resolution.exitCode !== null)
                {
                    return resolution.exitCode;
                }
            }
            catch (resolverCrashError)
            {
                // A crashing global handler must not replace the original
                // error — surface the crash, keep escalating the original.
                const crashSummary = ThrownValueDescriber.messageOf(resolverCrashError);

                // The crash gets its own ERROR log entry (mirroring the
                // HTTP kernel) — without it the failure would be
                // invisible to the log pipeline in production.
                writeConsoleExceptionReport(
                    ExceptionReport.error("Console exception handler crashed — using the framework default.", {
                        error: crashSummary,
                        stack: ThrownValueDescriber.stackOf(resolverCrashError),
                    }),
                    context
                );

                // The resolver reports before it renders, so a render()
                // crash has already written the original's single log
                // entry — the floor must not write it again. When the
                // crash was in report() itself, the original's entry is
                // forfeited and the crash entry above is the loud
                // signal: the same under-report-over-double-report trade
                // the HTTP kernel makes.
                alreadyReported = true;

                context.io.error(
                    `Console exception handler crashed (${context.io.sanitise(crashSummary)}) — ` +
                    "using the framework default."
                );
            }
        }

        const defaultHandler = new DefaultConsoleExceptionHandler();

        if (alreadyReported === false)
        {
            writeConsoleExceptionReport(defaultHandler.report(error, context), context);
        }

        return defaultHandler.render(error, context);
    }
}
