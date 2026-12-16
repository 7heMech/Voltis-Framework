import { RouteUrlGenerationError } from "#voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";

/**
 * Thrown at registration when a route name (from `.name(...)` or a group's
 * `name` option) is malformed — anything other than one or more dot-separated
 * segments of `[A-Za-z0-9_-]+`. So a space or other punctuation, an empty
 * string, or an empty segment from a leading, trailing, or consecutive dot
 * (e.g. `admin..users`) all fail.
 *
 * Route names are developer-controlled identifiers used as reverse-routing
 * lookup keys; constraining them to a clean charset keeps the keys consistent
 * and typo-resistant. Rejecting a malformed name where it is declared fails
 * loud at boot, rather than letting it become an unreachable key that only
 * surfaces later as an `UnknownRouteNameError` when something tries (and fails)
 * to generate its URL.
 */
export class InvalidRouteNameError extends RouteUrlGenerationError
{
    public static override readonly displayName: string = "InvalidRouteNameError";

    public override readonly code = "invalid-route-name" as const;
    public readonly routeName: string;

    public constructor(routeName: string)
    {
        super(
            `Route name '${routeName}' is malformed: a name must be one or more dot-separated segments, each ` +
            "matching [A-Za-z0-9_-]+ (letters, digits, underscores, hyphens) — e.g. 'users.show' or " +
            "'admin.users-list'. Spaces, other punctuation, the empty string, and leading/trailing/consecutive " +
            "dots are not allowed."
        );
        this.name = "InvalidRouteNameError";
        this.routeName = routeName;
    }
}
