import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";

export class ServerManager
{
    private httpServer!: HttpServer;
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
        console.log("Server manager booting...");
        this.httpServer = new HttpServer(
            this.router,
            this.middlewareGlobalRegistry,
            this.corsRequestProcessor
        );
    }

    public startAll(): void
    {
        this.httpServer.start();
    }
}