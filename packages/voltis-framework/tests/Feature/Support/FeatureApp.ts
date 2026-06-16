import { rm } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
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
     * defaults to `0`, so the OS assigns an ephemeral port and `baseUrl`
     * resolves to the real loopback address — collision-free and safe to run
     * in parallel, which the framework's future multi-worker model needs.
     */
    public static async serve(fixtureName: string, options: FeatureAppOptions = {}): Promise<FeatureApp>
    {
        const featureApp = await FeatureApp.boot(fixtureName, options);

        featureApp.application.run();
        featureApp.servedBaseUrl = `http://127.0.0.1:${featureApp.application.serverPort}`;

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
        return fetch(`${this.baseUrl}${path}`, init);
    }

    public async shutdown(): Promise<void>
    {
        await this.application.shutdown();
        await rm(joinPath(this.basePath, "storage"), { recursive: true, force: true });
        FeatureApp.activeFeatureApps.delete(this);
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
     */
    public static async shutdownAll(): Promise<void>
    {
        for (const featureApp of [...FeatureApp.activeFeatureApps])
        {
            await featureApp.shutdown();
        }
    }

    private static fixturePath(fixtureName: string): string
    {
        return fileURLToPath(new URL(`../fixtures/${fixtureName}`, import.meta.url));
    }
}
