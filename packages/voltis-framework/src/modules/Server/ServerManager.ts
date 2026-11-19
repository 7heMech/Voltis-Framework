import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import type { HttpServerStopOptions } from "@voltis/modules/Server/HttpServer";
import type { ServerInstanceRecorder } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import type { ResolvedStreamingConfig } from "@voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { RequestSessionBinding } from "@voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import type { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { Router } from "@voltis/modules/Http/main";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { FormMethodOverride } from "@voltis/modules/Http/FormMethodOverride";
import { RequestIdPolicy } from "@voltis/modules/Http/RequestId/RequestIdPolicy";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import type { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";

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
    // Stamps the default security response headers; SystemKernel always
    // supplies one (configured, or the default policy on headless boots).
    readonly securityHeaderStamper: SecurityHeaderStamper;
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
    // The session system, threaded through to the kernel and each request's
    // Context. Optional — a boot without the Session module has none.
    readonly sessionBinding?: RequestSessionBinding | undefined;
    // The view renderer, threaded through to each request's Context so its
    // response can render a view. Optional — a boot without the View
    // module has none, and `response.view()` then throws if used.
    readonly viewRenderer?: ViewRenderer | undefined;
    // Whether a form may name the method its request is handled as
    // (`http.allowMethodSpoofing`), threaded through to each request.
    // Optional — off when omitted.
    readonly allowMethodSpoofing?: boolean | undefined;
    // Whether each request is given an id, and where the id is shown (the
    // `http.requestId` block), threaded through to the server. Optional —
    // the standard policy when omitted.
    readonly requestIdPolicy?: RequestIdPolicy | undefined;
    // The files of the application's `public/` folder, unbuilt: the server
    // walks the folder as it starts. Optional — a manager given none serves
    // no public file.
    readonly publicFileIndex?: PublicFileIndex | undefined;
    // The views the application mapped to error statuses, threaded
    // through to the kernel's default exception handler. Optional.
    readonly errorViews?: ErrorViewMap | undefined;
    // The single-instance guard + status/heartbeat recorder, built by the
    // Application (it holds the config, logger paths, and shutdown timings
    // the record needs). Optional — direct kernel-less constructions in
    // tests omit it, and the run path then performs no instance recording.
    readonly instanceRecorder?: ServerInstanceRecorder | undefined;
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
    private readonly securityHeaderStamper: SecurityHeaderStamper;
    private readonly urlGenerator: UrlGenerator | undefined;
    private readonly hostname: string;
    private readonly port: number;
    private readonly exceptionHandlers: readonly ExceptionHandlerMapping[];
    private readonly globalMaxBodySize: number | null;
    private readonly inputExpander: BracketKeyExpander;
    private readonly streamingConfig: ResolvedStreamingConfig | undefined;
    private readonly sessionBinding: RequestSessionBinding | undefined;
    private readonly viewRenderer: ViewRenderer | undefined;
    private readonly allowMethodSpoofing: boolean;
    private readonly requestIdPolicy: RequestIdPolicy;
    private readonly publicFileIndex: PublicFileIndex;
    private readonly errorViews: ErrorViewMap | undefined;
    private readonly instanceRecorder: ServerInstanceRecorder | null;

    public constructor(options: ServerManagerOptions)
    {
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.inputTransformGlobalRegistry = options.inputTransformGlobalRegistry ?? new InputTransformGlobalRegistry();
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.serviceContainer = options.serviceContainer;
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.cookieManager = options.cookieManager;
        this.securityHeaderStamper = options.securityHeaderStamper;
        this.urlGenerator = options.urlGenerator;
        this.hostname = options.hostname;
        this.port = options.port;
        this.exceptionHandlers = options.exceptionHandlers ?? [];
        this.globalMaxBodySize = options.globalMaxBodySize ?? null;
        this.inputExpander = options.inputExpander;
        this.streamingConfig = options.streamingConfig;
        this.sessionBinding = options.sessionBinding;
        this.viewRenderer = options.viewRenderer;
        this.allowMethodSpoofing = options.allowMethodSpoofing ?? FormMethodOverride.ALLOWED_BY_DEFAULT;
        this.requestIdPolicy = options.requestIdPolicy ?? RequestIdPolicy.standard();
        this.publicFileIndex = options.publicFileIndex ?? PublicFileIndex.empty();
        this.errorViews = options.errorViews;
        this.instanceRecorder = options.instanceRecorder ?? null;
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
            securityHeaderStamper: this.securityHeaderStamper,
            urlGenerator: this.urlGenerator,
            exceptionHandlers: this.exceptionHandlers,
            globalMaxBodySize: this.globalMaxBodySize,
            inputExpander: this.inputExpander,
            streamingConfig: this.streamingConfig,
            sessionBinding: this.sessionBinding,
            viewRenderer: this.viewRenderer,
            allowMethodSpoofing: this.allowMethodSpoofing,
            requestIdPolicy: this.requestIdPolicy,
            publicFileIndex: this.publicFileIndex,
            errorViews: this.errorViews,
        });
    }

    public startAll(): void
    {
        // Guard BEFORE the bind, record AFTER it succeeds — a refused or
        // failed start must never leave instance files claiming a server
        // that does not exist.
        this.instanceRecorder?.assertNoLiveInstance();

        // Walked here, as the server starts, and never at a command's or a
        // queue worker's boot, which serve no request.
        this.publicFileIndex.build();
        this.warnOfRoutesBehindPublicFiles();

        // Read here for the same reason: only a server sends pages that
        // name the front-end build's files. A manifest that cannot be
        // used throws, and the server does not start.
        this.viewRenderer?.loadAssetManifest();

        this.httpServer.start(this.hostname, this.port);

        this.instanceRecorder?.recordStarted(
            {
                hostname: this.hostname,
                port: this.httpServer.boundPort,
                url: this.httpServer.url,
            },
            () => ({
                requestsServed: this.httpServer.requestsServed,
                activeRequests: this.httpServer.activeRequestCount,
            })
        );
    }

    /**
     * A public file is answered ahead of routing, so a route with the
     * same path as one is never reached by a `GET`. Each such route is
     * almost certainly a mistake on one side or the other, so the server
     * names them as it starts. Only a route with no parameters in its
     * path is checked: a route such as `/:slug` matches every file's
     * path by design.
     */
    private warnOfRoutesBehindPublicFiles(): void
    {
        const shadowedPaths = this.publicFileIndex.urlPaths()
            .filter((urlPath) => this.router.hasStaticRoute(HttpMethod.GET, urlPath));

        if (shadowedPaths.length === 0)
        {
            return;
        }

        log().channel("Server").warn(
            "A file in the public folder has the same path as a GET route. The file is served, and the route is " +
            "never reached by a GET or a HEAD. Remove or rename one of the two.",
            { paths: shadowedPaths }
        );
    }

    public async stopAll(options?: HttpServerStopOptions): Promise<void>
    {
        try
        {
            await this.httpServer.stop(options);
        }
        finally
        {
            // recordStopped is idempotent and never throws (removal
            // failures are logged), so a drain error is never masked here.
            this.instanceRecorder?.recordStopped();
        }
    }

    /**
     * Best-effort release of the pid/status files for failure paths where
     * the bind succeeded but `run()` still threw — the normal removal
     * rides {@link stopAll}. Safe to call in any state.
     */
    public releaseInstanceFiles(): void
    {
        this.instanceRecorder?.recordStopped();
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
