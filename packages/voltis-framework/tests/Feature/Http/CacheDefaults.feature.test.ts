import { describe, expect, test } from "bun:test";

import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Every response is private unless application code declares it public,
 * read over a real socket from a booted app: a shared cache or a CDN in
 * front of the app must never store a response that belongs to one
 * visitor. A response that sets a cookie can never be made public, since
 * a stored `Set-Cookie` would be handed to every later visitor.
 */

/** The minimal app with a module of routes that set cache headers. */
async function serveCachingApp(): Promise<FeatureApp>
{
    const routeFiles = ["modules/Caching/CachingModule.ts", "modules/Caching/Interface/Routes/caching.routes.ts"];

    return FeatureApp.serve(await FeatureFixtureComposer.compose(
        "minimal-app",
        Object.fromEntries(routeFiles.map((relativePath) => [relativePath, { copyFrom: FeatureFixtureComposer.overridePath("cache-defaults", relativePath) }]))
    ));
}

describe("cache headers by default", () =>
{
    FeatureTestHarness.installIsolation();

    test("a response with no Cache-Control of its own leaves as private, no-cache", async () =>
    {
        const featureApp = await serveCachingApp();
        const response = await featureApp.fetch("/cache/plain");

        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("private, no-cache");
    });

    test("a response the handler declared public, which sets no cookie, stays public", async () =>
    {
        const featureApp = await serveCachingApp();
        const response = await featureApp.fetch("/cache/public");

        expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
    });

    test("a response declared public that sets a cookie is narrowed to private, its shared and CDN directives removed", async () =>
    {
        const featureApp = await serveCachingApp();
        const response = await featureApp.fetch("/cache/public-with-cookie");
        const cacheControl = response.headers.get("Cache-Control") ?? "";

        expect(response.headers.getSetCookie().some((setCookie) => setCookie.startsWith("theme="))).toBe(true);
        expect(cacheControl.startsWith("private")).toBe(true);
        expect(cacheControl).not.toContain("public");
        expect(cacheControl).not.toContain("s-maxage");
        expect(response.headers.get("CDN-Cache-Control")).toBeNull();
    });
});
