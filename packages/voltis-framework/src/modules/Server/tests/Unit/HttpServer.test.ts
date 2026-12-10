import type { Socket } from "bun";
import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "@voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { XFrameOption } from "@voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { RequestIdPolicy } from "@voltis/modules/Http/RequestId/RequestIdPolicy";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { ByteSize } from "@voltis/modules/Utilities/ByteSize/ByteSize";
import { HttpServer } from "@voltis/modules/Server/HttpServer";
import { PortInUseError } from "@voltis/modules/Server/Errors/PortInUseError";
import { ServerError } from "@voltis/modules/Server/Errors/ServerError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { log } from "@voltis/modules/Logging/Helpers/log";
import {
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
    recordsCapturedOnChannel,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { defaultTestExpander } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { KeepAliveConnection } from "@voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

/**
 * The Bun transport ceiling derivation — `resolveBunBodySizeCeiling()`
 * is the exact value `start()` forwards to `Bun.serve` as
 * `maxRequestBodySize`, asserted here at the server seam so no test
 * ever needs to bind a real listener.
 *
 * The contract: ceiling = max(global `http.maxBodySize`, largest
 * per-route `.maxBodySize(...)` override) + a fixed 4 MiB margin. A
 * generous upload route must be admissible at the transport (the kernel
 * still enforces each route's own effective limit beneath it), stricter
 * route overrides must never LOWER the ceiling below the global, and the
 * margin keeps Bun's own terse 413 behind the framework's — its value is
 * pinned literally here so a change to it is always deliberate.
 */
const TRANSPORT_CEILING_MARGIN_BYTES = ByteSize.mebibytes(4);

const okHandler: RoutePlainHandler = (context) => context.response.text("ok");

const slowTest = test.skipIf(slowTestsEnabled() === false);

function buildServer(
    router: Router,
    globalMaxBodySize: number | null,
    securityHeaderStamper: SecurityHeaderStamper = SecurityHeaderStamper.withDefaultPolicy(),
    viewRenderer?: ViewRenderer
): HttpServer
{
    return new HttpServer({
        router: router,
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: null,
        serviceContainer: createTestServiceContainer(),
        trustedProxyResolver: ForwardedHeaderResolver.disabled(),
        cookieManager: CookieManager.plaintext(),
        securityHeaderStamper: securityHeaderStamper,
        globalMaxBodySize: globalMaxBodySize,
        inputExpander: defaultTestExpander,
        viewRenderer: viewRenderer,
    });
}

/**
 * A renderer that names a running Vite development server, as one does
 * in development while that server runs. The server asks the renderer
 * for it as it builds its own responses, so these responses are
 * widened as the kernel's are.
 */
function rendererNamingDevelopmentServer(origin: string): ViewRenderer
{
    const renderer = new ViewRenderer(new HtmlSanitiser());

    spyOn(renderer, "frontEndDevelopmentServerOrigin").mockReturnValue(origin);

    return renderer;
}

/**
 * A stamper carrying a policy no default boot could produce: `DENY` REPLACES
 * the `SAMEORIGIN` default, and the CSP is a header the default policy never
 * emits at all. Both signals are therefore attributable to this instance
 * alone — a transport exit that stamped hardcoded defaults instead of the
 * injected stamper would fail on both counts.
 */
function createConfiguredStamper(): SecurityHeaderStamper
{
    return new SecurityHeaderStamper(
        new SecurityHeadersConfigurationNormaliser().normalise({
            frameOptions: XFrameOption.Deny,
            contentSecurityPolicy: { policy: "default-src 'none'" },
        })
    );
}

/**
 * Compile the router and bind it on loopback with an OS-assigned ephemeral
 * port. Only a COMPILED router dispatches requests, so every test below that
 * issues a real request goes through here rather than `buildServer` directly.
 */
function startServerWithRoutes(
    router: Router,
    securityHeaderStamper: SecurityHeaderStamper = SecurityHeaderStamper.withDefaultPolicy(),
    viewRenderer?: ViewRenderer
): HttpServer
{
    const server = buildServer(router.compile(createTestServiceContainer()), null, securityHeaderStamper, viewRenderer);
    server.start("127.0.0.1", 0);

    return server;
}

/**
 * A one-shot latch the tests use in both directions: a handler opens one to
 * announce it has been entered, and a handler awaits another so a test can
 * hold a request in flight for exactly as long as it needs to.
 */
type ManualGate = {
    readonly waitUntilOpened: () => Promise<void>;
    readonly open: () => void;
};

function createManualGate(): ManualGate
{
    let openGate: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
        openGate = resolve;
    });

    return {
        waitUntilOpened: function(): Promise<void>
        {
            return opened;
        },
        open: function(): void
        {
            openGate();
        },
    };
}

function sleep(milliseconds: number): Promise<void>
{
    return new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
    });
}

/**
 * Begin the drain while a GET request is half-sent on the connection,
 * then complete it — the arrival the drain's 503 guard exists for. Bun
 * closes idle keep-alive connections as the drain begins, but a request
 * whose bytes were already arriving is still delivered to the fetch
 * closure, on every platform; a connection that sends nothing until
 * after the drain began is platform-dependent, so it cannot anchor a
 * test. The drain promise is returned un-awaited: a half-sent request
 * holds Bun's graceful stop open until it completes, or until the drain
 * closes the connections that hold no request, one poll interval after
 * it finds nothing in flight.
 */
async function startDrainMidRequest(
    server: HttpServer,
    connection: KeepAliveConnection,
    path: string
): Promise<{ readonly drain: Promise<void> }>
{
    connection.beginGetRequest(path);

    // Client and server share this process's event loop, so a short yield
    // lets the server read the partial head — the drain then begins with
    // the connection mid-request rather than idle.
    await sleep(50);

    const drain = server.stop({ httpDrainTimeoutMs: 500 });
    connection.completeRequest();

    return { drain: drain };
}

describe("HttpServer Bun body-size ceiling", () => {
    test("sits the margin above the global when no route declares an override", () => {
        const router = new Router();
        router.post("/items", okHandler);

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling())
            .toBe(16777216 + TRANSPORT_CEILING_MARGIN_BYTES);
    });

    test("rises to the margin above the largest route override when it exceeds the global", () => {
        const router = new Router();
        router.post("/items", okHandler);
        router.post("/upload", okHandler).maxBodySize(ByteSize.mebibytes(64));

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling())
            .toBe(67108864 + TRANSPORT_CEILING_MARGIN_BYTES);
    });

    test("stays the margin above the global when every route override is stricter — a tighter route never lowers the transport ceiling", () => {
        const router = new Router();
        router.post("/small", okHandler).maxBodySize(ByteSize.kibibytes(8));
        router.post("/smaller", okHandler).maxBodySize(512);

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling())
            .toBe(16777216 + TRANSPORT_CEILING_MARGIN_BYTES);
    });

    test("picks the single largest override among many", () => {
        const router = new Router();
        router.post("/a", okHandler).maxBodySize(ByteSize.mebibytes(32));
        router.post("/b", okHandler).maxBodySize(ByteSize.mebibytes(64));
        router.post("/c", okHandler).maxBodySize(ByteSize.mebibytes(48));

        expect(buildServer(router, ByteSize.mebibytes(16)).resolveBunBodySizeCeiling())
            .toBe(67108864 + TRANSPORT_CEILING_MARGIN_BYTES);
    });

    test("the margin is fixed, not proportional — a 1 KiB limit and a 1 GiB limit get the same 4 MiB above them", () => {
        const smallLimitRouter = new Router();
        smallLimitRouter.post("/items", okHandler);

        const largeLimitRouter = new Router();
        largeLimitRouter.post("/items", okHandler);

        expect(buildServer(smallLimitRouter, 1024).resolveBunBodySizeCeiling()).toBe(1024 + 4194304);
        expect(buildServer(largeLimitRouter, ByteSize.gibibytes(1)).resolveBunBodySizeCeiling())
            .toBe(1073741824 + 4194304);
    });

    test("clamps to the largest safe integer when a limit sits within the margin of the top of that domain", () => {
        const router = new Router();
        router.post("/items", okHandler);

        const ceiling = buildServer(router, Number.MAX_SAFE_INTEGER - 1024).resolveBunBodySizeCeiling();

        expect(ceiling).toBe(Number.MAX_SAFE_INTEGER);
        expect(Number.isSafeInteger(ceiling)).toBe(true);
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

    test("stop() releases the OS listener — boundPort throws afterwards and the freed port can be re-bound at once", async () => {
        const stoppedServer = buildServer(new Router(), null);
        stoppedServer.start("127.0.0.1", 0);
        const previouslyBoundPort = stoppedServer.boundPort;
        expect(previouslyBoundPort).toBeGreaterThan(0);

        await stoppedServer.stop();

        expect(() => stoppedServer.boundPort).toThrow(/before the HTTP server has started/);

        // The load-bearing proof: boundPort throwing only shows the field was
        // cleared. Re-binding the exact same port shows the OS socket is
        // genuinely released — while a listener lives, that bind fails loudly
        // (see the occupied-port case below).
        runningServer = buildServer(new Router(), null);
        runningServer.start("127.0.0.1", previouslyBoundPort);

        expect(runningServer.boundPort).toBe(previouslyBoundPort);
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
        // The full PortInUseError contract (fields, message, cause) is owned
        // by the bind-failures describe below — this pins only the type.
        expect(() => secondServer.start("127.0.0.1", occupiedPort)).toThrow(PortInUseError);
    });
});

