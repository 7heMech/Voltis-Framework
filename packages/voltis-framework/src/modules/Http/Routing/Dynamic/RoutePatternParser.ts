import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import {
    RoutePatternSegmentKind,
    type RoutePatternSegment,
} from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";

/**
 * Parses a route path string into its ordered {@link RoutePatternSegment}
 * model — static literals, named params (with optional `?` markers and
 * `(regex)` constraints), single `*` wildcards, and a trailing `**` greedy
 * wildcard — applying every structural validation (one `*`, one trailing
 * `**`, well-formed constraint syntax, legal parameter names).
 *
 * This is the single source of truth for the segment model, shared by the
 * inbound matcher ({@link DynamicRoutePatternCompiler}, which then expands
 * optional segments into match variants) and outbound reverse routing (the
 * URL materialiser, which substitutes params back into a path). Keeping one
 * parser means the two directions can never drift on what a pattern means.
 */
export class RoutePatternParser
{
    public parse(path: string): readonly RoutePatternSegment[]
    {
        return this.parseSegments(normaliseRoutePath(path));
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
            throw new Error(`Invalid route constraint for ${path}: ${ThrownValueDescriber.textOf(error)}`);
        }
    }
}
