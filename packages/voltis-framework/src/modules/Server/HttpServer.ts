import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Context } from "@voltis/modules/Http/Context";
import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import type { ResolvedStreamingConfig } from "@voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type HttpServerOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    // The application-wide input-transform registry, forwarded to the kernel
    // alongside the middleware registry. Optional — a headless boot with no
    // declared transforms omits it and the kernel uses an empty registry.
    readonly inputTransformGlobalRegistry?: InputTransformGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly trustedProxyResolver: ForwardedHeaderResolver;
    readonly cookieManager: CookieManager;
    // Resolved once at boot and threaded so each per-request Context can build
    // its Redirector synchronously. Absent on a headless boot with no
    // HttpFrameworkModule — `context.redirect` then throws if used.
    readonly urlGenerator?: UrlGenerator | undefined;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    // The global `http.maxBodySize` in bytes, threaded from the merged
    // config by SystemKernel (like hostname/port). `null` / omitted —
    // headless boots without `config/http.ts` — disables the framework
    // cap and leaves Bun's own transport default in charge.
    readonly globalMaxBodySize?: number | null;
    // Expands bracket-notation form / query keys; threaded into each request at construction.
    readonly inputExpander: BracketKeyExpander;
    // Resolved streaming settings (SSE heartbeat interval), threaded from the
    // merged config by SystemKernel like `globalMaxBodySize`. Omitted on
    // headless boots — the response helpers then use the framework default.
    readonly streamingConfig?: ResolvedStreamingConfig | undefined;
};

export class HttpServer
{
    private readonly httpKernel: HttpKernel;
    private readonly router: Router;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private readonly cookieManager: CookieManager;
    private readonly urlGenerator: UrlGenerator | undefined;
    private readonly globalMaxBodySize: number | null;
    private readonly inputExpander: BracketKeyExpander;
    private readonly streamingConfig: ResolvedStreamingConfig | undefined;
    private server: ReturnType<typeof Bun.serve> | null = null;

    // The server's bound scheme is fixed for its lifetime — captured once
    // from `server.url` after `Bun.serve(...)` returns, never recomputed
    // per request. Defaults to http until `start()` reads the real value.
    private boundScheme: HttpScheme = HttpScheme.Http;

    public constructor(options: HttpServerOptions)
    {
        this.router = options.router;
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.cookieManager = options.cookieManager;
        this.urlGenerator = options.urlGenerator;
        this.globalMaxBodySize = options.globalMaxBodySize ?? null;
        this.inputExpander = options.inputExpander;
        this.streamingConfig = options.streamingConfig;

        this.httpKernel = new HttpKernel({
            router: options.router,
            middlewareGlobalRegistry: options.middlewareGlobalRegistry,
            inputTransformGlobalRegistry: options.inputTransformGlobalRegistry ?? new InputTransformGlobalRegistry(),
            corsRequestProcessor: options.corsRequestProcessor,
            serviceContainer: options.serviceContainer,
            trustedProxyResolver: options.trustedProxyResolver,
            cookieManager: options.cookieManager,
            exceptionHandlers: options.exceptionHandlers ?? [],
            globalMaxBodySize: this.globalMaxBodySize,
        });
    }