/**
 * The bounded, stream-aware shutdown drain — `stop(options)`.
 *
 * These tests bind real loopback listeners and drive real requests through
 * them, because the drain's whole contract is about live traffic: which
 * in-flight requests are allowed to finish, which are terminated at the
 * deadline, and what a client that arrives mid-drain is told. Budgets are
 * kept in the tens of milliseconds so the whole block stays fast.
 */
describe("HttpServer shutdown drain", () => {
    // Every listener a test binds, every gate a test handler parks on, and
    // every raw socket a test opens is registered here so afterEach releases
    // all three. A handler left waiting on an unopened gate would pin its
    // listener for the rest of the file.
    const startedServers: HttpServer[] = [];
    const gatesToOpenOnTeardown: ManualGate[] = [];
    const openedConnections: KeepAliveConnection[] = [];

    function startTrackedServer(router: Router, securityHeaderStamper?: SecurityHeaderStamper, viewRenderer?: ViewRenderer): HttpServer
    {
        const server = startServerWithRoutes(router, securityHeaderStamper, viewRenderer);
        startedServers.push(server);

        return server;
    }

    function createTrackedGate(): ManualGate
    {
        const gate = createManualGate();
        gatesToOpenOnTeardown.push(gate);

        return gate;
    }

    async function openTrackedConnection(port: number): Promise<KeepAliveConnection>
    {
        const connection = await KeepAliveConnection.open(port);
        openedConnections.push(connection);

        return connection;
    }

    /**
     * Open a connection and send nothing on it, as a browser does with the
     * spare connection it keeps beside the one it uses. Whether the server
     * ever holds it depends on the platform. On macOS the server accepts
     * it, and the short yield is what lets it do so before the test stops
     * the server: client and server share this process's event loop. On
     * Linux, Bun's listener has the operating system hold a connection
     * back until it carries data (`TCP_DEFER_ACCEPT`), so the server never
     * sees this one.
     */
    async function openTrackedUnusedConnection(port: number): Promise<KeepAliveConnection>
    {
        const connection = await openTrackedConnection(port);
        await sleep(50);

        return connection;
    }

    /**
     * Open a connection and send the start of a request on it, holding
     * back the rest, so the server holds a connection with no request it
     * can dispatch. This is the connection that holds no request on every
     * platform, which one that has sent nothing is not (see
     * `openTrackedUnusedConnection`). The short yield lets the server read
     * the partial head before the test goes on. The request is never
     * completed, so its path matches no route.
     */
    async function openTrackedConnectionHoldingPartOfARequest(port: number): Promise<KeepAliveConnection>
    {
        const connection = await openTrackedConnection(port);
        connection.beginGetRequest("/never-completed");
        await sleep(50);

        return connection;
    }

    beforeAll(() => {
        // stop() logs via log(); bootstrap a console logger so the call works
        // in this Application-less unit test (a real boot does this in the
        // Application constructor).
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const gate of gatesToOpenOnTeardown)
        {
            gate.open();
        }

        gatesToOpenOnTeardown.length = 0;

        for (const connection of openedConnections)
        {
            connection.close();
        }

        openedConnections.length = 0;

        for (const server of startedServers)
        {
            // Zero budget: teardown never waits on a grace window. Already
            // stopped servers short-circuit, so this is a no-op for them.
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        startedServers.length = 0;
    });

    describe("the drain window", () => {
        test("stop() with nothing in flight resolves promptly and leaves the server in the draining state", async () => {
            const server = startTrackedServer(new Router());

            expect(server.isDraining).toBe(false);

            const startedAt = performance.now();
            await server.stop({ httpDrainTimeoutMs: 5_000 });

            // An idle drain must not sit out its budget — the window is a
            // ceiling on waiting for in-flight work, not a fixed delay.
            expect(performance.now() - startedAt).toBeLessThan(2_000);
            expect(server.isDraining).toBe(true);
        });

        test("an in-flight request that finishes inside the budget receives its complete response, and the drain waits for it", async () => {
            const enteredHandler = createTrackedGate();
            const orderOfEvents: string[] = [];
            let abortWasObserved: boolean = false;

            const router = new Router();
            router.get("/slow", async (context) => {
                enteredHandler.open();
                context.request.signal.addEventListener("abort", () => {
                    abortWasObserved = true;
                });

                await sleep(150);
                orderOfEvents.push("handler-finished");

                return context.response.text("finished");
            });

            const server = startTrackedServer(router);
            const responsePromise = fetch(`http://127.0.0.1:${server.boundPort}/slow`);
            await enteredHandler.waitUntilOpened();

            await server.stop({ httpDrainTimeoutMs: 5_000 });
            orderOfEvents.push("stop-resolved");

            const response = await responsePromise;

            expect(response.status).toBe(200);
            expect(await response.text()).toBe("finished");

            // Ordering, not wall-clock, is what pins "the drain waited": the
            // handler ran to completion before stop() resolved.
            expect(orderOfEvents).toEqual(["handler-finished", "stop-resolved"]);

            // A request that finished inside the budget is never terminated,
            // so its shutdown abort must never have fired.
            expect(abortWasObserved).toBe(false);
        });

        test("the drain gives up at the budget deadline — a handler that ignores its shutdown abort has its connection force-closed rather than holding shutdown open", async () => {
            const enteredHandler = createTrackedGate();
            const releaseHandler = createTrackedGate();
            let observedAbortReason: unknown = null;

            const router = new Router();
            router.get("/hangs", async (context) => {
                enteredHandler.open();
                context.request.signal.addEventListener("abort", () => {
                    observedAbortReason = context.request.signal.reason;
                });

                // Deliberately ignores the abort: the request only ends when
                // the test releases it, so the drain has to give up on it.
                await releaseHandler.waitUntilOpened();

                return context.response.text("late");
            });

            const server = startTrackedServer(router);

            // Outcome handlers are attached at creation and awaited through
            // a bounded race below, so a connection that is never closed
            // fails this test on a clear verdict instead of hanging it.
            const clientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/hangs`).then(
                (response) => ({ ending: "answered" as const, status: response.status }),
                () => ({ ending: "connection-closed" as const })
            );
            await enteredHandler.waitUntilOpened();

            const startedAt = performance.now();
            await server.stop({ httpDrainTimeoutMs: 50 });
            const elapsedMs = performance.now() - startedAt;

            // The deadline branch — not the graceful settle — is what ended
            // the wait, and the abort reason identifies shutdown rather than
            // a client disconnect.
            expect(observedAbortReason).toBe(RequestAbortBroker.serverShutdownReason);

            // The drain budget, the post-termination grace and the bounded
            // force-close together cap the whole wait; without the deadline
            // this would never return.
            expect(elapsedMs).toBeLessThan(2_000);

            // The handler is still parked, yet its client has been released:
            // the force-close ended the connection, so no late response can
            // ever reach it.
            const settledOutcome = await Promise.race([
                clientOutcome,
                sleep(1_000).then(() => ({ ending: "still-waiting" as const })),
            ]);

            expect(settledOutcome).toEqual({ ending: "connection-closed" });

            releaseHandler.open();
        });

        test("a handler that unwinds on its shutdown abort still answers its waiting client with 503 and Retry-After: 1 — the force-close waits out the grace", async () => {
            // Regression: a force-close fired straight after the deadline
            // fan-out cut every aborted request's connection before its
            // handler could answer, so a client whose handler unwound
            // promptly saw a connection reset instead of the retryable 503
            // the drain promises.
            const enteredHandler = createTrackedGate();

            const router = new Router();
            router.get("/abortable", async (context) => {
                enteredHandler.open();

                // Rethrowing the abort reason is how a signal-respecting
                // handler unwinds (an upstream fetch or query wired to the
                // signal rejects exactly this way).
                await new Promise<void>((_resolve, reject) => {
                    context.request.signal.addEventListener("abort", () => reject(context.request.signal.reason));
                });

                return context.response.text("unreachable");
            });

            const server = startTrackedServer(router);
            const clientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/abortable`).then(
                (response) => response,
                (clientError: unknown) => clientError
            );
            await enteredHandler.waitUntilOpened();

            await server.stop({ httpDrainTimeoutMs: 50 });

            const outcome = await clientOutcome;

            expect(outcome).toBeInstanceOf(Response);
            expect((outcome as Response).status).toBe(503);
            expect((outcome as Response).headers.get("retry-after")).toBe("1");
        });

        test("a finite stream still running at the deadline fails on the client's side of the wire — a cut-off body never reads as a clean end", async () => {
            // The engine errors a terminated stream rather than closing it,
            // and the runtime carries that to the client as an aborted
            // transfer — so a truncated download is never mistaken for a
            // complete one.
            const router = new Router();
            router.get("/download", (context) => {
                return context.response.stream(async (stream) => {
                    await stream.write("first chunk\n");

                    // Parked: only the drain's deadline termination ends it.
                    await new Promise<void>(() => {});
                });
            });

            const server = startTrackedServer(router);

            // fetch resolves on the headers, which ride the first chunk.
            const response = await fetch(`http://127.0.0.1:${server.boundPort}/download`);
            const bodyOutcome = response.text().then(
                (body) => ({ ending: "clean-end" as const, body: body }),
                () => ({ ending: "transfer-failed" as const })
            );

            await server.stop({ httpDrainTimeoutMs: 50 });

            const settledOutcome = await Promise.race([
                bodyOutcome,
                sleep(2_000).then(() => ({ ending: "still-open" as const })),
            ]);

            expect(settledOutcome).toEqual({ ending: "transfer-failed" });
        });

        test("httpDrainTimeoutMs: 0 skips the grace window entirely — in-flight work is terminated without a single poll tick", async () => {
            const enteredHandler = createTrackedGate();
            const drainProgressReports: number[] = [];

            const router = new Router();
            router.get("/abortable", async (context) => {
                enteredHandler.open();

                await new Promise<void>((resolve) => {
                    context.request.signal.addEventListener("abort", () => resolve());
                });

                return context.response.text("unwound");
            });

            const server = startTrackedServer(router);

            // What this client receives is pinned by the cases above; here it
            // is captured either way and awaited only so the socket is not
            // left open.
            const settledClientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/abortable`)
                .catch((clientError: unknown) => clientError);
            await enteredHandler.waitUntilOpened();

            const startedAt = performance.now();
            await server.stop({
                httpDrainTimeoutMs: 0,
                onDrainProgress: (pendingRequests: number) => drainProgressReports.push(pendingRequests),
            });

            // The zero-budget short-circuit is what the empty report list
            // pins: any positive budget enters the polling loop, which
            // reports the in-flight count at least once before waiting.
            expect(drainProgressReports).toEqual([]);
            expect(performance.now() - startedAt).toBeLessThan(2_000);

            await settledClientOutcome;
        });

        test("onDrainProgress reports the live in-flight count on each poll tick, ending at zero once the drain settles", async () => {
            const enteredHandler = createTrackedGate();

            const router = new Router();
            router.get("/slow", async (context) => {
                enteredHandler.open();
                await sleep(300);

                return context.response.text("finished");
            });

            const server = startTrackedServer(router);
            const responsePromise = fetch(`http://127.0.0.1:${server.boundPort}/slow`);
            await enteredHandler.waitUntilOpened();

            const drainProgressReports: number[] = [];
            await server.stop({
                httpDrainTimeoutMs: 5_000,
                onDrainProgress: (pendingRequests: number) => drainProgressReports.push(pendingRequests),
            });

            // A count above zero must have been observed while the request
            // was genuinely in flight — a reporter that only ever saw zero
            // would render a spinner that never showed the work it waits on.
            expect(drainProgressReports.some((pendingRequests) => pendingRequests > 0)).toBe(true);

            // The final report is the post-settle one, so a console reporter
            // always ends on an empty count rather than a stale number.
            expect(drainProgressReports.at(-1)).toBe(0);

            await responsePromise;
        });
    });

    describe("the draining guard on established connections", () => {
        test("an idle keep-alive connection is closed as the drain begins — no further request can start on it, and it does not hold the drain open", async () => {
            const router = new Router();
            router.get("/ping", okHandler);

            const server = startTrackedServer(router);
            const connection = await openTrackedConnection(server.boundPort);

            connection.sendGetRequest("/ping");
            const servedResponse = await connection.readNextResponse();

            expect(servedResponse.statusLine).toContain("200");

            // The connection is now established and idle — the state a
            // browser's kept-alive socket sits in between requests.
            const startedAt = performance.now();
            const drain = server.stop({ httpDrainTimeoutMs: 5_000 });

            await connection.waitUntilClosedByPeer();
            await drain;

            // Nothing was in flight, so the drain must not sit out its budget
            // waiting on a connection that has no request on it.
            expect(performance.now() - startedAt).toBeLessThan(2_000);
        });

        test("a request already on its way when the drain begins is refused with 503, Connection: close and Retry-After: 1", async () => {
            const router = new Router();
            router.get("/ping", okHandler);

            const server = startTrackedServer(router);
            const connection = await openTrackedConnection(server.boundPort);

            // The first request proves the connection is healthy and the
            // route is live, so the 503 below can only come from the drain.
            connection.sendGetRequest("/ping");
            const servedResponse = await connection.readNextResponse();

            expect(servedResponse.statusLine).toContain("200");
            expect(servedResponse.body).toBe("ok");

            const { drain } = await startDrainMidRequest(server, connection, "/ping");
            const refusedResponse = await connection.readNextResponse();

            expect(refusedResponse.statusLine).toContain("503");
            expect(refusedResponse.headerBlock).toContain("Connection: close");
            expect(refusedResponse.headerBlock).toContain("Retry-After: 1");

            // The route handler never ran — a refused request carries no
            // body, unlike the "ok" the same path serves when live.
            expect(refusedResponse.body).toBe("");

            await drain;
        });

        test("the drain-refusal 503 carries the four default security headers alongside Connection: close and Retry-After: 1, with no HSTS over plain http", async () => {
            // The refusal is built at the transport, before any framework
            // dispatch — it never reaches the kernel's finalisation stamp, so
            // the server applies the security defaults itself. Over the plain
            // http loopback bind the bound-scheme gate must hold
            // Strict-Transport-Security back: browsers ignore HSTS on http,
            // and no request context exists here for request.secure() to
            // decide instead.
            const router = new Router();
            router.get("/ping", okHandler);

            const server = startTrackedServer(router);
            const connection = await openTrackedConnection(server.boundPort);

            // The first request proves the connection is healthy and the
            // route is live, so the 503 below can only come from the drain.
            connection.sendGetRequest("/ping");
            const servedResponse = await connection.readNextResponse();

            expect(servedResponse.statusLine).toContain("200");

            const { drain } = await startDrainMidRequest(server, connection, "/ping");
            const refusedResponse = await connection.readNextResponse();

            expect(refusedResponse.statusLine).toContain("503");

            // The refusal's own transport headers survive the stamp untouched
            // — the security stamp is additive, never a rewrite.
            expect(refusedResponse.headerBlock).toContain("Connection: close");
            expect(refusedResponse.headerBlock).toContain("Retry-After: 1");

            // It bypasses the kernel's cache guard too, so it is marked never
            // to be stored here: no cache may answer a later request with a
            // refusal meant for this one.
            expect(refusedResponse.headerBlock).toContain("Cache-Control: no-store");

            // The four unconditional defaults, name and value exactly as the
            // default policy spells them.
            expect(refusedResponse.headerBlock).toContain("X-Content-Type-Options: nosniff");
            expect(refusedResponse.headerBlock).toContain("X-Frame-Options: SAMEORIGIN");
            expect(refusedResponse.headerBlock).toContain("Referrer-Policy: strict-origin-when-cross-origin");
            expect(refusedResponse.headerBlock).toContain("X-XSS-Protection: 0");

            // Field names are case-insensitive on the wire (RFC 9110), so the
            // absence check must not be defeated by a casing change.
            expect(refusedResponse.headerBlock.toLowerCase()).not.toContain("strict-transport-security");

            // The refusal is the server's own, made before any request was
            // given an id, so it names none.
            expect(refusedResponse.headerBlock.toLowerCase()).not.toContain("x-request-id");

            await drain;
        });

        test("the drain-refusal 503 stamps the SERVER'S CONFIGURED policy, not the framework defaults — the injected stamper reaches the transport exit", async () => {
            // The sibling case above cannot tell a threaded stamper from a
            // hardcoded default policy: its expected values ARE the defaults.
            // This one configures a policy no default boot produces — DENY in
            // place of SAMEORIGIN, plus a CSP the defaults never emit — so a
            // transport exit that ignored the injected stamper and stamped
            // defaults would fail on both.
            const router = new Router();
            router.get("/ping", okHandler);

            const server = startTrackedServer(router, createConfiguredStamper());
            const connection = await openTrackedConnection(server.boundPort);

            connection.sendGetRequest("/ping");
            const servedResponse = await connection.readNextResponse();

            expect(servedResponse.statusLine).toContain("200");

            const { drain } = await startDrainMidRequest(server, connection, "/ping");
            const refusedResponse = await connection.readNextResponse();

            expect(refusedResponse.statusLine).toContain("503");

            // The configured value REPLACES the default the sibling case pins.
            expect(refusedResponse.headerBlock).toContain("X-Frame-Options: DENY");
            expect(refusedResponse.headerBlock).not.toContain("X-Frame-Options: SAMEORIGIN");

            // A header the default policy never emits at all.
            expect(refusedResponse.headerBlock).toContain("Content-Security-Policy: default-src 'none'");

            // Families the configured policy leaves alone still stamp.
            expect(refusedResponse.headerBlock).toContain("X-Content-Type-Options: nosniff");

            await drain;
        });

        test("the drain-refusal 503 widens the policy to a running development server, as the kernel's responses are", async () => {
            const router = new Router();
            router.get("/ping", okHandler);

            const server = startTrackedServer(router, createConfiguredStamper(), rendererNamingDevelopmentServer("http://localhost:5173"));
            const connection = await openTrackedConnection(server.boundPort);

            connection.sendGetRequest("/ping");
            await connection.readNextResponse();

            const { drain } = await startDrainMidRequest(server, connection, "/ping");
            const refusedResponse = await connection.readNextResponse();

            expect(refusedResponse.statusLine).toContain("503");
            expect(refusedResponse.headerBlock).toContain("script-src http://localhost:5173");
            expect(refusedResponse.headerBlock).toContain("connect-src http://localhost:5173 ws://localhost:5173");

            await drain;
        });
    });

    describe("a connection that holds no request", () => {
        // Bun's graceful stop closes an idle keep-alive connection that has
        // served a request, but goes on waiting for a connection that holds
        // no request until the idle limit closes it, about 35 seconds
        // after the connection last carried anything. Left to Bun, stopping
        // a server a browser had visited took seconds with no request in
        // flight, so the drain closes these connections itself once two
        // polls in a row find nothing in flight.
        //
        // A connection with part of a request on it is held by the server
        // on every platform, so the cases that need the server to hold a
        // connection with no request use one. A connection a client opened
        // and never used, which a browser keeps as a spare, is held by the
        // server on macOS only: on Linux the operating system holds it back
        // until it carries data, so the server never sees it.

        test("a connection a client opened and never used does not hold the drain open, raises no warning, and never answers a request sent on it afterwards", async () => {
            const capture = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

            try
            {
                const router = new Router();
                router.get("/ping", okHandler);

                const server = startTrackedServer(router);
                const unusedConnection = await openTrackedUnusedConnection(server.boundPort);

                const startedAt = performance.now();
                await server.stop({ httpDrainTimeoutMs: 5_000 });

                // Far inside both the 5-second budget and the idle limit of
                // about 35 seconds: the drain ended because nothing was in flight.
                expect(performance.now() - startedAt).toBeLessThan(1_500);

                // The client finds the connection gone the next time it uses
                // it: on macOS the drain has closed it, and on Linux, where
                // the server never held it, the operating system resets it.
                // A connection the drain left open would carry this request
                // to the server, which would answer it 503.
                unusedConnection.sendGetRequest("/ping");

                await expect(unusedConnection.readNextResponse()).rejects.toThrow("before a complete response arrived");

                // Nothing was terminated and nothing was force-closed as
                // unfinished work, so neither warning may appear.
                const serverRecords = await recordsCapturedOnChannel(capture.transport, "Server");

                expect(serverRecords.filter((record) => record.level >= LogLevel.WARN)).toEqual([]);
            }
            finally
            {
                capture.restore();
            }
        });

        test("a request whose head never finishes arriving cannot hold the drain open — its connection is closed one poll interval after the drain finds nothing in flight, reported at debug level and never as a forced termination", async () => {
            const capture = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

            try
            {
                const router = new Router();
                router.get("/ping", okHandler);

                const server = startTrackedServer(router);
                const connection = await openTrackedConnectionHoldingPartOfARequest(server.boundPort);

                const startedAt = performance.now();
                const drain = server.stop({ httpDrainTimeoutMs: 5_000 });

                await connection.waitUntilClosedByPeer();
                await drain;

                const elapsedMs = performance.now() - startedAt;

                // Far inside both the 5-second budget and the idle limit of
                // about 35 seconds: the drain ended because nothing was in flight.
                expect(elapsedMs).toBeLessThan(1_500);

                // Not at once either. The interval between the two polls is
                // what a request whose bytes were already arriving gets to
                // reach the server and be answered 503.
                expect(elapsedMs).toBeGreaterThanOrEqual(200);

                const serverRecords = await recordsCapturedOnChannel(capture.transport, "Server");
                const closeRecords = serverRecords.filter((record) => record.message.includes("holds no request"));

                expect(closeRecords.map((record) => record.level)).toEqual([LogLevel.DEBUG]);

                // Nothing was terminated and nothing was force-closed as
                // unfinished work, so neither warning may appear.
                expect(serverRecords.filter((record) => record.level >= LogLevel.WARN)).toEqual([]);
            }
            finally
            {
                capture.restore();
            }
        });

        test("with a zero budget and only a connection that holds no request open, the drain ends without the forced-termination warning — no request was terminated, so none is reported", async () => {
            const capture = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

            try
            {
                const server = startTrackedServer(new Router());
                const connectionHoldingNoRequest = await openTrackedConnectionHoldingPartOfARequest(server.boundPort);

                const startedAt = performance.now();
                await server.stop({ httpDrainTimeoutMs: 0 });

                // One poll interval, not the full one-second grace the
                // deadline path gives aborted handlers to unwind.
                expect(performance.now() - startedAt).toBeLessThan(800);

                await connectionHoldingNoRequest.waitUntilClosedByPeer();

                const serverRecords = await recordsCapturedOnChannel(capture.transport, "Server");

                expect(serverRecords.filter((record) => record.level >= LogLevel.WARN)).toEqual([]);
                expect(serverRecords.some((record) => record.message.includes("holds no request"))).toBe(true);
            }
            finally
            {
                capture.restore();
            }
        });

        slowTest("a response still being written to a slow client counts as in flight — the drain does not cut it, though its handler returned long ago, and every byte arrives", async () => {
            // The drain closes what is left once "nothing is in flight", so
            // what counts as in flight decides whether a download survives
            // a shutdown. A buffered response's handler has returned and its
            // request has left the active-request registry while the body
            // is still going out; only the runtime's own count still holds
            // it. Reading the registry alone would cut this response.
            const bodySizeInBytes = 32 * 1024 * 1024;

            const router = new Router();
            router.get("/large", (context) => context.response.text("x".repeat(bodySizeInBytes)));

            const server = startTrackedServer(router);
            const connectionHoldingNoRequest = await openTrackedConnectionHoldingPartOfARequest(server.boundPort);

            let receivedBytes = 0;
            let readingIsPaused = true;
            let closedByServer = false;
            let slowClientSocket: Socket<undefined> | null = null;

            await Bun.connect({
                hostname: "127.0.0.1",
                port: server.boundPort,
                socket: {
                    open: function(socket): void
                    {
                        slowClientSocket = socket;
                        socket.write(`GET /large HTTP/1.1\r\nHost: 127.0.0.1:${server.boundPort}\r\n\r\n`);
                    },
                    data: function(socket, chunk: Buffer): void
                    {
                        receivedBytes += chunk.byteLength;

                        // Take the first bytes, then stop reading: the rest
                        // of the response has nowhere to go and stays
                        // unsent on the server's side.
                        if (readingIsPaused === true)
                        {
                            socket.pause();
                        }
                    },
                    close: function(): void
                    {
                        closedByServer = true;
                    },
                    error: function(): void
                    {
                        closedByServer = true;
                    },
                },
            });

            try
            {
                const responseStartedBy = performance.now() + 3_000;

                while (receivedBytes === 0)
                {
                    if (performance.now() > responseStartedBy)
                    {
                        throw new Error("The large response never started arriving.");
                    }

                    await sleep(10);
                }

                const drain = server.stop({ httpDrainTimeoutMs: 5_000 });

                // Longer than two poll intervals, so the drain has looked
                // twice while the response sat part-sent.
                await sleep(700);

                expect(closedByServer).toBe(false);

                // Pins that the case really held a response mid-flight: had
                // the whole body fitted in the socket buffers, the drain
                // would have had nothing to protect.
                expect(receivedBytes).toBeLessThan(bodySizeInBytes);

                readingIsPaused = false;
                (slowClientSocket as Socket<undefined> | null)?.resume();

                const responseCompleteBy = performance.now() + 5_000;

                while (receivedBytes < bodySizeInBytes && closedByServer === false)
                {
                    if (performance.now() > responseCompleteBy)
                    {
                        throw new Error(`Only ${receivedBytes} of at least ${bodySizeInBytes} bytes arrived.`);
                    }

                    await sleep(10);
                }

                // The whole body, plus the response's head.
                expect(receivedBytes).toBeGreaterThanOrEqual(bodySizeInBytes);

                await connectionHoldingNoRequest.waitUntilClosedByPeer();
                await drain;
            }
            finally
            {
                (slowClientSocket as Socket<undefined> | null)?.end();
            }
        }, 15_000);

        slowTest("the close waits for work in flight — a request still running when the drain begins is answered in full with a connection that holds no request open beside it, and only then is that connection closed", async () => {
            const enteredHandler = createTrackedGate();

            const router = new Router();
            router.get("/slow", async (context) => {
                enteredHandler.open();

                // Longer than one poll interval, so at least one poll finds
                // this request in flight while the other connection is open.
                await sleep(350);

                return context.response.text("finished");
            });

            const server = startTrackedServer(router);
            const connectionHoldingNoRequest = await openTrackedConnectionHoldingPartOfARequest(server.boundPort);
            const responsePromise = fetch(`http://127.0.0.1:${server.boundPort}/slow`);
            await enteredHandler.waitUntilOpened();

            const drain = server.stop({ httpDrainTimeoutMs: 5_000 });

            // A close that ignored the request in flight would cut this
            // connection at the first poll, and the fetch would reject.
            const response = await responsePromise;

            expect(response.status).toBe(200);
            expect(await response.text()).toBe("finished");

            await connectionHoldingNoRequest.waitUntilClosedByPeer();
            await drain;
        });
    });

    describe("budget edge cases", () => {
        // Every value here compares <= 0, so none of them may enter the
        // polling loop. An empty report list is the signal that separates the
        // no-grace short-circuit from a real (if tiny) window: -0 is included
        // because it is the one falsy negative that a naive `< 0` test would
        // treat as a positive window.
        test.each([
            [-0],
            [-1],
            [-30_000],
        ])("a budget of %p opens no grace window at all, exactly like 0", async (nonPositiveBudget) => {
            const server = startTrackedServer(new Router());
            const drainProgressReports: number[] = [];

            await server.stop({
                httpDrainTimeoutMs: nonPositiveBudget,
                onDrainProgress: (pendingRequests: number) => drainProgressReports.push(pendingRequests),
            });

            expect(drainProgressReports).toEqual([]);
            expect(server.isDraining).toBe(true);
        });

        test("a fractional budget is a real window — it takes the polling path rather than the no-grace short-circuit", async () => {
            const server = startTrackedServer(new Router());
            const drainProgressReports: number[] = [];

            const startedAt = performance.now();
            await server.stop({
                httpDrainTimeoutMs: 1.5,
                onDrainProgress: (pendingRequests: number) => drainProgressReports.push(pendingRequests),
            });

            expect(drainProgressReports.length).toBeGreaterThan(0);
            expect(performance.now() - startedAt).toBeLessThan(2_000);
        });

        test.each([
            [Number.MAX_SAFE_INTEGER],
            [Number.POSITIVE_INFINITY],
        ])("a budget of %p is a ceiling, not a wait — an idle drain resolves as soon as the listener settles", async (enormousBudget) => {
            const server = startTrackedServer(new Router());

            const startedAt = performance.now();
            await server.stop({ httpDrainTimeoutMs: enormousBudget });

            expect(performance.now() - startedAt).toBeLessThan(2_000);
            expect(server.isDraining).toBe(true);
        });

        test("a NaN budget takes the no-grace path — in-flight work is terminated immediately, with not a single progress tick, instead of the poll loop spinning without a deadline", async () => {
            // NaN poisons the deadline arithmetic: every comparison against
            // it is false, so without the finiteness guard the poll loop
            // could never terminate — and `setTimeout(fn, NaN)` coerces to
            // ~0ms, so it would busy-spin, re-invoking onDrainProgress on
            // every event-loop turn. A NaN reaches here solely through a
            // direct stop() call — the `app.shutdown.httpDrainTimeoutMs`
            // config path rejects it at boot as a non-safe-integer.
            const enteredHandler = createTrackedGate();
            const releaseHandler = createTrackedGate();
            let observedAbortReason: unknown = null;
            let drainProgressReports = 0;

            const router = new Router();
            router.get("/parked", async (context) => {
                enteredHandler.open();
                context.request.signal.addEventListener("abort", () => {
                    observedAbortReason = context.request.signal.reason;
                });

                await releaseHandler.waitUntilOpened();

                return context.response.text("late");
            });

            const server = startTrackedServer(router);
            const settledClientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/parked`)
                .catch((clientError: unknown) => clientError);
            await enteredHandler.waitUntilOpened();

            await server.stop({
                httpDrainTimeoutMs: Number.NaN,
                onDrainProgress: () => {
                    drainProgressReports++;
                },
            });

            // The no-grace short-circuit fired: terminated via the fan-out
            // with zero poll ticks — the spin regression would have
            // reported progress on every event-loop turn.
            expect(observedAbortReason).toBe(RequestAbortBroker.serverShutdownReason);
            expect(drainProgressReports).toBe(0);

            releaseHandler.open();
            await settledClientOutcome;
        });

        test("an Infinity budget is outside the drain's domain too — it takes the no-grace path rather than waiting unboundedly", async () => {
            const enteredHandler = createTrackedGate();
            const releaseHandler = createTrackedGate();
            let observedAbortReason: unknown = null;

            const router = new Router();
            router.get("/parked", async (context) => {
                enteredHandler.open();
                context.request.signal.addEventListener("abort", () => {
                    observedAbortReason = context.request.signal.reason;
                });

                await releaseHandler.waitUntilOpened();

                return context.response.text("late");
            });

            const server = startTrackedServer(router);
            const settledClientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/parked`)
                .catch((clientError: unknown) => clientError);
            await enteredHandler.waitUntilOpened();

            await server.stop({ httpDrainTimeoutMs: Number.POSITIVE_INFINITY });

            expect(observedAbortReason).toBe(RequestAbortBroker.serverShutdownReason);

            releaseHandler.open();
            await settledClientOutcome;
        });
    });

    describe("a rejected graceful stop", () => {
        test("is treated as a failed drain — in-flight work is terminated via the shutdown fan-out rather than silently abandoned as a clean stop", async () => {
            const enteredHandler = createTrackedGate();
            const releaseHandler = createTrackedGate();
            let observedAbortReason: unknown = null;

            const router = new Router();
            router.get("/parked", async (context) => {
                enteredHandler.open();
                context.request.signal.addEventListener("abort", () => {
                    observedAbortReason = context.request.signal.reason;
                });

                await releaseHandler.waitUntilOpened();

                return context.response.text("late");
            });

            const server = startTrackedServer(router);

            const settledClientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/parked`)
                .catch((clientError: unknown) => clientError);
            await enteredHandler.waitUntilOpened();

            // Fault injection: wrap the native Bun server so `stop()`
            // rejects instead of settling. The cast reaches the private
            // field deliberately — there is no public seam for a failure
            // Bun never produces on its own, and the drain must still
            // handle it defensively.
            type NativeServerSlot = { server: ReturnType<typeof Bun.serve> | null };
            const serverSlot = server as unknown as NativeServerSlot;
            const nativeBunServer = serverSlot.server;

            if (nativeBunServer === null)
            {
                throw new Error("The started server must hold a native Bun server.");
            }

            serverSlot.server = new Proxy(nativeBunServer, {
                // The receiver is the TARGET, not the proxy: Bun's native
                // getters (pendingRequests) brand-check `this` and throw
                // when invoked on anything but the real server instance.
                get: function(target, property)
                {
                    if (property === "stop")
                    {
                        return () => Promise.reject(new Error("native stop refused"));
                    }

                    const value = Reflect.get(target, property, target);

                    return typeof value === "function" ? value.bind(target) : value;
                },
            });

            // A generous budget proves the force path came from observing
            // the rejection, not from the budget deadline expiring.
            const startedAt = performance.now();
            await server.stop({ httpDrainTimeoutMs: 5_000 });
            const elapsedMs = performance.now() - startedAt;

            // The fan-out terminated the parked request with the shutdown
            // reason — the silent-abandon regression would leave this null.
            expect(observedAbortReason).toBe(RequestAbortBroker.serverShutdownReason);
            expect(elapsedMs).toBeLessThan(4_000);
            expect(server.activeRequestCount).toBe(0);

            // The real listener was never closed by the rejecting stub —
            // stop it directly so the socket does not outlive the test.
            releaseHandler.open();
            await settledClientOutcome;
            await nativeBunServer.stop(true);
        });
    });

    describe("a throw mid-drain", () => {
        test("still tears the server down — the rejection propagates to the caller, the registry is cleared, and a later stop() is a clean no-op", async () => {
            const enteredHandler = createTrackedGate();
            const releaseHandler = createTrackedGate();

            const router = new Router();
            router.get("/parked", async (context) => {
                enteredHandler.open();

                await releaseHandler.waitUntilOpened();

                return context.response.text("late");
            });

            const server = startTrackedServer(router);
            const settledClientOutcome = fetch(`http://127.0.0.1:${server.boundPort}/parked`)
                .catch((clientError: unknown) => clientError);
            await enteredHandler.waitUntilOpened();

            // A caller-supplied progress observer that throws is the one
            // public-surface way a throw can land inside the drain. It
            // fires on the loop's first tick, before the deadline fan-out.
            const drainFailure = await server
                .stop({
                    httpDrainTimeoutMs: 200,
                    onDrainProgress: () => {
                        throw new Error("progress observer failed deliberately");
                    },
                })
                .then(() => null, (error: unknown) => error);

            // Fail loud AND fail safe: the caller sees the rejection, while
            // the teardown still ran — without it the memoised rejected
            // stop would leave the server impossible to stop again.
            expect(drainFailure).toBeInstanceOf(Error);
            expect((drainFailure as Error).message).toContain("progress observer failed deliberately");
            expect(server.activeRequestCount).toBe(0);

            await server.stop({ httpDrainTimeoutMs: 0 });

            releaseHandler.open();
            await settledClientOutcome;
        });
    });

    describe("a response stream armed while the drain is already running", () => {
        test("is ended immediately rather than living past the deadline the fan-out already passed", async () => {
            // The narrow window this covers: a request that entered the fetch
            // closure BEFORE the drain began (so the 503 guard never saw it)
            // but only arms its stream afterwards. The registry fan-out has
            // already swept every stream it could see, so without the
            // draining re-check in the closure this stream would never be
            // ended — it would hold its connection open indefinitely and pin
            // the process the shutdown is trying to end.
            const handlerReachedGate = createManualGate();
            const armGate = createTrackedGate();
            let armedStreamSignal: AbortSignal | null = null;

            const router = new Router();
            const streamingHandler: RoutePlainHandler = async (context) => {
                handlerReachedGate.open();
                await armGate.waitUntilOpened();

                context.response.eventStream(async () => {
                    // Never resolves on its own: only the shutdown teardown
                    // can end this stream, which is the point of the test.
                    await new Promise<void>(() => {});
                });

                armedStreamSignal = context.request.signal;

                return context.response;
            };

            router.get("/arms-late", streamingHandler);

            const server = startTrackedServer(router);
            // The outcome handlers are attached at creation, not awaited
            // until the bounded race below: the promise settles mid-test,
            // and an unattached rejection would surface as an unhandled
            // error against whichever test is running. Reading the body TO
            // COMPLETION (rather than cancelling it) is the load-bearing
            // half — see the race below.
            const clientRead = fetch(`http://127.0.0.1:${server.boundPort}/arms-late`).then(
                async (response) => ({ ending: "completed" as const, body: await response.text() }),
                () => ({ ending: "connection-cut" as const })
            );

            // The handler is inside the closure and past the draining guard.
            await handlerReachedGate.waitUntilOpened();

            const stopPromise = server.stop({ httpDrainTimeoutMs: 50 });

            // Only now does the handler arm its stream — after the drain
            // began and after its deadline fan-out has run.
            await sleep(120);
            armGate.open();

            // Let the parked handler resume and actually arm its stream —
            // opening the gate only schedules its continuation.
            await sleep(50);
            await stopPromise;

            // Sanity, not the pin: the deadline fan-out already aborted the
            // tracked (engineless) entry with the same sentinel before the
            // stream was armed, so these hold with or without the closure's
            // isDraining re-check.
            expect(armedStreamSignal).not.toBeNull();
            expect((armedStreamSignal as unknown as AbortSignal).aborted).toBe(true);
            expect((armedStreamSignal as unknown as AbortSignal).reason)
                .toBe(RequestAbortBroker.serverShutdownReason);

            // THE pin for the re-check: only ending the stream lets this
            // read reach end-of-body. An abort alone leaves the stream open
            // — the engine aborts the broker signal, it does not listen to
            // it — so without the re-check the stream lives on until the
            // drain's force-close cuts it, and the read ends as a
            // connection cut instead.
            const readOutcome = await Promise.race([
                clientRead,
                sleep(2_000).then(() => ({ ending: "read-timed-out" as const })),
            ]);

            if (readOutcome.ending !== "completed")
            {
                throw new Error(
                    `Expected the late-armed stream's body read to complete cleanly, got: ${readOutcome.ending}`
                );
            }

            // Ended before anything was consumed, so the best-effort
            // ": server shutting down" comment frame is legitimately absent
            // — the clean EMPTY close is the teardown's signature here.
            expect(readOutcome.body).toBe("");
        });
    });

    describe("a response that discards one stream and arms another", () => {
        test("stays visible to the drain — the replacement event stream is still ended proactively instead of holding shutdown open", async () => {
            // response.stream() then response.eventStream() on the same
            // response: the body replacement discards the first engine. A
            // discard must not release the request's broker — release
            // untracks, and an untracked replacement SSE would be invisible
            // to the drain: never ended proactively, holding Bun's graceful
            // stop open for the whole budget.
            const router = new Router();
            router.get("/re-armed", (context) => {
                context.response.stream(async () => {
                    // Discarded before it reaches the wire — never runs.
                });

                return context.response.eventStream(async (stream) => {
                    // One event so the response's first bytes flush (fetch
                    // resolves on headers, and headers ride the first
                    // chunk); then park — only the drain's proactive end
                    // can close this stream.
                    await stream.send({ data: "ready" });
                    await new Promise<void>(() => {});
                });
            });

            const server = startTrackedServer(router);

            // Resolves once the first chunk flushed, which happens after
            // the fetch closure returned — so markStreaming has run by now.
            const response = await fetch(`http://127.0.0.1:${server.boundPort}/re-armed`);

            // The regression would read 0 here: the discard released the
            // broker, untracking the request before the SSE was marked.
            expect(server.activeRequestCount).toBe(1);

            const startedAt = performance.now();
            await server.stop({ httpDrainTimeoutMs: 5_000 });
            const elapsedMs = performance.now() - startedAt;

            // Proactively ended as an event stream — nowhere near the
            // 5-second budget an invisible stream would have consumed.
            expect(elapsedMs).toBeLessThan(2_000);

            await response.body?.cancel();
        }, 15_000);
    });

    describe("idempotence, memoisation and restart", () => {
        test("concurrent stop() calls share one drain — the second call never starts a drain of its own", async () => {
            const server = startTrackedServer(new Router());
            const firstCallReports: number[] = [];
            const secondCallReports: number[] = [];

            const firstStop = server.stop({
                httpDrainTimeoutMs: 100,
                onDrainProgress: (pendingRequests: number) => firstCallReports.push(pendingRequests),
            });
            const secondStop = server.stop({
                httpDrainTimeoutMs: 100,
                onDrainProgress: (pendingRequests: number) => secondCallReports.push(pendingRequests),
            });

            await Promise.all([firstStop, secondStop]);

            // The first call's observer ran; the second call's observer is
            // silent because it was handed the memoised drain rather than
            // starting a second one with its own options.
            expect(firstCallReports.length).toBeGreaterThan(0);
            expect(secondCallReports).toEqual([]);
        });

        test("re-entering stop() from inside its own drain observer resolves safely and still lets the in-flight request finish", async () => {
            const enteredHandler = createTrackedGate();

            const router = new Router();
            router.get("/slow", async (context) => {
                enteredHandler.open();
                await sleep(150);

                return context.response.text("finished");
            });

            const server = startTrackedServer(router);
            const responsePromise = fetch(`http://127.0.0.1:${server.boundPort}/slow`);
            await enteredHandler.waitUntilOpened();

            // The observer runs while the drain it belongs to is mid-flight,
            // so calling stop() from it re-enters the method against its own
            // live drain — the sharpest re-entrancy the API allows.
            const reentrantStops: Array<Promise<void>> = [];
            await server.stop({
                httpDrainTimeoutMs: 5_000,
                onDrainProgress: () => {
                    reentrantStops.push(server.stop({ httpDrainTimeoutMs: 5_000 }));
                },
            });

            await Promise.all(reentrantStops);

            expect(reentrantStops.length).toBeGreaterThan(0);
            expect(server.isDraining).toBe(true);

            // The re-entry must not cut the drain short: the request that
            // was in flight throughout still receives its complete response.
            const response = await responsePromise;

            expect(response.status).toBe(200);
            expect(await response.text()).toBe("finished");
        });

        test("stop() after the drain has already completed starts no second drain", async () => {
            const server = startTrackedServer(new Router());
            await server.stop({ httpDrainTimeoutMs: 100 });

            const reportsAfterCompletion: number[] = [];
            await server.stop({
                httpDrainTimeoutMs: 100,
                onDrainProgress: (pendingRequests: number) => reportsAfterCompletion.push(pendingRequests),
            });

            expect(reportsAfterCompletion).toEqual([]);
            expect(server.isDraining).toBe(true);
        });

        test("stop() on a server that never started drains nothing and leaves isDraining false", async () => {
            const server = buildServer(new Router(), null);
            const reports: number[] = [];

            await server.stop({
                httpDrainTimeoutMs: 100,
                onDrainProgress: (pendingRequests: number) => reports.push(pendingRequests),
            });

            expect(reports).toEqual([]);

            // Nothing was ever bound, so nothing is draining — the flag must
            // not be flipped by a stop that had no listener to release.
            expect(server.isDraining).toBe(false);
        });

        test("start() after a stop() clears the drain state, and the new listener serves requests normally again", async () => {
            const router = new Router();
            router.get("/ping", okHandler);

            const server = startTrackedServer(router);
            await server.stop({ httpDrainTimeoutMs: 100 });
            expect(server.isDraining).toBe(true);

            server.start("127.0.0.1", 0);

            // A stale draining flag leaking across listeners would make the
            // restarted server refuse every request with 503.
            expect(server.isDraining).toBe(false);

            const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`);

            expect(response.status).toBe(200);
            expect(await response.text()).toBe("ok");

            // Prove the restart cleared the MEMOISED stop too, not just the
            // draining flag: a stale memo would hand this second stop() the
            // first drain's already-settled promise — no new drain would
            // run, so the fresh progress observer would never fire and the
            // new listener would leak unreleased.
            const drainProgressReports: number[] = [];

            await server.stop({
                httpDrainTimeoutMs: 50,
                onDrainProgress: (pendingRequests) => {
                    drainProgressReports.push(pendingRequests);
                },
            });

            expect(drainProgressReports.length).toBeGreaterThan(0);
            expect(() => server.boundPort).toThrow(/before the HTTP server has started/);
        });

        test("stop() called from inside a live request handler completes, and the request that triggered it still receives its response", async () => {
            let selfStoppingServer: HttpServer | null = null;
            let drainStartedByHandler: Promise<void> | null = null;

            const router = new Router();
            router.get("/stop-me", (context) => {
                // Re-entrancy: the drain begins while this very request is
                // still in flight, i.e. already past the draining guard.
                drainStartedByHandler = selfStoppingServer?.stop({ httpDrainTimeoutMs: 100 }) ?? null;

                return context.response.text("stopping");
            });

            selfStoppingServer = startTrackedServer(router);

            const response = await fetch(`http://127.0.0.1:${selfStoppingServer.boundPort}/stop-me`);

            // A request already past the guard when the drain begins is
            // still served its real response, not a 503.
            expect(response.status).toBe(200);
            expect(await response.text()).toBe("stopping");

            expect(drainStartedByHandler).not.toBeNull();
            await drainStartedByHandler;

            expect(selfStoppingServer.isDraining).toBe(true);
        });
    });
});

