import {
    RoutePatternSegmentKind,
    type RoutePatternSegment,
} from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";
import { RouteQueryString } from "@voltis/modules/Http/Routing/RouteQueryString";
import type { NamedRouteEntry } from "@voltis/modules/Http/Routing/Types/NamedRouteEntry";
import type {
    RouteParameterMap,
    RouteParameterValue,
} from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import { MissingRouteParameterError } from "@voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
import { InvalidRouteParameterError } from "@voltis/modules/Http/Routing/Errors/InvalidRouteParameterError";

/**
 * Turns a {@link NamedRouteEntry}'s parsed segments plus a parameter map into a
 * concrete path-and-query string — the substitution half of reverse routing.
 *
 * Walks the segments in order: static literals are emitted verbatim; named
 * params are looked up, validated against the route's own inline constraint, and
 * percent-encoded; a trailing optional param with no value (and everything after
 * it) is dropped; `*` / `**` captures are read from the `wildcard` /
 * `greedyWildcard` keys (the same keys the matcher materialises into
 * `request.params`). Any parameters not consumed by the path are appended as a
 * sorted query string, so output is deterministic — which the signed-URL
 * canonicaliser relies on for sign/verify symmetry.
 */
export class RouteUrlMaterialiser
{
    public materialise(entry: NamedRouteEntry, parameters: RouteParameterMap = {}): string
    {
        const consumedParameterNames = new Set<string>();
        const path = this.buildPath(entry, parameters, consumedParameterNames);
        const queryString = this.buildQueryString(parameters, consumedParameterNames);

        return queryString.length === 0 ? path : `${path}?${queryString}`;
    }

    private buildPath(
        entry: NamedRouteEntry,
        parameters: RouteParameterMap,
        consumedParameterNames: Set<string>
    ): string
    {
        const renderedSegments: string[] = [];

        for (const segment of entry.segments)
        {
            if (segment.kind === RoutePatternSegmentKind.STATIC)
            {
                renderedSegments.push(segment.literal);
            }
            else if (segment.kind === RoutePatternSegmentKind.PARAM)
            {
                const value = parameters[segment.name];

                if (value === undefined)
                {
                    if (segment.optional === true)
                    {
                        // Trailing optional with no value: drop it and every
                        // segment after it (all also trailing optionals).
                        // DynamicRoutePatternCompiler enforces at compile time
                        // (Router.compile) that optionals form a trailing suffix,
                        // so nothing required can follow an optional on a route
                        // that survived compilation — this break can never drop a
                        // required segment. This class trusts that upstream
                        // guarantee rather than re-checking it per call.
                        break;
                    }

                    throw new MissingRouteParameterError(entry.name, segment.name);
                }

                renderedSegments.push(this.renderParameterSegment(entry, segment, value, consumedParameterNames));
            }
            else if (segment.kind === RoutePatternSegmentKind.WILDCARD)
            {
                renderedSegments.push(this.renderRequiredCapture(entry, segment.name, parameters, consumedParameterNames));
            }
            else
            {
                renderedSegments.push(this.renderGreedyCapture(entry, segment.name, parameters, consumedParameterNames));
            }
        }

        return this.joinPathSegments(renderedSegments);
    }

    private renderParameterSegment(
        entry: NamedRouteEntry,
        segment: Extract<RoutePatternSegment, { kind: typeof RoutePatternSegmentKind.PARAM }>,
        value: RouteParameterValue,
        consumedParameterNames: Set<string>
    ): string
    {
        const stringValue = String(value);
        const encodedValue = encodeURIComponent(stringValue);

        // Validate the constraint against the ENCODED value, the exact form the
        // inbound matcher tests it against — DynamicRouteMatcher runs the
        // constraint over the raw, percent-encoded path segment, never the decoded
        // value. Matching that here is the reverse-routing round-trip guarantee: a
        // URL this materialiser emits is certain to satisfy its own route's
        // constraint when the matcher re-checks it on the way in, so generation can
        // never produce a link that 404s against the very route it was built for.
        // For an ASCII-safe value the encoded and raw forms are identical, so the
        // overwhelmingly common case is unaffected.
        if (segment.constraint !== null && segment.constraint.test(encodedValue) === false)
        {
            throw new InvalidRouteParameterError(
                entry.name,
                segment.name,
                stringValue,
                segment.constraintSource ?? ""
            );
        }

        consumedParameterNames.add(segment.name);
        return encodedValue;
    }

    private renderRequiredCapture(
        entry: NamedRouteEntry,
        parameterName: string,
        parameters: RouteParameterMap,
        consumedParameterNames: Set<string>
    ): string
    {
        const value = parameters[parameterName];

        if (value === undefined)
        {
            throw new MissingRouteParameterError(entry.name, parameterName);
        }

        consumedParameterNames.add(parameterName);
        return encodeURIComponent(String(value));
    }

    private renderGreedyCapture(
        entry: NamedRouteEntry,
        parameterName: string,
        parameters: RouteParameterMap,
        consumedParameterNames: Set<string>
    ): string
    {
        const value = parameters[parameterName];

        if (value === undefined)
        {
            throw new MissingRouteParameterError(entry.name, parameterName);
        }

        consumedParameterNames.add(parameterName);

        // A greedy capture may legitimately contain "/" — encode each path
        // segment independently so slashes survive but every other reserved
        // character is escaped.
        return String(value)
            .split("/")
            .map((segmentPart) => encodeURIComponent(segmentPart))
            .join("/");
    }

    private buildQueryString(parameters: RouteParameterMap, consumedParameterNames: Set<string>): string
    {
        const entries: Array<[string, string]> = [];

        for (const parameterName of Object.keys(parameters))
        {
            if (consumedParameterNames.has(parameterName) === true)
            {
                continue;
            }

            const value = parameters[parameterName];

            if (value === undefined)
            {
                continue;
            }

            entries.push([parameterName, String(value)]);
        }

        // Shared serialiser so a route's query is byte-identical here (sign side)
        // and in signed-URL verification (verify side).
        return RouteQueryString.fromEntries(entries);
    }

    private joinPathSegments(renderedSegments: readonly string[]): string
    {
        if (renderedSegments.length === 0)
        {
            return "/";
        }

        return `/${renderedSegments.join("/")}`;
    }
}
