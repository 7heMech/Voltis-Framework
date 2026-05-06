import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type ServerManagerOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly hostname: string;
    readonly port: number;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
};

export class ServerManager
{
    private httpServer!: HttpServer;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly serviceContainer: ServiceContainer;
    private readonly hostname: string;
    private readonly port: number;
    private readonly exceptionHandlers: readonly ExceptionHandlerMapping[];

    public constructor(options: ServerManagerOptions)
    {
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.serviceContainer = options.serviceContainer;
        this.hostname = options.hostname;
        this.port = options.port;
        this.exceptionHandlers = options.exceptionHandlers ?? [];
    }

    public boot(): void
    {
        log().channel("Server").debug("Server manager booting...");
        this.httpServer = new HttpServer({
            router: this.router,
            middlewareGlobalRegistry: this.middlewareGlobalRegistry,
            corsRequestProcessor: this.corsRequestProcessor,
            serviceContainer: this.serviceContainer,
            exceptionHandlers: this.exceptionHandlers,
        });
    }

    public startAll(): void
    {
        this.httpServer.start(this.hostname, this.port);
    }
}
