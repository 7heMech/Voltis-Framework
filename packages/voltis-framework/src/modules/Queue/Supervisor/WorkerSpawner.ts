import { ExitSignalName } from "#voltis/modules/Server/Instance/ExitSignalName";

/** How a worker process ended. */
export type WorkerProcessExit = {
    /** Its exit code, or `null` when a signal ended it. */
    readonly code: number | null;

    /** The signal that ended it, such as `SIGKILL`, or `null` when it exited itself. */
    readonly signal: string | null;
};

export type WorkerSpawnOptions = {
    readonly argumentVector: readonly string[];
    readonly workingDirectory: string;

    /** Hears each message the worker sends over its IPC channel, before any validation. */
    readonly onMessage: (message: unknown) => void;

    /** Hears the worker's exit, once. */
    readonly onExit: (exit: WorkerProcessExit) => void;
};

export type SpawnedWorkerProcess = {
    readonly pid: number;

    /** Settles once the worker has exited, however it ended, and `onExit` has heard it. */
    readonly exited: Promise<unknown>;

    /** Signalling a worker that has already exited does nothing. */
    readonly signal: (signalName: "SIGTERM" | "SIGKILL") => void;
};

/**
 * Thin injectable seam over `Bun.spawn` for the supervisor's workers. A
 * worker gets an IPC channel to report on, inherits the supervisor's
 * stdout and stderr (the queue's capture log) and its environment, and
 * stays in the supervisor's session. Tests fake this class; nothing else
 * in the supervisor touches the real spawn API.
 */
export class WorkerSpawner
{
    public static readonly displayName: string = "WorkerSpawner";

    /**
     * The returned `exited` settles only once `onExit` has run: Bun settles
     * a subprocess's own exit promise before it calls the exit callback, so
     * a waiter on that promise could act before the exit was handled.
     */
    public spawn(options: WorkerSpawnOptions): SpawnedWorkerProcess
    {
        const exitHandled = Promise.withResolvers<void>();
        const subprocess = Bun.spawn([...options.argumentVector], {
            cwd: options.workingDirectory,
            stdin: "ignore",
            stdout: "inherit",
            stderr: "inherit",
            serialization: "json",
            ipc: (message) => options.onMessage(message),
            onExit: (exitedSubprocess, exitCode) =>
            {
                try
                {
                    options.onExit({ code: exitCode, signal: ExitSignalName.of(exitedSubprocess.signalCode) });
                }
                finally
                {
                    exitHandled.resolve();
                }
            },
        });

        return {
            pid: subprocess.pid,
            exited: exitHandled.promise,
            signal: (signalName) => subprocess.kill(signalName),
        };
    }
}
