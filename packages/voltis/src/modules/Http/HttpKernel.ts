import { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "@voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "@voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteDispatchResult } from "@voltis/modules/Http/Routing/Router";

export class HttpKernel
{
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly middlewareRunner: MiddlewareRunner;
    private readonly middlewareStackBuilder: MiddlewareStackBuilder;

    public constructor(router: Router, middlewareGlobalRegistry: MiddlewareGlobalRegistry)
    {
        this.router = router;
        this.middlewareGlobalRegistry = middlewareGlobalRegistry;
        this.middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
        this.middlewareStackBuilder = new MiddlewareStackBuilder();
    }

    public async handle(context: Context): Promise<Response>
    {
        try
        {
            const globalMiddlewareStack = this.middlewareStackBuilder.buildGlobalMiddlewareStack(
                this.middlewareGlobalRegistry
            );

            await this.middlewareRunner.run(context, globalMiddlewareStack, async () => {
                const routeDispatchResult = await this.router.dispatch(context);
                this.applyRouteDispatchResult(context, routeDispatchResult);
            });

            return this.finaliseResponse(context);
        }
        catch (error)
        {
            console.error("HTTP kernel failed to handle the request.", error);

            context.response
                .reset()
                .text("Internal Server Error", HttpStatus.INTERNAL_SERVER_ERROR);

            return this.finaliseResponse(context);
        }
    }

    private applyRouteDispatchResult(context: Context, routeDispatchResult: RouteDispatchResult): void
    {
        if (routeDispatchResult.status === "redirect")
        {
            context.response.redirect(routeDispatchResult.location, routeDispatchResult.statusCode);
        }
        else if (routeDispatchResult.status === "not-found")
        {
            context.response.text("Not Found", HttpStatus.NOT_FOUND);
        }
        else if (routeDispatchResult.status === "method-not-allowed")
        {
            context.response
                .setHeader("Allow", routeDispatchResult.allowHeader)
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
