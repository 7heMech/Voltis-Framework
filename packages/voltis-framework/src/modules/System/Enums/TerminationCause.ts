/**
 * Why a long-running command is asked to stop:
 *
 * - `Signal`: the process received SIGTERM or SIGINT.
 * - `FatalFailure`: an uncaught failure ended the process's run. An
 *   uncaught exception always does, and an unhandled rejection does when
 *   `app.unhandledRejections` is `'exit'`.
 */
export const TerminationCause = {
    Signal: "signal",
    FatalFailure: "fatal-failure",
} as const;

export type TerminationCause = typeof TerminationCause[keyof typeof TerminationCause];
