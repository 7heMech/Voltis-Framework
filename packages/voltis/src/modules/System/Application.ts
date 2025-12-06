import { Kernel } from "@voltis/modules/System/Kernel";

export class Application {

    private name: string = "";

    private environment: string = "";

    private booted: boolean = false;

    private basePath: string = "";

    private kernel!: Kernel;

    public constructor()
    {
        console.log("Initialising application...");
    }

    public boot()
    {
        console.log("Application boot process started...");

        console.log("Initialising kernel...");
        this.kernel = new Kernel();
    }

    public run()
    {

    }
}