export type DetachedSpawnOptions = {
    readonly argumentVector: readonly string[];
    readonly workingDirectory: string;
    /** The fd both stdout and stderr are redirected to (the capture log). */
    readonly stdioFileDescriptor: number;
};

export type SpawnedDetachedProcess = {
    readonly pid: number;
    /** Settles with the exit code once the child exits. */
    readonly exited: Promise<number>;
    readonly unref: () => void;
    /** Tolerates an already-exited child — signalling a corpse is a no-op. */
    readonly kill: (signalName: "SIGTERM" | "SIGKILL") => void;
};

/**
 * Thin injectable seam over `Bun.spawn` for the detached server child.
 * `detached: true` gives the child its own session (`setsid`), so it
 * survives both this process and the terminal that launched it; the
 * child inherits the full environment because the operator's shell env
 * IS the deployment env. Tests fake this class — nothing else in the
 * launcher touches the real spawn API.
 */
export class DetachedProcessSpawner
{
    public static readonly displayName: string = "DetachedProcessSpawner";

    public spawn(options: DetachedSpawnOptions): SpawnedDetachedProcess
    {
        const subprocess = Bun.spawn([...options.argumentVector], {
            cwd: options.workingDirectory,
            detached: true,
            stdin: "ignore",
            stdout: options.stdioFileDescriptor,
            stderr: options.stdioFileDescriptor,
        });

        return {
            pid: subprocess.pid,
            exited: subprocess.exited,
            unref: () => subprocess.unref(),
            kill: (signalName: "SIGTERM" | "SIGKILL") => subprocess.kill(signalName),
        };
    }
}
