/**
 * Output verbosity levels: `--quiet` sits below
 * normal, and `-v` / `-vv` / `-vvv` stack upwards. Every write verb on
 * `ConsoleIo` is gated against the active level.
 */
export const Verbosity = {
    Quiet: -1,
    Normal: 0,
    Verbose: 1,
    VeryVerbose: 2,
    Debug: 3,
} as const;

export type Verbosity = (typeof Verbosity)[keyof typeof Verbosity];