describe("HttpServer request tracking hygiene", () => {
    const startedServers: HttpServer[] = [];

    beforeAll(() => {
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const server of startedServers)
        {
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        startedServers.length = 0;
    });

    function startTrackedServer(router: Router): HttpServer
    {
        const server = startServerWithRoutes(router);
        startedServers.push(server);

        return server;
    }

    test("a completed buffered request leaves the shutdown-drain registry empty — release-on-response untracks the broker", async () => {
        const router = new Router();
        router.get("/hello", okHandler);

        const server = startTrackedServer(router);

        const response = await fetch(`http://127.0.0.1:${server.boundPort}/hello`);

        expect(response.status).toBe(200);
        expect(server.activeRequestCount).toBe(0);
    });

    test("a request whose dispatch throws before the kernel's containment still releases its tracked broker — the registry never leaks the entry", async () => {
        const router = new Router();
        router.get("/hello", okHandler);

        const server = startTrackedServer(router);

        // PROPFIND is outside the framework's supported method set, so
        // building the request throws inside the fetch closure — after the
        // broker was tracked, before the kernel's own exception containment
        // is reachable. The closure's last-resort catch answers a bare 500;
        // what matters here is that the throw path released the broker
        // instead of stranding the entry in the registry for the life of
        // the process.
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/hello`, { method: "PROPFIND" });

        expect(response.status).toBe(500);
        expect(server.activeRequestCount).toBe(0);
        // The last-resort answer is the server's own, built where no
        // request reached the kernel, so it names no request id.
        expect(response.headers.get("X-Request-Id")).toBeNull();
    });
});

/**
 * The requestsServed counter — the "requests served since this listener
 * started" figure the instance status file publishes. Incremented at each
 * request's TERMINAL state (the broker's release), so "served" means the
 * client was answered: kernel-rendered failures and pre-kernel dispatch
 * failures count once their response is out, an in-flight request is
 * "active" and never yet "served", and drain-refused 503s never count at
 * all; reset by start() so a restarted listener reports its own traffic
 * rather than its predecessor's.
 */
describe("HttpServer requestsServed counter", () => {
    const startedServers: HttpServer[] = [];
    const openedConnections: KeepAliveConnection[] = [];

    function startTrackedServer(router: Router): HttpServer
    {
        const server = startServerWithRoutes(router);
        startedServers.push(server);

        return server;
    }

    async function openTrackedConnection(port: number): Promise<KeepAliveConnection>
    {
        const connection = await KeepAliveConnection.open(port);
        openedConnections.push(connection);

        return connection;
    }

    beforeAll(() => {
        // start() / stop() log via log(); bootstrap a console logger so the
        // calls work in this Application-less unit test (a real boot does
        // this in the Application constructor).
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const connection of openedConnections)
        {
            connection.close();
        }

        openedConnections.length = 0;

        for (const server of startedServers)
        {
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        startedServers.length = 0;
    });

    test("reads 0 on a freshly started listener before any request arrives", () => {
        const server = startTrackedServer(new Router());

        expect(server.requestsServed).toBe(0);
    });

    test("counts every admitted request exactly once — successful responses and kernel-rendered 404s alike", async () => {
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router);

        for (let expectedCount = 1; expectedCount <= 3; expectedCount++)
        {
            const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`);

            expect(response.status).toBe(200);
            expect(server.requestsServed).toBe(expectedCount);
        }

        // Completion is what counts, not success: the kernel renders the
        // 404 as a full response, so the client was served an answer.
        const unmatchedResponse = await fetch(`http://127.0.0.1:${server.boundPort}/missing`);

        expect(unmatchedResponse.status).toBe(404);
        expect(server.requestsServed).toBe(4);
    });

    test("a request held in flight is active, not served — the counter moves only when its response completes", async () => {
        // Regression: the counter used to increment at admission, so the
        // status box's "N served, M active" overlapped — an in-flight
        // request was already inside "served". Counting at the broker's
        // release keeps the two figures disjoint.
        const handlerEntered = createManualGate();
        const releaseHandler = createManualGate();

        const router = new Router();
        router.get("/slow", async (context) => {
            handlerEntered.open();
            await releaseHandler.waitUntilOpened();

            return context.response.text("done");
        });

        const server = startTrackedServer(router);

        const pendingFetch = fetch(`http://127.0.0.1:${server.boundPort}/slow`);
        await handlerEntered.waitUntilOpened();

        // The request is genuinely in flight: tracked as active, not served.
        expect(server.activeRequestCount).toBe(1);
        expect(server.requestsServed).toBe(0);

        releaseHandler.open();
        const response = await pendingFetch;

        expect(response.status).toBe(200);
        expect(server.requestsServed).toBe(1);
        expect(server.activeRequestCount).toBe(0);
    });

    test("a dispatch that fails before the kernel's containment still counts — the client was answered, and a bare 500 is a served response", async () => {
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router);

        // PROPFIND is outside the framework's supported method set, so
        // building the request throws inside the fetch closure — the catch
        // answers a bare 500 and releases the broker, which is the
        // completion the counter keys on.
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`, { method: "PROPFIND" });

        expect(response.status).toBe(500);
        expect(server.requestsServed).toBe(1);
    });

    test("a drain-refused 503 does not increment — a refused arrival is never counted as served work", async () => {
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router);
        const connection = await openTrackedConnection(server.boundPort);

        // The first request proves the connection and route are live, and
        // seeds the counter with a known value the refusal must not move.
        connection.sendGetRequest("/ping");
        const servedResponse = await connection.readNextResponse();

        expect(servedResponse.statusLine).toContain("200");
        expect(server.requestsServed).toBe(1);

        // A request already on its way when the drain begins reaches the
        // guard, and is refused BEFORE the admission point where the
        // counter increments.
        const { drain } = await startDrainMidRequest(server, connection, "/ping");
        const refusedResponse = await connection.readNextResponse();

        expect(refusedResponse.statusLine).toContain("503");
        expect(server.requestsServed).toBe(1);

        await drain;
    });

    test("start() after a stop() resets the counter to 0 — a restarted listener reports its own traffic, not its predecessor's", async () => {
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router);

        await fetch(`http://127.0.0.1:${server.boundPort}/ping`);
        await fetch(`http://127.0.0.1:${server.boundPort}/ping`);
        expect(server.requestsServed).toBe(2);

        await server.stop({ httpDrainTimeoutMs: 0 });

        // The total survives the stop itself — the reset belongs to
        // start() — so teardown-time reads (the final status snapshot)
        // still see the stopped listener's real total.
        expect(server.requestsServed).toBe(2);

        server.start("127.0.0.1", 0);

        expect(server.requestsServed).toBe(0);

        const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`);

        expect(response.status).toBe(200);
        expect(server.requestsServed).toBe(1);
    });
});

/**
 * The bind-failure contract of start(): EADDRINUSE — the one code Bun
 * reports for every socket-level bind failure — is mapped to the typed
 * PortInUseError, and every other bind failure rethrows untouched.
 */
describe("HttpServer request ids", () => {
    // The server is what gives a request its id: it makes one for each
    // request it hands to the kernel, by the request id policy it was
    // built with. Nothing above it makes an id, so a server that reused
    // one, or made one for a policy that gives requests none, would be
    // the only place the mistake could come from.
    const UUID_VERSION_4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const startedServers: HttpServer[] = [];

    function startServerWithPolicy(requestIdPolicy: RequestIdPolicy | undefined): HttpServer
    {
        const router = new Router();
        router.get("/id", (context) => context.response.json({ id: context.request.id }));

        const server = new HttpServer({
            router: router.compile(createTestServiceContainer()),
            middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
            corsRequestProcessor: null,
            serviceContainer: createTestServiceContainer(),
            trustedProxyResolver: ForwardedHeaderResolver.disabled(),
            cookieManager: CookieManager.plaintext(),
            securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
            globalMaxBodySize: null,
            inputExpander: defaultTestExpander,
            ...(requestIdPolicy !== undefined ? { requestIdPolicy: requestIdPolicy } : {}),
        });

        server.start("127.0.0.1", 0);
        startedServers.push(server);

        return server;
    }

    beforeAll(() => {
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const server of startedServers)
        {
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        startedServers.length = 0;
    });

    test("every request gets an id of its own: a UUID, the same in the handler and on the response header, and never one another request had", async () => {
        const server = startServerWithPolicy(undefined);
        const seenIds = new Set<string>();

        for (let requestNumber = 0; requestNumber < 20; requestNumber += 1)
        {
            const response = await fetch(`http://127.0.0.1:${server.boundPort}/id`);
            const headerId = response.headers.get("X-Request-Id");
            const handlerId = (await response.json() as { id: string | null }).id;

            expect(headerId).toMatch(UUID_VERSION_4);
            expect(handlerId).toBe(headerId);

            seenIds.add(headerId ?? "");
        }

        expect(seenIds.size).toBe(20);
    });

    test("a server whose policy gives requests no id makes none — the handler reads null and no header is sent", async () => {
        const server = startServerWithPolicy(RequestIdPolicy.fromConfig({ enabled: false }));
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/id`);

        expect(response.headers.has("X-Request-Id")).toBe(false);
        expect(await response.json()).toEqual({ id: null });
    });

    test("a server whose policy keeps the id off the response header still gives the request its id", async () => {
        const server = startServerWithPolicy(RequestIdPolicy.fromConfig({ responseHeader: false }));
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/id`);

        expect(response.headers.has("X-Request-Id")).toBe(false);
        expect((await response.json() as { id: string | null }).id).toMatch(UUID_VERSION_4);
    });
});

