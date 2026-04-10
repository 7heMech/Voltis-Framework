import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import {
    DynamicRouteCompiler,
    type DynamicRouteCompileEntry,
} from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteCompiler";
import { DynamicRoutePatternCompiler } from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePatternCompiler";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import type { RouteDefinition, RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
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

function createDynamicRouteCompileEntry(
    method: HttpMethod,
    path: string,
    compiledPath: string | null = null
): DynamicRouteCompileEntry
{
    const routePatternCompiler = new DynamicRoutePatternCompiler();
    const routePatternVariants = routePatternCompiler.compile(path);
    const selectedRoutePatternVariant = compiledPath === null
        ? routePatternVariants[routePatternVariants.length - 1]
        : routePatternVariants.find((routePatternVariant) => {
            return routePatternVariant.matchPath === compiledPath;
        });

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

describe("DynamicRouteCompiler", () => {
    describe("compile", () => {
        test("compiles non-conflicting dynamic routes into the trie", () => {
            const dynamicRouteCompiler = new DynamicRouteCompiler([
                createDynamicRouteCompileEntry(HttpMethod.GET, "/users/:id"),
                createDynamicRouteCompileEntry(HttpMethod.GET, "/users/:id/edit"),
            ]);

            const compiledDynamicRouting = dynamicRouteCompiler.compile();

            expect(compiledDynamicRouting.dynamicRouteMatcher.count()).toBe(2);
            expect(compiledDynamicRouting.regexRouteMatcher.count()).toBe(0);
            expect(compiledDynamicRouting.compiledRouteCount).toBe(2);
        });

        test("falls back conflicting constrained routes to the regex matcher", () => {
            const dynamicRouteCompiler = new DynamicRouteCompiler([
                createDynamicRouteCompileEntry(HttpMethod.GET, "/files/:kind([a-z]+)/**"),
                createDynamicRouteCompileEntry(HttpMethod.GET, "/files/:kind(\\d+)/**"),
            ]);

            const compiledDynamicRouting = dynamicRouteCompiler.compile();

            expect(compiledDynamicRouting.dynamicRouteMatcher.count()).toBe(1);
            expect(compiledDynamicRouting.regexRouteMatcher.count()).toBe(1);
            expect(compiledDynamicRouting.compiledRouteCount).toBe(2);
            expect(compiledDynamicRouting.regexRouteMatcher.findMatch("/files/123/archive")?.capturedValues).toEqual([
                "123",
                "archive",
            ]);
        });

        test("allows the same route signature across different HTTP methods", () => {
            const dynamicRouteCompiler = new DynamicRouteCompiler([
                createDynamicRouteCompileEntry(HttpMethod.GET, "/assets/:id"),
                createDynamicRouteCompileEntry(HttpMethod.POST, "/assets/:assetId"),
            ]);

            const compiledDynamicRouting = dynamicRouteCompiler.compile();

            expect(compiledDynamicRouting.dynamicRouteMatcher.count()).toBe(2);
            expect(compiledDynamicRouting.regexRouteMatcher.count()).toBe(0);
            expect(compiledDynamicRouting.compiledRouteCount).toBe(2);
            expect(compiledDynamicRouting.dynamicRouteMatcher.findMatch("/assets/123")).not.toBeNull();
        });

        test("rejects ambiguous dynamic routes for the same method and signature", () => {
            const dynamicRouteCompiler = new DynamicRouteCompiler([
                createDynamicRouteCompileEntry(HttpMethod.GET, "/assets/:id"),
                createDynamicRouteCompileEntry(HttpMethod.GET, "/assets/:assetId"),
            ]);

            expect(() => {
                dynamicRouteCompiler.compile();
            }).toThrow("Ambiguous dynamic route registration detected");
        });
    });
});
