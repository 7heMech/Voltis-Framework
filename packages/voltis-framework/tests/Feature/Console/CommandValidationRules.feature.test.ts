import { describe, expect, spyOn, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { type CapturedProcessOutput, ProcessStreamCapture } from "#voltis/modules/Testing/Internal/Console/ProcessStreamCapture";

/**
 * Named validation rules inside real console commands, end to end: a real
 * `Application.boot()` over `console-app` plus a `Transfers` module, then
 * dispatch through `app.handleCommand()`.
 *
 * Regression: rules resolved without the request store even inside a
 * command's invocation, so a request-scoped service a rule's constructor
 * took was a fresh, empty instance instead of the invocation's own.
 *
 * What only this tier proves: the rule class's constructor metadata comes
 * from the real AST scan, the rule registry and resolver are the ones
 * `ValidationFrameworkModule` wires at boot, and the request scope is the
 * one the console kernel opens around the invocation. The fixture's
 * commands print how many checks their own `TransferBudget` holds, and
 * the rule records each check on the budget it was given — so the count
 * on stdout says whether the two were handed the same instance.
 */
const SCENARIO_NAME = "console-rule-scope";

const TRANSFERS_MODULE_FILES: readonly string[] = [
    "modules/Transfers/TransfersModule.ts",
    "modules/Transfers/Application/Services/TransferBudget.ts",
    "modules/Transfers/Infrastructure/Validation/Rules/DailyLimitRule.ts",
    "modules/Transfers/Interface/Commands/SendTransferCommand.ts",
    "modules/Transfers/Interface/Commands/SendTransferFramelessCommand.ts",
];

/**
 * Compose `console-app` plus the `Transfers` module and boot it. The
 * pre-config boot lines log through the framework's default console
 * logger, so console.log is muted for the boot to keep test output
 * readable.
 */
async function bootRuleScopeApp(): Promise<FeatureApp>
{
    const applicationRoot = await FeatureFixtureComposer.compose(
        "console-app",
        Object.fromEntries(TRANSFERS_MODULE_FILES.map((appRelativePath) => [
            appRelativePath,
            { copyFrom: FeatureFixtureComposer.overridePath(SCENARIO_NAME, appRelativePath) },
        ]))
    );
    const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

    try
    {
        return await FeatureApp.boot(applicationRoot);
    }
    finally
    {
        consoleLogSpy.mockRestore();
    }
}

function dispatch(featureApp: FeatureApp, argumentVector: readonly string[]): Promise<CapturedProcessOutput<number>>
{
    return ProcessStreamCapture.during(() => featureApp.app.handleCommand(argumentVector));
}

describe("Validation rules in console commands (feature)", () => {
    FeatureTestHarness.installIsolation({
        envVars: ["APP_NAME", "APP_HOSTNAME", "APP_PORT", "APP_KEY", "APP_PREVIOUS_KEYS"],
    });

    test("a named rule's request-scoped dependency is the invocation's own instance — the one the command was built with", async () => {
        const featureApp = await bootRuleScopeApp();

        const outcome = await dispatch(featureApp, ["transfers:send", "200"]);

        expect(outcome.result).toBe(0);
        expect(outcome.stdout).toContain("checks on the command's budget: 1");
        expect(outcome.stderr).toBe("");
    });

    test("each invocation gets a fresh instance — a second dispatch never sees the first one's check", async () => {
        const featureApp = await bootRuleScopeApp();

        const firstOutcome = await dispatch(featureApp, ["transfers:send", "200"]);
        const secondOutcome = await dispatch(featureApp, ["transfers:send", "300"]);

        expect(firstOutcome.stdout).toContain("checks on the command's budget: 1");
        expect(secondOutcome.stdout).toContain("checks on the command's budget: 1");
    });

    test("the rule's verdict gates the command — an amount over the limit exits 2 with the rule's message, and handle() never runs", async () => {
        const featureApp = await bootRuleScopeApp();

        const outcome = await dispatch(featureApp, ["transfers:send", "900"]);

        // Exit 2 also comes from an argv parse issue; the "Invalid input:"
        // render and the rule's own message pin the validation layer.
        expect(outcome.result).toBe(2);
        expect(outcome.stderr).toContain("Invalid input:");
        expect(outcome.stderr).toContain("exceeds the daily limit");
        expect(outcome.stdout).not.toContain("checks on the command's budget");
    });

    test("a command that opts out of the request scope has no invocation store — the rule and the command each get an instance of their own", async () => {
        const featureApp = await bootRuleScopeApp();

        const outcome = await dispatch(featureApp, ["transfers:send-frameless", "200"]);

        expect(outcome.result).toBe(0);
        expect(outcome.stdout).toContain("checks on the command's budget: 0");
    });
});