describe("HttpServer bind failures", () => {
    const startedServers: HttpServer[] = [];

    function startTrackedServer(router: Router): HttpServer
    {
        const server = startServerWithRoutes(router);
        startedServers.push(server);

        return server;
    }

    beforeAll(() => {
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const server of startedServers)
        {
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        startedServers.length = 0;
    });

    test("binding an occupied port throws PortInUseError naming the address and all three possible causes, with the native error appended and the EADDRINUSE cause attached", () => {
        const occupyingServer = startTrackedServer(new Router());
        const occupiedPort = occupyingServer.boundPort;

        // The refused server never binds (start throws before assigning
        // the socket), so there is nothing of it to stop.
        const refusedServer = buildServer(new Router(), null);
        let caughtError: unknown = null;

        try
        {
            refusedServer.start("127.0.0.1", occupiedPort);
        }
        catch (bindError)
        {
            caughtError = bindError;
        }

        expect(caughtError).toBeInstanceOf(PortInUseError);
        // Family membership: ServerError's docblock promises one
        // instanceof catches every server lifecycle failure.
        expect(caughtError).toBeInstanceOf(ServerError);

        const portInUseError = caughtError as PortInUseError;

        expect(portInUseError.hostname).toBe("127.0.0.1");
        expect(portInUseError.port).toBe(occupiedPort);
        expect(portInUseError.message).toContain(`127.0.0.1:${occupiedPort}`);

        // The message names every cause the code may stand for — on macOS
        // (Bun 1.4.5) an occupied port, an unassignable address and an
        // unresolvable hostname all report EADDRINUSE, so claiming only
        // one would send an operator hunting a process that may not exist.
        expect(portInUseError.message).toContain("already in use by another process");
        expect(portInUseError.message).toContain("not assignable on this machine");
        expect(portInUseError.message).toContain("elevated privileges");

        // The native bind error rides along twice over: its message is
        // appended so the real signal is never swallowed by the wrapper,
        // and the error object itself is the cause, still carrying the
        // EADDRINUSE code the mapping keyed on.
        expect(portInUseError.message).toContain(`Native error: ${(portInUseError.cause as Error).message}`);
        expect((portInUseError.cause as NodeJS.ErrnoException).code).toBe("EADDRINUSE");
    });

    test("a non-EADDRINUSE bind failure rethrows untouched — the mapping never wraps a failure it does not understand", () => {
        // Fault injection at the private factory seam, like the rejected-
        // stop proxy above: on macOS (Bun 1.4.5) every listen failure
        // probed reports EADDRINUSE, so no public-surface input reaches the
        // pass-through branch there. On Linux (Bun 1.4.5) an unassignable
        // address and an unresolvable hostname, which both report
        // EADDRNOTAVAIL, do reach it; the seam keeps this case
        // deterministic on both platforms.
        const server = buildServer(new Router(), null);
        const nativeBindRefusal = Object.assign(
            new Error("listen EACCES: permission denied 127.0.0.1:80"),
            { code: "EACCES" }
        );

        type NativeServerFactorySlot = {
            createNativeServer: (hostname: string, port: number) => ReturnType<typeof Bun.serve>;
        };

        (server as unknown as NativeServerFactorySlot).createNativeServer = () =>
        {
            throw nativeBindRefusal;
        };

        let caughtError: unknown = null;

        try
        {
            server.start("127.0.0.1", 0);
        }
        catch (bindError)
        {
            caughtError = bindError;
        }

        // The exact injected error surfaces — the same instance, never
        // wrapped into PortInUseError, its errno code untouched.
        expect(caughtError).not.toBeInstanceOf(PortInUseError);
        expect(caughtError).toBe(nativeBindRefusal);
        expect((caughtError as NodeJS.ErrnoException).code).toBe("EACCES");
    });
});

