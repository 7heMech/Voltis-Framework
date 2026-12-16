import type { GitInspector } from "./Contracts/GitInspector";

/**
 * Asks git itself. A folder is inside a working tree when
 * `git rev-parse --is-inside-work-tree`, run in it, prints `true`. Any
 * other answer, an exit for a folder outside every repository included,
 * means it is not, so what git prints on its standard error is not read.
 */
export class GitCommandInspector implements GitInspector
{
    public isInstalled(): boolean
    {
        return Bun.which("git") !== null;
    }

    public async isInsideWorkTree(folderPath: string): Promise<boolean>
    {
        const gitProcess = Bun.spawn({
            cmd: ["git", "rev-parse", "--is-inside-work-tree"],
            cwd: folderPath,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
        });
        const [standardOutput, exitCode] = await Promise.all([new Response(gitProcess.stdout).text(), gitProcess.exited]);

        return exitCode === 0 && standardOutput.trim() === "true";
    }
}
