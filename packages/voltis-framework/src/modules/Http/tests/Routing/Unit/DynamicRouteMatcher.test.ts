import { describe, expect, test } from "bun:test";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import {
    DynamicRouteCompiler,
} from "#voltis/modules/Http/Routing/Dynamic/DynamicRouteCompiler";
import { materialiseMatchedRouteParameters } from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { resolveCompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { RouteParamValues } from "#voltis/modules/Http/Routing/Types/RoutePathParams";
import { createDynamicRouteCompileEntry } from "#voltis/modules/Testing/Internal/Http/RoutingTestHelpers";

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

    // Regression: a parameter, a wildcard or the start of a greedy capture
    // once matched an empty segment, so a path beginning `//` matched a route
    // whose first segments are dynamic, and the trailing-slash redirect sent
    // the browser to `Location: //evil.example`, another site.
    describe("an empty segment, from two slashes in a row, matches no route", () => {
        test("two leading slashes do not match a route whose first two segments are parameters", () => {
            expect(matchDynamicRoute(["/:owner/:project"], "//evil.example")).toBeNull();
        });

        test("two leading slashes do not start a greedy capture at the root", () => {
            expect(matchDynamicRoute(["/**"], "//evil.example/anything")).toBeNull();
        });

        test("an empty segment in the middle does not fill a parameter, so no handler sees an empty id", () => {
            expect(matchDynamicRoute(["/users/:id/edit"], "/users//edit")).toBeNull();
        });

        test("an empty segment does not fill a single-segment wildcard", () => {
            expect(matchDynamicRoute(["/files/*/meta"], "/files//meta")).toBeNull();
        });

        test("an empty segment does not fill a constrained parameter whose pattern allows an empty value", () => {
            expect(matchDynamicRoute(["/files/:kind(\\d*)/meta"], "/files//meta")).toBeNull();
        });

        test("an empty segment does not start a greedy capture after a static prefix", () => {
            expect(matchDynamicRoute(["/files/**"], "/files//etc/passwd")).toBeNull();
        });

        test("the same routes still match their ordinary paths", () => {
            expect(matchDynamicRoute(["/:owner/:project"], "/voltis/framework")).toEqual({
                compiledPath: "/:owner/:project",
                params: { owner: "voltis", project: "framework" },
            });
            expect(matchDynamicRoute(["/files/:kind(\\d*)/meta"], "/files/42/meta")).toEqual({
                compiledPath: "/files/:kind(\\d*)/meta",
                params: { kind: "42" },
            });
        });

        test("a greedy capture that has started still takes the rest of the path, empty segments included", () => {
            expect(matchDynamicRoute(["/files/**"], "/files/a//b")).toEqual({
                compiledPath: "/files/**",
                params: { greedyWildcard: "a//b" },
            });
        });

        test("a greedy route at the root still matches the root itself, with an empty capture", () => {
            expect(matchDynamicRoute(["/**"], "/")).toEqual({
                compiledPath: "/**",
                params: { greedyWildcard: "" },
            });
        });
    });
});
