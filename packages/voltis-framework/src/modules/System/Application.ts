import { AsyncLocalStorage } from "node:async_hooks";

import { ConfigBootstrapper } from "@voltis/modules/Config/ConfigBootstrapper";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { ApplicationEnvironment } from "@voltis/modules/Config/Types/ApplicationEnvironment";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { CorsConfigMissingError } from "@voltis/modules/Http/Cors/CorsConfigMissingError";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/main";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ErrorViewDefinitions } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewDefinitions";
import type { InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import type { MiddlewareReference } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { defaultConsoleConfig } from "@voltis/modules/Console/Config/ConsoleConfig";
import type { ConsoleConfigShape } from "@voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleBootLoggingPolicy } from "@voltis/modules/Console/ConsoleBootLoggingPolicy";
import { ConsoleKernel } from "@voltis/modules/Console/ConsoleKernel";
import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { ConsoleExceptionHandlerMapping } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { CommandManifest } from "@voltis/modules/Console/Manifest/CommandManifest";
import { CommandManifestCompiler } from "@voltis/modules/Console/Manifest/CommandManifestCompiler";
import { FrameworkCommandRegistry } from "@voltis/modules/Console/Registry/FrameworkCommandRegistry";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
import { LoggerBootstrapper } from "@voltis/modules/Logging/Bootstrap/LoggerBootstrapper";
import { LoggerConfigurator } from "@voltis/modules/Logging/Config/LoggerConfigurator";
import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";
import { LoggingConfigMissingError } from "@voltis/modules/Logging/Config/LoggingConfigMissingError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LastResortErrorWriter } from "@voltis/modules/Logging/LastResortErrorWriter";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LeaseThreadBootRefusedError } from "@voltis/modules/Queue/Errors/LeaseThreadBootRefusedError";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import { ServerInstanceRecorder } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { AppConfigMissingError } from "@voltis/modules/System/Config/AppConfigMissingError";
import type { AppShutdownConfigShape, ResolvedShutdownConfig } from "@voltis/modules/System/Config/ShutdownConfig";
import {
    DEFAULT_HTTP_DRAIN_TIMEOUT_MS,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
} from "@voltis/modules/System/Config/ShutdownConfig";
import { ShutdownConfigResolver } from "@voltis/modules/System/Config/ShutdownConfigResolver";
import { UnhandledRejectionPolicyResolver } from "@voltis/modules/System/Config/UnhandledRejectionPolicyResolver";
import { TerminationCause } from "@voltis/modules/System/Enums/TerminationCause";
import type { UnhandledRejectionPolicy } from "@voltis/modules/System/Enums/UnhandledRejectionPolicy";
import { FatalBootErrorReporter } from "@voltis/modules/System/FatalBootErrorReporter";
import { frameworkModules } from "@voltis/modules/System/FrameworkModules";
import { setGlobalApplication } from "@voltis/modules/System/GlobalApplicationAccessor";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";
import { BunVersionRequirement } from "@voltis/modules/System/Runtime/BunVersionRequirement";
import { ShutdownCoordinator } from "@voltis/modules/System/Shutdown/ShutdownCoordinator";
import type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";
import type { ShutdownCallback, ShutdownReport } from "@voltis/modules/System/Shutdown/ShutdownReport";
import { SystemKernel } from "@voltis/modules/System/SystemKernel";
import { getCompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
import { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";
import type { TerminationRequestListener } from "@voltis/modules/System/Types/TerminationRequest";
import { UncaughtFailureGuard } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureGuard";
import { UncaughtFailureReporter } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureReporter";

const DEFAULT_APPLICATION_NAME = "Voltis Application";
const DEFAULT_APPLICATION_ENVIRONMENT: ApplicationEnvironment = ApplicationEnvironment.DEVELOPMENT;

/**
 * App config keys the framework reads to bind the server. Both come
 * *only* from `config/app.ts` (via the validated `env()` tree), so a
 * missing key means a missing or incomplete `config/app.ts`. They have
 * no framework-side fallback by design — the boot-time check below fails
 * loud with an {@link AppConfigMissingError} pointing at the missing file
 * rather than binding an address the developer never chose.
 */
const REQUIRED_APP_CONFIG_KEYS: readonly string[] = [
    "app.hostname",
    "app.port",
];

export class Application
{
    /**
     * One press of Ctrl+C can reach this process as SEVERAL near-instant
     * signal deliveries: the terminal signals the whole foreground process
     * group, AND wrapper processes (`bun run` / `bun voltis`) forward the
     * signal to their child on top. Deliveries inside this window are
     * treated as the same operator action; only a signal arriving AFTER it
     * — a deliberate second press — escalates to a forced exit. The echo
     * lands within a few milliseconds, so this window clears it by orders
     * of magnitude while staying short enough that an impatient operator's
     * second press still forces the exit.
     */
    private static readonly DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS: number = 500;

    private readonly basePath: string;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly inputTransformGlobalRegistry = new InputTransformGlobalRegistry();
    private readonly corsRequestProcessor: CorsRequestProcessor;
    private readonly fatalBootErrorReporter: FatalBootErrorReporter;
    private readonly configBootstrapper: ConfigBootstrapper;
    private readonly logger: Logger;
    private readonly loggerConfigurator: LoggerConfigurator;
    private readonly registeredExceptionHandlers: ExceptionHandlerMapping[] = [];
    private registeredErrorViews: ErrorViewMap = ErrorViewMap.empty();
    private readonly registeredKernels: KernelDefinition[] = [];
    private readonly registeredConsoleCommands: CommandClass[] = [];
    private readonly registeredConsoleExceptionHandlers: ConsoleExceptionHandlerMapping[] = [];
    private readonly registeredJobExceptionHandlers: JobExceptionHandlerMapping[] = [];
    private registeredConsoleAliases: Readonly<Record<string, string>> = {};
    private consoleCommandDiscoveryEnabled = true;

    // Built lazily by handleCommand() because it needs the booted container,
    // the merged config tree, and (in dev) a compiled command manifest.
    private consoleKernel: ConsoleKernel | null = null;
    private compiledBundleLacksManifest = false;

    // Set by bootForCommand() before boot() runs; applyLoggerConfig()
    // threads it into the LoggerConfigurator so the console log transport
    // is capped for the whole command run. Null (the default, and always
    // for HTTP boots, `serve` and `queue:work`) leaves the configured
    // levels untouched.
    private consoleTransportLevelFloor: LogLevel | null = null;

    // Set by bootForCommand() for a detached child (`serve --detached`,
    // `queue:work --detached`): applyLoggerConfig() swaps the console
    // transport for a NullTransport and the phase-1 pre-config logger is
    // silenced, so structured logs flow only to the file transports.
    private consoleTransportSuppressed: boolean = false;

    // Captured at construction, logged at boot start (see boot()).
    private readonly configuredKernelChannels: readonly string[];

    // Lazily assigned during boot(). Accessed through requireConfigRepository()
    // so every code path that reads config after boot gets a safe, typed value
    // and every path that reads it too early fails with a descriptive error.
    private configRepository: ConfigRepository | null = null;

    // SystemKernel is constructed inside boot() because its construction depends on
    // values (hostname/port) sourced from config, which only exists after the
    // ConfigBootstrapper has run.
    private kernel!: SystemKernel;
    private booted: boolean = false;
    // True once run() has bound the HTTP listener. serverUrl / serverPort read
    // from the bound server, so they guard on this rather than on `booted` — a
    // booted-but-not-run app has no listener and no port yet. Flipped back to
    // false when the shutdown sequence completes its HTTP drain.
    private running: boolean = false;
    private corsConfigured: boolean = false;
    private activeShutdown: Promise<ShutdownReport> | null = null;
    // When the first termination signal arrived — duplicate deliveries of
    // that same press (see DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS) are
    // measured against this.
    private firstShutdownSignalAtMs: number | null = null;
    /**
     * When the last press onTerminationRequest() acted on arrived — its
     * duplicate deliveries are measured against this, so an echo of a
     * deliberate second press is ignored too.
     */
    private lastTerminationPressAtMs: number | null = null;

    /**
     * The SIGTERM/SIGINT listeners run() or onTerminationRequest() bound,
     * kept so they can be detached once the shutdown sequence settles — a
     * multi-boot process (embedded hosts, test suites) must not accumulate
     * listeners closed over disposed applications. Empty before either
     * binds them and after detachment.
     */
    private boundTerminationSignalListeners: ReadonlyArray<{
        readonly signalName: "SIGTERM" | "SIGINT";
        readonly listener: () => void;
    }> = [];

    /**
     * Bound beside the signal listeners, and detached with them: the guard
     * listens for the failures no kernel sees. Null before run() or
     * onTerminationRequest() binds it and after detachment, so a one-shot
     * command, which calls neither, never has one.
     */
    private uncaughtFailureGuard: UncaughtFailureGuard | null = null;
    private readonly uncaughtFailureReporter: UncaughtFailureReporter;

    /**
     * Runs work in the async context this application was constructed in.
     * An entry file constructs its application before any request,
     * transaction or log frame exists, so work run here is in none.
     */
    private readonly runOutsideAnyRequest: <ReturnType>(work: () => ReturnType) => ReturnType;

    /**
     * True from the first fatal failure the guard reports. The process
     * then exits with a failure code however its shutdown was started.
     */
    private hasSeenFatalFailure: boolean = false;

    /**
     * `app.unhandledRejections`, resolved during boot(). The framework's
     * default applies to an application that has not booted.
     */
    private unhandledRejectionPolicy: UnhandledRejectionPolicy = UnhandledRejectionPolicyResolver.DEFAULT_POLICY;

    // Built during boot(); null for an application that has not booted.
    private instanceRecorder: ServerInstanceRecorder | null = null;
    private readonly registeredShutdownCallbacks: ShutdownCallback[] = [];
    private readonly shutdownObservers: ShutdownObserver[] = [];
    // Resolved once during boot() from the optional `app.shutdown` block;
    // null until then (a never-booted shutdown falls back to the framework
    // defaults).
    private resolvedShutdownConfig: ResolvedShutdownConfig | null = null;

    public constructor(options: ApplicationOptions)
    {
        // Phase 1 of the logger bootstrap: stand up a console-only Logger so
        // any framework code running before ConfigBootstrapper completes
        // (Application init, config loading itself) can still produce log
        // output. Phase 2 reconfigures this same instance from
        // config('logging.*') after the repository is available.
        this.logger = new LoggerBootstrapper().bootDefault();
        this.uncaughtFailureReporter = new UncaughtFailureReporter(this.logger, () => this.activeShutdown !== null);
        this.runOutsideAnyRequest = AsyncLocalStorage.snapshot();

        // In a production bundle, `voltis build` embeds the absolute app root
        // in the compiled artefacts. In dev (bun run main.ts), no artefacts are
        // present and import.meta.dir is already the correct project root.
        const installedArtefacts = getCompiledArtefacts();
        this.basePath = installedArtefacts !== null ? installedArtefacts.applicationBasePath : options.basePath;
        this.router = new Router();
        this.middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        this.corsRequestProcessor = new CorsRequestProcessor();
        this.fatalBootErrorReporter = new FatalBootErrorReporter();
        this.configBootstrapper = new ConfigBootstrapper();
        this.loggerConfigurator = new LoggerConfigurator({ applicationBasePath: this.basePath });

        this.middlewareGlobalRegistry.registerBeforeMiddleware(
            new CorsMiddleware(this.corsRequestProcessor)
        );

        // Publish the instance to the GlobalApplicationAccessor only after
        // all fields are initialised, ensuring app() returns a complete object.
        setGlobalApplication(this);

        // Register every userland kernel definition supplied via the typed
        // `kernels` slot map. Each definition's `register()` call funnels
        // declared values (middleware, exception handlers, etc.) into the
        // existing fluent methods on Application, so the runtime kernels read
        // a fully wired Application at boot. Per-slot reads (instead of
        // Object.values) keep the path trivially minifier-safe and document
        // the intended channel ordering.
        const kernels = options.kernels ?? {};
        const configuredKernelChannels: string[] = [];

        if (kernels.http !== undefined)
        {
            kernels.http.register(this);
            this.registeredKernels.push(kernels.http);
            configuredKernelChannels.push("http");
        }

        if (kernels.job !== undefined)
        {
            kernels.job.register(this);
            this.registeredKernels.push(kernels.job);
            configuredKernelChannels.push("job");
        }

        if (kernels.console !== undefined)
        {
            kernels.console.register(this);
            this.registeredKernels.push(kernels.console);
            configuredKernelChannels.push("console");
        }

        this.configuredKernelChannels = configuredKernelChannels;
    }

    public get applicationName(): string
    {
        return this.requireConfigRepository().get<string>("app.name", DEFAULT_APPLICATION_NAME);
    }

    public get applicationEnvironment(): ApplicationEnvironment
    {
        return this.currentEnvironment();
    }

    public get applicationBasePath(): string
    {
        return this.basePath;
    }

    public get container(): ServiceContainer
    {
        if (!this.booted || this.kernel === undefined)
        {
            throw new Error(
                "Cannot access the service container before the application has booted. " +
                "Call app.boot() first."
            );
        }

        return this.kernel.container;
    }

    public currentEnvironment(): ApplicationEnvironment
    {
        return this.requireConfigRepository().get<ApplicationEnvironment>(
            "app.environment",
            DEFAULT_APPLICATION_ENVIRONMENT
        );
    }

    public isProduction(): boolean
    {
        return this.currentEnvironment() === ApplicationEnvironment.PRODUCTION;
    }

    public isDevelopment(): boolean
    {
        return this.currentEnvironment() === ApplicationEnvironment.DEVELOPMENT;
    }

    public isTesting(): boolean
    {
        return this.currentEnvironment() === ApplicationEnvironment.TEST;
    }

    public config<ValueType = unknown>(key: string): ValueType | undefined;
    public config<ValueType = unknown>(key: string, defaultValue: ValueType): ValueType;
    public config<ValueType = unknown>(key: string, defaultValue?: ValueType): ValueType | undefined
    {
        return this.requireConfigRepository().get<ValueType>(key, defaultValue as ValueType);
    }

    public routes(registerRoutes: (router: Router) => void): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register routes after the application has booted.");
        }

        registerRoutes(this.router);

        return this;
    }

    public middleware(...middlewareReferences: MiddlewareReference[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register middleware after the application has booted.");
        }

        this.middlewareGlobalRegistry.registerBeforeMiddleware(...middlewareReferences);

        return this;
    }

    public cors(corsConfig: CorsConfig): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register CORS after the application has booted.");
        }

        if (this.corsConfigured)
        {
            throw new Error("CORS has already been configured for this application.");
        }

        this.corsRequestProcessor.configureGlobalPolicy(corsConfig);
        this.corsConfigured = true;

        return this;
    }

    public afterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register middleware after the application has booted.");
        }

        this.middlewareGlobalRegistry.registerAfterMiddleware(...middlewareReferences);

        return this;
    }

    /**
     * Register one or more application-wide input transforms. Each transform is
     * applied, in declaration order, to the parsed body of every request before
     * the handler runs. The HTTP kernel definition funnels its declared
     * `inputTransforms` field through here, so userland declares transforms on
     * the kernel rather than calling this method directly.
     *
     * Distinct from middleware: a transform reshapes parsed input at the parse
     * layer, one lifecycle phase earlier than request/response middleware.
     */
    public inputTransforms(...inputTransformReferences: InputTransformReference[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register input transforms after the application has booted.");
        }

        this.inputTransformGlobalRegistry.registerInputTransforms(...inputTransformReferences);

        return this;
    }

    /**
     * Register one or more global exception handler mappings. Each mapping
     * binds a set of exception classes to a handler that will be given a
     * first chance to render or report the exception before the framework
     * default runs.
     *
     * Dispatch walks the thrown exception's prototype chain and runs the
     * handler mapped to the closest registered ancestor — specific classes
     * automatically beat their base classes regardless of registration
     * order. Each exception class can appear in at most one mapping;
     * duplicates are rejected at boot with `DuplicateExceptionMappingError`.
     * The framework's `DefaultExceptionHandler` always runs as the safety
     * floor for anything no userland handler claims.
     */
    public exceptionHandlers(...mappings: ExceptionHandlerMapping[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register exception handlers after the application has booted.");
        }

        this.registeredExceptionHandlers.push(...mappings);

        return this;
    }

    /**
     * Register the views HTML error pages are rendered with: a view class
     * for a status from 400 to 599, and one under `default` for every
     * status with none of its own. An application declares them as
     * `errorViews` on its HTTP kernel, which calls this.
     *
     * They apply wherever the framework's default handler renders an
     * HTML error page: an exception no handler of the application's
     * claimed, and a request that matched no route. A status with no
     * view, and a view that fails to render, get the built-in page. A
     * key that is not `default` or such a status, a value that is not a
     * class, and a key mapped twice throw `InvalidErrorViewMappingError`
     * here, at boot.
     */
    public errorViews(definitions: ErrorViewDefinitions): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register error views after the application has booted.");
        }

        this.registeredErrorViews = this.registeredErrorViews.with(definitions);

        return this;
    }

    /**
     * Register a one-off cleanup callback for graceful shutdown — app-level
     * wiring that doesn't naturally belong to a module's `shutdown()` hook.
     * Callbacks run sequentially in registration order, after the HTTP
     * drain and BEFORE module hooks, so everything modules provide (and
     * the logger) is still fully usable inside them. A throwing callback
     * is logged and recorded; the remaining callbacks and shutdown steps
     * still run. Registrable any time before shutdown begins — including
     * after boot.
     */
    public onShutdown(callback: ShutdownCallback): this
    {
        if (this.activeShutdown !== null)
        {
            throw new Error("Cannot register a shutdown callback once shutdown has begun.");
        }

        this.registeredShutdownCallbacks.push(callback);

        return this;
    }

    /**
     * Attach a progress observer for the graceful-shutdown sequence — the
     * watching counterpart to {@link onShutdown}'s doing. The console
     * `serve` command attaches its terminal reporter here; embedders can
     * attach their own. Observers are additive (notified in registration
     * order), purely presentational, and guarded — a throwing observer
     * never breaks shutdown. With none attached the sequence is narrated
     * by the logger alone.
     */
    public onShutdownProgress(observer: ShutdownObserver): this
    {
        if (this.activeShutdown !== null)
        {
            throw new Error("Cannot attach a shutdown observer once shutdown has begun.");
        }

        this.shutdownObservers.push(observer);

        return this;
    }

    /**
     * Hands a long-running command each request that it stop, for as long
     * as it runs: SIGTERM and SIGINT, and a fatal failure.
     *
     * `queue:work` drains its running job on the first press of a signal
     * and stops waiting on a second. One press of Ctrl+C can reach the
     * process more than once (see `DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS`), so
     * deliveries inside that window count as one, and `listener` hears each
     * press once, with `isRepeat` set on every press after the first.
     *
     * A fatal failure is an uncaught exception, or an unhandled rejection
     * when `app.unhandledRejections` is `'exit'`. `listener` hears the
     * first one, so the command can stop its work and return, and
     * {@link handleCommand} then answers with a failure code whatever the
     * command returned. A second one exits the process at once.
     *
     * The listeners stay bound until `shutdown()` settles, so a press or a
     * failure during the shutdown that follows the command is never left to
     * the runtime's default, which would end the process with its logs
     * unflushed. If no press came before the shutdown began, the first
     * press during it waits for the shutdown, which the entry exits after.
     * A press when one has already come, before the shutdown or during it,
     * forces the exit, as it does for `serve`. A fatal failure during that
     * shutdown is not handed to `listener`: the process exits with code 1
     * when the shutdown settles.
     *
     * Bound once per application, and never beside `run()`'s own handlers.
     * Refused once shutdown has begun: the listeners are detached when it
     * settles, so ones bound after that would never be detached, and
     * SIGTERM and SIGINT would never again end the process.
     */
    public onTerminationRequest(listener: TerminationRequestListener): this
    {
        if (this.activeShutdown !== null)
        {
            throw new Error("Cannot hand termination requests to a command once shutdown has begun.");
        }

        const handleTerminationSignal = (signalName: "SIGTERM" | "SIGINT"): void =>
        {
            const lastPressAtMs = this.lastTerminationPressAtMs;

            if (lastPressAtMs !== null && this.isDuplicateSignalDelivery(lastPressAtMs))
            {
                return;
            }

            this.lastTerminationPressAtMs = performance.now();

            if (this.activeShutdown !== null)
            {
                if (lastPressAtMs !== null)
                {
                    this.announceForcedExit(signalName);
                    process.exit(1);
                }

                log().channel("Application").info(
                    `Received ${signalName} during an in-progress shutdown; exiting when it completes...`
                );

                return;
            }

            listener({ cause: TerminationCause.Signal, signalName: signalName, isRepeat: lastPressAtMs !== null });
        };

        const handOnFatalFailure = (): void =>
        {
            listener({ cause: TerminationCause.FatalFailure });
        };

        this.bindTerminationListeners(handleTerminationSignal, handOnFatalFailure);

        return this;
    }

    /**
     * Register command classes that live OUTSIDE the conventional scan
     * roots (e.g. shipped by a package). Commands inside
     * `modules/<M>/Interface/Commands/` or `shared/Interface/Commands/`
     * are auto-discovered and never need explicit registration. The
     * console kernel definition funnels its declared `commands` field
     * through here.
     */
    public consoleCommands(...commandClasses: CommandClass[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register console commands after the application has booted.");
        }

        this.registeredConsoleCommands.push(...commandClasses);

        return this;
    }

    /**
     * Register console-channel exception handler mappings — the CLI
     * analogue of `exceptionHandlers()`. Same dispatch semantics:
     * prototype-chain matching, closest registered ancestor wins,
     * duplicates rejected at boot.
     */
    public consoleExceptionHandlers(...mappings: ConsoleExceptionHandlerMapping[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register console exception handlers after the application has booted.");
        }

        this.registeredConsoleExceptionHandlers.push(...mappings);

        return this;
    }

    /**
     * Register job-channel exception handler mappings. Same dispatch
     * semantics as the other channels: prototype-chain matching, closest
     * registered ancestor wins, duplicates rejected at boot.
     */
    public jobExceptionHandlers(...mappings: JobExceptionHandlerMapping[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register job exception handlers after the application has booted.");
        }

        this.registeredJobExceptionHandlers.push(...mappings);

        return this;
    }

    /**
     * The job-channel exception handler mappings, which the job runtime
     * reads at boot.
     */
    public get jobExceptionHandlerMappings(): readonly JobExceptionHandlerMapping[]
    {
        return this.registeredJobExceptionHandlers;
    }

    /** Register shorthand → full command name aliases (e.g. `{ sync: "calendar:sync" }`). */
    public consoleCommandAliases(aliases: Readonly<Record<string, string>>): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register console command aliases after the application has booted.");
        }

        this.registeredConsoleAliases = { ...this.registeredConsoleAliases, ...aliases };

        return this;
    }

    /**
     * Disable the command-manifest auto-discovery scan entirely; only
     * framework commands and explicitly registered classes dispatch.
     */
    public disableConsoleCommandDiscovery(): this
    {
        if (this.booted)
        {
            throw new Error("Cannot change console command discovery after the application has booted.");
        }

        this.consoleCommandDiscoveryEnabled = false;

        return this;
    }

    /**
     * The console channel's entry point: turns one argv into one exit
     * code through the runtime console kernel. The application must be
     * booted first — and `run()` is deliberately NOT required: console
     * commands never bind the HTTP socket.
     *
     * Long-running commands (`serve`) keep the returned promise pending
     * for the lifetime of the process, so entry files can follow the
     * settled command with `await app.shutdown()` and then
     * `process.exit(exitCode)` — the close runs only for one-shot
     * commands, and a caller that dispatches in-process (a test, an
     * embedder) owns calling {@link shutdown} the same way once it is
     * done with the application.
     *
     * A long-running command that stopped because of a fatal failure (see
     * {@link onTerminationRequest}) is answered with `ExitCode.Failure`,
     * whatever the command itself returned: the process must not report
     * success, and a supervisor reads a worker's exit code 0 as a planned
     * recycle to replace at once, with no crash backoff.
     */
    public async handleCommand(argumentVector: readonly string[]): Promise<number>
    {
        if (!this.booted)
        {
            throw new Error(
                "Cannot handle a console command before the application has booted. Call app.boot() first."
            );
        }

        const consoleKernel = await this.resolveConsoleKernel();
        const exitCode = await consoleKernel.handle(argumentVector);

        return this.hasSeenFatalFailure ? ExitCode.Failure : exitCode;
    }

    /**
     * Programmatic command invocation from application code (a route
     * handler, a controller, another command). Prefer passing the command
     * class — reference-first wiring that survives renames and
     * minification because the name is read from the class's own
     * `signature` literal — and fall back to the raw command name string
     * for genuinely dynamic dispatch:
     *
     * ```ts
     * await app.callCommand(SendEmailsCommand, ["42", "--queue=priority"]);
     * await app.callCommand("email:send", ["42"]);
     * ```
     */
    public async callCommand(
        command: string | CommandClass,
        parameters: readonly string[] = []
    ): Promise<{ readonly exitCode: number }>
    {
        if (!this.booted)
        {
            throw new Error(
                "Cannot call a console command before the application has booted. Call app.boot() first."
            );
        }

        const commandName = typeof command === "string" ? command : command.signature.commandName;
        const consoleKernel = await this.resolveConsoleKernel();

        return consoleKernel.call(commandName, parameters);
    }

    /**
     * Boots the application for a console-command dispatch: identical to
     * {@link boot} except that the console log transport is capped so the
     * boot narrative stays out of the command's terminal output. The cap
     * derives from the argv's global verbosity flags (default WARN; `-v`
     * restores INFO, `-vv`/`-vvv` the full narrative, `--quiet` errors
     * only) and is skipped entirely for `serve` and `queue:work`, whose
     * terminal is their console. File transports always receive the full
     * boot log regardless.
     *
     * Entry points that dispatch commands (`bin/voltis`, the argv-aware
     * `main.ts`) call this instead of `boot()`; plain HTTP entry points
     * keep calling `boot()`.
     */
    public async bootForCommand(argumentVector: readonly string[]): Promise<void>
    {
        this.consoleTransportLevelFloor = ConsoleBootLoggingPolicy.resolveConsoleTransportFloor(argumentVector);
        this.consoleTransportSuppressed = ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression(argumentVector);

        if (this.consoleTransportSuppressed === true)
        {
            // A detached child's stdout is a capture file nobody
            // tails. Phase 1 of the logger bootstrap is console-only, and
            // the root gate treats a SILENT minimum as suppress-all — the
            // pre-config equivalent of the NullTransport swap that
            // applyLoggerConfig() performs for phase 2. Genuine pre-config
            // fatals still reach the capture file: FatalBootErrorReporter
            // writes via console.error, bypassing the logger by design.
            this.logger.setLevel(LogLevel.SILENT);
        }
        else if (this.consoleTransportLevelFloor !== null)
        {
            // Phase 1 of the logger bootstrap is console-only, so its
            // global minimum IS the console minimum. The floor is always
            // at least INFO (the phase-1 default), so this never lowers
            // the pre-config verbosity. Phase 2 re-applies the floor per
            // transport via applyLoggerConfig().
            this.logger.setLevel(this.consoleTransportLevelFloor);
        }

        await this.boot();
    }

    /**
     * THE canonical process entry: owns the whole command-line
     * sequence — boot, dispatch, graceful shutdown — and returns the
     * process exit code, so an app's `main.ts` collapses to
     * `process.exit(await app.runFromCommandLine())` and the sequence's
     * ordering and failure semantics can evolve as framework updates
     * rather than as edits to every app's entry file.
     *
     * The contract, stage by stage:
     *   - An empty argv dispatches `serve` — one entry for every
     *     channel. `serve` never settles the returned promise (its
     *     signal handlers own teardown and process exit), so the
     *     `process.exit` wrapping this only ever fires for one-shot
     *     commands.
     *   - A framework command on the bootless tier (such as `queue:stop`,
     *     `server:status`, `key:generate`, `build`, or
     *     `queue:start --supervise`, which runs the queue supervisor)
     *     dispatches on the bootless console kernel before anything boots,
     *     as `bun voltis` dispatches it, so it works when the app's config
     *     or code would fail to boot. Nothing has booted, so nothing is
     *     shut down after it, and a failure in it meets only the
     *     framework's default exception handler, never the handlers the
     *     app's console kernel declares.
     *   - A boot failure returns `ExitCode.Failure` with nothing to
     *     tear down. `boot()` renders the fatal banner via
     *     `FatalBootErrorReporter` for failures inside its lifecycle
     *     and marks them reported; anything unmarked (booting an
     *     already-booted application) is printed here directly — exit
     *     code 1 never leaves stderr empty.
     *   - A dispatch failure after a successful boot (a
     *     command-manifest authoring error — the kernel guards its own
     *     pipeline) prints the curated message and still FALLS THROUGH
     *     to the shutdown: a failed command must still drain database
     *     pools and flush the log transports carrying the failure's own
     *     log lines.
     *   - A teardown failure returns `ExitCode.Failure` even when the
     *     command succeeded — a run that cannot tear down cleanly is
     *     not a clean run. The coordinator has already logged the
     *     failing step.
     *   - A fatal failure in a long-running command that took the
     *     termination requests (`queue:work`) returns `ExitCode.Failure`
     *     through `handleCommand()`. One that arrives during the
     *     shutdown, after the command's exit code was read, exits the
     *     process with code 1 as the shutdown settles, before this method
     *     returns. A one-shot command binds no listener for such
     *     failures, so the runtime's own handling applies to it.
     *
     * The granular calls (`bootForCommand` / `handleCommand` /
     * `shutdown`) stay public for embedders that need to interleave
     * their own work; this method is their blessed composition.
     * (`ConsoleBootstrap` mirrors the same sequence for the
     * `bun voltis` path — deliberately separately, because it drives
     * the app through a cross-version structural interface that cannot
     * assume this method exists.)
     */
    public async runFromCommandLine(
        argumentVector: readonly string[] = process.argv.slice(2)
    ): Promise<number>
    {
        // A queue worker's lease thread re-enters this entry, with no argv
        // of its own, so it hands over here before anything boots or
        // serves. Its exit code, once the thread has finished, ends the
        // thread through the entry's own process.exit().
        if (LeaseThread.isCurrentThread())
        {
            return await LeaseThread.serve();
        }

        // The framework's bootless commands run without booting, found by
        // name as `bun voltis` finds them, so `queue:stop` and `server:stop`
        // can stop processes whose app no longer boots, and the supervisor
        // `queue:start` spawns from this entry runs from a deploy that has
        // only the bundle: it needs neither the config nor the env, and
        // each worker it starts boots the app itself.
        const frameworkCommandRegistry = FrameworkCommandRegistry.standard();

        if (frameworkCommandRegistry.isBootlessInvocation(argumentVector))
        {
            return await this.runOnBootlessKernel(argumentVector, frameworkCommandRegistry);
        }

        const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ["serve"];

        try
        {
            await this.bootForCommand(consoleArgumentVector);
        }
        catch (bootError)
        {
            // Mechanical, never assumed: boot()'s catch renders the
            // fatal banner and MARKS the error it rendered. Anything
            // unmarked — booting an already-booted application, or any
            // future throw before the banner path — is printed here,
            // so an exit code of 1 can never leave stderr empty.
            if (this.fatalBootErrorReporter.hasReported(bootError) === false)
            {
                // eslint-disable-next-line no-console -- so a failed boot never exits with nothing on stderr, as the comment above says
                console.error(ControlCharacterSanitiser.sanitiseMultiline(
                    ThrownValueDescriber.messageOf(bootError)
                ));
            }

            return ExitCode.Failure;
        }

        let exitCode: number;

        try
        {
            exitCode = await this.handleCommand(consoleArgumentVector);
        }
        catch (dispatchError)
        {
            // console.error rather than the logger, mirroring
            // FatalBootErrorReporter: the message must reach the
            // terminal regardless of the one-shot console log floor.
            // eslint-disable-next-line no-console -- the command's failure must reach the terminal whatever the console log level
            console.error(ControlCharacterSanitiser.sanitiseMultiline(
                ThrownValueDescriber.messageOf(dispatchError)
            ));

            exitCode = ExitCode.Failure;
        }

        try
        {
            await this.shutdown();
        }
        catch (shutdownError)
        {
            // The coordinator has already logged the failing step; the
            // terminal render names the teardown failure where the
            // operator is looking, and the run exits non-zero even when
            // the command itself succeeded.
            // eslint-disable-next-line no-console -- the shutdown has logged the failing step; this shows it where the operator is looking
            console.error(ControlCharacterSanitiser.sanitiseMultiline(
                ThrownValueDescriber.messageOf(shutdownError)
            ));

            return ExitCode.Failure;
        }

        return exitCode;
    }

    /**
     * Dispatches on the bootless console kernel, with no config tree, no
     * container and nothing booted, as `bin/voltis` dispatches a bootless
     * command.
     */
    private async runOnBootlessKernel(
        argumentVector: readonly string[],
        frameworkCommandRegistry: FrameworkCommandRegistry
    ): Promise<number>
    {
        return await new ConsoleKernel({
            basePath: this.basePath,
            frameworkCommandRegistry: frameworkCommandRegistry,
            consoleConfig: defaultConsoleConfig,
        }).handle(argumentVector);
    }

    public async boot(): Promise<void>
    {
        // A queue worker's lease thread must be handed over by its entry
        // file before anything boots, as runFromCommandLine() does. An
        // entry that boots without doing so is refused here, before any
        // config or module loads and before any port is bound.
        if (LeaseThread.isCurrentThread())
        {
            throw new LeaseThreadBootRefusedError();
        }

        if (this.booted)
        {
            throw new Error("Application has already been booted.");
        }

        try
        {
            // Before anything loads: a Bun older than the framework
            // supports is refused, and a newer one is warned about.
            BunVersionRequirement.ofFramework().enforceOn(Bun.version);

            // The initialisation narrative logs here rather than in the
            // constructor — construction and boot are immediate neighbours
            // in every entry point, and logging after boot begins lets
            // pre-boot policy (bootForCommand's console log floor) gate
            // these lines like the rest of the boot narrative.
            log().channel("Application").info("Initialising application...");

            // Surface which channels are wired so a missing kernel is
            // visible at boot rather than silently producing no userland
            // config. Optional slots make adding new channels (WebSocket,
            // etc.) non-breaking; this log is the developer's "did I
            // forget one?" check.
            log().channel("Application").info(
                this.configuredKernelChannels.length === 0
                    ? "Configured kernels: (none)"
                    : `Configured kernels: ${this.configuredKernelChannels.join(", ")}`
            );

            log().channel("Application").info("Application initialised successfully...");

            log().channel("Application").info("Application boot process started...");

            log().channel("Application").info("Loading configuration...");
            this.configRepository = await this.configBootstrapper.bootstrap(this.basePath);
            log().channel("Application").info("Configuration loaded successfully.");

            this.requireApplicationConfig();
            const resolvedShutdownConfig = this.resolveShutdownConfig();
            this.resolvedShutdownConfig = resolvedShutdownConfig;
            this.unhandledRejectionPolicy = UnhandledRejectionPolicyResolver.resolve(
                this.requireConfigRepository().get<unknown>("app.unhandledRejections", undefined)
            );
            this.applyLoggerConfig();
            this.warnOfDebugModeInProduction();
            this.configureCorsFromConfig();

            // Run each registered kernel definition's `boot()` lifecycle hook
            // before the system kernel takes over. Definitions can use this to
            // perform channel-specific work that depends on configuration but
            // must happen before module discovery/registration. Default
            // `boot()` is a no-op, so apps that do not override it pay nothing.
            for (const kernel of this.registeredKernels)
            {
                await kernel.boot();
            }

            // Guaranteed present by requireApplicationConfig() above, so a
            // plain getOrFail read (no default) is correct here.
            const hostname = this.requireConfigRepository().getOrFail<string>("app.hostname");
            const port = this.requireConfigRepository().getOrFail<number>("app.port");

            // The single-instance guard + status recorder is built here —
            // not in the kernel — because everything the on-disk record
            // needs (app identity, the resolved shutdown budget, the
            // configured log file paths) lives on the Application at this
            // point in the boot. `run()` arms it via ServerManager.
            const instanceRecorder = new ServerInstanceRecorder({
                basePath: this.basePath,
                metadata: {
                    appName: this.applicationName,
                    environment: this.currentEnvironment(),
                    resolvedShutdownTimeoutMs: resolvedShutdownConfig.timeoutMs,
                    entry: process.argv[1] ?? "unknown",
                    logFiles: this.logger.describeFileTransportPaths(),
                },
            });
            this.instanceRecorder = instanceRecorder;

            log().channel("Application").info("Initialising system kernel...");
            this.kernel = new SystemKernel({
                basePath: this.basePath,
                application: this,
                configRepository: this.configRepository,
                router: this.router,
                middlewareGlobalRegistry: this.middlewareGlobalRegistry,
                inputTransformGlobalRegistry: this.inputTransformGlobalRegistry,
                corsRequestProcessor: this.corsRequestProcessor,
                hostname: hostname,
                port: port,
                frameworkModules: frameworkModules,
                exceptionHandlers: this.registeredExceptionHandlers,
                errorViews: this.registeredErrorViews,
                instanceRecorder: instanceRecorder,
            });

            await this.kernel.boot();

            this.booted = true;
        }
        catch (error)
        {
            // Print a clear developer-friendly banner, then re-throw so the caller
            // (typically main.ts) decides whether to exit the process. Keeping the
            // framework free of process.exit keeps it embeddable and testable.
            this.fatalBootErrorReporter.report("application boot", error);
            throw error;
        }
    }

    public run(): void
    {
        if (!this.booted)
        {
            throw new Error("Cannot run the application before booting it.");
        }

        try
        {
            log().channel("Application").info("Application running...");
            this.kernel.run();
            this.running = true;
            this.registerShutdownSignalHandlers();

            // The server is now accepting requests — seal every global
            // slot's write surface. A bind or reset from here on would
            // swap the service under in-flight requests, so it fails
            // loud until shutdown() settles.
            GlobalServiceSlot.sealBinds();
        }
        catch (error)
        {
            // The bind may have succeeded before a later run step threw —
            // release the instance files best-effort so the lock cannot
            // keep naming a process that is about to die. (Never throws;
            // stale detection reclaims anything it could not remove.)
            this.kernel.releaseServerInstanceFiles();

            // Print a clear developer-friendly banner, then re-throw so the caller
            // (typically main.ts) decides whether to exit the process. Keeping the
            // framework free of process.exit keeps it embeddable and testable.
            this.fatalBootErrorReporter.report("application run", error);
            throw error;
        }
    }

    /**
     * The full URL the HTTP server bound to, available after `run()`. With
     * `app.port` set to `0` the OS assigns an ephemeral port, so this is the
     * only way to learn where the server is actually listening.
     */
    public get serverUrl(): string
    {
        if (!this.running)
        {
            throw new Error("Cannot read the server URL before the application has booted and run.");
        }

        return this.kernel.serverUrl;
    }

    /**
     * The actual port the HTTP server bound to, available after `run()` — the
     * OS-assigned port when `app.port` is `0`.
     */
    public get serverPort(): number
    {
        if (!this.running)
        {
            throw new Error("Cannot read the server port before the application has booted and run.");
        }

        return this.kernel.serverPort;
    }

    /**
     * The overall shutdown ceiling the application resolved at boot,
     * `app.shutdown.timeoutMs` with its default applied, in milliseconds.
     * A queue worker reports it to its supervisor, which waits that long,
     * plus the worker's drain, before it force-kills the worker.
     */
    public get shutdownTimeoutMs(): number
    {
        if (this.resolvedShutdownConfig === null)
        {
            throw new Error("Cannot read the shutdown timeout before the application has booted.");
        }

        return this.resolvedShutdownConfig.timeoutMs;
    }

    /**
     * Run the graceful-shutdown sequence: drain the HTTP listener
     * (stream-aware, bounded by `app.shutdown.httpDrainTimeoutMs`), run
     * {@link onShutdown} callbacks, run module `shutdown()` hooks in
     * reverse registration order (userland, then framework), dispose the
     * container, and finally drain and close the logger. The whole run
     * races the `app.shutdown.timeoutMs` watchdog.
     *
     * Resolves with a {@link ShutdownReport} on a clean run. Rejects with
     * `ShutdownStepFailedError` when a step failed (the sequence is
     * best-effort — every later step still ran), or `ShutdownTimedOutError`
     * when the watchdog fired — in that case the hung step's promise is
     * left dangling and may keep the event loop alive until the process
     * exits.
     *
     * Deliberately does not call `process.exit()` — the framework stays
     * embeddable and testable, and the caller (typically the signal handler
     * registered by `run()`) decides the exit code: 0 on resolution, 1 on
     * rejection, and 1 either way once a fatal failure has been seen.
     *
     * Idempotent: concurrent and repeated calls coalesce onto one
     * sequence. The shutdown announcement is logged at `warn` when the
     * application was actually serving (stopping a live server is
     * operationally significant) and at `info` otherwise — a one-shot
     * console command's teardown is routine housekeeping, and the
     * console channel's WARN floor keeps it off command output.
     */
    public async shutdown(): Promise<ShutdownReport>
    {
        if (this.activeShutdown !== null)
        {
            return this.activeShutdown;
        }

        const shutdownCoordinator = new ShutdownCoordinator({
            // Only a booted application has a kernel to tear down; the
            // coordinator records kernel steps as skipped otherwise.
            kernel: this.booted ? this.kernel : null,
            logger: this.logger,
            shutdownCallbacks: [...this.registeredShutdownCallbacks],
            // A never-booted shutdown has no resolved config — fall back to
            // the framework defaults rather than requiring a config tree.
            timings: this.resolvedShutdownConfig ?? {
                httpDrainTimeoutMs: DEFAULT_HTTP_DRAIN_TIMEOUT_MS,
                timeoutMs: DEFAULT_SHUTDOWN_TIMEOUT_MS,
            },
            observers: [...this.shutdownObservers],
            markHttpStopped: () =>
            {
                this.running = false;
            },
            // Read before the sequence flips it: a serving app announces
            // its shutdown at warn, a never-served process at info.
            isStoppingLiveServer: this.running,
        });

        this.activeShutdown = shutdownCoordinator.run();

        // The termination listeners' job ends with the sequence — detach
        // on settle, whichever way it settles. This is a side-observer: the
        // rejection stays observable to callers on the returned promise,
        // and the force-exit window stays open for the whole in-flight
        // sequence.
        const detachTerminationListeners = (): void => this.detachTerminationListeners();
        this.activeShutdown.then(detachTerminationListeners, detachTerminationListeners);

        // Serving ends with the sequence — reopen the slots' write
        // surface on settle (whichever way it settles) so tests and a
        // subsequent in-process boot can bind again.
        const unsealSlotBinds = (): void => GlobalServiceSlot.unsealBinds();
        this.activeShutdown.then(unsealSlotBinds, unsealSlotBinds);

        return this.activeShutdown;
    }

    /**
     * Builds the runtime console kernel once per process: userland
     * commands come from the compiled artefacts' manifest in production
     * or a (cache-backed) manifest compile in development, merged with
     * the framework registry and everything the console kernel
     * definition declared. Memoised — repeated `callCommand()` chains
     * never recompile.
     */
    private async resolveConsoleKernel(): Promise<ConsoleKernel>
    {
        if (this.consoleKernel !== null)
        {
            return this.consoleKernel;
        }

        const commandManifest = await this.resolveCommandManifest();

        const consoleConfig = this.requireConfigRepository().getOrFail<ConsoleConfigShape>("console");

        this.consoleKernel = new ConsoleKernel({
            basePath: this.basePath,
            frameworkCommandRegistry: FrameworkCommandRegistry.standard(),
            consoleConfig: consoleConfig,
            serviceContainer: this.container,
            application: this,
            explicitCommands: this.registeredConsoleCommands,
            exceptionHandlers: this.registeredConsoleExceptionHandlers,
            aliases: this.registeredConsoleAliases,
            commandManifest: commandManifest,
            compiledBundleLacksManifest: this.compiledBundleLacksManifest,
        });

        return this.consoleKernel;
    }

    /**
     * Userland commands come from the compiled artefacts' embedded
     * manifest in a production bundle (no filesystem, no AST — names
     * resolve to class keys, class keys resolve through the registry
     * by identity) or a cache-backed manifest compile in development.
     */
    private async resolveCommandManifest(): Promise<CommandManifest>
    {
        if (this.consoleCommandDiscoveryEnabled === false)
        {
            return CommandManifest.empty();
        }

        const installedArtefacts = getCompiledArtefacts();

        if (installedArtefacts !== null)
        {
            if (installedArtefacts.commandManifestPayload !== undefined)
            {
                return new CommandManifest(installedArtefacts.commandManifestPayload);
            }

            // An installed bundle without the payload comes from an older
            // build wrapper. The compiled-artefacts contract is "no
            // filesystem, no AST" — and the source tree is not deployed
            // beside the bundle anyway, so the dev scan would silently
            // yield zero commands. Be loud instead.
            this.compiledBundleLacksManifest = true;

            log().channel("Console").warn(
                "This compiled bundle embeds no command manifest — userland commands are " +
                "unavailable. Rebuild the app with a current 'voltis build' to embed it."
            );

            return CommandManifest.empty();
        }

        return new CommandManifestCompiler().compile(this.basePath);
    }

    private requireConfigRepository(): ConfigRepository
    {
        if (this.configRepository === null)
        {
            throw new Error(
                "Application config has not been loaded yet. " +
                "Call app.boot() before reading config values via the Application instance."
            );
        }

        return this.configRepository;
    }

    /**
     * Fail loud at boot if `config/app.ts` is missing (or incomplete).
     * The framework binds the server from `app.hostname` / `app.port`,
     * and those keys come only from that file — its absence is a
     * deployment error, not a supported "no app config" mode. Runs right
     * after config loads so the most fundamental config file is validated
     * before any other boot work depends on it.
     */
    private requireApplicationConfig(): void
    {
        const configRepository = this.requireConfigRepository();

        for (const requiredKey of REQUIRED_APP_CONFIG_KEYS)
        {
            if (configRepository.has(requiredKey) === false)
            {
                throw new AppConfigMissingError(requiredKey);
            }
        }
    }

    /**
     * Warns when `app.debug` is on in an app that runs in production.
     * Debug mode is for development, so a production server runs with it
     * off. Nothing the framework does changes with it yet, so this warns
     * rather than refusing to boot. It runs after the app's own logging
     * is set up, so the warning reaches its configured transports, and
     * in every process the app boots in: the server, a queue worker and
     * a command.
     */
    private warnOfDebugModeInProduction(): void
    {
        if (this.isProduction() === false || this.requireConfigRepository().get<unknown>("app.debug", false) !== true)
        {
            return;
        }

        log().channel("Application").warn(
            "app.debug is on, and this application runs in production (app.environment is 'production'). Debug " +
            "mode is for development: set APP_DEBUG=false where the app runs."
        );
    }

    private configureCorsFromConfig(): void
    {
        // `config/cors.ts` is a required file like every other config
        // file — its absence is a deployment error, not a "CORS disabled"
        // mode. Checked before the programmatic short-circuit so the file
        // is required even when CORS was also configured via app.cors().
        if (this.requireConfigRepository().has("cors") === false)
        {
            throw new CorsConfigMissingError();
        }

        if (this.corsConfigured)
        {
            return;
        }

        const corsConfig = this.requireConfigRepository().getOrFail<CorsConfig>("cors");

        this.corsRequestProcessor.configureGlobalPolicy(corsConfig);
        this.corsConfigured = true;
    }

    private applyLoggerConfig(): void
    {
        // `config/logging.ts` is a required file like every other config
        // file — fail loud if it is absent rather than booting on with the
        // unconfigured Phase 1 bootstrap logger.
        if (this.requireConfigRepository().has("logging") === false)
        {
            throw new LoggingConfigMissingError();
        }

        const loggingConfigShape = this.requireConfigRepository().getOrFail<LoggingConfigShape>("logging");

        this.loggerConfigurator.apply(this.logger, loggingConfigShape, {
            consoleTransportMinimumLevelFloor: this.consoleTransportLevelFloor,
            consoleTransportSuppressed: this.consoleTransportSuppressed,
        });
    }

    /**
     * SIGTERM/SIGINT → graceful shutdown → exit 0, or exit 1 when the
     * sequence failed or timed out. Registered with `process.on` (not
     * `once`) deliberately: a repeat signal while a shutdown is already
     * running is the operator insisting — announce it and force-exit
     * immediately rather than letting the default handler kill the process
     * silently mid-teardown. Repeat deliveries inside the
     * duplicate-delivery window are the SAME press echoed through the
     * process group and wrapper forwarding, never an escalation — they are
     * ignored so one Ctrl+C in a terminal always gets the graceful path.
     *
     * A signal that lands while a PROGRAMMATIC `shutdown()` is already in
     * flight is a real request to terminate, not an echo — it joins the
     * running sequence, and the process exits with that sequence's outcome.
     * Without the join, `process.on` would suppress the runtime's default
     * terminate behaviour and the signal would be dropped entirely — under
     * an orchestrator the pod would then hang until SIGKILL.
     *
     * A fatal failure takes the same graceful path and always exits 1 —
     * see {@link endRunAfterFatalFailure}.
     *
     * The listeners are detached once the shutdown sequence settles — see
     * {@link detachTerminationListeners}.
     */
    private registerShutdownSignalHandlers(): void
    {
        const handleShutdownSignal = (signalName: string): void => {

            if (this.activeShutdown !== null)
            {
                if (this.firstShutdownSignalAtMs === null)
                {
                    // Programmatic shutdown in flight and no signal seen
                    // yet: this is the first signal, so record it (only
                    // genuine repeats after it escalate) and chain the
                    // process exit onto the coalesced sequence.
                    this.firstShutdownSignalAtMs = performance.now();
                    log().channel("Application").info(`Received ${signalName} during an in-progress shutdown; exiting when it completes...`);
                    this.exitWhenShutdownSettles();
                    return;
                }

                if (this.isDuplicateSignalDelivery(this.firstShutdownSignalAtMs))
                {
                    return;
                }

                this.announceForcedExit(signalName);
                process.exit(1);
            }

            this.firstShutdownSignalAtMs = performance.now();
            log().channel("Application").info(`Received ${signalName}; beginning graceful shutdown...`);
            this.exitWhenShutdownSettles();
        };

        const shutDownAfterFatalFailure = (): void =>
        {
            this.exitWithFailureWhenShutdownSettles();
        };

        this.bindTerminationListeners(handleShutdownSignal, shutDownAfterFatalFailure);
    }

    /**
     * Binds everything that can end the process's run, kept for
     * {@link detachTerminationListeners}: one handler for SIGTERM and
     * SIGINT, and the guard that listens for uncaught failures and hands
     * the first fatal one to `stopAfterFatalFailure`. Two owners would each
     * act on every press and every failure, so a second binding is refused.
     */
    private bindTerminationListeners(
        handleSignal: (signalName: "SIGTERM" | "SIGINT") => void,
        stopAfterFatalFailure: () => void
    ): void
    {
        if (this.boundTerminationSignalListeners.length > 0)
        {
            throw new Error(
                "SIGTERM and SIGINT are already handled by this application: run() and onTerminationRequest() " +
                "each bind them once, and never both."
            );
        }

        const terminationListener = (): void => handleSignal("SIGTERM");
        const interruptListener = (): void => handleSignal("SIGINT");

        process.on("SIGTERM", terminationListener);
        process.on("SIGINT", interruptListener);

        this.boundTerminationSignalListeners = [
            { signalName: "SIGTERM", listener: terminationListener },
            { signalName: "SIGINT", listener: interruptListener },
        ];

        this.uncaughtFailureGuard = new UncaughtFailureGuard({
            eventSource: process,
            reporter: this.uncaughtFailureReporter,
            unhandledRejectionPolicy: this.unhandledRejectionPolicy,
            runOutsideFailingContext: (work) => this.runOutsideAnyRequest(work),
            onFatalFailure: () => this.endRunAfterFatalFailure(stopAfterFatalFailure),
            onRepeatedFatalFailure: () => this.exitAtOnceAfterRepeatedFatalFailure(),
        });
        this.uncaughtFailureGuard.attach();
    }

    /**
     * Remove the SIGTERM/SIGINT listeners and the uncaught-failure guard
     * that `run()` or `onTerminationRequest()` bound. Called once the
     * shutdown sequence settles — their job (starting a graceful shutdown
     * or a drain, force-exiting on an insisting second signal or a second
     * fatal failure) ends with the sequence, and leaving them attached
     * would accumulate listeners over disposed applications in a process
     * that boots more than one app. Idempotent, and a no-op when neither
     * bound them.
     */
    private detachTerminationListeners(): void
    {
        for (const { signalName, listener } of this.boundTerminationSignalListeners)
        {
            process.off(signalName, listener);
        }

        this.boundTerminationSignalListeners = [];

        this.uncaughtFailureGuard?.detach();
        this.uncaughtFailureGuard = null;
    }

    /**
     * Chain the process exit code onto the active shutdown sequence —
     * `shutdown()` coalesces, so calling it here either starts the
     * sequence or joins the one already running. Exit 0 on a clean run,
     * and 1 when it failed, timed out, or a fatal failure was seen before
     * it settled.
     */
    private exitWhenShutdownSettles(): void
    {
        this.shutdown()
            .then(() =>
            {
                process.exit(this.hasSeenFatalFailure ? ExitCode.Failure : ExitCode.Success);
            })
            .catch(function() {
                process.exit(ExitCode.Failure);
            });
    }

    /**
     * What the first fatal failure does: the process is to end with a
     * failure code, after a graceful shutdown.
     *
     * With no shutdown running, `stopAfterFatalFailure` decides how the
     * work stops: `serve` starts the shutdown itself, and a long-running
     * command is told, so it can stop its own work and return to the entry
     * that shuts down after it.
     *
     * With a shutdown already running, whatever started it (a signal, a
     * programmatic call, or the teardown that follows a command), the
     * process exits with code 1 when that shutdown settles. That covers a
     * command's teardown after its exit code has already been read, which
     * would otherwise report the command's own code.
     *
     * A served instance's pid and status files are left on disk, so
     * `server:status` reports an unclean exit.
     */
    private endRunAfterFatalFailure(stopAfterFatalFailure: () => void): void
    {
        this.hasSeenFatalFailure = true;
        this.instanceRecorder?.recordEndedByFatalFailure();

        if (this.activeShutdown !== null)
        {
            this.exitWithFailureWhenShutdownSettles();

            return;
        }

        stopAfterFatalFailure();
    }

    /**
     * Exit with code 1 once the shutdown sequence settles, whichever way it
     * settles, starting the sequence when none is running.
     */
    private exitWithFailureWhenShutdownSettles(): void
    {
        const exitWithFailure = (): void =>
        {
            process.exit(ExitCode.Failure);
        };

        if (this.activeShutdown === null)
        {
            this.shutdown().then(exitWithFailure, exitWithFailure);

            return;
        }

        // Chained on the running sequence itself, never on a new call to
        // shutdown(): this reaction then runs before the code that was
        // already awaiting the shutdown resumes, so an entry file holding
        // a command's exit code cannot exit with it first.
        this.activeShutdown.then(exitWithFailure, exitWithFailure);
    }

    /**
     * A fatal failure after the first: the shutdown the first one started
     * can no longer be trusted to finish, so the process exits now. The
     * guard has already written the failure's record synchronously, and
     * only synchronous output survives the exit, so observers are told
     * synchronously too.
     */
    private exitAtOnceAfterRepeatedFatalFailure(): void
    {
        for (const observer of this.shutdownObservers)
        {
            try
            {
                observer.forcedExitAfterFatalFailure?.();
            }
            catch (observerError)
            {
                LastResortErrorWriter.write(
                    "A shutdown observer failed while announcing the exit after a repeated fatal failure",
                    observerError
                );
            }
        }

        process.exit(ExitCode.Failure);
    }

    /**
     * Whether a termination signal arriving during an active shutdown is
     * an echo of the press that started it. One Ctrl+C is delivered to the
     * whole foreground process group AND re-forwarded by wrapper processes
     * (`bun voltis serve` runs the app under a wrapper), so the same press
     * lands here more than once within milliseconds. A deliberate "force
     * it" press arrives well after the window.
     */
    private isDuplicateSignalDelivery(firstSignalAtMs: number): boolean
    {
        const elapsedSinceFirstSignalMs = performance.now() - firstSignalAtMs;

        return elapsedSinceFirstSignalMs < Application.DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS;
    }

    /**
     * Announce a second-signal force-exit. Only synchronous output can
     * survive the immediate `process.exit(1)` that follows — the logger's
     * async queue may already be mid-close — so observers get a
     * synchronous `forcedExit` notification and, with none attached, one
     * direct stderr line stands in.
     */
    private announceForcedExit(signalName: string): void
    {
        for (const observer of this.shutdownObservers)
        {
            try
            {
                observer.forcedExit(signalName);
            }
            catch (observerError)
            {
                // The forced exit proceeds regardless — but surface the
                // observer failure synchronously (the logger cannot be
                // trusted this close to process.exit).
                LastResortErrorWriter.write(
                    "A shutdown observer failed while announcing the forced exit",
                    observerError
                );
            }
        }

        if (this.shutdownObservers.length === 0)
        {
            LastResortErrorWriter.writeLine(
                `Forced exit: second ${signalName} received during graceful shutdown — exiting immediately.`
            );
        }
    }

    /**
     * Resolve the optional `app.shutdown` block off the config tree. The
     * validation itself — defaults, per-key bounds, the fail-loud
     * `InvalidShutdownTimeoutError` and the drain-exceeds-ceiling warning
     * — is owned by {@link ShutdownConfigResolver}.
     */
    private resolveShutdownConfig(): ResolvedShutdownConfig
    {
        return ShutdownConfigResolver.resolve(
            this.requireConfigRepository().get<AppShutdownConfigShape | undefined>("app.shutdown", undefined)
        );
    }
}
