import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { ByteSize } from "@voltis/modules/Utilities/ByteSize/ByteSize";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { defaultTestExpander } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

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
        cookieManager: CookieManager.plaintext(),
        globalMaxBodySize: globalMaxBodySize,
        inputExpander: defaultTestExpander,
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

/**
 * The server lifecycle — bind, expose the bound port/url, stop. These bind a
 * real loopback listener on port 0 (the OS assigns a free ephemeral port), so
 * unlike the body-size tests above they DO open a socket; each test releases it
 * in afterEach. Port 0 keeps them collision-free and parallel-safe.
 */
describe("HttpServer lifecycle (bind / port / stop)", () => {
    let runningServer: HttpServer | null = null;

    beforeAll(() => {
        // start() logs via log(); bootstrap a console logger so the call works
        // in this Application-less unit test (a real boot does this in the
        // Application constructor).
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        // Release any listener a test bound. stop() is idempotent, so this is a
        // no-op when the test already stopped it or never started one.
        await runningServer?.stop();
        runningServer = null;
    });

    test("start() on port 0 binds an OS-assigned ephemeral port, exposed via boundPort", () => {
        runningServer = buildServer(new Router(), null);
        runningServer.start("127.0.0.1", 0);

        expect(runningServer.boundPort).toBeGreaterThan(0);
    });

    test("url reflects the bound ephemeral port over http", () => {
        runningServer = buildServer(new Router(), null);
        runningServer.start("127.0.0.1", 0);

        expect(runningServer.url).toContain(String(runningServer.boundPort));
        expect(runningServer.url.startsWith("http://")).toBe(true);
    });

    test("boundPort throws before start() — there is no port until the listener is bound", () => {
        const server = buildServer(new Router(), null);

        expect(() => server.boundPort).toThrow(/before the HTTP server has started/);
    });

    test("url throws before start() — there is no address until the listener is bound", () => {
        const server = buildServer(new Router(), null);

        expect(() => server.url).toThrow(/before the HTTP server has started/);
    });

    test("stop() is a safe no-op when the server was never started", async () => {
        const server = buildServer(new Router(), null);

        // Graceful shutdown calls stop() regardless of whether start() ran, so
        // this must resolve quietly rather than throw.
        await server.stop();
    });

    test("stop() releases the listener so boundPort is no longer readable", async () => {
        runningServer = buildServer(new Router(), null);
        runningServer.start("127.0.0.1", 0);
        expect(runningServer.boundPort).toBeGreaterThan(0);

        await runningServer.stop();

        expect(() => runningServer!.boundPort).toThrow(/before the HTTP server has started/);
    });

    test("stop() is idempotent — calling it twice does not throw", async () => {
        runningServer = buildServer(new Router(), null);
        runningServer.start("127.0.0.1", 0);

        await runningServer.stop();
        await runningServer.stop();
    });

    test("start() throws when the port is already in use — a second bind to an occupied port fails loudly", () => {
        // Bind one server on an OS-assigned port, then try to bind a second to
        // that same now-occupied port. Bun does not set reusePort by default,
        // so the second bind must fail rather than silently share the socket.
        runningServer = buildServer(new Router(), null);
        runningServer.start("127.0.0.1", 0);
        const occupiedPort = runningServer.boundPort;

        const secondServer = buildServer(new Router(), null);

        // secondServer never binds (start throws before assigning the socket),
        // so there is nothing to stop; runningServer is released in afterEach.
        expect(() => secondServer.start("127.0.0.1", occupiedPort)).toThrow();
    });
});
