import packageDefinition from "../../../package.json" with { type: "json" };

import { join as joinPath } from "node:path";
import { pathToFileURL } from "node:url";

import { defaultConsoleConfig } from "#voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleKernel } from "#voltis/modules/Console/ConsoleKernel";
import { ConsoleEnvironmentPolicy } from "#voltis/modules/Console/Invocation/ConsoleEnvironmentPolicy";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import type { CommandManifest } from "#voltis/modules/Console/Manifest/CommandManifest";
import { CommandManifestCompiler } from "#voltis/modules/Console/Manifest/CommandManifestCompiler";
import type { GlobalFlagSet } from "#voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { GlobalFlagExtractor } from "#voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { FrameworkCommandRegistry } from "#voltis/modules/Console/Registry/FrameworkCommandRegistry";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { SourcePositionFrame } from "#voltis/modules/System/SourcePositionFrame";
import { LeaseThread } from "#voltis/modules/Queue/Worker/LeaseThread";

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
    /**
     * The graceful-shutdown sequence — the bootstrap awaits settlement
     * only, so the report's shape stays the app's own business (the
     * imported app may even be another framework copy's `Application`).
     */
    shutdown(): Promise<unknown>;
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
        // A queue worker started from `voltis queue:work` re-enters this
        // entry for its lease thread, with no argv of its own, so the
        // thread hands over here before anything is listed or booted. Its
        // exit code, once the thread has finished, ends the thread through
        // the entry's own process.exit().
        if (LeaseThread.isCurrentThread())
        {
            return await LeaseThread.serve();
        }

        const extraction = new GlobalFlagExtractor().extract(options.argumentVector);

        if (extraction.flags.version)
        {
            const io = this.createIo(extraction.flags);

            io.line(`voltis ${packageDefinition.version} (bun ${Bun.version})`);

            return ExitCode.Success;
        }

        const frameworkCommandRegistry = FrameworkCommandRegistry.standard();
        const commandName = extraction.remainingArgv[0];

        // Bootless framework commands dispatch before any project or
        // manifest work: they are the recovery tier — build and the key
        // commands must work precisely when the app or a userland
        // command declaration is broken — and they never consult the
        // manifest.
        if (frameworkCommandRegistry.isBootlessInvocation(options.argumentVector))
        {
            return this.runBootlessKernel(options, frameworkCommandRegistry, null);
        }

        const isVoltisProject = await this.isVoltisProject(options.currentWorkingDirectory);
        const isBareInvocation = commandName === undefined || commandName === "list";
        const consultsManifest = isBareInvocation || extraction.flags.help;

        // The bare/list view and --help are the only bootless paths that
        // consult the manifest (list shows userland commands; help
        // renders manifest grammar). Outside a project there is no
        // manifest and everything stays on the bootless kernel.
        if (consultsManifest || isVoltisProject === false)
        {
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

                    io.error(ControlCharacterSanitiser.sanitiseMultiline(
                        ThrownValueDescriber.messageOf(manifestError)
                    ));

                    return ExitCode.Failure;
                }
            }

            return this.runBootlessKernel(options, frameworkCommandRegistry, commandManifest);
        }

        return this.runOnBootedApplication(options, extraction.flags);
    }

    /**
     * Construct and dispatch on the bootless kernel — no config tree,
     * no container, no application. The manifest is present only for
     * the bare/list/help views; bootless commands never consult it.
     */
    private runBootlessKernel(
        options: ConsoleBootstrapOptions,
        frameworkCommandRegistry: FrameworkCommandRegistry,
        commandManifest: CommandManifest | null
    ): Promise<number>
    {
        const kernel = new ConsoleKernel({
            basePath: options.currentWorkingDirectory,
            frameworkCommandRegistry: frameworkCommandRegistry,
            consoleConfig: defaultConsoleConfig,
            ...(commandManifest === null ? {} : { commandManifest: commandManifest }),
        });

        return kernel.handle(options.argumentVector);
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
            const failure = ControlCharacterSanitiser.sanitiseMultiline(
                `Failed to load '${appBootstrapPath}': ` +
                (ThrownValueDescriber.messageOf(importError))
            );

            // A file Bun could not parse or compile names no file in its
            // message, so the place it points at follows, already
            // sanitised for the terminal.
            const sourceFrameLines = SourcePositionFrame.linesFor(importError);

            io.error(sourceFrameLines === null ? failure : [failure, "", ...sourceFrameLines].join("\n"));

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

        let exitCode: number;

        try
        {
            exitCode = await application.handleCommand(options.argumentVector);
        }
        catch (dispatchSetupError)
        {
            // The kernel guards its own dispatch pipeline, so a throw
            // landing here failed before the runtime kernel existed — a
            // command-manifest authoring error or a duplicate explicit
            // registration. Render the curated message, not a raw stack.
            const io = this.createIo(flags);

            io.error(ControlCharacterSanitiser.sanitiseMultiline(
                ThrownValueDescriber.messageOf(dispatchSetupError)
            ));

            exitCode = ExitCode.Failure;
        }

        // One-shot commands settle above (`serve` never does — its signal
        // handlers own teardown and process exit, so this line is
        // unreachable for a serving process). Run the graceful shutdown
        // before handing the exit code back: module shutdown() hooks fire
        // (database pools drain), transports close, and the entry's
        // process.exit() becomes a backstop rather than the thing that
        // severs live sockets.
        try
        {
            await application.shutdown();
        }
        catch (shutdownError)
        {
            // The coordinator has already logged the failing step; the
            // render here names the teardown failure on the terminal, and
            // the run exits non-zero per the shutdown contract (0 on
            // resolution, 1 on rejection) even when the command itself
            // succeeded — a command that cannot tear down cleanly is not a
            // clean run.
            const io = this.createIo(flags);

            io.error(ControlCharacterSanitiser.sanitiseMultiline(
                ThrownValueDescriber.messageOf(shutdownError)
            ));

            return ExitCode.Failure;
        }

        return exitCode;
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
