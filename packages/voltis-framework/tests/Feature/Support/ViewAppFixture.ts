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
 * policy that needs a nonce, the `Pages` module (a page rendered by a
 * view, a route that throws, and the fallback route, which answers a
 * page request with no route with a view and a `404`), and a `public/`
 * folder holding `robots.txt`. Its HTTP kernel, from `kernels()`, maps
 * every error status to `ViewAppErrorView`.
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
        "modules/Pages/Interface/Views/FallbackPageView.ts",
        "modules/Pages/Interface/Views/WelcomeView.ts",
        "public/robots.txt",
    ];

    /** Composes the scenario's app and returns its root. */
    public static compose(extraOverrides: FixtureOverrides = {}): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", { ...ViewAppFixture.overrides(), ...extraOverrides });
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
