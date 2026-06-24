import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown when generating a URL for a route whose path has a required
 * parameter (or wildcard) that the caller did not supply.
 */
export class MissingRouteParameterError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "MissingRouteParameterError";

    public override readonly code = "missing-route-parameter" as const;
    public readonly routeName: string;
    public readonly parameterName: string;

    public constructor(routeName: string, parameterName: string)
    {
        super(
            `Route '${routeName}' requires a '${parameterName}' parameter to build its URL, ` +
            "but none was provided."
        );
        this.name = "MissingRouteParameterError";
        this.routeName = routeName;
        this.parameterName = parameterName;
    }
}
