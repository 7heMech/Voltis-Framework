import { mkdir, writeFile } from "node:fs/promises";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";

/**
 * A git repository in a temporary folder, for the tests of code that runs
 * git: the release tooling, which reads what git tracks and which commits
 * a release left out. Every git command it runs ignores the developer's
 * own settings that would change the outcome (a global ignore file,
 * signing, the name of the first branch) and commits as a fixed author, so
 * a case behaves the same on every machine.
 *
 * `create()` makes the folder through `TemporaryFolders`, so a suite that
 * uses it calls `TemporaryFolders.installTeardown()`. `runGit()` runs a
 * command with the same settings in any folder, for a suite that lays out
 * its repository itself.
 */
export class ScratchGitRepository
{
    public static readonly displayName: string = "ScratchGitRepository";

    /** Settings that keep the developer's own git configuration out of every command. */
    private static readonly ISOLATED_SETTINGS: readonly string[] = [
        "-c", "core.excludesFile=/dev/null",
        "-c", "commit.gpgSign=false",
        "-c", "tag.gpgSign=false",
        "-c", "init.defaultBranch=master",
        "-c", "user.name=Voltis Tests",
        "-c", "user.email=tests@voltis.invalid",
    ];

    private constructor(public readonly path: string)
    {
    }

    /** A new repository, with no commit yet, in a temporary folder whose name starts with `prefix`. */
    public static async create(prefix: string): Promise<ScratchGitRepository>
    {
        const repository = new ScratchGitRepository(await TemporaryFolders.create(prefix));

        repository.run(["init", "--quiet"]);

        return repository;
    }

    /**
     * Runs `git` with `gitArguments` in `folderPath`, with the isolated
     * settings, and hands back what it printed. A command that fails
     * throws, with what git printed to its error stream.
     */
    public static runGit(folderPath: string, gitArguments: readonly string[]): string
    {
        const gitRun = Bun.spawnSync(["git", ...ScratchGitRepository.ISOLATED_SETTINGS, ...gitArguments], {
            cwd: folderPath,
            stdout: "pipe",
            stderr: "pipe",
        });

        if (gitRun.exitCode !== 0)
        {
            throw new Error(`git ${gitArguments.join(" ")} failed in ${folderPath}:\n${gitRun.stderr.toString()}`);
        }

        return gitRun.stdout.toString();
    }

    /** Runs `git` in the repository's root, or in `folder`, a path from it. */
    public run(gitArguments: readonly string[], folder: string = "."): string
    {
        return ScratchGitRepository.runGit(joinPath(this.path, folder), gitArguments);
    }

    /** Writes each file, by its path from the repository's root, making the folders it needs. */
    public async writeFiles(files: Readonly<Record<string, string>>): Promise<void>
    {
        for (const [relativePath, contents] of Object.entries(files))
        {
            const absolutePath = joinPath(this.path, relativePath);

            await mkdir(dirnamePath(absolutePath), { recursive: true });
            await writeFile(absolutePath, contents, "utf-8");
        }
    }

    /** Writes `files`, commits every change in the repository with `message`, and hands back the commit's short hash. */
    public async commit(message: string, files: Readonly<Record<string, string>> = {}): Promise<string>
    {
        await this.writeFiles(files);
        this.run(["add", "--all"]);
        this.run(["commit", "--quiet", "--allow-empty", "-m", message]);

        return this.run(["rev-parse", "--short", "HEAD"]).trim();
    }

    /** Tags the latest commit `tagName`. */
    public tag(tagName: string): void
    {
        this.run(["tag", tagName]);
    }
}
