import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown at registration when a route name (from `.name(...)` or a group's
 * `name` option) is malformed — an empty string, or a name with an empty
 * segment from a leading, trailing, or consecutive dot (e.g. `admin..users`).
 *
 * Route names are dot-separated identifiers used as reverse-routing lookup keys.
 * Rejecting a degenerate name where it is declared fails loud at boot, rather
 * than letting it become an unreachable key that only surfaces later as an
 * `UnknownRouteNameError` when something tries (and fails) to generate its URL.
 */
export class InvalidRouteNameError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "InvalidRouteNameError";

    public override readonly code = "invalid-route-name" as const;
    public readonly routeName: string;

    public constructor(routeName: string)
    {
        super(
            `Route name '${routeName}' is malformed: a name must be dot-separated segments with no empty ` +
            "segment — no leading, trailing, or consecutive dots (e.g not users...show), and not the empty string."
        );
        this.name = "InvalidRouteNameError";
        this.routeName = routeName;
    }
}
