import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type ServerManagerOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly trustedProxyResolver: ForwardedHeaderResolver;
    readonly cookieManager: CookieManager;
    readonly hostname: string;
    readonly port: number;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    // The global `http.maxBodySize` in bytes (null when the boot has no
    // `config/http.ts` — headless kernels). Threaded like hostname/port.
    readonly globalMaxBodySize?: number | null;
};

export class ServerManager
{
    private httpServer!: HttpServer;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly serviceContainer: ServiceContainer;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private readonly cookieManager: CookieManager;
    private readonly hostname: string;
    private readonly port: number;
    private readonly exceptionHandlers: readonly ExceptionHandlerMapping[];
    private readonly globalMaxBodySize: number | null;

    public constructor(options: ServerManagerOptions)
    {
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.serviceContainer = options.serviceContainer;
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.cookieManager = options.cookieManager;
        this.hostname = options.hostname;
        this.port = options.port;
        this.exceptionHandlers = options.exceptionHandlers ?? [];
        this.globalMaxBodySize = options.globalMaxBodySize ?? null;
    }

    public boot(): void
    {
        log().channel("Server").debug("Server manager booting...");
        this.httpServer = new HttpServer({
            router: this.router,
            middlewareGlobalRegistry: this.middlewareGlobalRegistry,
            corsRequestProcessor: this.corsRequestProcessor,
            serviceContainer: this.serviceContainer,
            trustedProxyResolver: this.trustedProxyResolver,
            cookieManager: this.cookieManager,
            exceptionHandlers: this.exceptionHandlers,
            globalMaxBodySize: this.globalMaxBodySize,
        });
    }

    public startAll(): void
    {
        this.httpServer.start(this.hostname, this.port);
    }

    public async stopAll(): Promise<void>
    {
        await this.httpServer.stop();
    }

    public get boundPort(): number
    {
        return this.httpServer.boundPort;
    }

    public get url(): string
    {
        return this.httpServer.url;
    }
}
