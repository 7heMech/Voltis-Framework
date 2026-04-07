import { ServerManager } from "@voltis/modules/Server/ServerManager";
import { Router } from "@voltis/modules/Http/main";

export class Kernel
{
    private serverManager!: ServerManager;
    private readonly router: Router;

    public constructor(router: Router)
    {
        this.router = router;
    }

    public boot()
    {
        console.log("Kernel booting...");
        console.log("Initialising routing...");
        this.router.compile();
        console.log(`Routing initialised with ${this.router.count()} compiled routes.`);

        this.serverManager = new ServerManager(this.router);
        this.serverManager.boot();
    }

    public run()
    {
        this.serverManager.startAll();
    }
}