    public start(hostname: string = "0.0.0.0", port: number = 80): void
    {
        const maxRequestBodySize = this.resolveBunBodySizeCeiling();

        this.server = Bun.serve({
            hostname: hostname,
            port: port,
            ...(maxRequestBodySize !== null ? { maxRequestBodySize: maxRequestBodySize } : {}),
            fetch: async (request, server) => {
                const remoteIp = server.requestIP(request)?.address ?? null;

                // One abort authority per request, shared by request.signal
                // and the response's stream teardown.
                // TODO (graceful shutdown): register this broker with the
                // future ActiveRequestRegistry here; unregister on release().
                const abortBroker = RequestAbortBroker.fromNativeRequest(request);

                const context = Context.create(request, {
                    remoteIp: remoteIp,
                    scheme: this.boundScheme,
                    trustedProxyResolver: this.trustedProxyResolver,
                    cookieResolver: this.cookieManager,
                    urlGenerator: this.urlGenerator,
                    inputExpander: this.inputExpander,
                    abortBroker: abortBroker,
                    streamingConfig: this.streamingConfig,
                });

                const bunResponse = await this.httpKernel.handle(context);

                if (context.response.hasStreamingBody)
                {
                    // A streamed response (SSE, exports) outlives dispatch —
                    // Bun's 10-second idle default would kill a quiet stream,
                    // so it is disabled for this request only. Heartbeats
                    // (SSE) and stream teardown provide liveness instead;
                    // the stream engine releases the broker at its terminal
                    // state.
                    server.timeout(request, 0);
                }
                else
                {
                    // Buffered response: the body is fully materialised, so
                    // nothing framework-side consumes the signal again —
                    // detach from the native signal deterministically.
                    abortBroker.release();
                }

                return bunResponse;
            },
        });

        // The bound scheme is constant for the server's lifetime; read it
        // once here rather than on every request. (`server.url.protocol`
        // reflects whether `Bun.serve` was configured with TLS.)
        this.boundScheme = this.server.url.protocol === "https:" ? HttpScheme.Https : HttpScheme.Http;

        log().channel("Server").info(`HTTP server started on ${this.server.hostname}:${this.server.port}`);
    }

    /**
     * Stop accepting new connections and release the bound port. Idempotent —
     * a no-op when the server was never started — so it is safe to call from a
     * graceful shutdown path regardless of whether `start()` ran.
     */
    public async stop(): Promise<void>
    {
        if (this.server === null)
        {
            return;
        }

        // TODO (graceful shutdown): server.stop() stops accepting but does
        // not wait for in-flight streamed responses. The graceful-shutdown
        // feature adds an active-request registry (brokers registered in the
        // fetch closure, released at terminal stream state) so stop() can
        // signal open streams, await a drain deadline, then force-close.
        await this.server.stop();
        this.server = null;
    }

    /**
     * The actual port the server is listening on. When `start()` was called
     * with port `0`, this is the OS-assigned ephemeral port — the value tests
     * read to learn where to send requests.
     */
    public get boundPort(): number
    {
        // `Server.port` is `number | undefined` in Bun's types (undefined for
        // unix-socket servers). Voltis always binds host:port, so a missing
        // value here means the server has not started yet.
        const port = this.server?.port;

        if (port === undefined)
        {
            throw new Error("Cannot read the bound port before the HTTP server has started.");
        }

        return port;
    }

    public get url(): string
    {
        if (this.server === null)
        {
            throw new Error("Cannot read the server URL before the HTTP server has started.");
        }

        return this.server.url.href;
    }

    /**
     * The transport HARD CEILING for `Bun.serve`'s `maxRequestBodySize`:
     * the global `http.maxBodySize` raised to the largest per-route
     * `.maxBodySize(...)` override, so a generous upload route is
     * admissible at the transport while every route still gets its own
     * effective limit from the kernel. Bun enforces the ceiling on both
     * declared Content-Length and streamed (chunked) bodies, rejecting
     * with a terse 413 before the fetch handler runs.
     *
     * `null` (no `http.maxBodySize` configured — headless boots only)
     * omits the option, leaving Bun's built-in default in charge.
     *
     * Public because it IS the server's queryable contract for what
     * `start()` forwards to Bun — tests assert the derivation here
     * without binding a real listener.
     */
    public resolveBunBodySizeCeiling(): number | null
    {
        if (this.globalMaxBodySize === null)
        {
            return null;
        }

        const largestRouteOverride = this.router.maxConfiguredRouteBodySize();

        return largestRouteOverride === null
            ? this.globalMaxBodySize
            : Math.max(this.globalMaxBodySize, largestRouteOverride);
    }
}
