import { HttpKernelDefinition } from "@voltis/modules/Http/HttpKernelDefinition";
import type { ApplicationKernels } from "@voltis/modules/System/main";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";
import { ViewAppErrorView } from "./ViewAppErrorView";

/**
 * The HTTP kernel the views scenario runs with: one error view for every
 * error status.
 */
export class ViewAppHttpKernel extends HttpKernelDefinition
{
    protected override readonly errorViews = { default: ViewAppErrorView };
}

/**
 * Composes the views scenario: `minimal-app` with a content security
 * policy that needs a nonce, the `Pages` module (pages rendered by
 * views, among them one whose links come from the link helpers and one
 * that loads a front-end entry; a route that throws; the routes a suite
 * sends other methods to; a form's redirect back; and the fallback
 * route, which answers a page request with no route with a view and a
 * `404`), and a `public/` folder holding `robots.txt` and `css/site.css`. Its HTTP kernel,
 * from `kernels()`, maps every error status to `ViewAppErrorView`.
 *
 * A scenario that varies a setting composes one of the named config
 * files in place of the default (`withHttpConfig()`, `withAppConfig()`).
 *
 * The view suites of the feature tier drive this same app, so the
 * composition lives here once.
 */
export class ViewAppFixture
{
    public static readonly displayName: string = "ViewAppFixture";

    private static readonly MODULE_FILES: readonly string[] = [
        "modules/Pages/PagesModule.ts",
        "modules/Pages/Interface/Routes/pages.routes.ts",
        "modules/Pages/Interface/Views/AssetsPageView.ts",
        "modules/Pages/Interface/Views/FallbackPageView.ts",
        "modules/Pages/Interface/Views/LinksView.ts",
        "modules/Pages/Interface/Views/WelcomeView.ts",
        "public/css/site.css",
        "public/robots.txt",
    ];

    /** Composes the scenario's app and returns its root. */
    public static compose(extraOverrides: FixtureOverrides = {}): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", { ...ViewAppFixture.overrides(), ...extraOverrides });
    }

    /** The override for `config/http.ts` that `fileName` names, from the scenario's `overrides/` folder. */
    public static withHttpConfig(fileName: string): FixtureOverrides
    {
        return { "config/http.ts": { copyFrom: FeatureFixtureComposer.overridePath("view-app", fileName) } };
    }

    /** The override for `config/app.ts` that `fileName` names, from the scenario's `overrides/` folder. */
    public static withAppConfig(fileName: string): FixtureOverrides
    {
        return { "config/app.ts": { copyFrom: FeatureFixtureComposer.overridePath("view-app", fileName) } };
    }

    /**
     * The override that has the app log every record, from debug up, as
     * JSON lines to `storage/logs/app.log`, for a suite that reads back
     * what was logged.
     */
    public static withJsonLogFile(): FixtureOverrides
    {
        return { "config/logging.ts": { copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "logging-file-json.ts") } };
    }

    /** The kernels to boot or serve the app with. */
    public static kernels(): ApplicationKernels
    {
        return { http: new ViewAppHttpKernel() };
    }

    /** The files the scenario lays over `minimal-app`. */
    public static overrides(): FixtureOverrides
    {
        return {
            ...Object.fromEntries(ViewAppFixture.MODULE_FILES.map((relativePath) => [
                relativePath,
                { copyFrom: FeatureFixtureComposer.overridePath("view-app", relativePath) },
            ])),
            "config/http.ts": {
                copyFrom: FeatureFixtureComposer.overridePath("view-app", "http-nonce-policy.ts"),
            },
        };
    }
}
