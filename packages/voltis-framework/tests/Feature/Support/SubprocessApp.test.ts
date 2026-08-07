import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";
import { SubprocessApp } from "./SubprocessApp";

/**
 * Pins the one `SubprocessApp.installTeardown()` contract no suite can
 * observe from inside its own tests: composed fixture roots are removed
 * after each test. A subprocess-only suite deliberately installs no other
 * cleanup hook (nothing boots in-process, so it has no
 * `FeatureTestHarness.installIsolation()` call), which makes this teardown
 * the only thing standing between composed roots and a silent
 * temp-directory leak — a regression here fails no assertion anywhere
 * unless pinned.
 *
 * The cross-test variable below is the mechanism, not an accident: the
 * contract under test is precisely that state on disk does NOT survive from
 * one test to the next. Bun runs a file's tests in declaration order, so by
 * the time the second test starts, the teardown afterEach for the first has
 * run.
 */
describe("SubprocessApp.installTeardown — composed fixture root cleanup", () => {
    SubprocessApp.installTeardown();

    let composedRootAwaitingTeardown: string | null = null;

    test("a test that composes a fixture sees its root on disk while it runs", async () => {
        const composedRoot = await FeatureFixtureComposer.compose("minimal-app");
        composedRootAwaitingTeardown = composedRoot;

        expect(existsSync(composedRoot)).toBe(true);
    });

    test("the teardown afterEach has removed the previous test's composed root", () => {
        // Guards the pin itself: if the composing test ever fails to run
        // first, this fails loudly here rather than passing vacuously.
        expect(composedRootAwaitingTeardown).not.toBeNull();

        expect(existsSync(composedRootAwaitingTeardown as string)).toBe(false);
    });
});
