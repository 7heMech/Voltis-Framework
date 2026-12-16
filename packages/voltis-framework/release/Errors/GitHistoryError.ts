/**
 * A git command that reads the repository's history failed: git is not
 * installed, the folder is not inside a checkout, or the branch or commit
 * asked about does not exist. The message names the command and carries
 * what git printed.
 */
export class GitHistoryError extends Error
{
    public static readonly displayName: string = "GitHistoryError";

    public constructor(gitArguments: readonly string[], printedOutput: string, options?: { cause?: unknown })
    {
        super(`git ${gitArguments.join(" ")} failed.\n${printedOutput}`.trimEnd(), options);
        this.name = "GitHistoryError";
    }
}
