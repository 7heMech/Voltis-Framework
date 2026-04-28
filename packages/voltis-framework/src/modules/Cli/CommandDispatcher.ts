import { BuildCommand } from "@voltis/modules/Cli/Commands/BuildCommand";
import { CompileCommand } from "@voltis/modules/Cli/Commands/CompileCommand";

export type CommandDispatcherOptions = {
    readonly currentWorkingDirectory: string;
    readonly argumentVector: readonly string[];
};

const defaultEntryRelativePath = "main.ts";
const defaultOutputDirectory = "dist";

const usageText = [
    "Usage: voltis <command> [options]",
    "",
    "Commands:",
    "  compile                       Generate dependency-map.json + class-registry.generated.ts",
    "                                under storage/framework/cache/.",
    "",
    "  build [options]               Compile artefacts and bundle the application for production.",
    "    --minify                    Minify the output bundle.",
    "    --compile                   Produce a single self-contained executable (experimental).",
    "    --outdir <dir>              Output directory (default: dist).",
    "",
].join("\n");

/**
 * Plain-functions argv parser + command router.
 *
 * Intentionally minimal: it does not validate argument ordering, support short
 * flags, or pretty-print errors. Once the planned Console module lands, both
 * `compile` and `build` will be re-exposed through the framework's structured
 * console-command API and this dispatcher will become a thin shim that hands
 * argv to the console kernel.
 */
export class CommandDispatcher
{
    public async dispatch(commandDispatcherOptions: CommandDispatcherOptions): Promise<number>
    {
        const argumentVector = commandDispatcherOptions.argumentVector;
        const subcommandName = argumentVector[0];

        if (subcommandName === undefined || subcommandName === "--help" || subcommandName === "-h")
        {
            console.log(usageText);
            return subcommandName === undefined ? 1 : 0;
        }

        try
        {
            if (subcommandName === "compile")
            {
                await this.dispatchCompileCommand(commandDispatcherOptions);
                return 0;
            }

            if (subcommandName === "build")
            {
                await this.dispatchBuildCommand(commandDispatcherOptions);
                return 0;
            }

            console.error(`Unknown command: '${subcommandName}'.\n`);
            console.error(usageText);
            return 1;
        }
        catch (error)
        {
            console.error("");
            console.error(`[voltis] Command failed: ${this.describeError(error)}`);
            return 1;
        }
    }

    private async dispatchCompileCommand(commandDispatcherOptions: CommandDispatcherOptions): Promise<void>
    {
        const compileCommand = new CompileCommand();
        await compileCommand.run({
            basePath: commandDispatcherOptions.currentWorkingDirectory,
        });
    }

    private async dispatchBuildCommand(commandDispatcherOptions: CommandDispatcherOptions): Promise<void>
    {
        const buildArguments = commandDispatcherOptions.argumentVector.slice(1);
        const parsedFlags = this.parseBuildFlags(buildArguments);
        const buildCommand = new BuildCommand();

        await buildCommand.run({
            basePath: commandDispatcherOptions.currentWorkingDirectory,
            outputDirectory: parsedFlags.outputDirectory,
            entryRelativePath: defaultEntryRelativePath,
            minify: parsedFlags.minify,
            compileExecutable: parsedFlags.compileExecutable,
        });
    }

    private parseBuildFlags(buildArguments: readonly string[]): {
        readonly outputDirectory: string;
        readonly minify: boolean;
        readonly compileExecutable: boolean;
    }
    {
        let outputDirectory: string = defaultOutputDirectory;
        let minify = false;
        let compileExecutable = false;

        for (let argumentIndex = 0; argumentIndex < buildArguments.length; argumentIndex += 1)
        {
            const currentArgument = buildArguments[argumentIndex];

            if (currentArgument === "--minify")
            {
                minify = true;
                continue;
            }

            if (currentArgument === "--compile")
            {
                compileExecutable = true;
                continue;
            }

            if (currentArgument === "--outdir")
            {
                const nextArgument = buildArguments[argumentIndex + 1];

                if (nextArgument === undefined)
                {
                    throw new Error("--outdir requires a directory path argument.");
                }

                outputDirectory = nextArgument;
                argumentIndex += 1;
                continue;
            }

            // Permit `--outdir=value` form too — it's the convention most other
            // build CLIs support and trips up users when missing.
            if (currentArgument !== undefined && currentArgument.startsWith("--outdir="))
            {
                outputDirectory = currentArgument.slice("--outdir=".length);
                continue;
            }

            throw new Error(`Unknown build argument: '${currentArgument}'.`);
        }

        return {
            outputDirectory: this.resolveOutputDirectory(outputDirectory),
            minify: minify,
            compileExecutable: compileExecutable,
        };
    }

    private resolveOutputDirectory(outputDirectory: string): string
    {
        // Defer absolute-path conversion to the build command itself so the
        // dispatcher remains a pure argv-to-options translator. Tests that
        // assert dispatcher behaviour only need to check the parsed string.
        return outputDirectory;
    }

    private describeError(error: unknown): string
    {
        if (error instanceof Error)
        {
            return error.message;
        }

        return String(error);
    }
}
