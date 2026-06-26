import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown at compile time when two routes are registered under the same
 * resolved name. Route names are the lookup keys for reverse routing, so a
 * collision is ambiguous and fails the boot loudly rather than silently
 * letting one route shadow the other.
 */
export class DuplicateRouteNameError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "DuplicateRouteNameError";

    public override readonly code = "duplicate-route-name" as const;
    public readonly routeName: string;

    public constructor(routeName: string)
    {
        super(
            `Two routes are registered with the name '${routeName}'. ` +
            "Route names must be unique — rename one of them."
        );
        this.name = "DuplicateRouteNameError";
        this.routeName = routeName;
    }
}
