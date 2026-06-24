import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import { RoutePatternParser } from "@voltis/modules/Http/Routing/Dynamic/RoutePatternParser";
import {
    RoutePatternSegmentKind,
    type RoutePatternSegment,
    type RoutePatternVariant,
} from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";

const RouteSegmentSpecificity = {
    STATIC: 4,
    CONSTRAINED_PARAM: 3,
    PLAIN_PARAM: 2,
    WILDCARD: 1,
    GREEDY: 0,
    MISSING: -1,
} as const;

export class DynamicRoutePatternCompiler
{
    private readonly patternParser = new RoutePatternParser();

    public compile(path: string): readonly RoutePatternVariant[]
    {
        const normalisedPath = normaliseRoutePath(path);
        const parsedSegments = this.patternParser.parse(normalisedPath);

        return this.expandOptionalSegments(parsedSegments, normalisedPath);
    }

    private expandOptionalSegments(
        segments: readonly RoutePatternSegment[],
        path: string
    ): readonly RoutePatternVariant[]
    {
        this.ensureOptionalSegmentsAreTrailing(segments, path);

        const trailingOptionalSegmentCount = this.resolveTrailingOptionalSegmentCount(segments);
        const requiredSegments = segments.slice(0, segments.length - trailingOptionalSegmentCount);
        const expandedSegments: RoutePatternSegment[][] = [];

        // Optional route segments are expanded as a trailing suffix only.
        // For example, "/users/:id?/:action?" becomes:
        // "/users", "/users/:id", "/users/:id/:action"
        for (
            let includedOptionalSegmentCount = 0;
            includedOptionalSegmentCount <= trailingOptionalSegmentCount;
            includedOptionalSegmentCount++
        )
        {
            const includedOptionalSegments = segments
                .slice(
                    segments.length - trailingOptionalSegmentCount,
                    segments.length - trailingOptionalSegmentCount + includedOptionalSegmentCount
                )
                .map((segment) => {

                    if (segment.kind !== RoutePatternSegmentKind.PARAM)
                    {
                        return segment;
                    }

                    return {
                        ...segment,
                        optional: false,
                    } satisfies RoutePatternSegment;
                });

            expandedSegments.push([
                ...requiredSegments,
                ...includedOptionalSegments,
            ]);
        }

        return Object.freeze(expandedSegments.map((variantSegments) => {
            return this.createVariant(variantSegments);
        })) as readonly RoutePatternVariant[];
    }

    private ensureOptionalSegmentsAreTrailing(
        segments: readonly RoutePatternSegment[],
        path: string
    ): void
    {
        let encounteredOptionalSegment = false;

        for (const segment of segments)
        {
            if (segment.kind === RoutePatternSegmentKind.PARAM && segment.optional)
            {
                encounteredOptionalSegment = true;
                continue;
            }

            if (encounteredOptionalSegment)
            {
                throw new Error(
                    `Invalid optional parameter ordering in ${path}. ` +
                    "Optional route parameters must appear as a trailing suffix " +
                    '(e.g. "/users/:id?/:action?"). Non-trailing optionals like "' +
                    '"/users/:id?/details" are not supported.'
                );
            }
        }
    }

    private resolveTrailingOptionalSegmentCount(segments: readonly RoutePatternSegment[]): number
    {
        let trailingOptionalSegmentCount = 0;

        for (let index = segments.length - 1; index >= 0; index--)
        {
            const segment = segments[index];

            if (segment.kind !== RoutePatternSegmentKind.PARAM || !segment.optional)
            {
                break;
            }

            trailingOptionalSegmentCount++;
        }

        return trailingOptionalSegmentCount;
    }

    private createVariant(segments: RoutePatternSegment[]): RoutePatternVariant
    {
        const parameterNames = segments.flatMap((segment) => {

            // Add the parameter name to the list of parameter names.
            if (segment.kind === RoutePatternSegmentKind.PARAM)
            {
                return [segment.name];
            }

            // Add the wildcard or greedy name to the list of parameter names.
            if (segment.kind === RoutePatternSegmentKind.WILDCARD || segment.kind === RoutePatternSegmentKind.GREEDY)
            {
                return [segment.name];
            }

            return [];
        });

        return Object.freeze({
            matchPath: this.renderPath(segments),
            segments: Object.freeze([...segments]) as readonly RoutePatternSegment[],
            parameterNames: Object.freeze(parameterNames) as readonly string[],
            signature: this.createSignature(segments),
            specificityVector: Object.freeze(this.createSpecificityVector(segments)) as readonly number[],
            isStatic: segments.every((segment) => segment.kind === RoutePatternSegmentKind.STATIC),
        });
    }

    private renderPath(segments: readonly RoutePatternSegment[]): string
    {
        if (segments.length === 0)
        {
            return "/";
        }

        return `/${segments.map((segment) => {

            if (segment.kind === RoutePatternSegmentKind.STATIC)
            {
                return segment.literal;
            }

            if (segment.kind === RoutePatternSegmentKind.PARAM)
            {
                if (segment.constraintSource !== null)
                {
                    return `:${segment.name}(${segment.constraintSource})`;
                }

                return `:${segment.name}`;
            }

            if (segment.kind === RoutePatternSegmentKind.WILDCARD)
            {
                return "*";
            }

            // Single greedy wildcard segment
            return "**";

        }).join("/")}`;
    }

    private createSignature(segments: readonly RoutePatternSegment[]): string
    {
        if (segments.length === 0)
        {
            return "/";
        }

        return segments.map((segment) => {

            if (segment.kind === RoutePatternSegmentKind.STATIC)
            {
                return `static:${segment.literal}`;
            }

            if (segment.kind === RoutePatternSegmentKind.PARAM)
            {
                if (segment.constraintSource !== null)
                {
                    return `constrained:${segment.constraintSource}`;
                }

                return "param";
            }

            if (segment.kind === RoutePatternSegmentKind.WILDCARD)
            {
                return "wildcard";
            }

            return "greedy";

        }).join("/");
    }

    private createSpecificityVector(segments: readonly RoutePatternSegment[]): number[]
    {
        return segments.map((segment) => {

            switch (segment.kind)
            {
                case RoutePatternSegmentKind.STATIC:
                    return RouteSegmentSpecificity.STATIC;

                case RoutePatternSegmentKind.PARAM:
                    return segment.constraintSource !== null
                        ? RouteSegmentSpecificity.CONSTRAINED_PARAM
                        : RouteSegmentSpecificity.PLAIN_PARAM;

                case RoutePatternSegmentKind.WILDCARD:
                    return RouteSegmentSpecificity.WILDCARD;

                case RoutePatternSegmentKind.GREEDY:
                    return RouteSegmentSpecificity.GREEDY;

                default:
                    return RouteSegmentSpecificity.MISSING;
            }
        });
    }
}
