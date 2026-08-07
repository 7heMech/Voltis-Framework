import { fileURLToPath } from "node:url";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes the signal-shutdown scenario: `minimal-app` plus a real `main.ts`
 * entry point, an env schema declaring every shutdown knob the spawning test
 * can turn, a console logging transport (the spawning test reads the child's
 * stdout/stderr narrative), env-driven `app.shutdown` timings, and the
 * `ShutdownProbe` module's held-open `/slow` route. The instant `/hello`
 * probe comes from the base's own Hello module.
 *
 * Shared by the Shutdown and Server suites, which is why the composition
 * lives in `Support/` rather than in either suite: both spawn this app as a
 * real OS process (`SubprocessApp.start(root)`), and the Server suite also
 * boots an in-process app over the same composed root to prove the
 * cross-process single-instance guard.
 */
export class ShutdownSignalsAppFixture
{
    public static readonly displayName: string = "ShutdownSignalsAppFixture";

    public static compose(): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", {
            "main.ts": { copyFrom: ShutdownSignalsAppFixture.overridePath("main.ts") },
            "env.schema.ts": { copyFrom: ShutdownSignalsAppFixture.overridePath("env.schema.ts") },
            "config/app.ts": {
                copyFrom: ShutdownSignalsAppFixture.overridePath("app-signal-shutdown-knobs.ts"),
            },
            "config/logging.ts": {
                copyFrom: ShutdownSignalsAppFixture.overridePath("logging-console-narrative.ts"),
            },
            "modules/ShutdownProbe/ShutdownProbeModule.ts": {
                copyFrom: ShutdownSignalsAppFixture.overridePath("modules/ShutdownProbe/ShutdownProbeModule.ts"),
            },
            "modules/ShutdownProbe/Interface/Routes/shutdown-probe.routes.ts": {
                copyFrom: ShutdownSignalsAppFixture.overridePath(
                    "modules/ShutdownProbe/Interface/Routes/shutdown-probe.routes.ts"
                ),
            },
        });
    }

    private static overridePath(relativePath: string): string
    {
        return fileURLToPath(
            new URL(`../fixtures/shutdown-signals-app/overrides/${relativePath}`, import.meta.url)
        );
    }
}
