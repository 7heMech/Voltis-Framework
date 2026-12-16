import { describe, expect, test } from "bun:test";
import { InvalidBodySizeLimitError } from "#voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Route-level body-limit coverage: the `.maxBodySize(...)` builder method,
 * the group `maxBodySize` option and its closest-wins inheritance, the
 * `maxConfiguredRouteBodySize()` scan the HTTP server derives the Bun
 * transport ceiling from, and the compile-time immutability guarantees.
 *
 * The holder primitives (`createInheritedRouteBodyLimit` / clone
 * independence) are covered in `RouteBodyLimit.test.ts`; request-time
 * ENFORCEMENT of these limits lives in the kernel integration suite
 * (`tests/Integration/BodySizeLimitFlow.test.ts`). This file is about
 * registration-time wiring only.
 */
const okHandler: RoutePlainHandler = (context) => context.response.text("ok");

function resolvedBodyLimit(router: Router, method: "GET" | "POST", path: string): number | null
{
    const routeResolveResult = router.resolve(createRequestContext(path, { method: method }));

    if (routeResolveResult.status !== "matched")
    {
        throw new Error(`Expected ${method} ${path} to match a route, got '${routeResolveResult.status}'.`);
    }

    return routeResolveResult.handle.definition.metadata.bodyLimit.maxBytes;
}

