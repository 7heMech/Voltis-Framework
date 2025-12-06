import { HttpServer } from "@voltis/modules/Server/HttpServer";

export class ServerManager
{
    private httpServer!: HttpServer;

    public constructor()
    {

    }

    public boot()
    {
        console.log("Server manager booting...");
        this.httpServer = new HttpServer();
    }

    public startAll(): void
    {
        this.httpServer.start();
    }
}