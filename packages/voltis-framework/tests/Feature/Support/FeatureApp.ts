import { rm } from "node:fs/promises";
import { isAbsolute as isAbsolutePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { Application } from "@voltis/modules/System/main";
import type { ApplicationKernels } from "@voltis/modules/System/main";

export type FeatureAppOptions = {
    readonly kernels?: ApplicationKernels;
};

/**
 * A booted (and optionally served) feature-test application.
 *
 * Wraps the public `Application` lifecycle so feature tests never repeat
 * boot / serve / teardown wiring, and so every app is tracked for guaranteed
 * cleanup between tests (see `FeatureTestHarness.installIsolation`). Drive it
 * the way a consumer would — `boot()`, `serve()`, real `fetch()` — never by
 * reaching into framework internals; that is what keeps a feature test
 * black-box rather than an integration test.
 */
export class FeatureApp
{
    // Every app booted through the harness is tracked here so the isolation
    // afterEach can guarantee teardown even when a test forgets to call
    // shutdown() — a leaked server (bound port) or open log transport would
    // otherwise bleed into the next test.
    private static readonly activeFeatureApps = new Set<FeatureApp>();

    /**
     * The codes a removal of a fixture's `storage/` folder fails with
     * while something outside the test still holds a file in it, such
     * as a file-sync tool reading the log the app just closed. The same
     * removal succeeds once that reader lets go.
     */
    private static readonly TRANSIENT_REMOVAL_FAILURE_CODES: ReadonlySet<string> = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);

    /** How many times the removal of a fixture's `storage/` folder is tried before its failure is thrown. */
    private static readonly STORAGE_REMOVAL_ATTEMPTS: number = 5;

    /** The pause between two tries, so five tries wait 200ms in all at most. */
    private static readonly STORAGE_REMOVAL_RETRY_PAUSE_MS: number = 50;

    private readonly application: Application;
    private readonly basePath: string;
    private servedBaseUrl: string | null;

    private constructor(application: Application, basePath: string, servedBaseUrl: string | null)
    {
        this.application = application;
        this.basePath = basePath;
        this.servedBaseUrl = servedBaseUrl;
    }

    /**
     * Boot a fixture app through the public `Application.boot()` surface without
     * binding a socket. Use for boot, lifecycle and config assertions.
     */
    public static async boot(fixtureName: string, options: FeatureAppOptions = {}): Promise<FeatureApp>
    {
        // A previously served app in this very test may still be live, which
        // leaves the slots' write surface sealed. Booting another app swaps
        // the process-wide globals by design (see MultiBootIsolation's
        // docblock — one live app per process is the model; the harness
        // owns the swap when a test composes several), so reopen the write
        // surface for this construction's binds; run() re-seals.
        GlobalServiceSlot.unsealBinds();

        const basePath = FeatureApp.fixturePath(fixtureName);
        const application = new Application({
            basePath: basePath,
            ...(options.kernels !== undefined ? { kernels: options.kernels } : {}),
        });

        await application.boot();

        const featureApp = new FeatureApp(application, basePath, null);
        FeatureApp.activeFeatureApps.add(featureApp);

        return featureApp;
    }

    /**
     * Boot a fixture app and bind its HTTP server. A fixture's `app.port`
     * defaults to `0`, so the OS assigns an ephemeral port; `baseUrl` is the
     * framework's own bound URL (`app.serverUrl`), which reflects the fixture's
     * hostname and scheme — collision-free and safe to run in parallel, which
     * the framework's future multi-worker model needs.
     */
    public static async serve(fixtureName: string, options: FeatureAppOptions = {}): Promise<FeatureApp>
    {
        const featureApp = await FeatureApp.boot(fixtureName, options);

        featureApp.application.run();
        featureApp.servedBaseUrl = featureApp.application.serverUrl;

        return featureApp;
    }

    public get app(): Application
    {
        return this.application;
    }

    public get baseUrl(): string
    {
        if (this.servedBaseUrl === null)
        {
            throw new Error(
                "This FeatureApp was booted but not served. Use FeatureApp.serve(...) to send HTTP requests."
            );
        }

        return this.servedBaseUrl;
    }

    /**
     * Send a real HTTP request to the served app over loopback and return the
     * Web `Response`. The path is appended to the ephemeral base URL.
     */
    public fetch(path: string, init: RequestInit = {}): Promise<Response>
    {
        // Resolve the path against the framework's bound URL — which carries a
        // trailing slash — so it joins cleanly instead of producing a `//path`
        // double slash that would miss the route.
        return fetch(new URL(path, this.baseUrl).href, init);
    }

    public async shutdown(): Promise<void>
    {
        try
        {
            await this.application.shutdown();
            await FeatureApp.removeStorageFolder(joinPath(this.basePath, "storage"));
        }
        finally
        {
            // Untrack even when teardown fails, so one broken shutdown is never
            // retried by a later test's shutdownAll — the failure is surfaced
            // once, not repeated into every subsequent afterEach.
            FeatureApp.activeFeatureApps.delete(this);
        }
    }

    /**
     * Removes a fixture's `storage/` folder, trying again a few times
     * when the removal fails with one of the transient codes. The
     * last try's failure is thrown, as is any other failure at once, so
     * a folder that truly cannot be removed still fails the test.
     */
    private static async removeStorageFolder(storagePath: string): Promise<void>
    {
        for (let attempt = 1; ; attempt += 1)
        {
            try
            {
                await rm(storagePath, { recursive: true, force: true });

                return;
            }
            catch (removalFailure)
            {
                const failureCode = (removalFailure as NodeJS.ErrnoException).code;
                const isTransient = failureCode !== undefined && FeatureApp.TRANSIENT_REMOVAL_FAILURE_CODES.has(failureCode);

                if (isTransient === false || attempt >= FeatureApp.STORAGE_REMOVAL_ATTEMPTS)
                {
                    throw removalFailure;
                }

                await Bun.sleep(FeatureApp.STORAGE_REMOVAL_RETRY_PAUSE_MS);
            }
        }
    }

    /**
     * Adopt an externally-constructed `Application` for harness teardown. Use
     * when a test must construct and boot the app itself — e.g. to assert the
     * state between construction and `boot()` — but still wants the guaranteed
     * cleanup (shutdown + storage removal) that `FeatureApp.boot()` apps get.
     */
    public static adopt(application: Application, fixtureName: string): FeatureApp
    {
        const featureApp = new FeatureApp(application, FeatureApp.fixturePath(fixtureName), null);
        FeatureApp.activeFeatureApps.add(featureApp);

        return featureApp;
    }

    /**
     * Shut down every app booted this test. Called from the isolation afterEach
     * so a test that forgets to tear down still leaves a clean slate.
     *
     * Every app is torn down independently: one app's failed teardown (a hung
     * or throwing `server.stop()`) must not abort the rest and leave their
     * ports and log transports bleeding into the next test. Failures are
     * collected and rethrown once all have settled, so a genuine teardown
     * problem still surfaces loudly rather than being swallowed.
     */
    public static async shutdownAll(): Promise<void>
    {
        const outcomes = await Promise.allSettled(
            [...FeatureApp.activeFeatureApps].map((featureApp) => featureApp.shutdown())
        );

        const failures = outcomes
            .filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected")
            .map((outcome) => outcome.reason);

        if (failures.length > 0)
        {
            throw new AggregateError(
                failures,
                `FeatureApp.shutdownAll: ${failures.length} app(s) failed to shut down cleanly.`
            );
        }
    }

    /**
     * Resolve either a committed fixture's name (relative to `fixtures/`) or
     * an absolute app root — the form `FeatureFixtureComposer.compose(...)`
     * returns for a fixture built into a temp directory.
     */
    private static fixturePath(fixtureNameOrApplicationRoot: string): string
    {
        if (isAbsolutePath(fixtureNameOrApplicationRoot))
        {
            return fixtureNameOrApplicationRoot;
        }

        return fileURLToPath(new URL(`../fixtures/${fixtureNameOrApplicationRoot}`, import.meta.url));
    }
}
