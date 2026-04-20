import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Context } from "@voltis/modules/Http/Context";
import { ControllerActionInvoker } from "@voltis/modules/Http/Controllers/ControllerActionInvoker";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "@voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "@voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteResolveResult } from "@voltis/modules/Http/Routing/Router";

export type HttpKernelOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
};

export class HttpKernel
{
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly middlewareRunner: MiddlewareRunner;
    private readonly middlewareStackBuilder: MiddlewareStackBuilder;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly serviceContainer: ServiceContainer;
    private readonly controllerActionInvoker: ControllerActionInvoker;

    public constructor(options: HttpKernelOptions)
    {
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
        this.middlewareStackBuilder = new MiddlewareStackBuilder();
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.serviceContainer = options.serviceContainer;
        this.controllerActionInvoker = new ControllerActionInvoker(this.serviceContainer);
        this.router.setControllerActionInvoker(this.controllerActionInvoker);
    }

    public async handle(context: Context): Promise<Response>
    {
        const requestScopedInstanceStore = this.serviceContainer.createRequestScopedInstanceStore();

        try
        {
            const routeResolveResult = this.router.resolve(context);

            if (this.corsRequestProcessor !== null)
            {
                this.corsRequestProcessor.prepareRequestState(context, this.router, routeResolveResult);
            }

            const routeExclusions = routeResolveResult.status === "matched"
                ? routeResolveResult.handle.definition.metadata.middleware.excluded
                : [];

            const globalMiddlewareStack = this.middlewareStackBuilder.buildGlobalMiddlewareStack(
                this.middlewareGlobalRegistry,
                routeExclusions
            );

            await this.middlewareRunner.run(context, globalMiddlewareStack, async () => {
                if (routeResolveResult.status === "matched")
                {
                    await this.router.executeMatchedRoute(
                        context,
                        routeResolveResult.handle,
                        requestScopedInstanceStore
                    );
                }
                else
                {
                    this.applyNonMatchedRouteResult(context, routeResolveResult);
                }
            });

            return this.finaliseResponse(context);
        }
        catch (error)
        {
            console.error("HTTP kernel failed to handle the request.", error);

            context.response
                .reset()
                .text("Internal Server Error", HttpStatus.INTERNAL_SERVER_ERROR);

            if (this.corsRequestProcessor !== null)
            {
                this.corsRequestProcessor.reapplyCorsHeadersAfterError(context);
            }

            return this.finaliseResponse(context);
        }
        finally
        {
            requestScopedInstanceStore.dispose();
        }
    }

    private applyNonMatchedRouteResult(context: Context, routeResolveResult: RouteResolveResult): void
    {
        if (routeResolveResult.status === "redirect")
        {
            context.response.redirect(routeResolveResult.location, routeResolveResult.statusCode);
        }
        else if (routeResolveResult.status === "not-found")
        {
            context.response.text("Not Found", HttpStatus.NOT_FOUND);
        }
        else if (routeResolveResult.status === "method-not-allowed")
        {
            context.response
                .setHeader("Allow", routeResolveResult.allowHeader)
                .text("Method Not Allowed", HttpStatus.METHOD_NOT_ALLOWED);
        }
    }

    private finaliseResponse(context: Context): Response
    {
        if (context.request.isMethod(HttpMethod.HEAD))
        {
            return new Response(null, {
                status: context.response.status,
                headers: context.response.headers,
            });
        }

        return context.response.toBunResponse();
    }
}
