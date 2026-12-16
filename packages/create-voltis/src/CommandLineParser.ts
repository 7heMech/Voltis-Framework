import type { CommandLineRequest } from "./Types/CommandLineRequest";

/**
 * Reads the command line `create-voltis` is run with: at most one project
 * name, and the options `--no-install`, `--voltis <value>` (or
 * `--voltis=<value>`), `--help` and `--version`. Anything else is refused,
 * so a mistyped option is never taken for a project's name.
 */
export class CommandLineParser
{
    private static readonly VOLTIS_OPTION: string = "--voltis";

    public static parse(commandLineArguments: readonly string[]): CommandLineRequest
    {
        let projectName: string | null = null;
        let shouldInstall = true;
        let voltisSource: string | null = null;

        for (let argumentIndex = 0; argumentIndex < commandLineArguments.length; argumentIndex++)
        {
            const argument = commandLineArguments[argumentIndex] ?? "";

            if (argument === "--help" || argument === "-h")
            {
                return { kind: "help" };
            }

            if (argument === "--version" || argument === "-v")
            {
                return { kind: "version" };
            }

            if (argument === "--no-install")
            {
                shouldInstall = false;
                continue;
            }

            if (argument === CommandLineParser.VOLTIS_OPTION || argument.startsWith(`${CommandLineParser.VOLTIS_OPTION}=`))
            {
                const optionValue = argument === CommandLineParser.VOLTIS_OPTION
                    ? commandLineArguments[++argumentIndex]
                    : argument.slice(CommandLineParser.VOLTIS_OPTION.length + 1);

                if (optionValue === undefined || optionValue === "")
                {
                    return CommandLineParser.refuse("--voltis needs a value: a version of voltis, or the path of a packed voltis file.");
                }

                if (voltisSource !== null)
                {
                    return CommandLineParser.refuse("--voltis was given more than once.");
                }

                voltisSource = optionValue;
                continue;
            }

            if (argument.startsWith("-"))
            {
                return CommandLineParser.refuse(`'${argument}' is not an option of this command. Run it with --help to see its options.`);
            }

            if (projectName !== null)
            {
                return CommandLineParser.refuse(`One project name can be given, and two were: '${projectName}' and '${argument}'.`);
            }

            projectName = argument;
        }

        return { kind: "create", projectName, shouldInstall, voltisSource };
    }

    private static refuse(reason: string): CommandLineRequest
    {
        return { kind: "refused", reason };
    }
}
