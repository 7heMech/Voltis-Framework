import { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Router } from "@voltis/modules/Http/Routing/Router";

export class HttpKernel
{
    private readonly router: Router;

    public constructor(router: Router)
    {
        this.router = router;
    }

    public async handle(context: Context): Promise<Response>
    {
        try
        {
            const routeDispatchResult = await this.router.dispatch(context);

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

            return this.finaliseResponse(context);
        }
        catch (error)
        {
            console.error("HTTP kernel failed to handle the request.", error);

            context.response
                .removeHeader("Allow")
                .text("Internal Server Error", HttpStatus.INTERNAL_SERVER_ERROR);

            return this.finaliseResponse(context);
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
