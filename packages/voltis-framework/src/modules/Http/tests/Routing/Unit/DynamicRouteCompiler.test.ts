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

    // Regression: the regex fallback, for a route the trie cannot hold, let a
    // constrained parameter or a greedy capture start on an empty segment,
    // which the trie refuses, so `//` in a path could match through it.
    describe("the regex fallback, like the trie, matches no capture on an empty segment", () => {
        /**
         * Two constrained routes at the same place: the trie holds the first,
         * and the second, whose constraint allows an empty value, falls back
         * to the regex matcher.
         */
        function compileWithRegexFallback(): ReturnType<DynamicRouteCompiler["compile"]>
        {
            const compiledDynamicRouting = new DynamicRouteCompiler([
                createDynamicRouteCompileEntry(HttpMethod.GET, "/files/:kind([a-z]+)/**"),
                createDynamicRouteCompileEntry(HttpMethod.GET, "/files/:kind(\\d*)/**"),
            ]).compile();

            expect(compiledDynamicRouting.regexRouteMatcher.count()).toBe(1);

            return compiledDynamicRouting;
        }

        test("a constrained parameter whose pattern allows an empty value does not match an empty segment", () => {
            expect(compileWithRegexFallback().regexRouteMatcher.findMatch("/files//archive")).toBeNull();
        });

        test("a greedy tail does not start on an empty segment", () => {
            expect(compileWithRegexFallback().regexRouteMatcher.findMatch("/files/123//etc/passwd")).toBeNull();
        });

        test("the fallback still matches its ordinary paths, a greedy tail that is empty included", () => {
            const compiledDynamicRouting = compileWithRegexFallback();

            expect(compiledDynamicRouting.regexRouteMatcher.findMatch("/files/123/archive")?.capturedValues).toEqual(["123", "archive"]);
            expect(compiledDynamicRouting.regexRouteMatcher.findMatch("/files/123")).not.toBeNull();
        });
    });
});
