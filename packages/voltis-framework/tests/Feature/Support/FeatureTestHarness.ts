import { afterEach, beforeEach } from "bun:test";
import { fileURLToPath } from "node:url";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { FeatureApp } from "./FeatureApp";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

export type FeatureIsolationOptions = {
    // Env vars a test reads at boot (e.g. APP_PORT). They are snapshotted and
    // cleared before each test and restored after, so a value one test sets
    // never leaks into the next.
    readonly envVars?: readonly string[];
};

/**
 * Per-test isolation and fixture-path helpers for feature tests.
 *
 * Feature tests boot the whole framework, which mutates a lot of process-wide
 * state (the config tree, logger, hash / encryption managers, clock, validation
 * registries, the global Application, and compiled-artefact state). Left
 * unmanaged, that bleeds between tests. This harness resets all of it around
 * every test, which is the load-bearing guarantee that each feature test is
 * fully independent — and the reason the suite stays correct once the framework
 * moves to a multi-worker request model after v1.
 */
export class FeatureTestHarness
{
    /**
     * Resolve a fixture directory under `tests/Feature/fixtures/` to an absolute
     * path. Use when a test must drive `Application` directly — e.g. asserting a
     * fail-loud boot error, where boot is expected to throw — rather than going
     * through `FeatureApp`.
     */
    public static fixturePath(fixtureName: string): string
    {
        return fileURLToPath(new URL(`../fixtures/${fixtureName}`, import.meta.url));
    }

    /**
     * Reset every framework global a boot mutates, returning the process to a
     * clean slate. Delegates to the ONE shared definition in
     * `Testing/Internal/System/FrameworkGlobalsReset` — a new framework
     * global gets its reset added there once, never in per-suite copies.
     */
    public static resetFrameworkGlobals(): void
    {
        resetFrameworkGlobals();
    }

    /**
     * Install full per-test isolation for the enclosing `describe` block:
     * snapshot/restore the named env vars, reset every framework global, and
     * shut down any app booted through `FeatureApp` (releasing its bound port
     * and removing its storage dir). Call once at the top of the block.
     *
     * Signal handlers need no sweep here: a settled `Application.shutdown()`
     * detaches the SIGTERM/SIGINT listeners `run()` bound, and
     * `FeatureApp.shutdownAll()` settles a shutdown for every served app.
     */
    public static installIsolation(options: FeatureIsolationOptions = {}): void
    {
        const envVarNames = options.envVars ?? [];
        const envSnapshot = new Map<string, string | undefined>();

        beforeEach(() => {
            envSnapshot.clear();

            for (const variableName of envVarNames)
            {
                envSnapshot.set(variableName, Bun.env[variableName]);
                delete Bun.env[variableName];
            }

            FeatureTestHarness.resetFrameworkGlobals();
        });

        afterEach(async () => {
            // Nested finally: `shutdownAll()` deliberately rethrows a failed
            // teardown, and fixture removal can fail on its own — neither
            // may skip the globals reset or the env restore, or one failing
            // test would poison every later suite sharing the process.
            try
            {
                await FeatureApp.shutdownAll();
            }
            finally
            {
                try
                {
                    await FeatureFixtureComposer.removeAll();
                }
                finally
                {
                    FeatureTestHarness.resetFrameworkGlobals();

                    for (const [variableName, originalValue] of envSnapshot)
                    {
                        if (originalValue === undefined)
                        {
                            delete Bun.env[variableName];
                        }
                        else
                        {
                            Bun.env[variableName] = originalValue;
                        }
                    }
                }
            }
        });
    }
}
