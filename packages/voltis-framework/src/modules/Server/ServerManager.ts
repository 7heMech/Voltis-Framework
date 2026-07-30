import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import type { HttpServerStopOptions } from "@voltis/modules/Server/HttpServer";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import type { ResolvedStreamingConfig } from "@voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { Router } from "@voltis/modules/Http/main";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type ServerManagerOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    // The application-wide input-transform registry, threaded down to the kernel
    // alongside the middleware registry. Optional — a headless boot with no
    // declared transforms omits it and the kernel uses an empty registry.
    readonly inputTransformGlobalRegistry?: InputTransformGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly trustedProxyResolver: ForwardedHeaderResolver;
    readonly cookieManager: CookieManager;
    // Threaded through to the per-request Context for `context.redirect`.
    // Optional — a headless boot with no HttpFrameworkModule has none.
    readonly urlGenerator?: UrlGenerator | undefined;
    readonly hostname: string;
    readonly port: number;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    // The global `http.maxBodySize` in bytes (null when the boot has no
    // `config/http.ts` — headless kernels). Threaded like hostname/port.
    readonly globalMaxBodySize?: number | null;
    // Expands bracket-notation form / query keys; threaded through to the server for request construction.
    readonly inputExpander: BracketKeyExpander;
    // Resolved streaming settings (SSE heartbeat interval)
    readonly streamingConfig?: ResolvedStreamingConfig | undefined;
};

export class ServerManager
{
    private httpServer!: HttpServer;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly inputTransformGlobalRegistry: InputTransformGlobalRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly serviceContainer: ServiceContainer;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private readonly cookieManager: CookieManager;
    private readonly urlGenerator: UrlGenerator | undefined;
    private readonly hostname: string;
    private readonly port: number;
    private readonly exceptionHandlers: readonly ExceptionHandlerMapping[];
    private readonly globalMaxBodySize: number | null;
    private readonly inputExpander: BracketKeyExpander;
    private readonly streamingConfig: ResolvedStreamingConfig | undefined;

    public constructor(options: ServerManagerOptions)
    {
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.inputTransformGlobalRegistry = options.inputTransformGlobalRegistry ?? new InputTransformGlobalRegistry();
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.serviceContainer = options.serviceContainer;
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.cookieManager = options.cookieManager;
        this.urlGenerator = options.urlGenerator;
        this.hostname = options.hostname;
        this.port = options.port;
        this.exceptionHandlers = options.exceptionHandlers ?? [];
        this.globalMaxBodySize = options.globalMaxBodySize ?? null;
        this.inputExpander = options.inputExpander;
        this.streamingConfig = options.streamingConfig;
    }

    public boot(): void
    {
        log().channel("Server").debug("Server manager booting...");
        this.httpServer = new HttpServer({
            router: this.router,
            middlewareGlobalRegistry: this.middlewareGlobalRegistry,
            inputTransformGlobalRegistry: this.inputTransformGlobalRegistry,
            corsRequestProcessor: this.corsRequestProcessor,
            serviceContainer: this.serviceContainer,
            trustedProxyResolver: this.trustedProxyResolver,
            cookieManager: this.cookieManager,
            urlGenerator: this.urlGenerator,
            exceptionHandlers: this.exceptionHandlers,
            globalMaxBodySize: this.globalMaxBodySize,
            inputExpander: this.inputExpander,
            streamingConfig: this.streamingConfig,
        });
    }

    public startAll(): void
    {
        this.httpServer.start(this.hostname, this.port);
    }

    public async stopAll(options?: HttpServerStopOptions): Promise<void>
    {
        await this.httpServer.stop(options);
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
