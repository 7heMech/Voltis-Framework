import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { Command } from "@voltis/modules/Console/Command";
import { DevCommand } from "@voltis/modules/Console/Commands/DevCommand";
import { DevelopmentSupervisor } from "@voltis/modules/Console/Development/DevelopmentSupervisor";
import type { DevelopmentSupervisorOptions } from "@voltis/modules/Console/Development/Types/DevelopmentSupervisorOptions";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import type { CommandRunOutcome } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { ViteProject } from "@voltis/modules/View/Vite/ViteProject";

/**
 * `voltis dev` checks what it can before it starts anything: a
 * `--vite-port` that is not a port, a folder that is not a Voltis
 * application, an application with no `main.ts` to run, and an
 * application with a Vite config and no `vite` installed are each
 * refused, with nothing started. What it then hands the supervisor is
 * pinned here: the entry, and Vite's command line with the port it was
 * given. The supervisor itself is stopped as it starts, its own rules
 * are pinned in its suite.
 */

const STAND_IN_VITE_PACKAGE = JSON.stringify({ name: "vite", version: "0.0.0-test" });

describe("voltis dev", () =>
{
    let applicationRoot: string;
    let captured: CapturedConsoleStreams;
    let supervisorOptions: DevelopmentSupervisorOptions | null;
    let supervisorSpy: ReturnType<typeof spyOn>;

    beforeEach(() =>
    {
        applicationRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-dev-command-")));
        captured = CapturedConsoleStreams.create();
        supervisorOptions = null;
        supervisorSpy = spyOn(DevelopmentSupervisor.prototype, "run").mockImplementation(async function (this: DevelopmentSupervisor): Promise<number>
        {
            supervisorOptions = (this as unknown as { readonly options: DevelopmentSupervisorOptions }).options;

            return 0;
        });
        writeAppFile("package.json", "{}");
        writeAppFile("bootstrap/App.ts");
        writeAppFile("main.ts");
        mkdirSync(joinPath(applicationRoot, "node_modules"));
    });

    afterEach(() =>
    {
        supervisorSpy.mockRestore();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function writeAppFile(relativePath: string, content: string = "export {};\n"): string
    {
        const absolutePath = joinPath(applicationRoot, relativePath);

        mkdirSync(dirnamePath(absolutePath), { recursive: true });
        writeFileSync(absolutePath, content, "utf-8");

        return absolutePath;
    }

    function installStandInVite(): string
    {
        writeAppFile("node_modules/vite/package.json", STAND_IN_VITE_PACKAGE);

        return writeAppFile("node_modules/vite/bin/vite.js", "");
    }

    async function runDev(vitePort?: string): Promise<CommandRunOutcome>
    {
        const command = new DevCommand();

        return await CommandTestRunner.run({
            command: command,
            commandName: "dev",
            signature: DevCommand.signature,
            values: vitePort === undefined ? {} : { "vite-port": vitePort },
            application: null,
            basePath: applicationRoot,
            io: new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams),
            handle: async (input) => await command.handle(input),
        });
    }

    function failureMessageOf(outcome: CommandRunOutcome): string
    {
        if (outcome.outcome !== "failed")
        {
            throw new Error("The command was expected to fail.");
        }

        return outcome.failure.message;
    }

    describe("--vite-port", () =>
    {
        test.each([
            ["zero", "0"],
            ["past the highest port", "65536"],
            ["far past it", "99999999"],
            ["negative", "-1"],
            ["written with a leading zero", "05173"],
            ["a decimal", "5173.0"],
            ["an exponent", "5e3"],
            ["a word", "vite"],
            ["empty", ""],
            ["with a space before it", " 5173"],
            ["in full-width digits", "\uff15\uff11\uff17\uff13"],
        ])("a value %s is refused before anything starts, as input the command was given wrongly", async (_label, rawValue) =>
        {
            const outcome = await runDev(rawValue);

            expect(failureMessageOf(outcome)).toBe(`--vite-port must be a port, a whole number from 1 to 65535, got '${rawValue}'.`);
            expect(outcome.outcome === "failed" ? outcome.failure.exitCode : null).toBe(Command.INVALID);
            expect(supervisorSpy).not.toHaveBeenCalled();
        });

        test("a value holding an escape sequence is shown with its control characters removed", async () =>
        {
            const outcome = await runDev("51\u001b[2J73");

            expect(failureMessageOf(outcome)).toBe("--vite-port must be a port, a whole number from 1 to 65535, got '51[2J73'.");
        });

        test.each(["1", "5183", "65535"])("%s is a port, passed to Vite as --port", async (rawValue) =>
        {
            const viteScript = installStandInVite();

            writeAppFile("vite.config.ts");

            expect(await runDev(rawValue)).toEqual({ outcome: "exited", exitCode: 0 });
            expect(supervisorOptions?.viteCommandLine).toEqual([process.execPath, viteScript, "--clearScreen", "false", "--port", rawValue]);
        });

        test("with no --vite-port, Vite is given no port and its config decides", async () =>
        {
            const viteScript = installStandInVite();

            writeAppFile("vite.config.ts");
            await runDev();

            expect(supervisorOptions?.viteCommandLine).toEqual([process.execPath, viteScript, "--clearScreen", "false"]);
        });
    });

    describe("what it hands the supervisor", () =>
    {
        test("the application's root and its main.ts", async () =>
        {
            await runDev();

            expect(supervisorOptions?.basePath).toBe(applicationRoot);
            expect(supervisorOptions?.entryPath).toBe(joinPath(applicationRoot, "main.ts"));
        });

        test("an application with no Vite config runs the server alone, and says so", async () =>
        {
            expect(await runDev()).toEqual({ outcome: "exited", exitCode: 0 });
            expect(supervisorOptions?.viteCommandLine).toBeNull();
            expect(captured.stdout()).toContain(
                "No Vite config file (vite.config.ts) in the application's root, so there is no front end to serve: the server runs alone."
            );
            expect(captured.stdout()).not.toContain("--vite-port is not used");
        });

        test("--vite-port given to an application with no Vite config is said to have nothing to apply to", async () =>
        {
            await runDev("5183");

            expect(captured.stdout()).toContain("--vite-port is not used: there is no Vite development server to give it to.");
        });

        test("the supervisor's exit code is the command's", async () =>
        {
            supervisorSpy.mockImplementation(async () => 1);

            expect(await runDev()).toEqual({ outcome: "exited", exitCode: 1 });
        });
    });

    describe("what is refused before anything starts", () =>
    {
        test("a folder that is not a Voltis application", async () =>
        {
            rmSync(joinPath(applicationRoot, "bootstrap"), { recursive: true, force: true });

            const failure = await FailureCapture.rejection(async () => await runDev(), NotAVoltisAppRootError);

            expect(failure.code).toBe("not-a-voltis-app-root");
            expect(supervisorSpy).not.toHaveBeenCalled();
        });

        test("an application with no main.ts, as on a host that holds only a production bundle", async () =>
        {
            rmSync(joinPath(applicationRoot, "main.ts"));

            expect(failureMessageOf(await runDev())).toBe(
                `'${joinPath(applicationRoot, "main.ts")}' is not a file. 'voltis dev' runs the application from its source, so it needs the ` +
                "application's entry file. To run a production bundle, use 'bun dist/main.compiled.js' or 'bun voltis server:start --dist'."
            );
            expect(supervisorSpy).not.toHaveBeenCalled();
        });

        test("a main.ts that is a folder", async () =>
        {
            rmSync(joinPath(applicationRoot, "main.ts"));
            mkdirSync(joinPath(applicationRoot, "main.ts"));

            expect(failureMessageOf(await runDev())).toContain("is not a file.");
        });

        test("an application with a Vite config and no vite installed, with the sentence build gives", async () =>
        {
            const configFile = writeAppFile("vite.config.ts");

            expect(failureMessageOf(await runDev())).toBe(
                `The application has a Vite config file ('${configFile}'), ${ViteProject.NOT_INSTALLED_ADVICE}`
            );
            expect(supervisorSpy).not.toHaveBeenCalled();
        });

        test("a path in a refusal is shown with its control characters removed", async () =>
        {
            const hostileRoot = joinPath(applicationRoot, "shop\u001b[2J");

            for (const relativePath of ["package.json", "bootstrap/App.ts", "vite.config.ts"])
            {
                mkdirSync(dirnamePath(joinPath(hostileRoot, relativePath)), { recursive: true });
                writeFileSync(joinPath(hostileRoot, relativePath), "{}", "utf-8");
            }

            mkdirSync(joinPath(hostileRoot, "node_modules"));

            const command = new DevCommand();
            const outcome = await CommandTestRunner.run({
                command: command,
                commandName: "dev",
                signature: DevCommand.signature,
                values: {},
                application: null,
                basePath: hostileRoot,
                io: new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams),
                handle: async (input) => await command.handle(input),
            });

            expect(failureMessageOf(outcome)).not.toContain("\u001b");
            expect(failureMessageOf(outcome)).toContain(`'${joinPath(applicationRoot, "shop[2J", "main.ts")}' is not a file.`);
        });
    });

    test("the not-installed refusal's config path is shown with its control characters removed", async () =>
    {
        const hostileRoot = joinPath(applicationRoot, "shop\u001b]0;owned\u0007");

        for (const relativePath of ["package.json", "bootstrap/App.ts", "main.ts", "vite.config.ts"])
        {
            mkdirSync(dirnamePath(joinPath(hostileRoot, relativePath)), { recursive: true });
            writeFileSync(joinPath(hostileRoot, relativePath), "{}", "utf-8");
        }

        mkdirSync(joinPath(hostileRoot, "node_modules"));

        const command = new DevCommand();
        const outcome = await CommandTestRunner.run({
            command: command,
            commandName: "dev",
            signature: DevCommand.signature,
            values: {},
            application: null,
            basePath: hostileRoot,
            io: new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams),
            handle: async (input) => await command.handle(input),
        });

        expect(failureMessageOf(outcome)).toBe(
            `The application has a Vite config file ('${joinPath(applicationRoot, "shop]0;owned", "vite.config.ts")}'), ${ViteProject.NOT_INSTALLED_ADVICE}`
        );
    });

    test("runs outside any request scope, since the supervisor runs for as long as its process does", () =>
    {
        expect(DevCommand.runsInRequestScope).toBe(false);
    });
});
