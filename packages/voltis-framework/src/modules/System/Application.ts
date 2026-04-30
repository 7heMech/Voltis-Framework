import { ConfigBootstrapper } from "@voltis/modules/Config/ConfigBootstrapper";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { ApplicationEnvironment } from "@voltis/modules/Config/Types/ApplicationEnvironment";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/main";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import type { MiddlewareReference } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FatalBootErrorReporter } from "@voltis/modules/System/FatalBootErrorReporter";
import { frameworkModules } from "@voltis/modules/System/FrameworkModules";
import { setGlobalApplication } from "@voltis/modules/System/GlobalApplicationAccessor";
import { Kernel } from "@voltis/modules/System/Kernel";
import { getCompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
import { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";

const DEFAULT_APPLICATION_NAME = "Voltis Application";
const DEFAULT_APPLICATION_ENVIRONMENT: ApplicationEnvironment = ApplicationEnvironment.DEVELOPMENT;
const DEFAULT_HOSTNAME = "0.0.0.0";
const DEFAULT_PORT = 80;

export class Application
{
    private readonly basePath: string;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor;
    private readonly fatalBootErrorReporter: FatalBootErrorReporter;
    private readonly configBootstrapper: ConfigBootstrapper;

    // Lazily assigned during boot(). Accessed through requireConfigRepository()
    // so every code path that reads config after boot gets a safe, typed value
    // and every path that reads it too early fails with a descriptive error.
    private configRepository: ConfigRepository | null = null;

    // Kernel is constructed inside boot() because its construction depends on
    // values (hostname/port) sourced from config, which only exists after the
    // ConfigBootstrapper has run.
    private kernel!: Kernel;
    private booted: boolean = false;
    private corsConfigured: boolean = false;

    public constructor(options: ApplicationOptions)
    {
        // TODO: Remove these console.logs and use a structured logger, logging module to be created.
        console.log("Initialising application...");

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

        this.middlewareGlobalRegistry.registerBeforeMiddleware(
            new CorsMiddleware(this.corsRequestProcessor)
        );

        // Publish the instance to the GlobalApplicationAccessor only after
        // all fields are initialised, ensuring app() returns a complete object.
        setGlobalApplication(this);

        console.log("Application initialised successfully...");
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

    public async boot(): Promise<void>
    {
        if (this.booted)
        {
            throw new Error("Application has already been booted.");
        }

        try
        {
            console.log("Application boot process started...");

            console.log("Loading configuration...");
            this.configRepository = await this.configBootstrapper.bootstrap(this.basePath);
            console.log("Configuration loaded successfully.");

            this.configureCorsFromConfig();

            const hostname = this.config<string>("app.hostname", DEFAULT_HOSTNAME);
            const port = this.config<number>("app.port", DEFAULT_PORT);

            console.log("Initialising kernel...");
            this.kernel = new Kernel({
                basePath: this.basePath,
                application: this,
                configRepository: this.configRepository,
                router: this.router,
                middlewareGlobalRegistry: this.middlewareGlobalRegistry,
                corsRequestProcessor: this.corsRequestProcessor,
                hostname: hostname,
                port: port,
                frameworkModules: frameworkModules,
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
            console.log("Application running...");
            this.kernel.run();
        }
        catch (error)
        {
            // Print a clear developer-friendly banner, then re-throw so the caller
            // (typically main.ts) decides whether to exit the process. Keeping the
            // framework free of process.exit keeps it embeddable and testable.
            this.fatalBootErrorReporter.report("application run", error);
            throw error;
        }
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

    private configureCorsFromConfig(): void
    {
        if (this.corsConfigured)
        {
            return;
        }

        const corsConfig = this.requireConfigRepository().get<CorsConfig>("cors");

        if (corsConfig === undefined)
        {
            return;
        }

        this.corsRequestProcessor.configureGlobalPolicy(corsConfig);
        this.corsConfigured = true;
    }
}
