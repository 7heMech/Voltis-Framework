import type { DevelopmentProcessExit } from "#voltis/modules/Console/Development/Types/DevelopmentProcessExit";

/** A process the `dev` command started: the Voltis server or the Vite development server. */
export type SpawnedDevelopmentProcess = {
    readonly pid: number;

    /** Settles with how the process ended, once it has exited. It never rejects. */
    readonly exited: Promise<DevelopmentProcessExit>;

    /** Signalling a process that has already exited does nothing. */
    readonly signal: (signalName: "SIGTERM" | "SIGKILL") => void;
};
