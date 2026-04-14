import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Context } from "@voltis/modules/Http/Context";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";

export class HttpServer
{
    private readonly httpKernel: HttpKernel;
    private server: ReturnType<typeof Bun.serve> | null = null;

    public constructor(
        router: Router,
        middlewareGlobalRegistry: MiddlewareGlobalRegistry,
        corsRequestProcessor: CorsRequestProcessor | null = null
    )
    {
        this.httpKernel = new HttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor);
    }

    public start(hostname: string = "0.0.0.0", port: number = 80): void
    {
        this.server = Bun.serve({
            hostname: hostname,
            port: port,
            fetch: async (request) => {
                const context = Context.create(request);
                return await this.httpKernel.handle(context);
            }
        });

        console.log(`HTTP server started on ${this.server.hostname}:${this.server.port}`);
    }
}
