import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes the signal-shutdown scenario: `minimal-app` plus a real `main.ts`
 * entry point, an env schema declaring every shutdown setting the spawning test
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
            "main.ts": { copyFrom: FeatureFixtureComposer.overridePath("shutdown-signals-app", "main.ts") },
            "env.schema.ts": {
                copyFrom: FeatureFixtureComposer.overridePath("shutdown-signals-app", "env.schema.ts"),
            },
            "config/app.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "shutdown-signals-app",
                    "app-signal-shutdown-settings.ts"
                ),
            },
            "config/logging.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "shutdown-signals-app",
                    "logging-console-narrative.ts"
                ),
            },
            "modules/ShutdownProbe/ShutdownProbeModule.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "shutdown-signals-app",
                    "modules/ShutdownProbe/ShutdownProbeModule.ts"
                ),
            },
            "modules/ShutdownProbe/Interface/Routes/shutdown-probe.routes.ts": {
                copyFrom: FeatureFixtureComposer.overridePath(
                    "shutdown-signals-app",
                    "modules/ShutdownProbe/Interface/Routes/shutdown-probe.routes.ts"
                ),
            },
        });
    }
}
