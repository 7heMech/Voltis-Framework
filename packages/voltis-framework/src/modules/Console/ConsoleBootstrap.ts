import packageDefinition from "../../../package.json" with { type: "json" };

import { join as joinPath } from "node:path";
import { pathToFileURL } from "node:url";

import { defaultConsoleConfig } from "@voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleKernel } from "@voltis/modules/Console/ConsoleKernel";
import { ConsoleEnvironmentPolicy } from "@voltis/modules/Console/Invocation/ConsoleEnvironmentPolicy";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { CommandManifest } from "@voltis/modules/Console/Manifest/CommandManifest";
import { CommandManifestCompiler } from "@voltis/modules/Console/Manifest/CommandManifestCompiler";
import type { GlobalFlagSet } from "@voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { GlobalFlagExtractor } from "@voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { FrameworkCommandRegistry } from "@voltis/modules/Console/Registry/FrameworkCommandRegistry";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

export type ConsoleBootstrapOptions = {
    readonly currentWorkingDirectory: string;
    readonly argumentVector: readonly string[];
};

/**
 * The structural surface the bootstrap needs from the userland app —
 * duck-typed rather than `instanceof` because `bootstrap/App.ts` is a
 * dynamically imported userland module.
 */
type BootableApplication = {
    bootForCommand(argumentVector: readonly string[]): Promise<void>;
    handleCommand(argumentVector: readonly string[]): Promise<number>;
};

/**
 * The process-entry orchestrator behind `bin/voltis.ts` — the only
 * class that knows about tiers and the working directory. It answers
 * `--version` directly, compiles the command manifest when the
 * working directory is a Voltis project (cache-backed; no app boot, no
 * config, no DI), then hands dispatch to a bootless `ConsoleKernel`
 * built from the framework command registry and the default console
 * config — which is why `voltis build` and `voltis compile` run in CI
 * with no `.env` at all.
 *
 * The application tier (booting the userland app for its own commands)
 * layers on top of this dispatch.
 */
export class ConsoleBootstrap
{
    public static readonly displayName: string = "ConsoleBootstrap";

    public async run(options: ConsoleBootstrapOptions): Promise<number>
    {
        const extraction = new GlobalFlagExtractor().extract(options.argumentVector);

        if (extraction.flags.version)
        {
            const io = this.createIo(extraction.flags);

            io.line(`voltis ${packageDefinition.version} (bun ${Bun.version})`);

            return ExitCode.Success;
        }

        const isVoltisProject = await this.isVoltisProject(options.currentWorkingDirectory);
        let commandManifest: CommandManifest | null = null;

        if (isVoltisProject)
        {
            try
            {
                commandManifest = await new CommandManifestCompiler().compile(options.currentWorkingDirectory);
            }
            catch (manifestError)
            {
                // Authoring errors in command declarations (non-literal
                // signatures, duplicate names) are the developer's to fix
                // — render them loud and stop rather than listing a
                // half-true command set.
                const io = this.createIo(extraction.flags);

                io.error(manifestError instanceof Error ? manifestError.message : String(manifestError));

                return ExitCode.Failure;
            }
        }

        const frameworkCommandRegistry = FrameworkCommandRegistry.standard();
        const commandName = extraction.remainingArgv[0];

        // Everything that must not (or need not) boot the app runs on the
        // bootless kernel: bootless-tier commands (build runs in CI with no
        // .env), the bare/list view, and --help (which renders from the
        // manifest grammar without loading anything).
        const isBareInvocation = commandName === undefined || commandName === "list";
        const isBootlessCommand = commandName !== undefined
            && frameworkCommandRegistry.findBootless(commandName) !== null;

        if (isBareInvocation || isBootlessCommand || extraction.flags.help || isVoltisProject === false)
        {
            const kernel = new ConsoleKernel({
                basePath: options.currentWorkingDirectory,
                frameworkCommandRegistry: frameworkCommandRegistry,
                consoleConfig: defaultConsoleConfig,
                ...(commandManifest === null ? {} : { commandManifest: commandManifest }),
            });

            return kernel.handle(options.argumentVector);
        }

        return this.runOnBootedApplication(options, extraction.flags);
    }

    /**
     * The application tier: dynamically imports the project's
     * `bootstrap/App.ts`, boots the app, and hands dispatch to
     * `Application.handleCommand()`. Dev-mode mechanism — production
     * deploys run commands through the argv-aware compiled bundle
     * instead.
     */
    private async runOnBootedApplication(
        options: ConsoleBootstrapOptions,
        flags: GlobalFlagSet
    ): Promise<number>
    {
        const appBootstrapPath = joinPath(options.currentWorkingDirectory, "bootstrap", "App.ts");
        let application: BootableApplication;

        try
        {
            const appModule: Record<string, unknown> = await import(pathToFileURL(appBootstrapPath).href);
            const createApplication = appModule.createApplication;

            if (typeof createApplication !== "function")
            {
                const io = this.createIo(flags);

                io.error(
                    `'${appBootstrapPath}' does not export a createApplication(basePath) function — ` +
                    "the console cannot construct your application. Compare the file against a fresh " +
                    "create-voltis app's bootstrap/App.ts."
                );

                return ExitCode.Failure;
            }

            application = createApplication(options.currentWorkingDirectory) as BootableApplication;
        }
        catch (importError)
        {
            const io = this.createIo(flags);

            io.error(
                `Failed to load '${appBootstrapPath}': ` +
                (importError instanceof Error ? importError.message : String(importError))
            );

            return ExitCode.Failure;
        }

        try
        {
            // bootForCommand caps the console log transport per the boot
            // logging policy (full narrative for serve, warnings-only for
            // one-shot commands unless -v/-vv raises it).
            await application.bootForCommand(options.argumentVector);
        }
        catch
        {
            // Application.boot() already printed the fatal-boot banner via
            // FatalBootErrorReporter — a second render here would only
            // duplicate it.
            return ExitCode.Failure;
        }

        return application.handleCommand(options.argumentVector);
    }

    private async isVoltisProject(currentWorkingDirectory: string): Promise<boolean>
    {
        return Bun.file(joinPath(currentWorkingDirectory, "bootstrap", "App.ts")).exists();
    }

    private createIo(flags: GlobalFlagSet): ConsoleIo
    {
        const preferences = new ConsoleEnvironmentPolicy().resolve(flags, null);

        return new ConsoleIo(preferences);
    }
}
