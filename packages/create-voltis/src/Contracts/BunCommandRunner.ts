import type { ChildCommandExit } from "../Types/ChildCommandExit";

/**
 * Runs a Bun command, such as `bun install`, in a folder, showing its
 * output as it runs. It is the seam the tests replace, so no test installs
 * anything or reaches the network.
 */
export interface BunCommandRunner
{
    run(bunArguments: readonly string[], workingDirectory: string): Promise<ChildCommandExit>;
}
