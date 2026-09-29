// Composed over `minimal-app` as `modules/Lifecycle/Interface/Controllers/LifecycleController.ts`.
import { Context, Controller, HttpResponse, HttpStatus, bindController } from "@voltis/modules/Http/main";
import { RequestScopeToken } from "../../Application/Services/RequestScopeToken";

/**
 * Drives the HTTP feature suite's lifecycle routes. The actions exercise the
 * full request → response path over a real socket: body echo, proxy-aware
 * connection facts, per-request scope isolation, and explicit status codes.
 *
 * `scopeToken` takes the request-scoped {@link RequestScopeToken} via
 * constructor injection. The kernel resolves the controller once per request
 * with that request's scoped store, so the injected token differs between two
 * separate requests — which is exactly what the scope-isolation test pins.
 */
export class LifecycleControllerDefinition extends Controller
{
    private readonly requestScopeToken: RequestScopeToken;

    public constructor(requestScopeToken: RequestScopeToken)
    {
        super();
        this.requestScopeToken = requestScopeToken;
    }

    public async echo(context: Context): Promise<HttpResponse>
    {
        const body = await context.request.json();

        return context.response.json(body);
    }

    public resource(context: Context): HttpResponse
    {
        return context.response.json({ resource: "fixed-resource-body" });
    }

    public whoami(context: Context): HttpResponse
    {
        return context.response.json({
            ip: context.request.clientIp(),
            scheme: context.request.scheme(),
            host: context.request.host(),
            port: context.request.port(),
        });
    }

    public scopeToken(context: Context): HttpResponse
    {
        return context.response.json({ token: this.requestScopeToken.token() });
    }

    public deliberateStatus(context: Context): HttpResponse
    {
        return context.response.json({ teapot: false }, HttpStatus.ACCEPTED);
    }
}

export const LifecycleController = bindController(LifecycleControllerDefinition);
