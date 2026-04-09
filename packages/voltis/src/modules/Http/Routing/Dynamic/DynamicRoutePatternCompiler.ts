import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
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
    public compile(path: string): readonly RoutePatternVariant[]
    {
        const normalisedPath = normaliseRoutePath(path);
        const parsedSegments = this.parseSegments(normalisedPath);

        return this.expandOptionalSegments(parsedSegments, normalisedPath);
    }

    private parseSegments(path: string): readonly RoutePatternSegment[]
    {
        // Root path fast exit/empty path
        if (path === "/")
        {
            return Object.freeze([]) as readonly RoutePatternSegment[];
        }

        const rawSegments = path.slice(1).split("/");
        let wildcardCount = 0;
        let greedyWildcardCount = 0;

        return Object.freeze(rawSegments.map((rawSegment, index) => {

            // Single wildcard segment
            if (rawSegment === "*")
            {
                wildcardCount++;

                if (wildcardCount > 1)
                {
                    throw new Error(`Only one '*' wildcard is supported per route pattern: ${path}`);
                }

                return {
                    kind: RoutePatternSegmentKind.WILDCARD,
                    name: "wildcard",
                } as const;
            }

            // Single greedy wildcard segment
            if (rawSegment === "**")
            {
                greedyWildcardCount++;

                if (greedyWildcardCount > 1)
                {
                    throw new Error(`Only one '**' greedy wildcard is supported per route pattern: ${path}`);
                }

                if (index !== rawSegments.length - 1)
                {
                    throw new Error(`Greedy wildcard routes must be the final segment: ${path}`);
                }

                return {
                    kind: RoutePatternSegmentKind.GREEDY,
                    name: "greedyWildcard",
                } as const;
            }

            // Static segment (not a parameter)
            if (!rawSegment.startsWith(":"))
            {
                return {
                    kind: RoutePatternSegmentKind.STATIC,
                    literal: rawSegment,
                } as const;
            }

            return this.parseParamSegment(rawSegment, path);

        })) as readonly RoutePatternSegment[];
    }

    private parseParamSegment(
        segment: string,
        path: string
    ): Extract<RoutePatternSegment, { kind: typeof RoutePatternSegmentKind.PARAM }>
    {
        let rawParamDefinition = segment.slice(1);
        const optional = rawParamDefinition.endsWith("?");

        if (optional)
        {
            // Remove the optional marker, because, we don't need it any more as we are parsing the segment now.
            rawParamDefinition = rawParamDefinition.slice(0, -1);
        }

        let paramName = rawParamDefinition;
        let constraintSource: string | null = null;
        let constraint: RegExp | null = null;
        const constraintStartIndex = rawParamDefinition.indexOf("(");

        // Check if the segment has a constraint or not.
        if (constraintStartIndex !== -1)
        {
            if (!rawParamDefinition.endsWith(")"))
            {
                throw new Error(`Invalid route constraint syntax: ${path}`);
            }

            paramName = rawParamDefinition.slice(0, constraintStartIndex);
            constraintSource = rawParamDefinition.slice(constraintStartIndex + 1, -1);
            constraint = this.compileSegmentConstraint(constraintSource, path);
        }

        /**
         * Check if the parameter name is valid.
         * This is a simple regex to check if the parameter name is valid.
         * It must start with a letter and can only contain letters, numbers, and underscores.
         */
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(paramName))
        {
            throw new Error(`Invalid route parameter name '${paramName}' in ${path}`);
        }

        return {
            kind: RoutePatternSegmentKind.PARAM,
            name: paramName,
            optional: optional,
            constraint: constraint,
            constraintSource: constraintSource,
        };
    }

    private compileSegmentConstraint(constraintSource: string, path: string): RegExp
    {
        try
        {
            return new RegExp(`^(?:${constraintSource})$`);
        }
        catch (error)
        {
            throw new Error(`Invalid route constraint for ${path}: ${String(error)}`);
        }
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
