import { readdir } from "node:fs/promises";
import { join as joinPath, relative as relativePath } from "node:path";
import { TrackedFileListError } from "./Errors/TrackedFileListError";

type GitRun = {
    readonly exitCode: number;
    readonly printedOutput: string;
    readonly printedErrors: string;
};

/**
 * Finds the files a pack of a package took that git does not track in
 * the package's folder.
 *
 * A pack takes every file under a folder the package's `files` list
 * names, whether git tracks it or not, and leaves out only a few names
 * of its own, `.DS_Store` among them. A stray file in such a folder, a
 * `.env` or a file a check forgot to remove, would be published. The
 * files git tracks are the files a review saw, so every file a pack
 * took must be one of them.
 *
 * Tracked means listed by `git ls-files`: a file in git's index, which
 * includes a file that is staged and not yet committed. A file git
 * ignores is not tracked, unless it was added to git all the same.
 */
export class UntrackedFileFinder
{
    public constructor(private readonly packageRootPath: string)
    {
    }

    /**
     * The files under `unpackedPackagePath`, a pack of the package
     * unpacked, that git does not track in the package's folder. Each is
     * named by its path from the package's folder, and the list is
     * sorted. It is empty when git tracks every file.
     */
    public async findIn(unpackedPackagePath: string): Promise<readonly string[]>
    {
        const [trackedFiles, packedFiles] = await Promise.all([
            this.listTrackedFiles(),
            UntrackedFileFinder.listFilesUnder(unpackedPackagePath),
        ]);

        return packedFiles.filter((packedFile) => trackedFiles.has(packedFile) === false).sort();
    }

    /**
     * The tracked files under the package's folder, by their path from
     * it, as `git ls-files -z` lists them when run there. `-z` ends each
     * path with a NUL character and writes it as it is, so a path
     * holding a space, a quote or a line break is read whole.
     */
    private async listTrackedFiles(): Promise<ReadonlySet<string>>
    {
        const gitRun = await this.runGitLsFiles();

        if (gitRun.exitCode !== 0)
        {
            throw new TrackedFileListError(this.packageRootPath, `${gitRun.printedOutput}\n${gitRun.printedErrors}`.trim());
        }

        return new Set(gitRun.printedOutput.split("\0").filter((trackedFile) => trackedFile.length > 0));
    }

    /**
     * Run `git ls-files -z` in the package's folder. A git that cannot
     * be started, because it is not installed, is reported as the list
     * not being readable.
     */
    private async runGitLsFiles(): Promise<GitRun>
    {
        try
        {
            const gitProcess = Bun.spawn(["git", "ls-files", "-z"], {
                cwd: this.packageRootPath,
                stdin: "ignore",
                stdout: "pipe",
                stderr: "pipe",
            });
            const [exitCode, printedOutput, printedErrors] = await Promise.all([
                gitProcess.exited,
                new Response(gitProcess.stdout).text(),
                new Response(gitProcess.stderr).text(),
            ]);

            return { exitCode: exitCode, printedOutput: printedOutput, printedErrors: printedErrors };
        }
        catch (gitFailure)
        {
            throw new TrackedFileListError(this.packageRootPath, String(gitFailure), { cause: gitFailure });
        }
    }

    /**
     * Every entry under `directoryPath` that is not a folder, by its path
     * from that folder. A symbolic link is listed with the files, since
     * git tracks one as it does a file.
     */
    private static async listFilesUnder(directoryPath: string): Promise<readonly string[]>
    {
        const entries = await readdir(directoryPath, { recursive: true, withFileTypes: true });

        return entries
            .filter((entry) => entry.isDirectory() === false)
            .map((entry) => relativePath(directoryPath, joinPath(entry.parentPath, entry.name)));
    }
}
