import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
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
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
};

export class HttpServer
{
    private readonly httpKernel: HttpKernel;
    private readonly serviceContainer: ServiceContainer;
    private server: ReturnType<typeof Bun.serve> | null = null;
    private trustedProxyResolver: ForwardedHeaderResolver | null = null;

    public constructor(options: HttpServerOptions)
    {
        this.serviceContainer = options.serviceContainer;
        this.httpKernel = new HttpKernel({
            router: options.router,
            middlewareGlobalRegistry: options.middlewareGlobalRegistry,
            corsRequestProcessor: options.corsRequestProcessor,
            serviceContainer: options.serviceContainer,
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
                const trustedProxyResolver = await this.resolveTrustedProxyResolver();
                const remoteIp = server.requestIP(request)?.address ?? null;
                const serverScheme = server.url.protocol === "https:" ? HttpScheme.Https : HttpScheme.Http;
                const context = Context.create(request, {
                    remoteIp: remoteIp,
                    scheme: serverScheme,
                    trustedProxyResolver: trustedProxyResolver,
                });
                return await this.httpKernel.handle(context);
            },
        });

        log().channel("Server").info(`HTTP server started on ${this.server.hostname}:${this.server.port}`);
    }

    /**
     * Resolve the trusted-proxy resolver from the container once, lazily,
     * and cache it. The container is the single source of truth — the
     * resolver is registered by `HttpFrameworkModule` — so the server
     * pulls it from the container it already holds rather than reading a
     * global. Framework modules register before the server accepts
     * traffic, so the resolver is available by the first request.
     */
    private async resolveTrustedProxyResolver(): Promise<ForwardedHeaderResolver>
    {
        if (this.trustedProxyResolver === null)
        {
            this.trustedProxyResolver = await this.serviceContainer.resolve(
                ForwardedHeaderResolver as unknown as ServiceConstructor<ForwardedHeaderResolver>
            );
        }

        return this.trustedProxyResolver;
    }
}
