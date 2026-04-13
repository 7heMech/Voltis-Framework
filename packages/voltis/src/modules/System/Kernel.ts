import { ServerManager } from "@voltis/modules/Server/ServerManager";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";

export class Kernel
{
    private serverManager!: ServerManager;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;

    public constructor(router: Router, middlewareGlobalRegistry: MiddlewareGlobalRegistry)
    {
        this.router = router;
        this.middlewareGlobalRegistry = middlewareGlobalRegistry;
    }

    public boot()
    {
        console.log("Kernel booting...");
        console.log("Initialising routing...");
        this.router.compile();
        console.log(`Routing initialised with ${this.router.count()} compiled routes.`);

        this.serverManager = new ServerManager(this.router, this.middlewareGlobalRegistry);
        this.serverManager.boot();
    }

    public run()
    {
        this.serverManager.startAll();
    }
}