import type { BunCommandRunner } from "../Contracts/BunCommandRunner";
import type { CommandOutput } from "../Contracts/CommandOutput";
import type { GitInspector } from "../Contracts/GitInspector";

/**
 * What `CreateVoltisCommand` works with. The entry gives it the real
 * ones; a test gives it a temporary folder and fakes for the child
 * commands, git, the terminal and the question it asks.
 */
export type CreateVoltisCommandDependencies = {
    /** The starter's folder, which is copied. */
    readonly templateRoot: string;

    /** The folder the command was run in, where the new app's folder is made. */
    readonly workingDirectory: string;

    /** The version of `create-voltis` itself. */
    readonly creatorVersion: string;

    readonly bun: BunCommandRunner;
    readonly git: GitInspector;
    readonly output: CommandOutput;

    /** Asks for the project's name, and gives `null` when no answer can be read. */
    readonly askForProjectName: () => string | null;
};
