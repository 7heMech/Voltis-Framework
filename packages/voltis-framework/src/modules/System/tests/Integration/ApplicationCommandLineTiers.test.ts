import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { Application } from "#voltis/modules/System/Application";
import { ProcessStreamCapture } from "#voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Which commands the app's own entry boots the app for. `main.ts` and the
 * compiled bundle run every command through `runFromCommandLine()`, and an
 * operator reaches for `bun main.ts queue:stop` (or the bundle's) exactly
 * when a deploy has broken the app: a control command that booted first
 * would fail on the broken config and leave the workers it was meant to
 * stop running. So the framework's bootless commands dispatch before
 * anything boots, as `bun voltis` dispatches them, while every other
 * command still boots the app.
 *
 * Each case runs in a temp app root holding the two markers the control
 * commands require (`package.json`, `bootstrap/App.ts`) and nothing else:
 * no `config/` and no `env.schema.ts`, so a boot fails at its config. The
 * output is read where the console writes it: the process streams, and
 * `console.error`, which the fatal boot banner is written through.
 */

const FATAL_BOOT_BANNER: string = "Fatal error during application boot";

/** An application that counts how often the entry asked it to boot for a command. */
class BootCountingApplication extends Application
{
    public bootForCommandCallCount: number = 0;

    public override async bootForCommand(argumentVector: readonly string[]): Promise<void>
    {
        this.bootForCommandCallCount += 1;

        await super.bootForCommand(argumentVector);
    }
}

/** What one run of the entry returned and wrote. */
type EntryRun = {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    /** Everything written through `console.error`, one call per line. */
    readonly consoleErrors: string;
};

let appRoot: string;

async function writeAppFile(relativePath: string, contents: string): Promise<void>
{
    const absolutePath = joinPath(appRoot, relativePath);

    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** Runs `argumentVector` through the entry, capturing everything it writes. */
async function runEntry(application: Application, argumentVector: readonly string[]): Promise<EntryRun>
{
    const consoleErrorSpy = spyOn(console, "error").mockImplementation((): void => {});

    try
    {
        const captured = await ProcessStreamCapture.during(async () => await application.runFromCommandLine(argumentVector));

        return {
            exitCode: captured.result,
            stdout: captured.stdout,
            stderr: captured.stderr,
            consoleErrors: consoleErrorSpy.mock.calls.map((call) => call.map(String).join(" ")).join("\n"),
        };
    }
    finally
    {
        consoleErrorSpy.mockRestore();
    }
}

describe("Application.runFromCommandLine — which commands boot the app", () =>
{
    beforeEach(async () =>
    {
        appRoot = await mkdtemp(joinPath(tmpdir(), "voltis-command-line-tiers-"));

        await writeAppFile("package.json", "{ \"name\": \"command-line-tiers-app\" }\n");
        await writeAppFile("bootstrap/App.ts", "export {};\n");
    });

    afterEach(async () =>
    {
        resetFrameworkGlobals();
        await rm(appRoot, { recursive: true, force: true });
    });

    // Regression: the entry booted the app for every command but the
    // supervisor's, so `bun main.ts queue:status` and `queue:stop` failed on
    // a config that no longer loaded instead of reaching the workers.
    test("regression: queue:status, a bootless control command, runs with nothing booted, and reports on the workers though the app's config cannot load", async () =>
    {
        const application = new BootCountingApplication({ basePath: appRoot });

        const run = await runEntry(application, ["queue:status", "--no-ansi"]);

        expect(application.bootForCommandCallCount).toBe(0);
        expect(run.stdout).toContain("Queue workers are not running.");
        // queue:status's own exit code for workers that are not running.
        expect(run.exitCode).toBe(ExitCode.Failure);
        expect(run.consoleErrors).not.toContain(FATAL_BOOT_BANNER);
    });

    test("a global flag before the command name does not hide it, so the command is still found and runs bootless, as bun voltis finds it", async () =>
    {
        const application = new BootCountingApplication({ basePath: appRoot });

        const run = await runEntry(application, ["--no-ansi", "queue:status"]);

        expect(application.bootForCommandCallCount).toBe(0);
        expect(run.stdout).toContain("Queue workers are not running.");
        expect(run.consoleErrors).not.toContain(FATAL_BOOT_BANNER);
    });

    test("queue:start refuses a bad option from the entry with nothing booted, the supervisor's own --supervise run included, exiting 2", async () =>
    {
        for (const argumentVector of [["queue:start", "--workers=0"], ["queue:start", "--supervise", "--workers=0"]])
        {
            const application = new BootCountingApplication({ basePath: appRoot });

            const run = await runEntry(application, argumentVector);

            expect(application.bootForCommandCallCount).toBe(0);
            expect(run.exitCode).toBe(ExitCode.Invalid);
            expect(run.stderr).toContain("--workers must be a whole number of at least 1, got '0'.");
            expect(run.consoleErrors).not.toContain(FATAL_BOOT_BANNER);

            resetFrameworkGlobals();
        }
    });

    test("an application-tier command, queue:failed, still boots the app first, so the config that cannot load fails the run with the fatal boot banner", async () =>
    {
        const application = new BootCountingApplication({ basePath: appRoot });

        const run = await runEntry(application, ["queue:failed", "--no-ansi"]);

        expect(application.bootForCommandCallCount).toBe(1);
        expect(run.exitCode).toBe(ExitCode.Failure);
        expect(run.consoleErrors).toContain(FATAL_BOOT_BANNER);
    });

    test("a bootless command's name later in the argv is an argument, not the command, so the application-tier command before it still boots", async () =>
    {
        const application = new BootCountingApplication({ basePath: appRoot });

        const run = await runEntry(application, ["queue:failed", "queue:status"]);

        expect(application.bootForCommandCallCount).toBe(1);
        expect(run.consoleErrors).toContain(FATAL_BOOT_BANNER);
        expect(run.stdout).not.toContain("Queue workers are not running.");
    });
});
