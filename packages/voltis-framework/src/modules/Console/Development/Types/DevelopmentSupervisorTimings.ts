/**
 * The windows and waits `voltis dev`'s supervisor keeps, in
 * milliseconds. `dev` always runs with the defaults; a test gives
 * shorter ones, so each rule can be checked without waiting for real
 * time to pass.
 */
export type DevelopmentSupervisorTimings = {
    /** How long the supervisor waits after a change, for another one, before it restarts the server. */
    readonly changeSettlingWindowMs: number;

    /** How often the supervisor looks for the started server's status file. */
    readonly listeningPollIntervalMs: number;

    /** How long a started server may take to be listening before the supervisor stops waiting for it. */
    readonly listeningWaitMs: number;

    /** How long Vite may take to exit once it has been signalled. */
    readonly viteStopWaitMs: number;

    /**
     * How long the server may take to exit once it has been signalled,
     * when its status file does not name it, as before it is listening.
     */
    readonly serverFallbackStopWaitMs: number;

    /** What is added to the shutdown time the server's status file records, for the wait on its exit. */
    readonly serverStopAllowanceMs: number;

    /** How long a process may take to exit once it has been sent `SIGKILL`. */
    readonly forcedKillWaitMs: number;

    /** A signal arriving within this long of the last one acted on counts as a copy of it. */
    readonly duplicateSignalWindowMs: number;

    /** How long the supervisor waits before it judges that a process ended by itself. */
    readonly exitJudgementDelayMs: number;

    /** How long the supervisor waits between two checks that its lock still names it. */
    readonly lockCheckIntervalMs: number;
};
