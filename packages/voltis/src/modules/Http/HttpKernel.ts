import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { Context } from "@voltis/modules/Http/Context";
import { ControllerActionInvoker } from "@voltis/modules/Http/Controllers/ControllerActionInvoker";
import { isControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "@voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "@voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteHandlerInvoker, RouteResolveResult } from "@voltis/modules/Http/Routing/Router";
import type { RouteHandler, RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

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
                        this.createRouteHandlerInvoker(requestScopedInstanceStore)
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

    /**
     * Build a per-request route handler invoker that closes over the request-scoped store.
     * Owning this logic here (rather than inside `Router`) keeps the Router free of
     * container and controller concerns.
     */
    private createRouteHandlerInvoker(
        requestScopedInstanceStore: RequestScopedInstanceStore
    ): RouteHandlerInvoker
    {
        return async (handler: RouteHandler, context: Context): Promise<void> => {

            if (isControllerActionReference(handler))
            {
                await this.controllerActionInvoker.invoke(handler, context, requestScopedInstanceStore);
                return;
            }

            await (handler as RoutePlainHandler)(context);
        };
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
