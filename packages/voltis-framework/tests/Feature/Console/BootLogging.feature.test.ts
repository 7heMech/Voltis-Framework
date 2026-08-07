import { describe, expect, test } from "bun:test";

import { Application } from "@voltis/modules/System/Application";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Black-box coverage of `Application.bootForCommand()`: what a real boot
 * writes to the process streams under the console boot-logging policy.
 *
 * Each case boots a composed app — `minimal-app` with its logging config
 * swapped for a REAL console transport at level debug — then captures
 * process stdout/stderr around a genuine boot and asserts which parts of
 * the boot narrative reach the terminal:
 *
 * - a one-shot command boot suppresses the INFO/DEBUG narrative,
 * - `-v` restores INFO,
 * - `serve` keeps the full narrative (the terminal is the dev server
 *   console there).
 *
 * File transports are out of scope here — their independence from the
 * floor is pinned at the unit tier (LoggerConfigurator).
 */
const CONSOLE_DEBUG_LOGGING_OVERRIDE_PATH = FeatureFixtureComposer.overridePath(
    "console-boot-logging",
    "logging-console-debug.ts"
);

FeatureTestHarness.installIsolation({
    envVars: ["APP_NAME", "APP_HOSTNAME", "APP_PORT", "APP_KEY", "APP_PREVIOUS_KEYS"],
});

type CapturedBoot = {
    readonly application: Application;
    readonly output: string;
};

async function bootCapturingOutput(argumentVector: readonly string[]): Promise<CapturedBoot>
{
    // Composed BEFORE the console patch, so the capture window covers only
    // the boot itself — the thing these cases assert on — never the fixture
    // construction.
    const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
        "config/logging.ts": { copyFrom: CONSOLE_DEBUG_LOGGING_OVERRIDE_PATH },
    });

    let capturedText = "";

    // ConsoleTransport writes through console.log / console.error (which
    // Bun routes straight to the fd, bypassing process.stdout.write), so
    // the console methods are what boot-narrative capture must patch.
    const originalConsoleLog = console.log;
    const originalConsoleError = console.error;

    const capture = (function (...parts: readonly unknown[]): void
    {
        capturedText += `${parts.map((part) => String(part)).join(" ")}\n`;
    });

    // eslint-disable-next-line no-console
    console.log = capture as typeof console.log;
    // eslint-disable-next-line no-console
    console.error = capture as typeof console.error;

    try
    {
        const application = new Application({ basePath: applicationRoot });
        FeatureApp.adopt(application, applicationRoot);

        await application.bootForCommand(argumentVector);

        // Log records drain through an async queue — flush before reading
        // the captured text so every boot record has reached the transport.
        await flushTestLogger();

        return { application: application, output: capturedText };
    }
    finally
    {
        // eslint-disable-next-line no-console
        console.log = originalConsoleLog;
        // eslint-disable-next-line no-console
        console.error = originalConsoleError;
    }
}

describe("bootForCommand — console boot-logging policy over a real boot", () => {
    test("a one-shot command boot keeps the INFO/DEBUG boot narrative off the terminal", async () => {
        const { output } = await bootCapturingOutput(["ledger:record", "42"]);

        expect(output).not.toContain("Initialising application");
        expect(output).not.toContain("Application boot process started");
        expect(output).not.toContain("[SystemKernel]");
    });

    test("-v restores the INFO narrative while DEBUG stays suppressed", async () => {
        const { output } = await bootCapturingOutput(["ledger:record", "42", "-v"]);

        expect(output).toContain("Initialising application...");
        expect(output).toContain("Application boot process started...");
        expect(output).toContain("INFO");
        expect(output).not.toContain("DEBUG");
    });

    test("a serve boot keeps the full narrative — the fixture's debug level flows through unfloored", async () => {
        const { output } = await bootCapturingOutput(["serve"]);

        expect(output).toContain("Initialising application...");
        expect(output).toContain("[SystemKernel]");
        expect(output).toContain("DEBUG");
    });

    test("bootForCommand is a real boot — the app dispatches commands afterwards and refuses a second boot", async () => {
        const { application } = await bootCapturingOutput(["list"]);

        const exitCode = await application.handleCommand(["list"]);

        expect(exitCode).toBe(0);
        await expect(application.bootForCommand(["list"])).rejects.toThrow("already been booted");
    });
});
