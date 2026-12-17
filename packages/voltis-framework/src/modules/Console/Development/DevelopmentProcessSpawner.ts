import type { DevelopmentProcessExit } from "#voltis/modules/Console/Development/Types/DevelopmentProcessExit";
import type { SpawnedDevelopmentProcess } from "#voltis/modules/Console/Development/Types/SpawnedDevelopmentProcess";
import { ExitSignalName } from "#voltis/modules/Server/Instance/ExitSignalName";

/**
 * Thin injectable seam over `Bun.spawn` for the two processes the `dev`
 * command runs. Each writes straight to the terminal `dev` was started
 * in, is given the environment it is handed and no other, and stays in
 * its process group, so a `Ctrl+C` in that terminal reaches it as it
 * reaches `dev`. Neither reads the terminal: with two processes sharing
 * it, `Ctrl+C` is the one control. Tests fake this class; nothing else
 * in the supervisor touches the real spawn API.
 */
export class DevelopmentProcessSpawner
{
    public static readonly displayName: string = "DevelopmentProcessSpawner";

    /**
     * The returned `exited` settles from the exit callback, which is
     * where Bun reports the signal that ended a process.
     */
    public spawn(
        argumentVector: readonly string[],
        workingDirectory: string,
        environment: Readonly<Record<string, string>>
    ): SpawnedDevelopmentProcess
    {
        const exit = Promise.withResolvers<DevelopmentProcessExit>();
        const subprocess = Bun.spawn([...argumentVector], {
            cwd: workingDirectory,
            env: { ...environment },
            stdin: "ignore",
            stdout: "inherit",
            stderr: "inherit",
            onExit: (exitedSubprocess, exitCode) =>
            {
                const signalName = ExitSignalName.of(exitedSubprocess.signalCode);

                exit.resolve({ code: signalName === null ? exitCode : null, signal: signalName });
            },
        });

        return {
            pid: subprocess.pid,
            exited: exit.promise,
            signal: (signalName) => subprocess.kill(signalName),
        };
    }
}
