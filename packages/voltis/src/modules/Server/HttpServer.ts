import { HttpKernel } from "@voltis/modules/Http/HttpKernel";

export class HttpServer
{
    private httpKernel: HttpKernel;
    private server: ReturnType<typeof Bun.serve> | null = null;

    public constructor()
    {
        this.httpKernel = new HttpKernel();
    }

    public start(hostname: string = "0.0.0.0", port: number = 80): void
    {
        this.server = Bun.serve({
            hostname: hostname,
            port: port,
            fetch: (request) => this.httpKernel.handle(request)
        });

        console.log(`HTTP server started on ${this.server.hostname}:${this.server.port}`);
    }
}