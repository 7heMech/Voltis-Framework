/**
 * Thrown at route registration when an application registers a second
 * fallback route. The fallback answers every page request no route
 * matched, so an application has one, and a second would leave which
 * of the two answers to the order the modules booted in.
 *
 * Extends `Error` directly (a route-registration mistake, not a domain
 * or HTTP error) and carries a stable `code`; minification-safe via
 * `displayName` and `this.name`.
 */
export class DuplicateFallbackRouteError extends Error
{
    public static readonly displayName: string = "DuplicateFallbackRouteError";

    public readonly code = "http-duplicate-fallback-route" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "A fallback route is already registered. An application has one fallback, which answers every page "
            + "request no route matched: keep one router.fallback() or group.fallback() call and remove the other.",
            options as ErrorOptions | undefined
        );
        this.name = "DuplicateFallbackRouteError";
    }
}