describe("Route body-limit registration", () => {
    describe(".maxBodySize(...) on a route", () => {
        test("stores the byte count on the route's metadata", () => {
            const router = new Router();
            router.post("/import", okHandler).maxBodySize(ByteSize.kibibytes(64));
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/import")).toBe(65536);
        });

        test("routes without an override keep the inherit-the-global sentinel (null)", () => {
            const router = new Router();
            router.post("/items", okHandler);
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/items")).toBeNull();
        });

        test("is chainable alongside the other route configurators", () => {
            const router = new Router();
            router.post("/upload", okHandler)
                .maxBodySize(ByteSize.mebibytes(64))
                .produces("application/json");
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/upload")).toBe(67108864);
        });

        test("the last call wins when set repeatedly — a scalar, not an accumulator", () => {
            const router = new Router();
            router.post("/items", okHandler).maxBodySize(1024).maxBodySize(2048);
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/items")).toBe(2048);
        });

        test("one route's override never leaks into a sibling registered separately", () => {
            const router = new Router();
            router.post("/capped", okHandler).maxBodySize(512);
            router.post("/uncapped", okHandler);
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/capped")).toBe(512);
            expect(resolvedBodyLimit(router, "POST", "/uncapped")).toBeNull();
        });
    });

    describe(".maxBodySize(...) argument validation — pins InvalidBodySizeLimitError from the route override guard", () => {
        test.each([
            ["zero", 0],
            ["a negative count", -1],
            ["a fractional count", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a beyond-safe-integer count", Number.MAX_SAFE_INTEGER + 2],
        ])("rejects %s at registration time, before any request is served", (_label, invalidByteCount) => {
            const router = new Router();

            expect(() => router.post("/items", okHandler).maxBodySize(invalidByteCount))
                .toThrow(InvalidBodySizeLimitError);
            expect(() => router.post("/other", okHandler).maxBodySize(invalidByteCount))
                .toThrow("The .maxBodySize(...) route override must be a positive whole number of bytes");
        });
    });

    describe("group maxBodySize option", () => {
        test("applies to every route registered inside the group", () => {
            const router = new Router();
            router.group({ prefix: "/api", maxBodySize: 2048 }, (group) => {
                group.post("/one", okHandler);
                group.post("/two", okHandler);
            });
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/api/one")).toBe(2048);
            expect(resolvedBodyLimit(router, "POST", "/api/two")).toBe(2048);
        });

        test("inheritance is closest-wins — a nested group's option overrides its parent's", () => {
            const router = new Router();
            router.group({ prefix: "/api", maxBodySize: 2048 }, (group) => {
                group.post("/parent-limit", okHandler);
                group.group({ prefix: "/uploads", maxBodySize: 8192 }, (uploads) => {
                    uploads.post("/file", okHandler);
                });
            });
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/api/parent-limit")).toBe(2048);
            expect(resolvedBodyLimit(router, "POST", "/api/uploads/file")).toBe(8192);
        });

        test("a route-level .maxBodySize(...) overrides its group's option", () => {
            const router = new Router();
            router.group({ prefix: "/api", maxBodySize: 2048 }, (group) => {
                group.post("/default", okHandler);
                group.post("/special", okHandler).maxBodySize(512);
            });
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/api/default")).toBe(2048);
            expect(resolvedBodyLimit(router, "POST", "/api/special")).toBe(512);
        });

        test("a nested group without the option inherits the nearest ancestor's value", () => {
            const router = new Router();
            router.group({ prefix: "/api", maxBodySize: 2048 }, (group) => {
                group.group("/v2", (versioned) => {
                    versioned.post("/items", okHandler);
                });
            });
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/api/v2/items")).toBe(2048);
        });

        test("a route's override inside a group never leaks into its group siblings", () => {
            const router = new Router();
            router.group({ prefix: "/api", maxBodySize: 2048 }, (group) => {
                group.post("/special", okHandler).maxBodySize(512);
                group.post("/sibling", okHandler);
            });
            router.compile(createTestServiceContainer());

            expect(resolvedBodyLimit(router, "POST", "/api/sibling")).toBe(2048);
        });

        test("an invalid group option is rejected at registration — and the error names the group option, not the route override", () => {
            const router = new Router();

            expect(() => router.group({ prefix: "/api", maxBodySize: -1 }, () => undefined))
                .toThrow(InvalidBodySizeLimitError);
            expect(() => router.group({ prefix: "/api", maxBodySize: -1 }, () => undefined))
                .toThrow("The group maxBodySize option must be a positive whole number of bytes");
        });
    });

    describe("maxConfiguredRouteBodySize() — the input to the Bun transport ceiling", () => {
        test("returns null when no routes are registered", () => {
            expect(new Router().maxConfiguredRouteBodySize()).toBeNull();
        });

        test("returns null when routes exist but none declares an override", () => {
            const router = new Router();
            router.get("/a", okHandler);
            router.post("/b", okHandler);

            expect(router.maxConfiguredRouteBodySize()).toBeNull();
        });

        test("returns the single override when one route declares one", () => {
            const router = new Router();
            router.post("/upload", okHandler).maxBodySize(4096);

            expect(router.maxConfiguredRouteBodySize()).toBe(4096);
        });

        test("returns the LARGEST override across routes and groups — smaller ones never win", () => {
            const router = new Router();
            router.post("/small", okHandler).maxBodySize(512);
            router.group({ prefix: "/api", maxBodySize: 2048 }, (group) => {
                group.post("/grouped", okHandler);
            });
            router.post("/large", okHandler).maxBodySize(ByteSize.mebibytes(64));

            expect(router.maxConfiguredRouteBodySize()).toBe(67108864);
        });
    });

    describe("compile-time immutability", () => {
        test("calling .maxBodySize(...) on a held builder after compile() throws the routes-compiled guard, not a silent ignore", () => {
            const router = new Router();
            const builder = router.post("/items", okHandler);
            router.compile(createTestServiceContainer());

            expect(() => builder.maxBodySize(1024)).toThrow(
                "Cannot modify routes after the router has been compiled."
            );
        });

        test("compile() freezes each route's bodyLimit holder alongside cors and produces", () => {
            const router = new Router();
            router.post("/items", okHandler).maxBodySize(1024);
            router.compile(createTestServiceContainer());

            const routeResolveResult = router.resolve(createRequestContext("/items", { method: "POST" }));

            if (routeResolveResult.status !== "matched")
            {
                throw new Error("Expected POST /items to match.");
            }

            expect(Object.isFrozen(routeResolveResult.handle.definition.metadata.bodyLimit)).toBe(true);
        });
    });
});
