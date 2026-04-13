import { Kernel } from "@voltis/modules/System/Kernel";
import { Router } from "@voltis/modules/Http/main";
import type { MiddlewareReference } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";

export class Application
{
    private name: string = "";
    private environment: string = "";
    private booted: boolean = false;
    private basePath: string = "";
    private kernel!: Kernel;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;

    public constructor(options: ApplicationOptions)
    {
        console.log("Initialising application...");

        this.name = options.name ?? "Voltis Application";
        this.environment = options.environment ?? "development";
        this.basePath = options.basePath;
        this.router = new Router();
        this.middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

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

        // The callback is used to register routes with the router.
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

    public afterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        if (this.booted)
        {
            throw new Error("Cannot register middleware after the application has booted.");
        }

        this.middlewareGlobalRegistry.registerAfterMiddleware(...middlewareReferences);

        return this;
    }

    public boot()
    {
        if (this.booted)
        {
            throw new Error("Application has already been booted.");
        }

        console.log("Application boot process started...");

        console.log("Initialising kernel...");
        this.kernel = new Kernel(this.router, this.middlewareGlobalRegistry);
        this.kernel.boot();
        this.booted = true;
    }

    public run()
    {
        if (!this.booted)
        {
            throw new Error("Cannot run the application before booting it.");
        }

        console.log("Application running...");
        this.kernel.run();
    }
}