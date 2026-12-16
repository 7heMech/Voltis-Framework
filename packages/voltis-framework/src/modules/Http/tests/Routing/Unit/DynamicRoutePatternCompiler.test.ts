import { describe, expect, test } from "bun:test";
import { DynamicRoutePatternCompiler } from "#voltis/modules/Http/Routing/Dynamic/DynamicRoutePatternCompiler";
import { RoutePatternSegmentKind } from "#voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";

describe("DynamicRoutePatternCompiler", () => {
    describe("compile", () => {
        test("expands trailing optional parameters into an ordered suffix", () => {
            const routePatternCompiler = new DynamicRoutePatternCompiler();
            const routePatternVariants = routePatternCompiler.compile("/users/:id?/:action?");

            expect(routePatternVariants.map((routePatternVariant) => {
                return {
                    matchPath: routePatternVariant.matchPath,
                    parameterNames: routePatternVariant.parameterNames,
                    signature: routePatternVariant.signature,
                    isStatic: routePatternVariant.isStatic,
                };
            })).toEqual([
                {
                    matchPath: "/users",
                    parameterNames: [],
                    signature: "static:users",
                    isStatic: true,
                },
                {
                    matchPath: "/users/:id",
                    parameterNames: ["id"],
                    signature: "static:users/param",
                    isStatic: false,
                },
                {
                    matchPath: "/users/:id/:action",
                    parameterNames: ["id", "action"],
                    signature: "static:users/param/param",
                    isStatic: false,
                },
            ]);
        });

        test("compiles constrained parameters, wildcards, and greedy wildcards into route variants", () => {
            const routePatternCompiler = new DynamicRoutePatternCompiler();
            const [routePatternVariant] = routePatternCompiler.compile("files/:kind(\\d+)/*/**");

            expect(routePatternVariant?.parameterNames).toEqual([
                "kind",
                "wildcard",
                "greedyWildcard",
            ]);

            expect(routePatternVariant?.specificityVector).toEqual([4, 3, 1, 0]);
            expect(routePatternVariant?.segments.map((segment) => {
                return segment.kind;
            })).toEqual([
                RoutePatternSegmentKind.STATIC,
                RoutePatternSegmentKind.PARAM,
                RoutePatternSegmentKind.WILDCARD,
                RoutePatternSegmentKind.GREEDY,
            ]);

            const constrainedSegment = routePatternVariant?.segments[1];

            if (constrainedSegment?.kind !== RoutePatternSegmentKind.PARAM)
            {
                throw new Error("Expected the second compiled route segment to be a constrained parameter.");
            }

            expect(constrainedSegment.name).toBe("kind");
            expect(constrainedSegment.constraintSource).toBe("\\d+");
        });

        test("rejects optional parameters that do not form a trailing suffix", () => {
            const routePatternCompiler = new DynamicRoutePatternCompiler();

            expect(() => {
                routePatternCompiler.compile("/users/:id?/details");
            }).toThrow("Optional route parameters must appear as a trailing suffix");
        });

        test("rejects multiple single wildcards within the same route pattern", () => {
            const routePatternCompiler = new DynamicRoutePatternCompiler();

            expect(() => {
                routePatternCompiler.compile("/files/*/thumbs/*");
            }).toThrow("Only one '*' wildcard is supported per route pattern");
        });

        test("rejects greedy wildcards that are not the final segment", () => {
            const routePatternCompiler = new DynamicRoutePatternCompiler();

            expect(() => {
                routePatternCompiler.compile("/files/**/thumbs");
            }).toThrow("Greedy wildcard routes must be the final segment");
        });

        test("rejects invalid route parameter names", () => {
            const routePatternCompiler = new DynamicRoutePatternCompiler();

            expect(() => {
                routePatternCompiler.compile("/users/:123id");
            }).toThrow("Invalid route parameter name '123id'");
        });
    });
});
