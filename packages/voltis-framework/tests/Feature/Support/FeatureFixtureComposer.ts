import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * Feature-tier binding of the shared {@link FixtureComposer}: composes
 * bootable apps from the committed fixtures under `tests/Feature/fixtures/`,
 * ready to hand to `FeatureApp.boot(...)` / `serve(...)` or
 * `SubprocessApp.start(...)`.
 *
 *     const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
 *         "config/app.ts": {
 *             copyFrom: FeatureFixtureComposer.overridePath("shutdown-config", "app-drain-exceeds-timeout.ts"),
 *         },
 *     });
 *
 *     const featureApp = await FeatureApp.boot(applicationRoot);
 *
 * The compose-vs-commit decision, the override contract, and the generated
 * tsconfig that resolves `#voltis/*` inside a composed root are documented
 * on {@link FixtureComposer}. Cleanup is automatic:
 * `FeatureTestHarness.installIsolation()` and `SubprocessApp.installTeardown()`
 * each remove every composed directory after the test that asked for it.
 */
export class FeatureFixtureComposer
{
    public static readonly displayName: string = "FeatureFixtureComposer";

    private static readonly FIXTURES_ROOT_PATH: string = fileURLToPath(new URL("../fixtures", import.meta.url));

    private static readonly composer: FixtureComposer = new FixtureComposer({
        fixturesRootPath: FeatureFixtureComposer.FIXTURES_ROOT_PATH,
        temporaryDirectoryPrefix: "voltis-feature-fixture-",
    });

    public static compose(baseFixtureName: string, overrides: FixtureOverrides = {}): Promise<string>
    {
        return FeatureFixtureComposer.composer.compose(baseFixtureName, overrides);
    }

    /**
     * Absolute path of a committed override file:
     * `fixtures/<fixtureName>/overrides/<relativePath>`. The overrides
     * directory convention lives here once — suites and `*AppFixture`
     * classes call this instead of hand-rolling the template — and it
     * derives from the same fixtures root `compose()` resolves base
     * fixtures against, so the two can never drift apart.
     */
    public static overridePath(fixtureName: string, relativePath: string): string
    {
        return joinPath(FeatureFixtureComposer.FIXTURES_ROOT_PATH, fixtureName, "overrides", relativePath);
    }

    /**
     * Overrides that copy each of `relativePaths`, committed under
     * `fixtures/<fixtureName>/overrides/`, to the same path in the
     * composed app: the shape of a module a scenario adds whole.
     */
    public static overridesAtTheirPaths(fixtureName: string, relativePaths: readonly string[]): FixtureOverrides
    {
        return Object.fromEntries(relativePaths.map((relativePath) => [
            relativePath,
            { copyFrom: FeatureFixtureComposer.overridePath(fixtureName, relativePath) },
        ]));
    }

    public static removeAll(): Promise<void>
    {
        return FixtureComposer.removeAll();
    }
}
