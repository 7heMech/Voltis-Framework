import { Kernel } from "@voltis/modules/System/Kernel";
import { Router } from "@voltis/modules/Http/main";
import { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";

export class Application
{
    private name: string = "";
    private environment: string = "";
    private booted: boolean = false;
    private basePath: string = "";
    private kernel!: Kernel;
    private readonly router: Router;

    public constructor(options: ApplicationOptions)
    {
        console.log("Initialising application...");

        this.name = options.name ?? "Voltis Application";
        this.environment = options.environment ?? "development";
        this.basePath = options.basePath;
        this.router = new Router();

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

    public boot()
    {
        if (this.booted)
        {
            throw new Error("Application has already been booted.");
        }

        console.log("Application boot process started...");

        console.log("Initialising kernel...");
        this.kernel = new Kernel(this.router);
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