import type { ConsoleConfigShape } from "@voltis/modules/Console/Config/ConsoleConfig";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import type { OutputPreferences } from "@voltis/modules/Console/Io/OutputPreferences";
import { StylePalette } from "@voltis/modules/Console/Io/StylePalette";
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
 * Colour conventions are honoured when the resolved mode is `Auto`:
 * the `NO_COLOR` convention (via `StylePalette.isNoColorRequested` —
 * chalk 5 does not implement it) and chalk's own capability detection
 * (`TERM=dumb` on a TTY) both downgrade `Auto` to `Never`. The
 * explicit `--ansi` flag and a configured `always` outrank the veto.
 */
export class ConsoleEnvironmentPolicy
{
    public static readonly displayName: string = "ConsoleEnvironmentPolicy";

    private readonly hasEnvironmentColourVeto: () => boolean;

    /**
     * The default veto probe: piped output is NOT a veto — TTY-ness
     * stays the io's own per-stream decision — so only a TTY whose
     * environment still reports no colour support counts, because that
     * can only mean an explicit signal like `NO_COLOR`. Injectable so
     * tests stay hermetic against the machine's own terminal and
     * environment.
     */
    public constructor(
        hasEnvironmentColourVeto: () => boolean = () =>
            process.stdout.isTTY === true
                && (StylePalette.isNoColorRequested() === true
                    || StylePalette.processStdoutSupportsColour() === false)
    )
    {
        this.hasEnvironmentColourVeto = hasEnvironmentColourVeto;
    }

    public resolve(flags: GlobalFlagSet, consoleConfig: ConsoleConfigShape | null): OutputPreferences
    {
        const verbosity = flags.verbosity;
        let ansiMode = flags.ansiMode ?? consoleConfig?.ansi ?? AnsiMode.Auto;

        // Only Auto is subject to the environment veto — an explicit
        // --ansi flag or a configured `always` is deliberate intent.
        if (ansiMode === AnsiMode.Auto && this.hasEnvironmentColourVeto() === true)
        {
            ansiMode = AnsiMode.Never;
        }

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
