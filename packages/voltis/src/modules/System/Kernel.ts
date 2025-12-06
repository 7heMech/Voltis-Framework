import { ServerManager } from "@voltis/modules/Server/ServerManager";

export class Kernel
{
    private serverManager!: ServerManager;

    public constructor()
    {

    }

    public boot()
    {
        console.log("Kernel booting...");
        this.serverManager = new ServerManager();
        this.serverManager.boot();
    }

    public run()
    {
        this.serverManager.startAll();
    }
}