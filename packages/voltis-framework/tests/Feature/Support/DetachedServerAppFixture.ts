import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

import { DetachedServerReaper } from "./DetachedServerReaper";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes `detached-server-app`, the app the `server:*` commands and
 * `dev` start as processes of their own, and registers the composed root
 * with `DetachedServerReaper` before it is handed back. The suites that
 * start a detached server share it, so none can compose the app without
 * its `package.json` or start a server the reaper does not know about.
 *
 * Those commands look for the `package.json` an app root holds. It is
 * committed as `overrides/app-root-package.json` and composed in under its
 * real name: a `package.json` in the committed tree would make the fixture
 * a package of its own, and its files would no longer resolve the imports
 * the framework's `package.json` declares for the framework's own files.
 */
export class DetachedServerAppFixture
{
    public static readonly displayName: string = "DetachedServerAppFixture";

    private static readonly BASE_FIXTURE: string = "detached-server-app";

    /**
     * The app with its `package.json`, then a suite's own overrides, in a
     * fresh temp root the reaper already tracks: a test that fails after
     * starting a server can never leave that server running.
     */
    public static async compose(overrides: FixtureOverrides = {}): Promise<string>
    {
        const applicationRoot = await FeatureFixtureComposer.compose(DetachedServerAppFixture.BASE_FIXTURE, {
            "package.json": {
                copyFrom: FeatureFixtureComposer.overridePath(DetachedServerAppFixture.BASE_FIXTURE, "app-root-package.json"),
            },
            ...overrides,
        });

        DetachedServerReaper.registerRoot(applicationRoot);

        return applicationRoot;
    }
}
