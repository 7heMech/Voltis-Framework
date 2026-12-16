import type { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import type { RoutePatternSegment } from "#voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";

/**
 * A single addressable route in the {@link NamedRouteRegistry}: its resolved
 * full name, the normalised path pattern, the HTTP method, and the parsed
 * segment model the URL materialiser walks to substitute parameters. Segments
 * are parsed once at compile so reverse routing never re-parses on the hot path.
 */
export type NamedRouteEntry = {
    readonly name: string;
    readonly path: string;
    readonly method: HttpMethod;
    readonly segments: readonly RoutePatternSegment[];
};
