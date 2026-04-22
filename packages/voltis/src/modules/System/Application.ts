import { Kernel } from "@voltis/modules/System/Kernel";
import { FatalBootErrorReporter } from "@voltis/modules/System/FatalBootErrorReporter";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/main";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import type { MiddlewareReference } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";

export class Application
{
    private readonly name: string;
    private readonly environment: string;
    private readonly basePath: string;
    private readonly hostname: string;
    private readonly port: number;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor;
    private readonly fatalBootErrorReporter: FatalBootErrorReporter;

    // Kernel is constructed lazily inside boot() because its construction depends on
    // values the user may still be assembling (router, middleware, CORS).
    private kernel!: Kernel;
    private booted: boolean = false;
    private corsConfigured: boolean = false;

    public constructor(options: ApplicationOptions)
    {
        // TODO: Remove these console.logs and use a structured logger, logging module to be created.
        console.log("Initialising application...");

        this.name = options.name ?? "Voltis Application";
        this.environment = options.environment ?? "development";
        this.basePath = options.basePath;
        this.hostname = options.hostname ?? "0.0.0.0";
        this.port = options.port ?? 80;
        this.router = new Router();
        this.middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        this.corsRequestProcessor = new CorsRequestProcessor();
        this.fatalBootErrorReporter = new FatalBootErrorReporter();
        this.middlewareGlobalRegistry.registerBeforeMiddleware(
            new CorsMiddleware(this.corsRequestProcessor)
        );

        console.log("Application initialised successfully...");
    }

    public get applicationName(): string
    {
        return this.name;
    }

    public get applicationEnvironment(): string
    {
        return this.environment;
    }

    public get applicationBasePath(): string
    {
        return this.basePath;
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

            console.log("Initialising kernel...");
            this.kernel = new Kernel({
                basePath: this.basePath,
                router: this.router,
                middlewareGlobalRegistry: this.middlewareGlobalRegistry,
                corsRequestProcessor: this.corsRequestProcessor,
                hostname: this.hostname,
                port: this.port,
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
}
