import { RouteUrlGenerationError } from "#voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown when a URL is requested for a controller action that is not bound to
 * any route — the action reference does not correspond to a registered route.
 */
export class UnknownRouteActionError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "UnknownRouteActionError";

    public override readonly code = "unknown-route-action" as const;
    public readonly controllerName: string;
    public readonly methodName: string;

    public constructor(controllerName: string, methodName: string)
    {
        super(
            `No route is registered for the controller action ${controllerName}.${methodName}. ` +
            "Register a route with this action as its handler before generating a URL for it."
        );
        this.name = "UnknownRouteActionError";
        this.controllerName = controllerName;
        this.methodName = methodName;
    }
}
