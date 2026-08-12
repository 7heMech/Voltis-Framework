import type { UnresolvedMiddlewareKeyLocation } from "@voltis/modules/Http/Routing/Enums/UnresolvedMiddlewareKeyLocation";

/**
 * Thrown when a middleware group or alias key is still an unexpanded string
 * at dispatch time — in a route's before/after stack, or in its excluded
 * list. `Router.compile()` expands every key into concrete references, so
 * reaching `MiddlewareStackBuilder` (or the kernel's exclusion sweep) with a
 * string means compilation was skipped or incomplete.
 *
 * Surfaced loud rather than tolerated: a key left as a string would never
 * match the middleware it names, so the stack would silently run without
 * that middleware — or silently fail to exclude it. A thrown error turns a
 * quiet security-relevant gap into an obvious one.
 *
 * This is a library / mechanism failure (a framework invariant was breached,
 * not a business rule), so it extends `Error` directly rather than
 * `DomainException` / `AppException` — mirroring `InvalidBodySizeLimitError`.
 * It is deliberately NOT a `RouteUrlGenerationError`: that base is scoped to
 * the reverse-routing direction and this failure happens on the inbound
 * dispatch path.
 */
export class UnresolvedMiddlewareKeyError extends Error
{
    public static readonly displayName: string = "UnresolvedMiddlewareKeyError";

    public readonly code = "http-unresolved-middleware-key" as const;
    public readonly middlewareKey: string;
    public readonly location: UnresolvedMiddlewareKeyLocation;

    public constructor(
        middlewareKey: string,
        location: UnresolvedMiddlewareKeyLocation,
        options?: { cause?: unknown }
    )
    {
        super(
            `Unresolved middleware key "${middlewareKey}" encountered in ${location}. ` +
            "Router.compile() must be called before dispatching routes.",
            options as ErrorOptions | undefined
        );
        this.name = "UnresolvedMiddlewareKeyError";
        this.middlewareKey = middlewareKey;
        this.location = location;
    }
}
