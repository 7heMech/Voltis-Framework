import { GlobalFlagExtractor } from "@voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";

/**
 * Decides how chatty the console log transport may be while an
 * application boots to dispatch a console command.
 *
 * A one-shot command run wants the command's own output, not the boot
 * narrative: INFO/DEBUG boot logs on stdout bury the result and
 * contaminate piped output. `serve` is the deliberate exception — the
 * terminal IS the dev server console there, so it keeps the full
 * narrative. File transports are never touched by this policy; the
 * complete boot log always lands in the log files.
 *
 * The returned floor only ever RAISES the console transport's minimum
 * level (a config-declared stricter level wins), mapped from the
 * global verbosity flags so boot chatter is opt-in per run:
 *
 * - `--quiet`      → ERROR (quiet silences noise, never failures)
 * - default        → WARN
 * - `-v`           → INFO
 * - `-vv` / `-vvv` → no floor (full narrative, config decides)
 *
 * The serve check reads the first token after global-flag extraction,
 * before the booted app's alias table exists — an alias that expands
 * to `serve` therefore boots with the command floor. The canonical
 * `voltis serve` (what the packaged scripts use) is unaffected.
 */
export class ConsoleBootLoggingPolicy
{
    public static readonly displayName: string = "ConsoleBootLoggingPolicy";

    public static resolveConsoleTransportFloor(argumentVector: readonly string[]): LogLevel | null
    {
        const extraction = new GlobalFlagExtractor().extract(argumentVector);

        if (extraction.remainingArgv[0] === "serve")
        {
            return null;
        }

        if (extraction.flags.verbosity === Verbosity.Quiet)
        {
            return LogLevel.ERROR;
        }

        if (extraction.flags.verbosity === Verbosity.Normal)
        {
            return LogLevel.WARN;
        }

        if (extraction.flags.verbosity === Verbosity.Verbose)
        {
            return LogLevel.INFO;
        }

        return null;
    }

    /**
     * Whether this run should suppress the console log transport
     * entirely — true only for a detached serve child
     * (`serve --detached`, spawned by `server:start`), whose stdout is
     * a capture file nobody tails. File transports are untouched, so
     * the logging module keeps the full record; the pre-config phase-1
     * logger is silenced separately by `Application.bootForCommand()`.
     *
     * Like the serve check above, this reads raw argv before any parse.
     * Tokens after a `--` separator are positional values, never flags,
     * so the scan stops there.
     */
    public static resolveConsoleTransportSuppression(argumentVector: readonly string[]): boolean
    {
        const extraction = new GlobalFlagExtractor().extract(argumentVector);

        if (extraction.remainingArgv[0] !== "serve")
        {
            return false;
        }

        for (const argumentToken of extraction.remainingArgv.slice(1))
        {
            if (argumentToken === "--")
            {
                return false;
            }

            if (argumentToken === "--detached")
            {
                return true;
            }
        }

        return false;
    }
}
