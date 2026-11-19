/** How a process the `dev` command started ended. */
export type DevelopmentProcessExit = {

    /** Its exit code, or `null` when a signal ended it. */
    readonly code: number | null;

    /** The signal that ended it, such as `SIGKILL`, or `null` when it exited itself. */
    readonly signal: string | null;
};
