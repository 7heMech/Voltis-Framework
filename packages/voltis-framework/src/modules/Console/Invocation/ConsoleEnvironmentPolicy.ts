import type { ConsoleConfigShape } from "@voltis/modules/Console/Config/ConsoleConfig";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import type { OutputPreferences } from "@voltis/modules/Console/Io/OutputPreferences";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { GlobalFlagSet } from "@voltis/modules/Console/Parsing/GlobalFlagExtractor";

/**
 * Resolves the per-invocation `OutputPreferences` from the three
 * sources in priority order: global flags always win, the `console.*`
 * config supplies deployment defaults, and the TTY probe grounds
 * everything in what the streams can actually do.
 *
 * Interactivity is off when ANY of these hold: `--no-interaction`,
 * `--quiet`, `console.interactive === false`, or either stdin/stdout
 * is not a TTY — a CI pipe must never hang on a prompt.
 *
 * `NO_COLOR` and similar environment conventions are chalk's own
 * business during its capability detection; this policy never reads
 * `process.env`.
 */
export class ConsoleEnvironmentPolicy
{
    public static readonly displayName: string = "ConsoleEnvironmentPolicy";

    public resolve(flags: GlobalFlagSet, consoleConfig: ConsoleConfigShape | null): OutputPreferences
    {
        const verbosity = flags.verbosity;
        const ansiMode = flags.ansiMode ?? consoleConfig?.ansi ?? AnsiMode.Auto;

        const interactive = flags.noInteraction === false
            && verbosity > Verbosity.Quiet
            && (consoleConfig?.interactive ?? true)
            && process.stdin.isTTY === true
            && process.stdout.isTTY === true;

        return {
            verbosity: verbosity,
            interactive: interactive,
            ansiMode: ansiMode,
        };
    }
}
