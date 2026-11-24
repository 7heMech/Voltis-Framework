import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { PortInUseError } from "@voltis/modules/Server/Errors/PortInUseError";
import { ServerManager } from "@voltis/modules/Server/ServerManager";
import { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";
import { ServerInstanceRecorder } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import type { LiveInstanceCounters, ServerBoundAddress } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped, installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import { PublicFolderBuilder } from "@voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative as relativePath } from "node:path";
import { defaultTestExpander } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { mkdtempSync, rmSync } from "node:fs";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { FrontEndBuildFiles } from "@voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { AssetTagRenderer } from "@voltis/modules/View/Assets/AssetTagRenderer";
import { AssetManifestInvalidError } from "@voltis/modules/View/Errors/AssetManifestInvalidError";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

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
        securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
        hostname: hostname,
        port: port,
        globalMaxBodySize: globalMaxBodySize,
        inputExpander: defaultTestExpander,
    });
}

/**
 * A call-recording stand-in for the instance recorder. It subclasses the
 * real class purely for type identity — `ServerInstanceRecorder` carries
 * private state, so a structural fake cannot satisfy the option's type —
 * and overrides every method the manager drives, so the base class never
 * performs disk work or starts a heartbeat timer (its constructor only
 * joins paths; nothing under the never-created basePath is ever touched).
 */
class RecordingInstanceRecorder extends ServerInstanceRecorder
{
    public readonly callSequence: string[] = [];

    public recordedBoundAddress: ServerBoundAddress | null = null;

    public capturedCountersReader: (() => LiveInstanceCounters) | null = null;

    /** When set, `assertNoLiveInstance()` refuses the start by throwing it. */
    public guardRefusal: Error | null = null;

    public constructor()
    {
        super({
            basePath: joinPath(tmpdir(), "voltis-server-manager-fake-recorder"),
            metadata: {
                appName: "recording-fake",
                environment: "testing",
                resolvedShutdownTimeoutMs: 0,
                entry: "recording-fake-entry",
                logFiles: [],
            },
        });
    }

    public override assertNoLiveInstance(): void
    {
        this.callSequence.push("assertNoLiveInstance");

        if (this.guardRefusal !== null)
        {
            throw this.guardRefusal;
        }
    }

    public override recordStarted(boundAddress: ServerBoundAddress, readCounters: () => LiveInstanceCounters): void
    {
        this.callSequence.push("recordStarted");
        this.recordedBoundAddress = boundAddress;
        this.capturedCountersReader = readCounters;
    }

    public override recordStopped(): void
    {
        this.callSequence.push("recordStopped");
    }
}

/**
 * A manager wired with an instance recorder and one live route, so the
 * recorded counters closure can be exercised against a real request. Only
 * a COMPILED router dispatches, hence the compile() before handing it
 * over; port 0 keeps every bind collision-free.
 */
function buildRecordedManager(recorder: ServerInstanceRecorder): ServerManager
{
    const router = new Router();
    router.get("/ping", (context) => context.response.text("pong"));

    return new ServerManager({
        router: router.compile(createTestServiceContainer()),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: null,
        serviceContainer: createTestServiceContainer(),
        trustedProxyResolver: ForwardedHeaderResolver.disabled(),
        cookieManager: CookieManager.plaintext(),
        securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
        hostname: "127.0.0.1",
        port: 0,
        inputExpander: defaultTestExpander,
        instanceRecorder: recorder,
    });
}

/**
 * Lists the source files under `src/modules/`, outside every `tests`
 * folder, whose text matches `pattern`, as paths from that folder.
 */
