import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Context } from "@voltis/modules/Http/Context";
import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type HttpServerOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly trustedProxyResolver: ForwardedHeaderResolver;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
};

export class HttpServer
{
    private readonly httpKernel: HttpKernel;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private server: ReturnType<typeof Bun.serve> | null = null;

    // The server's bound scheme is fixed for its lifetime — captured once
    // from `server.url` after `Bun.serve(...)` returns, never recomputed
    // per request. Defaults to http until `start()` reads the real value.
    private boundScheme: HttpScheme = HttpScheme.Http;

    public constructor(options: HttpServerOptions)
    {
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.httpKernel = new HttpKernel({
            router: options.router,
            middlewareGlobalRegistry: options.middlewareGlobalRegistry,
            corsRequestProcessor: options.corsRequestProcessor,
            serviceContainer: options.serviceContainer,
            trustedProxyResolver: options.trustedProxyResolver,
            exceptionHandlers: options.exceptionHandlers ?? [],
        });
    }

    public start(hostname: string = "0.0.0.0", port: number = 80): void
    {
        // TODO(VOLT-266): forward `config('http.maxBodySize')` to
        // `maxRequestBodySize` on this `Bun.serve(...)` options
        // object (and consider a sensible default e.g. 1 MiB for
        // JSON APIs). Today, Bun's 128 MiB default applies
        // silently — a large valid-JSON payload is fully buffered
        // and parsed before any schema rule can reject it.
        this.server = Bun.serve({
            hostname: hostname,
            port: port,
            fetch: async (request, server) => {
                const remoteIp = server.requestIP(request)?.address ?? null;
                const context = Context.create(request, {
                    remoteIp: remoteIp,
                    scheme: this.boundScheme,
                    trustedProxyResolver: this.trustedProxyResolver,
                });
                return await this.httpKernel.handle(context);
            },
        });

        // The bound scheme is constant for the server's lifetime; read it
        // once here rather than on every request. (`server.url.protocol`
        // reflects whether `Bun.serve` was configured with TLS.)
        this.boundScheme = this.server.url.protocol === "https:" ? HttpScheme.Https : HttpScheme.Http;

        log().channel("Server").info(`HTTP server started on ${this.server.hostname}:${this.server.port}`);
    }
}
