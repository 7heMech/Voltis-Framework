import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { ServerManager } from "@voltis/modules/Server/ServerManager";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { defaultTestExpander } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * ServerManager is the thin orchestration layer SystemKernel drives: boot()
 * constructs the underlying HttpServer, startAll() binds it on the configured
 * host:port, stopAll() releases it, and boundPort / url delegate to it. These
 * tests pin that orchestration against a real loopback listener on port 0 (the
 * OS assigns a free ephemeral port, so they stay collision-free and parallel-
 * safe); each test releases its listener in afterEach.
 */
function buildManager(hostname: string, port: number, globalMaxBodySize: number | null = null): ServerManager
{
    return new ServerManager({
        router: new Router(),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: null,
        serviceContainer: createTestServiceContainer(),
        trustedProxyResolver: ForwardedHeaderResolver.disabled(),
        cookieManager: CookieManager.plaintext(),
        hostname: hostname,
        port: port,
        globalMaxBodySize: globalMaxBodySize,
        inputExpander: defaultTestExpander,
    });
}

describe("ServerManager lifecycle (boot / startAll / stopAll)", () => {
    // Every manager that has booted is torn down after each test. stopAll() is
    // safe once a manager has booted — it is idempotent and a no-op when the
    // server was never started — so tracking each booted manager (even one
    // whose startAll() failed) is a leak-proof safety net if a test throws
    // mid-assertion.
    const bootedManagers: ServerManager[] = [];

    beforeAll(() => {
        // boot() / startAll() log via log(); bootstrap a console logger so the
        // calls work in this Application-less unit test (a real boot does this
        // in the Application constructor).
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const manager of bootedManagers)
        {
            await manager.stopAll();
        }

        bootedManagers.length = 0;
    });

    test("boot() then startAll() binds the configured port (0 → ephemeral) and exposes it via boundPort and url", () => {
        const manager = buildManager("127.0.0.1", 0);
        manager.boot();
        bootedManagers.push(manager);

        manager.startAll();

        expect(manager.boundPort).toBeGreaterThan(0);
        expect(manager.url).toContain(String(manager.boundPort));
        expect(manager.url.startsWith("http://")).toBe(true);
    });

    test("stopAll() releases the OS listener — boundPort throws afterwards and the freed port can be re-bound at once", async () => {
        const manager = buildManager("127.0.0.1", 0);
        manager.boot();
        bootedManagers.push(manager);
        manager.startAll();
        const previouslyBoundPort = manager.boundPort;
        expect(previouslyBoundPort).toBeGreaterThan(0);

        await manager.stopAll();

        expect(() => manager.boundPort).toThrow(/before the HTTP server has started/);

        // The load-bearing proof: boundPort throwing only shows the field was
        // cleared. Binding a second manager to the exact same port shows the
        // OS socket is genuinely released — while a listener lives, that bind
        // fails loudly (see the occupied-port case below).
        const rebindingManager = buildManager("127.0.0.1", previouslyBoundPort);
        rebindingManager.boot();
        bootedManagers.push(rebindingManager);
        rebindingManager.startAll();

        expect(rebindingManager.boundPort).toBe(previouslyBoundPort);
    });

    test("stopAll() after boot() is a safe no-op when the server was never started", async () => {
        const manager = buildManager("127.0.0.1", 0);
        manager.boot();
        bootedManagers.push(manager);

        // Graceful shutdown calls stopAll() regardless of whether startAll()
        // ran, so this must resolve quietly rather than throw.
        await manager.stopAll();
    });

    test("stopAll() is idempotent after a start — calling it twice does not throw", async () => {
        const manager = buildManager("127.0.0.1", 0);
        manager.boot();
        bootedManagers.push(manager);
        manager.startAll();

        await manager.stopAll();
        await manager.stopAll();
    });

    test("startAll() before boot() throws — boot() must construct the server first", () => {
        const manager = buildManager("127.0.0.1", 0);

        // boot() is what constructs the underlying HttpServer; SystemKernel
        // always calls it before startAll(). Starting first is a usage error,
        // not a silent no-op.
        expect(() => manager.startAll()).toThrow();
    });

    test("boundPort after boot() but before startAll() throws — there is no port until the listener is bound", () => {
        const manager = buildManager("127.0.0.1", 0);
        manager.boot();
        bootedManagers.push(manager);

        expect(() => manager.boundPort).toThrow(/before the HTTP server has started/);
    });

    test("startAll() surfaces a bind failure when the configured port is already in use", () => {
        // managerA binds an OS-assigned port; managerB is configured with that
        // same port and must fail loudly on startAll() — proof the manager
        // binds the *configured* port and propagates the underlying bind error
        // rather than silently sharing the socket.
        const managerA = buildManager("127.0.0.1", 0);
        managerA.boot();
        bootedManagers.push(managerA);
        managerA.startAll();
        const occupiedPort = managerA.boundPort;

        const managerB = buildManager("127.0.0.1", occupiedPort);
        managerB.boot();
        bootedManagers.push(managerB);

        expect(() => managerB.startAll()).toThrow();
    });

    /**
     * `stopAll(options)` is the seam the shutdown sequence drives: it hands
     * the resolved drain settings down to the underlying HttpServer. This
     * test pins that BOTH fields arrive intact; the drain behaviour itself
     * is owned by the HttpServer tests and is not repeated here.
     *
     * The drain-progress observer is the signal, because it is the one drain
     * behaviour visible from outside the server: a positive budget enters
     * the polling loop and reports the in-flight count at least once, while
     * a budget of `0` short-circuits before any report. Asserting both
     * halves is what distinguishes "the options were forwarded" from "the
     * observer never ran at all".
     */
    test("stopAll() forwards the drain options to the server — a positive budget reports drain progress where a 0 budget skips the window entirely", async () => {
        const pollingManager = buildManager("127.0.0.1", 0);
        pollingManager.boot();
        bootedManagers.push(pollingManager);
        pollingManager.startAll();

        const pollingReports: number[] = [];
        await pollingManager.stopAll({
            httpDrainTimeoutMs: 50,
            onDrainProgress: (pendingRequests: number) => pollingReports.push(pendingRequests),
        });

        // onDrainProgress reached the server: the poll loop invoked it.
        expect(pollingReports.length).toBeGreaterThan(0);

        const zeroBudgetManager = buildManager("127.0.0.1", 0);
        zeroBudgetManager.boot();
        bootedManagers.push(zeroBudgetManager);
        zeroBudgetManager.startAll();

        const zeroBudgetReports: number[] = [];
        await zeroBudgetManager.stopAll({
            httpDrainTimeoutMs: 0,
            onDrainProgress: (pendingRequests: number) => zeroBudgetReports.push(pendingRequests),
        });

        // httpDrainTimeoutMs reached the server too: a dropped budget would
        // fall back to the framework's 10s default, which polls and reports
        // exactly like the manager above.
        expect(zeroBudgetReports).toEqual([]);
    });
});
