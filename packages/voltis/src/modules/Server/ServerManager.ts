import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";

export class ServerManager
{
    private httpServer!: HttpServer;
    private readonly router: Router;
    private readonly middlewareRegistry: MiddlewareGlobalRegistry;

    public constructor(router: Router, middlewareRegistry: MiddlewareGlobalRegistry)
    {
        this.router = router;
        this.middlewareRegistry = middlewareRegistry;
    }

    public boot()
    {
        console.log("Server manager booting...");
        this.httpServer = new HttpServer(this.router, this.middlewareRegistry);
    }

    public startAll(): void
    {
        this.httpServer.start();
    }
}