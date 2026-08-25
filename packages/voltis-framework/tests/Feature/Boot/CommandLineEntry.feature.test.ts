import { describe, expect, spyOn, test } from "bun:test";
import { Application } from "@voltis/modules/System/main";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * The consolidated process entry: `runFromCommandLine()` owns the whole
 * boot → dispatch → graceful-shutdown sequence and returns the exit
 * code, so a userland `main.ts` is one call and the sequence's ordering
 * and failure semantics ship as framework updates. These cases pin that
 * ordering through the assembled public surface — most load-bearing of
 * all: the shutdown runs on the dispatch-FAILURE path too, so a failed
 * command still drains pools and flushes the transports carrying its
 * own failure lines.
 */

FeatureTestHarness.installIsolation();

/** Records whether a full graceful shutdown genuinely ran to completion. */
function attachShutdownProbe(application: Application): { hasFinished: () => boolean }
{
    let shutdownFinished = false;

    application.onShutdownProgress({
        shutdownStarted: function (): void {},
        drainProgress: function (): void {},
        stepFinished: function (): void {},
        shutdownFinished: function (): void
        {
            shutdownFinished = true;
        },
        forcedExit: function (): void {},
    });

    return { hasFinished: (): boolean => shutdownFinished };
}

function minimalAppPath(): string
{
    return FeatureTestHarness.fixturePath("minimal-app");
}

describe("runFromCommandLine — the consolidated entry sequence", () => {
    test("an unknown command runs the whole assembled sequence: dispatch fails loud, the graceful shutdown still runs, and the exit code is Failure", async () => {
        const application = new Application({ basePath: minimalAppPath() });
        FeatureApp.adopt(application, "minimal-app");
        const shutdownProbe = attachShutdownProbe(application);

        const exitCode = await application.runFromCommandLine(["definitely:not-a-command"]);

        expect(exitCode).toBe(ExitCode.Failure);
        expect(shutdownProbe.hasFinished()).toBe(true);
    });

    test("a one-shot command's own exit code passes through unchanged, with the graceful shutdown run after it", async () => {
        class RecordingDispatchApplication extends Application
        {
            public dispatchedArgumentVector: readonly string[] | null = null;

            public override async handleCommand(argumentVector: readonly string[]): Promise<number>
            {
                this.dispatchedArgumentVector = argumentVector;

                return 42;
            }
        }

        const application = new RecordingDispatchApplication({ basePath: minimalAppPath() });
        FeatureApp.adopt(application, "minimal-app");
        const shutdownProbe = attachShutdownProbe(application);

        const exitCode = await application.runFromCommandLine(["fixture:one-shot"]);

        expect(exitCode).toBe(42);
        expect(application.dispatchedArgumentVector).toEqual(["fixture:one-shot"]);
        expect(shutdownProbe.hasFinished()).toBe(true);
    });

    test("an EMPTY argv dispatches serve — the one-entry-for-every-channel default lives in the framework, not in main.ts", async () => {
        class RecordingDispatchApplication extends Application
        {
            public dispatchedArgumentVector: readonly string[] | null = null;

            public override async handleCommand(argumentVector: readonly string[]): Promise<number>
            {
                this.dispatchedArgumentVector = argumentVector;

                return 0;
            }
        }

        const application = new RecordingDispatchApplication({ basePath: minimalAppPath() });
        FeatureApp.adopt(application, "minimal-app");

        await application.runFromCommandLine([]);

        expect(application.dispatchedArgumentVector).toEqual(["serve"]);
    });

    test("a dispatch rejection after a successful boot prints a SANITISED message, the shutdown still runs, and the run exits Failure", async () => {
        class RejectingDispatchApplication extends Application
        {
            public override async handleCommand(_argumentVector: readonly string[]): Promise<number>
            {
                // The interpolated escape below is a raw ESC clear-screen sequence — the
                // render boundary must escape it, never echo it.
                throw new Error("the command manifest exploded \u001b[2J mid-render");
            }
        }

        const application = new RejectingDispatchApplication({ basePath: minimalAppPath() });
        FeatureApp.adopt(application, "minimal-app");
        const shutdownProbe = attachShutdownProbe(application);
        const consoleErrorSpy = spyOn(console, "error").mockImplementation((): void => {});

        try
        {
            const exitCode = await application.runFromCommandLine(["fixture:rejects"]);

            expect(exitCode).toBe(ExitCode.Failure);
            expect(shutdownProbe.hasFinished()).toBe(true);

            const renderedMessages = consoleErrorSpy.mock.calls.map((call) => String(call[0]));
            const dispatchRender = renderedMessages.find((message) => message.includes("the command manifest exploded"));
            expect(dispatchRender).toBeDefined();
            expect(dispatchRender).not.toContain("\u001b");
        }
        finally
        {
            consoleErrorSpy.mockRestore();
        }
    });

    test("a boot failure exits Failure with dispatch never attempted and no teardown of an app that never booted", async () => {
        class FailingBootApplication extends Application
        {
            public wasDispatchAttempted = false;

            public override async bootForCommand(_argumentVector: readonly string[]): Promise<void>
            {
                throw new Error("boot exploded before the container existed");
            }

            public override async handleCommand(_argumentVector: readonly string[]): Promise<number>
            {
                this.wasDispatchAttempted = true;

                return 0;
            }
        }

        const application = new FailingBootApplication({ basePath: minimalAppPath() });
        FeatureApp.adopt(application, "minimal-app");
        const shutdownProbe = attachShutdownProbe(application);

        const exitCode = await application.runFromCommandLine(["fixture:never-runs"]);

        expect(exitCode).toBe(ExitCode.Failure);
        expect(application.wasDispatchAttempted).toBe(false);
        expect(shutdownProbe.hasFinished()).toBe(false);
    });
});
