import { Context } from "@voltis/modules/Http/Context";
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

            if (routeDispatchResult.status === "not-found")
            {
                context.response.text("Not Found", HttpStatus.NOT_FOUND);
            }
            else if (routeDispatchResult.status === "method-not-allowed")
            {
                context.response
                    .setHeader("Allow", routeDispatchResult.allowHeader)
                    .text("Method Not Allowed", HttpStatus.METHOD_NOT_ALLOWED);
            }

            return context.response.toBunResponse();
        }
        catch (error)
        {
            console.error("HTTP kernel failed to handle the request.", error);

            context.response
                .removeHeader("Allow")
                .text("Internal Server Error", HttpStatus.INTERNAL_SERVER_ERROR);

            return context.response.toBunResponse();
        }
    }
}
