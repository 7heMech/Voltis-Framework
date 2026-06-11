import { describe, expect, test } from "bun:test";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { ByteSize } from "@voltis/modules/Http/Support/ByteSize";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The Bun transport ceiling derivation — `resolveBunBodySizeCeiling()`
 * is the exact value `start()` forwards to `Bun.serve` as
 * `maxRequestBodySize`, asserted here at the server seam so no test
 * ever needs to bind a real listener.
 *
 * The contract: ceiling = max(global `http.maxBodySize`, largest
 * per-route `.maxBodySize(...)` override). A generous upload route must
 * be admissible at the transport (the kernel still enforces each
 * route's own effective limit beneath it), while stricter route
 * overrides must never LOWER the ceiling below the global.
 */
const okHandler: RoutePlainHandler = (context) => context.response.text("ok");

function buildServer(router: Router, globalMaxBodySize: number | null): HttpServer
{
    return new HttpServer({
        router: router,
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: null,
        serviceContainer: createTestServiceContainer(),
        trustedProxyResolver: ForwardedHeaderResolver.disabled(),
        globalMaxBodySize: globalMaxBodySize,
    });
}

describe("HttpServer Bun body-size ceiling", () => {
    test("equals the global when no route declares an override", () => {
        const router = new Router();
        router.post("/items", okHandler);

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling()).toBe(16777216);
    });

    test("rises to the largest route override when it exceeds the global", () => {
        const router = new Router();
        router.post("/items", okHandler);
        router.post("/upload", okHandler).maxBodySize(ByteSize.mebibytes(64));

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling()).toBe(67108864);
    });

    test("stays at the global when every route override is stricter — a tighter route never lowers the transport ceiling", () => {
        const router = new Router();
        router.post("/small", okHandler).maxBodySize(ByteSize.kibibytes(8));
        router.post("/smaller", okHandler).maxBodySize(512);

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling()).toBe(16777216);
    });

    test("picks the single largest override among many", () => {
        const router = new Router();
        router.post("/a", okHandler).maxBodySize(ByteSize.mebibytes(32));
        router.post("/b", okHandler).maxBodySize(ByteSize.mebibytes(64));
        router.post("/c", okHandler).maxBodySize(ByteSize.mebibytes(48));

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling()).toBe(67108864);
    });

    test("is null with no global configured — the headless-boot contract that leaves Bun's own default in charge", () => {
        const router = new Router();
        router.post("/items", okHandler).maxBodySize(ByteSize.mebibytes(64));

        expect(buildServer(router, null).resolveBunBodySizeCeiling()).toBeNull();
    });
});
