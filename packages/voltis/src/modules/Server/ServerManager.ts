import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { Router } from "@voltis/modules/Http/main";

export class ServerManager
{
    private httpServer!: HttpServer;
    private readonly router: Router;

    public constructor(router: Router)
    {
        this.router = router;
    }

    public boot()
    {
        console.log("Server manager booting...");
        this.httpServer = new HttpServer(this.router);
    }

    public startAll(): void
    {
        this.httpServer.start();
    }
}