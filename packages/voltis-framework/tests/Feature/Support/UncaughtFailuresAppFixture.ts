import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes the uncaught-failure scenario: `minimal-app` plus the canonical
 * `main.ts` entry with the `package.json` and `bootstrap/App.ts` an app
 * root holds, which the `server:*` commands look for, an env schema declaring the settings a spawning test
 * turns (the policy for an unhandled rejection and the log level), console
 * and file logging, and the `CrashProbe` module, whose routes and commands
 * fail in each of the ways no kernel catches, which can add a transport
 * that cannot write immediately, and one of whose commands logs a fatal
 * record of its own with `exit: true`, and the canary test file a child
 * `bun test` runs.
 *
 * Every case spawns the composed app as a real OS process, since the test
 * runner takes uncaught failures in its own process for itself.
 *
 * The `package.json` is committed as `app-root-package.json` and composed
 * in under its real name. A file named `package.json` among the committed
 * overrides would make them a package of their own, and the files beside
 * it would no longer resolve the imports the framework's `package.json`
 * declares for the framework's own files.
 */
export class UncaughtFailuresAppFixture
{
    public static readonly displayName: string = "UncaughtFailuresAppFixture";

    /** The file the composed app writes its JSON log lines to, from the application root. */
    public static readonly LOG_FILE: string = "storage/logs/app.log";

    /**
     * The file the app's handed-later transport appends to, from the
     * application root, when the spawning test names it in
     * `CRASH_PROBE_HANDED_LATER_LOG`.
     */
    public static readonly HANDED_LATER_LOG_FILE: string = "storage/logs/handed-later.log";

    public static compose(): Promise<string>
    {
        const overridePath = (relativePath: string): string =>
        {
            return FeatureFixtureComposer.overridePath("uncaught-failures-app", relativePath);
        };

        return FeatureFixtureComposer.compose("minimal-app", {
            "main.ts": { copyFrom: overridePath("main.ts") },
            "env.schema.ts": { copyFrom: overridePath("env.schema.ts") },
            "config/app.ts": { copyFrom: overridePath("app-uncaught-failure-settings.ts") },
            "config/logging.ts": { copyFrom: overridePath("logging-console-and-file.ts") },
            "package.json": { copyFrom: overridePath("app-root-package.json") },
            ...FeatureFixtureComposer.overridesAtTheirPaths("uncaught-failures-app", [
                "bootstrap/App.ts",
                "modules/CrashProbe/CrashProbeModule.ts",
                "modules/CrashProbe/Infrastructure/Logging/HandedLaterFileTransport.ts",
                "modules/CrashProbe/Interface/Routes/crash-probe.routes.ts",
                "modules/CrashProbe/Interface/Commands/CrashProbeWaitCommand.ts",
                "modules/CrashProbe/Interface/Commands/CrashProbeListenersCommand.ts",
                "modules/CrashProbe/Interface/Commands/CrashProbeFatalExitCommand.ts",
                "stray-rejection.canary.ts",
            ]),
        });
    }
}
