/**
 * Thrown at route registration when `.withoutSecurityHeaders()` is called on
 * a route GROUP. A group snapshots its state into each route at the moment
 * the route is registered, so a group-level opt-out would cover only the
 * routes declared after the call — routes above it would keep stamping,
 * silently, with statement order deciding a security surface. The framework
 * fails loud here instead: the opt-out is per-route only, on the route
 * builder.
 *
 * Extends `Error` directly (a route-registration misuse, not a domain or
 * HTTP error) and carries a stable `code`; minification-safe via
 * `displayName` + `this.name`.
 */
export class GroupSecurityHeadersOptOutError extends Error
{
    public static readonly displayName: string = "GroupSecurityHeadersOptOutError";

    public readonly code = "http-group-security-headers-opt-out" as const;

    public constructor()
    {
        super(
            "Group-level .withoutSecurityHeaders() is not supported: a group snapshots its state into each "
            + "route at registration, so the call would cover only the routes declared after it — silently "
            + "leaving earlier routes stamped. Opt out per route on the route builder instead: "
            + "group.get(...).withoutSecurityHeaders()."
        );
        this.name = "GroupSecurityHeadersOptOutError";
    }
}
