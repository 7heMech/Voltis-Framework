import { describe, expect, test } from "bun:test";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { RouteCompiler } from "#voltis/modules/Http/Routing/RouteCompiler";
import { createRouteDefinition } from "#voltis/modules/Testing/Internal/Http/RoutingTestHelpers";

describe("RouteCompiler", () => {
    describe("compile", () => {
        test("expands optional routes across the static and dynamic matchers", () => {
            const routeCompiler = new RouteCompiler([
                createRouteDefinition(HttpMethod.GET, "/users/:id?"),
            ]);

            const compiledRouterArtifacts = routeCompiler.compile();

            expect(compiledRouterArtifacts.staticRouteTable.count()).toBe(1);
            expect(compiledRouterArtifacts.dynamicRouteMatcher.count()).toBe(1);
            expect(compiledRouterArtifacts.regexRouteMatcher.count()).toBe(0);
            expect(compiledRouterArtifacts.compiledRouteCount).toBe(2);
        });

        test("sends conflicting constrained routes to the regex matcher", () => {
            const routeCompiler = new RouteCompiler([
                createRouteDefinition(HttpMethod.GET, "/files/:kind([a-z]+)/**"),
                createRouteDefinition(HttpMethod.GET, "/files/:kind(\\d+)/**"),
            ]);

            const compiledRouterArtifacts = routeCompiler.compile();

            expect(compiledRouterArtifacts.staticRouteTable.count()).toBe(0);
            expect(compiledRouterArtifacts.dynamicRouteMatcher.count()).toBe(1);
            expect(compiledRouterArtifacts.regexRouteMatcher.count()).toBe(1);
            expect(compiledRouterArtifacts.compiledRouteCount).toBe(2);
        });

        test("rejects domain-aware routes until domain routing is implemented", () => {
            const routeCompiler = new RouteCompiler([
                createRouteDefinition(HttpMethod.GET, "/admin/users", {
                    domain: "admin.voltis.test",
                }),
            ]);

            expect(() => {
                routeCompiler.compile();
            }).toThrow("Domain and subdomain routing are planned but not yet implemented");
        });
    });
});