function sourceFilesMatching(pattern: RegExp): string[]
{
    const modulesRoot = new URL("../../../", import.meta.url).pathname.replace(/\/$/u, "");
    const matchingFiles: string[] = [];

    const visit = (directory: string): void => {
        for (const entry of readdirSync(directory))
        {
            const fullPath = `${directory}/${entry}`;

            if (statSync(fullPath).isDirectory())
            {
                if (entry !== "tests")
                {
                    visit(fullPath);
                }
            }
            else if (entry.endsWith(".ts") && pattern.test(readFileSync(fullPath, "utf-8")))
            {
                matchingFiles.push(relativePath(modulesRoot, fullPath));
            }
        }
    };

    visit(modulesRoot);

    return matchingFiles;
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

        // Pinned to the typed error so this can only pass through the
        // EADDRINUSE mapping branch — any other throw is a different bug.
        expect(() => managerB.startAll()).toThrow(PortInUseError);
        expect(() => managerB.startAll()).toThrow(/already in use/);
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

/**
 * The instance-recording wiring around the bind: `startAll()` runs the
 * single-instance guard BEFORE binding and records AFTER the bind
 * succeeds (with the real bound address and a live counters closure);
 * `stopAll()` releases the record even when the drain fails; and
 * `releaseInstanceFiles()` is the bare delegation the run-failure path
 * uses. All of it is optional — a manager without a recorder performs
 * no instance recording at all.
 */
describe("ServerManager instance recording (guard / record / release)", () => {
    const bootedManagers: ServerManager[] = [];

    beforeAll(() => {
        // boot() / startAll() log via log(); bootstrap a console logger so
        // the calls work in this Application-less unit test (a real boot
        // does this in the Application constructor).
        ensureTestLoggerBootstrapped();
    });

    afterEach(async () => {
        for (const manager of bootedManagers)
        {
            await manager.stopAll();
        }

        bootedManagers.length = 0;
    });

    test("a guard refusal aborts startAll() before the bind — the refusal propagates untouched, nothing is recorded, and nothing is bound", () => {
        const recorder = new RecordingInstanceRecorder();
        recorder.guardRefusal = new ServerAlreadyRunningError({
            existingPid: 43210,
            pidFilePath: joinPath(tmpdir(), "voltis-server-manager-fake-recorder", "server.pid"),
        });

        const manager = buildRecordedManager(recorder);
        manager.boot();
        bootedManagers.push(manager);

        let caughtError: unknown = null;

        try
        {
            manager.startAll();
        }
        catch (startError)
        {
            caughtError = startError;
        }

        // The very instance the guard threw — the manager adds nothing.
        expect(caughtError).toBeInstanceOf(ServerAlreadyRunningError);
        expect(caughtError).toBe(recorder.guardRefusal);

        // The guard ran alone: a refused start must never publish a record
        // claiming a server that does not exist.
        expect(recorder.callSequence).toEqual(["assertNoLiveInstance"]);

        // And nothing bound: the guard runs BEFORE the listener is created.
        expect(() => manager.boundPort).toThrow(/before the HTTP server has started/);
    });

    test("startAll() records after the bind — the recorded address carries the real OS-assigned port and a live counters closure", async () => {
        const recorder = new RecordingInstanceRecorder();
        const manager = buildRecordedManager(recorder);
        manager.boot();
        bootedManagers.push(manager);

        manager.startAll();

        expect(recorder.callSequence).toEqual(["assertNoLiveInstance", "recordStarted"]);

        const recordedAddress = recorder.recordedBoundAddress;

        if (recordedAddress === null)
        {
            throw new Error("recordStarted must have captured a bound address.");
        }

        // Configured with port 0, recorded with the real ephemeral bind —
        // the record is composed from the LIVE listener, not the
        // configuration handed to the constructor.
        expect(recordedAddress.port).toBe(manager.boundPort);
        expect(recordedAddress.port).toBeGreaterThan(0);
        expect(recordedAddress.hostname).toBe("127.0.0.1");
        expect(recordedAddress.url).toBe(manager.url);

        const readCounters = recorder.capturedCountersReader;

        if (readCounters === null)
        {
            throw new Error("recordStarted must have captured a counters closure.");
        }

        // The closure is live, not a snapshot: it reads 0 now and 1 after
        // a real request has been served through the bound listener.
        expect(readCounters().requestsServed).toBe(0);

        const response = await fetch(`http://127.0.0.1:${manager.boundPort}/ping`);

        expect(response.status).toBe(200);
        expect(await response.text()).toBe("pong");
        expect(readCounters().requestsServed).toBe(1);
        expect(readCounters().activeRequests).toBe(0);
    });

    test("stopAll() still calls recordStopped exactly once when the underlying stop rejects — and the rejection propagates to the caller", async () => {
        const recorder = new RecordingInstanceRecorder();
        const manager = buildRecordedManager(recorder);
        manager.boot();
        bootedManagers.push(manager);
        manager.startAll();

        // Fault injection through the public options seam: a throwing
        // drain observer is the one public-surface way to make the
        // underlying HttpServer.stop() reject — it fires on the drain
        // poll loop's first tick.
        const stopFailure = await manager
            .stopAll({
                httpDrainTimeoutMs: 200,
                onDrainProgress: () => {
                    throw new Error("drain observer failed deliberately");
                },
            })
            .then(() => null, (error: unknown) => error);

        // Fail loud AND release the record: the caller sees the original
        // rejection while the finally still tore the instance record down.
        expect(stopFailure).toBeInstanceOf(Error);
        expect((stopFailure as Error).message).toContain("drain observer failed deliberately");
        expect(recorder.callSequence).toEqual(["assertNoLiveInstance", "recordStarted", "recordStopped"]);
    });

    test("releaseInstanceFiles() delegates to recordStopped while leaving the listener bound", () => {
        const recorder = new RecordingInstanceRecorder();
        const manager = buildRecordedManager(recorder);
        manager.boot();
        bootedManagers.push(manager);
        manager.startAll();

        manager.releaseInstanceFiles();

        expect(recorder.callSequence).toEqual(["assertNoLiveInstance", "recordStarted", "recordStopped"]);

        // Unlike stopAll(), releasing the files does not stop the server —
        // the bind-succeeded-but-run-failed path it exists for owns its
        // own teardown separately.
        expect(manager.boundPort).toBeGreaterThan(0);
    });

    test("releaseInstanceFiles() before boot() still delegates — it is safe to call in any state", () => {
        const recorder = new RecordingInstanceRecorder();
        const manager = buildRecordedManager(recorder);

        // No boot, no listener — the delegation must not depend on the
        // HttpServer existing. The manager is deliberately NOT tracked for
        // teardown: stopAll() before boot() has no server to reach.
        manager.releaseInstanceFiles();

        expect(recorder.callSequence).toEqual(["recordStopped"]);
    });

    test("a manager without an instance recorder starts, stops and releases exactly as before — recording is strictly optional", async () => {
        const manager = buildManager("127.0.0.1", 0);
        manager.boot();
        bootedManagers.push(manager);

        manager.startAll();
        expect(manager.boundPort).toBeGreaterThan(0);

        // No recorder to delegate to — a quiet no-op, never a throw.
        manager.releaseInstanceFiles();

        await manager.stopAll();
        expect(() => manager.boundPort).toThrow(/before the HTTP server has started/);
    });
});

describe("ServerManager and the public folder", () => {
    // A server walks the public folder as it starts, and names each GET
    // route a public file of the same path keeps requests from: the file
    // is answered ahead of routing, so the route is never reached.
    const startedManagers: ServerManager[] = [];

    afterEach(async () => {
        for (const manager of startedManagers)
        {
            await manager.stopAll();
        }

        startedManagers.length = 0;
        PublicFolderBuilder.removeAll();
    });

    function startedWith(registerRoutes: (router: Router) => void, folder: PublicFolderBuilder): { manager: ServerManager; index: PublicFileIndex }
    {
        const router = new Router();
        const index = new PublicFileIndex({ publicFolderPath: folder.publicFolder, refreshesOnMiss: false });

        registerRoutes(router);

        const manager = new ServerManager({
            router: router.compile(createTestServiceContainer()),
            middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
            corsRequestProcessor: null,
            serviceContainer: createTestServiceContainer(),
            trustedProxyResolver: ForwardedHeaderResolver.disabled(),
            cookieManager: CookieManager.plaintext(),
            securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
            hostname: "127.0.0.1",
            port: 0,
            inputExpander: defaultTestExpander,
            publicFileIndex: index,
        });

        startedManagers.push(manager);
        manager.boot();
        manager.startAll();

        return { manager: manager, index: index };
    }

    test("startAll() walks the folder, which no earlier step has done", () => {
        ensureTestLoggerBootstrapped();

        const folder = PublicFolderBuilder.create().file("robots.txt", "User-agent: *");
        const index = new PublicFileIndex({ publicFolderPath: folder.publicFolder, refreshesOnMiss: false });

        expect(index.urlPaths()).toEqual([]);
        expect(startedWith(() => undefined, folder).index.urlPaths()).toEqual(["/robots.txt"]);
    });

    test("warns once, naming each public file with the path of a static GET route, and no other", async () => {
        const { transport, restore } = installCapturingLogger();

        try
        {
            const folder = PublicFolderBuilder.create().file("robots.txt", "x").file("about.html", "x").file("feed.xml", "x");

            startedWith((router) => {
                router.get("/robots.txt", (context) => context.response.text("route"));
                router.get("/:slug", (context) => context.response.text("slug"));
                router.post("/feed.xml", (context) => context.response.text("post"));
            }, folder);

            const warnings = (await warningsCapturedBy(transport)).filter((warning) => warning.message.includes("same path as a GET route"));

            expect(warnings.length).toBe(1);
            expect(warnings[0]?.context).toEqual({ paths: ["/robots.txt"] });
        }
        finally
        {
            restore();
        }
    });

    test("says nothing when no public file shares a static GET route's path", async () => {
        const { transport, restore } = installCapturingLogger();

        try
        {
            startedWith((router) => {
                router.get("/home", (context) => context.response.text("home"));
            }, PublicFolderBuilder.create().file("robots.txt", "x"));

            expect((await warningsCapturedBy(transport)).filter((warning) => warning.message.includes("same path as a GET route"))).toEqual([]);
        }
        finally
        {
            restore();
        }
    });

    test("build() is called by ServerManager.startAll() and by no other source file, so a command or a queue worker never walks the folder", () => {
        expect(sourceFilesMatching(/publicFileIndex\.build\(\)/u)).toEqual(["Server/ServerManager.ts"]);
    });
});

describe("ServerManager and the front end", () => {
    // A server reads the front-end build's manifest as it starts, so a
    // damaged build stops the server before it answers a request, and
    // warns when an application with a front end is served below a
    // path, which its front end does not follow yet.
    const FRONT_END_BELOW_PATH = "'app.url' has a path, and the application has a front end.";
    const startedManagers: ServerManager[] = [];
    let applicationRoot: string;
    let files: FrontEndBuildFiles;

    beforeEach(() => {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-server-front-end-"));
        files = new FrontEndBuildFiles(applicationRoot);
    });

    afterEach(async () => {
        for (const manager of startedManagers)
        {
            await manager.stopAll();
        }

        startedManagers.length = 0;
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function urlGeneratorFor(applicationUrl: string): UrlGenerator
    {
        const router = new Router().compile(createTestServiceContainer());

        return new UrlGenerator(
            router.namedRouteRegistry(),
            router.controllerActionRouteIndex(),
            new RouteUrlMaterialiser(),
            new UrlSigner(makeEncryptionManager()),
            () => applicationUrl
        );
    }

    function viewRendererFor(isDevelopment: boolean): ViewRenderer
    {
        return new ViewRenderer(
            new HtmlSanitiser(),
            AssetTagRenderer.forApplication({ applicationBasePath: applicationRoot, isDevelopment: isDevelopment })
        );
    }

    function managerWith(options: { readonly viewRenderer?: ViewRenderer; readonly urlGenerator?: UrlGenerator }): ServerManager
    {
        const manager = new ServerManager({
            router: new Router().compile(createTestServiceContainer()),
            middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
            corsRequestProcessor: null,
            serviceContainer: createTestServiceContainer(),
            trustedProxyResolver: ForwardedHeaderResolver.disabled(),
            cookieManager: CookieManager.plaintext(),
            securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
            hostname: "127.0.0.1",
            port: 0,
            inputExpander: defaultTestExpander,
            viewRenderer: options.viewRenderer,
            urlGenerator: options.urlGenerator,
        });

        startedManagers.push(manager);
        manager.boot();

        return manager;
    }

    /** The front-end warnings a start of `manager` logged. */
    async function frontEndWarningsOfStarting(manager: ServerManager): Promise<readonly unknown[]>
    {
        const { transport, restore } = installCapturingLogger();

        try
        {
            manager.startAll();

            return (await warningsCapturedBy(transport))
                .filter((warning) => warning.message.startsWith(FRONT_END_BELOW_PATH))
                .map((warning) => warning.context);
        }
        finally
        {
            restore();
        }
    }

    describe("the build's manifest", () => {
        test("with no manifest the server starts, since an application with no front-end build is not an error", () => {
            ensureTestLoggerBootstrapped();

            const manager = managerWith({ viewRenderer: viewRendererFor(false) });

            manager.startAll();

            expect(manager.boundPort).toBeGreaterThan(0);
        });

        test("a manifest that cannot be used stops the start before the server is bound", () => {
            ensureTestLoggerBootstrapped();
            files.writeManifestText("{ not json");

            const manager = managerWith({ viewRenderer: viewRendererFor(false) });

            expect(() => manager.startAll()).toThrow(AssetManifestInvalidError);
            expect(() => manager.boundPort).toThrow();
        });

        test("loadAssetManifest() is called by ServerManager.startAll() and by no other source file, so a command boot reads no manifest", () => {
            expect(sourceFilesMatching(/\.loadAssetManifest\(\)/u)).toEqual(["Server/ServerManager.ts"]);
        });
    });

    describe("an application with a front end served below a path", () => {
        test("is warned about once, naming the path, for a build in production", async () => {
            files.writeManifest({ "shared/resources/main.ts": { file: "assets/main.js", isEntry: true } });

            const manager = managerWith({ viewRenderer: viewRendererFor(false), urlGenerator: urlGeneratorFor("https://example.test/shop") });

            expect(await frontEndWarningsOfStarting(manager)).toEqual([{ applicationPath: "/shop" }]);
        });

        test("is warned about for a running development server with no build", async () => {
            files.writeHotFile("http://localhost:5173");

            const manager = managerWith({ viewRenderer: viewRendererFor(true), urlGenerator: urlGeneratorFor("https://example.test/apps/shop/") });

            expect(await frontEndWarningsOfStarting(manager)).toEqual([{ applicationPath: "/apps/shop" }]);
        });

        test.each([
            ["served at the root", "https://example.test"],
            ["served at the root with a slash", "https://example.test/"],
            ["with the empty opt-out", ""],
        ])("is not warned about %s", async (_label, applicationUrl) => {
            files.writeManifest({ "shared/resources/main.ts": { file: "assets/main.js", isEntry: true } });

            const manager = managerWith({ viewRenderer: viewRendererFor(false), urlGenerator: urlGeneratorFor(applicationUrl) });

            expect(await frontEndWarningsOfStarting(manager)).toEqual([]);
        });

        test("is not warned about with no build and no development server, since there is no front end", async () => {
            const manager = managerWith({ viewRenderer: viewRendererFor(true), urlGenerator: urlGeneratorFor("https://example.test/shop") });

            expect(await frontEndWarningsOfStarting(manager)).toEqual([]);
        });

        test("is not warned about for a hot file outside development, which is never read", async () => {
            files.writeHotFile("http://localhost:5173");

            const manager = managerWith({ viewRenderer: viewRendererFor(false), urlGenerator: urlGeneratorFor("https://example.test/shop") });

            expect(await frontEndWarningsOfStarting(manager)).toEqual([]);
        });

        test("is not warned about with no URL generator, or with no renderer", async () => {
            files.writeManifest({ "shared/resources/main.ts": { file: "assets/main.js", isEntry: true } });

            const withoutUrls = managerWith({ viewRenderer: viewRendererFor(false) });
            const withoutRenderer = managerWith({ urlGenerator: urlGeneratorFor("https://example.test/shop") });

            expect(await frontEndWarningsOfStarting(withoutUrls)).toEqual([]);
            expect(await frontEndWarningsOfStarting(withoutRenderer)).toEqual([]);
        });
    });
});
