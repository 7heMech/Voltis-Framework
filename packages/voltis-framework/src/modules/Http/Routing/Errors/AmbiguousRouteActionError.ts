import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown when a URL is requested for a controller action bound to more than one
 * route, so which URL to generate is ambiguous. Give the intended route a name
 * and generate by name instead.
 */
export class AmbiguousRouteActionError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "AmbiguousRouteActionError";

    public override readonly code = "ambiguous-route-action" as const;
    public readonly controllerName: string;
    public readonly methodName: string;
    public readonly routeCount: number;

    public constructor(controllerName: string, methodName: string, routeCount: number)
    {
        super(
            `The controller action ${controllerName}.${methodName} is registered on ${routeCount} routes, ` +
            "so URL generation is ambiguous. Generate by route name (.name(...)) instead."
        );
        this.name = "AmbiguousRouteActionError";
        this.controllerName = controllerName;
        this.methodName = methodName;
        this.routeCount = routeCount;
    }
}
