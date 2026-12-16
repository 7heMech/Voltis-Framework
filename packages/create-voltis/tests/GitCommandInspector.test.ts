import { describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join as joinPath } from "node:path";

import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";

import { GitCommandInspector } from "../src/GitCommandInspector";

/**
 * The real git behind the command's suggestion of `git init`. An app made
 * inside a repository, such as a monorepo, is already in git, so the
 * suggestion would be wrong there; an app made anywhere else is not.
 * These cases run git against temporary folders, one of them made a
 * repository with `git init`.
 */

const gitTest = test.skipIf(Bun.which("git") === null);

TemporaryFolders.installTeardown();

function initialiseRepository(folderPath: string): void
{
    const gitRun = Bun.spawnSync(["git", "init", "--quiet"], { cwd: folderPath, stdout: "pipe", stderr: "pipe" });

    if (gitRun.exitCode !== 0)
    {
        throw new Error(`git init failed in ${folderPath}:\n${gitRun.stderr.toString()}`);
    }
}

describe("GitCommandInspector", () =>
{
    gitTest("finds git installed where it is on the PATH", () =>
    {
        expect(new GitCommandInspector().isInstalled()).toBe(true);
    });

    gitTest("a folder outside every repository is not inside a working tree", async () =>
    {
        const folderPath = await TemporaryFolders.create("voltis-create-voltis-git-");

        expect(await new GitCommandInspector().isInsideWorkTree(folderPath)).toBe(false);
    });

    gitTest("a new app's folder inside a repository is inside a working tree, however deep it is", async () =>
    {
        const repositoryPath = await TemporaryFolders.create("voltis-create-voltis-git-");
        const applicationPath = joinPath(repositoryPath, "apps", "my-app");

        initialiseRepository(repositoryPath);
        await mkdir(applicationPath, { recursive: true });

        expect(await new GitCommandInspector().isInsideWorkTree(applicationPath)).toBe(true);
    });

    gitTest("the repository's own .git folder is not inside its working tree", async () =>
    {
        const repositoryPath = await TemporaryFolders.create("voltis-create-voltis-git-");

        initialiseRepository(repositoryPath);

        expect(await new GitCommandInspector().isInsideWorkTree(joinPath(repositoryPath, ".git"))).toBe(false);
    });
});
