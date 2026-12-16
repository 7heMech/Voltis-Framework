import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * The warning a boot gives when `app.debug` is on in an app that runs in
 * production. Debug mode is for development, so a production server that
 * boots with it on is set up wrongly, and this warning is how the
 * operator hears of it. Only a real `Application.boot()` can show the
 * warning reaching the app's own configured transport, so each case boots
 * `minimal-app` with its `config/app.ts` replaced and its logging sent to
 * the console, and reads what reached the console. The cases pin that the
 * warning is given for production with debug on, and for nothing else.
 */

const DEBUG_MODE_WARNING_TEXT = "app.debug is on, and this application runs in production";

let capturedConsoleLines: string[] = [];
let restoreConsoleSpies: (() => void) | null = null;

/** Boots `minimal-app` with the given `config/app.ts` override, logging to the console, and answers what reached it. */
async function consoleOutputOfBootWith(appConfigFileName: string): Promise<string>
{
    const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
        "config/app.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("debug-mode", appConfigFileName),
        },
        "config/logging.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("shutdown-config", "logging-console.ts"),
        },
    });

    await FeatureApp.boot(applicationRoot);
    await getGlobalLogger().flush();

    return capturedConsoleLines.join("\n");
}

describe("Application boot — debug mode in production (feature)", () => {
    FeatureTestHarness.installIsolation();

    beforeEach(() => {
        capturedConsoleLines = [];

        // The console transport sends WARN and above to stderr
        // (console.error) and everything below it to stdout (console.log),
        // so both are captured.
        const consoleLogSpy = spyOn(console, "log").mockImplementation((...loggedArguments: unknown[]) => {
            capturedConsoleLines.push(loggedArguments.map(String).join(" "));
        });
        const consoleErrorSpy = spyOn(console, "error").mockImplementation((...loggedArguments: unknown[]) => {
            capturedConsoleLines.push(loggedArguments.map(String).join(" "));
        });

        restoreConsoleSpies = function restoreBothConsoleSpies(): void
        {
            consoleLogSpy.mockRestore();
            consoleErrorSpy.mockRestore();
        };
    });

    afterEach(() => {
        restoreConsoleSpies?.();
        restoreConsoleSpies = null;
    });

    test("a production boot with app.debug on warns on the Application channel, naming the setting to change", async () => {
        const consoleOutput = await consoleOutputOfBootWith("app-production-debug.ts");
        const warningLine = consoleOutput.split("\n").find((line) => line.includes(DEBUG_MODE_WARNING_TEXT));

        expect(warningLine).toBeDefined();
        expect(warningLine).toContain("\"Application\"");
        expect(warningLine).toContain("set APP_DEBUG=false where the app runs");
    });

    test("a production boot with app.debug off gives no such warning", async () => {
        const consoleOutput = await consoleOutputOfBootWith("app-production-no-debug.ts");

        expect(consoleOutput).not.toContain(DEBUG_MODE_WARNING_TEXT);
    });

    test("a development boot with app.debug on gives no such warning: debug mode is meant for development", async () => {
        const consoleOutput = await consoleOutputOfBootWith("app-development-debug.ts");

        expect(consoleOutput).not.toContain(DEBUG_MODE_WARNING_TEXT);
    });
});
