import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";

/**
 * The raw global-flag reading taken from argv before command
 * resolution. `ansiMode` stays `null` when neither `--ansi` nor
 * `--no-ansi` was passed so the configured `console.ansi` mode can
 * apply; every other field has a flag-level default.
 */
export type GlobalFlagSet = {
    readonly help: boolean;
    readonly version: boolean;
    readonly noInteraction: boolean;
    readonly verbosity: Verbosity;
    readonly ansiMode: AnsiMode | null;
};

export type GlobalFlagExtraction = {
    readonly flags: GlobalFlagSet;
    readonly remainingArgv: readonly string[];
};

/**
 * Collects the framework-owned global flags (`--help/-h`, `--quiet/-q`,
 * `--no-interaction/-n`, `-v/-vv/-vvv/--verbose`, `--ansi/--no-ansi`,
 * `--version/-V`) from anywhere in argv before the `--` terminator,
 * returning them as a typed flag set alongside `remainingArgv` — the
 * command name and its own arguments with the global-flag tokens
 * removed. The input vector is never mutated, and the `--` terminator
 * itself stays in the remainder for the signature parser to honour.
 *
 * `--quiet` wins over any `-v` stacking: a quiet run stays quiet no
 * matter how verbose it also claims to be.
 */
export class GlobalFlagExtractor
{
    public static readonly displayName: string = "GlobalFlagExtractor";

    public extract(argumentVector: readonly string[]): GlobalFlagExtraction
    {
        const remainingArgv: string[] = [];

        let help = false;
        let version = false;
        let quiet = false;
        let noInteraction = false;
        let verbosity: Verbosity = Verbosity.Normal;
        let ansiMode: AnsiMode | null = null;
        let everythingIsLiteral = false;

        for (const rawToken of argumentVector)
        {
            if (everythingIsLiteral)
            {
                remainingArgv.push(rawToken);
                continue;
            }

            if (rawToken === "--")
            {
                everythingIsLiteral = true;
                remainingArgv.push(rawToken);
                continue;
            }

            if (rawToken === "--help" || rawToken === "-h")
            {
                help = true;
                continue;
            }

            if (rawToken === "--version" || rawToken === "-V")
            {
                version = true;
                continue;
            }

            if (rawToken === "--quiet" || rawToken === "-q")
            {
                quiet = true;
                continue;
            }

            if (rawToken === "--no-interaction" || rawToken === "-n")
            {
                noInteraction = true;
                continue;
            }

            if (rawToken === "--verbose" || rawToken === "-v")
            {
                verbosity = this.raiseVerbosity(verbosity, Verbosity.Verbose);
                continue;
            }

            if (rawToken === "-vv")
            {
                verbosity = this.raiseVerbosity(verbosity, Verbosity.VeryVerbose);
                continue;
            }

            if (rawToken === "-vvv")
            {
                verbosity = this.raiseVerbosity(verbosity, Verbosity.Debug);
                continue;
            }

            if (rawToken === "--ansi")
            {
                ansiMode = AnsiMode.Always;
                continue;
            }

            if (rawToken === "--no-ansi")
            {
                ansiMode = AnsiMode.Never;
                continue;
            }

            remainingArgv.push(rawToken);
        }

        return {
            flags: {
                help: help,
                version: version,
                noInteraction: noInteraction,
                verbosity: quiet ? Verbosity.Quiet : verbosity,
                ansiMode: ansiMode,
            },
            remainingArgv: remainingArgv,
        };
    }

    private raiseVerbosity(current: Verbosity, requested: Verbosity): Verbosity
    {
        return requested > current ? requested : current;
    }
}
