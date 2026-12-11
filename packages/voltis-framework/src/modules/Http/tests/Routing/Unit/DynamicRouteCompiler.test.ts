import { describe, expect, test } from "bun:test";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import {
    DynamicRouteCompiler,
} from "#voltis/modules/Http/Routing/Dynamic/DynamicRouteCompiler";
import { createDynamicRouteCompileEntry } from "#voltis/modules/Testing/Internal/Http/RoutingTestHelpers";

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
