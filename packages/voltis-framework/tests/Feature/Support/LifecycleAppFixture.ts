import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { FeatureApp } from "./FeatureApp";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Serves the shared http-lifecycle scenario: `minimal-app` composed with the
 * `Lifecycle` module (echo, connection-facts, request-scope and HEAD routes)
 * and a deliberately tiny 1 KiB `http.maxBodySize`.
 *
 * Six Http feature suites drive this same assembled app, so the composition
 * lives here once — a suite that needs a different shape composes its own
 * app from {@link overrides} plus its own files, instead of growing options
 * on this one.
 */
export class LifecycleAppFixture
{
    public static readonly displayName: string = "LifecycleAppFixture";

    public static async serve(): Promise<FeatureApp>
    {
        const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", LifecycleAppFixture.overrides());

        return FeatureApp.serve(applicationRoot);
    }

    /**
     * The files the lifecycle scenario lays over `minimal-app`: the 1 KiB
     * body cap and the `Lifecycle` module.
     */
    public static overrides(): FixtureOverrides
    {
        return {
            "config/http.ts": {
                copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "http-one-kibibyte-body-cap.ts"),
            },
            "modules/Lifecycle/LifecycleModule.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "http-lifecycle",
                    "modules/Lifecycle/LifecycleModule.ts"
                ),
            },
            "modules/Lifecycle/Application/Services/RequestScopeToken.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "http-lifecycle",
                    "modules/Lifecycle/Application/Services/RequestScopeToken.ts"
                ),
            },
            "modules/Lifecycle/Interface/Controllers/LifecycleController.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "http-lifecycle",
                    "modules/Lifecycle/Interface/Controllers/LifecycleController.ts"
                ),
            },
            "modules/Lifecycle/Interface/Facades/Scope.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "http-lifecycle",
                    "modules/Lifecycle/Interface/Facades/Scope.ts"
                ),
            },
            "modules/Lifecycle/Interface/Routes/lifecycle.routes.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "http-lifecycle",
                    "modules/Lifecycle/Interface/Routes/lifecycle.routes.ts"
                ),
            },
        };
    }
}
