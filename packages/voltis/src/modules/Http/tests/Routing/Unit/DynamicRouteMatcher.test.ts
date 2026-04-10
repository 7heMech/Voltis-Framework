import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import {
    DynamicRouteCompiler,
    type DynamicRouteCompileEntry,
} from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteCompiler";
import { DynamicRoutePatternCompiler } from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePatternCompiler";
import { materialiseMatchedRouteParameters } from "@voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { resolveCompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import type { RouteDefinition, RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

const defaultRouteDefinitionMetadata = Object.freeze({
    namePrefix: null,
    domain: null,
    subdomain: null,
}) as RouteDefinitionMetadata;

const noopRouteHandler: RouteHandler = () => {
    return undefined;
};

function createRouteDefinition(method: HttpMethod, path: string): RouteDefinition
{
    return Object.freeze({
        method: method,
        path: normaliseRoutePath(path),
        handler: noopRouteHandler,
        name: null,
        metadata: defaultRouteDefinitionMetadata,
    });
}

function createDynamicRouteCompileEntry(method: HttpMethod, path: string): DynamicRouteCompileEntry
{
    const routePatternCompiler = new DynamicRoutePatternCompiler();
    const routePatternVariants = routePatternCompiler.compile(path);
    const selectedRoutePatternVariant = routePatternVariants[routePatternVariants.length - 1];

    if (selectedRoutePatternVariant === undefined)
    {
        throw new Error(`Could not resolve a compiled route variant for ${path}.`);
    }

    return Object.freeze({
        record: Object.freeze({
            definition: createRouteDefinition(method, path),
            compiledPath: selectedRoutePatternVariant.matchPath,
            parameterNames: selectedRoutePatternVariant.parameterNames,
            priorityVector: selectedRoutePatternVariant.specificityVector,
        }),
        variant: selectedRoutePatternVariant,
    });
}

function matchDynamicRoute(
    routePaths: readonly string[],
    requestPath: string,
    method: HttpMethod = HttpMethod.GET
): {
    compiledPath: string;
    params: RouteParamValues;
} | null
{
    const dynamicRouteCompiler = new DynamicRouteCompiler(routePaths.map((routePath) => {
        return createDynamicRouteCompileEntry(method, routePath);
    }));
    const compiledDynamicRouting = dynamicRouteCompiler.compile();
    const compiledRouteMatch = compiledDynamicRouting.dynamicRouteMatcher.findMatch(requestPath);

    if (compiledRouteMatch === null)
    {
        return null;
    }

    const compiledRouteRecord = resolveCompiledRouteRecord(compiledRouteMatch.bucket, method);

    if (compiledRouteRecord === null)
    {
        return null;
    }

    return {
        compiledPath: compiledRouteRecord.compiledPath,
        params: materialiseMatchedRouteParameters(compiledRouteMatch, compiledRouteRecord),
    };
}

describe("DynamicRouteMatcher", () => {
    describe("findMatch", () => {
        test("matches static children before plain parameter children", () => {
            expect(matchDynamicRoute([
                "/teams/:teamId/settings",
                "/teams/:teamId/:page",
            ], "/teams/alpha/settings")).toEqual({
                compiledPath: "/teams/:teamId/settings",
                params: {
                    teamId: "alpha",
                },
            });
        });

        test("matches constrained children before plain parameter children", () => {
            expect(matchDynamicRoute([
                "/files/:kind(\\d+)",
                "/files/:slug",
            ], "/files/123")).toEqual({
                compiledPath: "/files/:kind(\\d+)",
                params: {
                    kind: "123",
                },
            });
        });

        test("captures wildcard segments as a single path segment", () => {
            expect(matchDynamicRoute([
                "/assets/*/preview",
            ], "/assets/icons/preview")).toEqual({
                compiledPath: "/assets/*/preview",
                params: {
                    wildcard: "icons",
                },
            });
        });

        test("captures greedy wildcard segments when the path ends before the tail", () => {
            expect(matchDynamicRoute([
                "/logs/**",
            ], "/logs")).toEqual({
                compiledPath: "/logs/**",
                params: {
                    greedyWildcard: "",
                },
            });
        });

        test("backtracks captured values when an earlier branch does not resolve to a route", () => {
            expect(matchDynamicRoute([
                "/files/:id/details",
                "/files/*",
            ], "/files/readme")).toEqual({
                compiledPath: "/files/*",
                params: {
                    wildcard: "readme",
                },
            });
        });
    });
});
