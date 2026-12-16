import type { DevelopmentProcessExit } from "#voltis/modules/Console/Development/Types/DevelopmentProcessExit";
import type { SpawnedDevelopmentProcess } from "#voltis/modules/Console/Development/Types/SpawnedDevelopmentProcess";

/** One process the `dev` supervisor started, with what the supervisor has done to it since. */
export type SupervisedDevelopmentProcess = {

    /** How the supervisor's lines name it. */
    readonly label: "server" | "Vite development server";

    readonly process: SpawnedDevelopmentProcess;

    /**
     * Whether the supervisor has sent it `SIGTERM`, the signal that asks
     * a process to shut down. A restart or a stop sends it once, since
     * the server takes a second as an order to stop at once, abandoning
     * its shutdown. Only a second `SIGTERM` or `SIGHUP` sent to the
     * supervisor itself sends another.
     */
    hasBeenSentTerminationSignal: boolean;

    /** How it ended, or `null` while it runs. */
    exit: DevelopmentProcessExit | null;

    /**
     * The stop in progress, settling with whether the process has gone,
     * or `null` when the supervisor is not stopping it. A restart and
     * the supervisor's own ending can both want one process stopped,
     * and share the one stop.
     */
    stopping: Promise<boolean> | null;
};
