import { Kernel } from "@voltis/modules/System/Kernel";
import { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";

export class Application
{
    private name: string = "";
    private environment: string = "";
    private booted: boolean = false;
    private basePath: string = "";
    private kernel!: Kernel;

    public constructor(options: ApplicationOptions)
    {
        console.log("Initialising application...");

        this.name = options.name ?? "Voltis Application";
        this.environment = options.environment ?? "development";
        this.basePath = options.basePath;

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
    public boot()
    {
        console.log("Application boot process started...");

        console.log("Initialising kernel...");
        this.kernel = new Kernel();
        this.kernel.boot();
    }

    public run()
    {
        console.log("Application running...");
        this.kernel.run();
    }
}