import { ServerManager } from "@voltis/modules/Server/ServerManager";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";

export class Kernel
{
    private serverManager!: ServerManager;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;

    public constructor(
        router: Router,
        middlewareGlobalRegistry: MiddlewareGlobalRegistry,
        corsRequestProcessor: CorsRequestProcessor | null = null
    )
    {
        this.router = router;
        this.middlewareGlobalRegistry = middlewareGlobalRegistry;
        this.corsRequestProcessor = corsRequestProcessor;
    }

    public boot()
    {
        console.log("Kernel booting...");
        console.log("Initialising routing...");
        this.router.compile();
        console.log(`Routing initialised with ${this.router.count()} compiled routes.`);

        this.serverManager = new ServerManager(
            this.router,
            this.middlewareGlobalRegistry,
            this.corsRequestProcessor
        );
        this.serverManager.boot();
    }

    public run()
    {
        this.serverManager.startAll();
    }
}