/**
 * The console channel's exit-code vocabulary.
 *
 * `Invalid` (2) is reserved for a *known* command given bad input —
 * parse failures and validation failures — distinct from `Failure`
 * (1), which covers runtime errors and unknown commands. Commands may
 * return any integer from 0 to 255 — the exit status is a single POSIX
 * byte, and the invoker rejects anything else rather than let
 * `process.exit` truncate it (256 would report success). These are the
 * framework's own conventions, mirrored as `Command.SUCCESS` /
 * `FAILURE` / `INVALID` statics.
 */
export const ExitCode = {
    Success: 0,
    Failure: 1,
    Invalid: 2,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
