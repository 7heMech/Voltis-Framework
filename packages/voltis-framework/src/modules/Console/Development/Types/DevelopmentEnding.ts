/** Why the `dev` supervisor is ending, and what that means for the processes it started. */
export type DevelopmentEnding = {

    /** The exit code to end with, when every process it started has gone. */
    readonly exitCode: number;

    /**
     * Whether the supervisor sends each running process `SIGTERM`, the
     * signal that asks a process to shut down. Not after a terminal's
     * `Ctrl+C`, which reaches those processes directly, as it reaches
     * the supervisor.
     */
    readonly sendsTerminationSignal: boolean;
};
