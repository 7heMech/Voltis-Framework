import { GitHistoryError } from "./Errors/GitHistoryError";

/**
 * Runs one `git` command for the release tooling and hands back what it
 * printed. A command that fails, or a git that cannot be started, throws
 * `GitHistoryError` with what git printed. The release tooling runs only
 * commands that read the repository: its history, its tags, and which of
 * its files have changes no commit holds.
 */
export class GitCommand
{
    public static readonly displayName: string = "GitCommand";

    /** Runs `git` with `gitArguments` in `workingDirectoryPath`, a folder inside the checkout. */
    public static async run(gitArguments: readonly string[], workingDirectoryPath: string): Promise<string>
    {
        let gitProcess: Bun.Subprocess<"ignore", "pipe", "pipe">;

        try
        {
            gitProcess = Bun.spawn(["git", ...gitArguments], {
                cwd: workingDirectoryPath,
                stdin: "ignore",
                stdout: "pipe",
                stderr: "pipe",
            });
        }
        catch (startFailure)
        {
            throw new GitHistoryError(gitArguments, String(startFailure), { cause: startFailure });
        }

        const [exitCode, printedOutput, printedErrors] = await Promise.all([
            gitProcess.exited,
            new Response(gitProcess.stdout).text(),
            new Response(gitProcess.stderr).text(),
        ]);

        if (exitCode !== 0)
        {
            throw new GitHistoryError(gitArguments, `${printedOutput}\n${printedErrors}`.trim());
        }

        return printedOutput;
    }
}
