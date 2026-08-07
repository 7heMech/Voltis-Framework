import { fileURLToPath } from "node:url";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * Feature-tier binding of the shared {@link FixtureComposer}: composes
 * bootable apps from the committed fixtures under `tests/Feature/fixtures/`,
 * ready to hand to `FeatureApp.boot(...)` / `serve(...)` or
 * `SubprocessApp.start(...)`.
 *
 *     const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
 *         "config/app.ts": { copyFrom: overridePath("app-drain-exceeds-timeout.ts") },
 *     });
 *
 *     const featureApp = await FeatureApp.boot(applicationRoot);
 *
 * The compose-vs-commit decision, the override contract, and the generated
 * tsconfig that resolves `@voltis/*` inside a composed root are documented
 * on {@link FixtureComposer}. Cleanup is automatic:
 * `FeatureTestHarness.installIsolation()` removes every composed directory
 * after each test.
 */
export class FeatureFixtureComposer
{
    public static readonly displayName: string = "FeatureFixtureComposer";

    private static readonly composer: FixtureComposer = new FixtureComposer({
        fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
        temporaryDirectoryPrefix: "voltis-feature-fixture-",
    });

    public static compose(baseFixtureName: string, overrides: FixtureOverrides = {}): Promise<string>
    {
        return FeatureFixtureComposer.composer.compose(baseFixtureName, overrides);
    }

    public static removeAll(): Promise<void>
    {
        return FixtureComposer.removeAll();
    }
}
