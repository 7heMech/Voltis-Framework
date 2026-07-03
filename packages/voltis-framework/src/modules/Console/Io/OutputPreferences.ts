import type { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import type { Verbosity } from "@voltis/modules/Console/Io/Verbosity";

/**
 * The resolved per-invocation output contract handed to `ConsoleIo`.
 *
 * Produced by `ConsoleEnvironmentPolicy` (config + global flags + TTY
 * probe); flags always beat config. Quietness is not a separate field —
 * it is `verbosity === Verbosity.Quiet`, so the two can never disagree.
 */
export type OutputPreferences = {
    readonly verbosity: Verbosity;
    readonly interactive: boolean;
    readonly ansiMode: AnsiMode;
};