/**
 * The transport's last-resort 500 — the catch in the fetch closure for a
 * throw the kernel's exception containment never saw (an unsupported HTTP
 * method rejected while the request context is still being built). Like
 * the drain-guard 503, it is answered at the transport and bypasses the
 * kernel's finalisation stamp, so the server must apply the default
 * security headers itself, with HSTS gated on the bound scheme.
 */
describe("HttpServer last-resort 500 security headers", () => {
    const startedServers: HttpServer[] = [];

    function startTrackedServer(router: Router, securityHeaderStamper?: SecurityHeaderStamper, viewRenderer?: ViewRenderer): HttpServer
    {
        const server = startServerWithRoutes(router, securityHeaderStamper, viewRenderer);
        startedServers.push(server);

        return server;
    }

    beforeAll(() => {
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const server of startedServers)
        {
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        startedServers.length = 0;
    });

    test("the pre-kernel 500 carries the four default security headers, with no HSTS over plain http", async () => {
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router);

        // PROPFIND is outside the framework's supported method set, so
        // building the request throws inside the fetch closure — after the
        // draining guard, before the kernel's own exception containment
        // (and its finalisation stamp) is reachable. The 500 answered here
        // is the transport's own, so the headers below can only have been
        // stamped by the transport exit.
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`, { method: "PROPFIND" });

        expect(response.status).toBe(500);

        // It bypasses the kernel's cache guard as well, so it is marked
        // never to be stored here.
        expect(response.headers.get("Cache-Control")).toBe("no-store");

        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
        expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
        expect(response.headers.get("X-XSS-Protection")).toBe("0");

        // The loopback bind is plain http, so the bound-scheme HSTS gate
        // holds Strict-Transport-Security back — browsers ignore HSTS over
        // http, and emitting it would misstate the policy.
        expect(response.headers.has("Strict-Transport-Security")).toBe(false);
    });

    test("the pre-kernel 500 stamps the SERVER'S CONFIGURED policy, not the framework defaults — the injected stamper reaches this exit too", async () => {
        // The case above pins default VALUES, which a hardcoded default
        // policy at the exit would satisfy just as well as a threaded
        // stamper. Configuring a policy no default boot produces separates
        // the two: this exit builds its own Headers, so it is a second,
        // independent call site that must consult the injected stamper.
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router, createConfiguredStamper());

        const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`, { method: "PROPFIND" });

        expect(response.status).toBe(500);

        expect(response.headers.get("X-Frame-Options")).toBe("DENY");
        expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    });

    test("the pre-kernel 500 widens the policy to a running development server, as the kernel's responses are", async () => {
        const router = new Router();
        router.get("/ping", okHandler);

        const server = startTrackedServer(router, createConfiguredStamper(), rendererNamingDevelopmentServer("http://localhost:5173"));
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/ping`, { method: "PROPFIND" });

        expect(response.status).toBe(500);
        expect(response.headers.get("Content-Security-Policy")).toContain("script-src http://localhost:5173");
    });
});
