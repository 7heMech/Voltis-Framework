import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown when a URL is requested for a route name that is not registered —
 * typically a typo in the name, or a route that was never given a `.name(...)`.
 */
export class UnknownRouteNameError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "UnknownRouteNameError";

    public override readonly code = "unknown-route-name" as const;
    public readonly routeName: string;

    public constructor(routeName: string)
    {
        super(
            `No route is registered with the name '${routeName}'. ` +
            "Name the target route with .name(...) before generating a URL for it."
        );
        this.name = "UnknownRouteNameError";
        this.routeName = routeName;
    }
}
