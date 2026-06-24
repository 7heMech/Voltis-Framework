import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown when a supplied route parameter value fails the route's own inline
 * constraint (e.g. `:id(\\d+)` given `"abc"`). Validating against the same
 * constraint the matcher enforces means a generated URL can never point at a
 * route the matcher would reject.
 */
export class InvalidRouteParameterError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "InvalidRouteParameterError";

    public override readonly code = "invalid-route-parameter" as const;
    public readonly routeName: string;
    public readonly parameterName: string;
    public readonly value: string;
    public readonly constraintSource: string;

    public constructor(routeName: string, parameterName: string, value: string, constraintSource: string)
    {
        super(
            `Value '${value}' for parameter '${parameterName}' of route '${routeName}' ` +
            `does not satisfy its constraint (${constraintSource}).`
        );
        this.name = "InvalidRouteParameterError";
        this.routeName = routeName;
        this.parameterName = parameterName;
        this.value = value;
        this.constraintSource = constraintSource;
    }
}
