import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";
import { ScratchGitRepository } from "#voltis/modules/Testing/Internal/Git/ScratchGitRepository";

/**
 * The scratch git repository the release tooling's tests build their
 * history in. A case that reads commits and tags is only as good as the
 * repository under it, so this file pins what the helper promises: a new
 * repository on a branch named `master`, commits by a fixed author
 * whatever the developer's own git settings say, the short hash of each
 * commit handed back, tags on the latest commit, and a failed git command
 * reported with what git printed.
 */

const gitTest = test.skipIf(Bun.which("git") === null);

describe("ScratchGitRepository", () =>
{
    TemporaryFolders.installTeardown();

    gitTest("creates a repository with no commit yet, on a branch named master", async () =>
    {
        const repository = await ScratchGitRepository.create("voltis-scratch-git-test-");

        expect(existsSync(joinPath(repository.path, ".git"))).toBe(true);
        expect(repository.run(["symbolic-ref", "--short", "HEAD"]).trim()).toBe("master");
        expect(repository.run(["rev-list", "--all", "--count"]).trim()).toBe("0");
    });

    gitTest("commits the files it is given, as the fixed author, and hands back the commit's short hash", async () =>
    {
        const repository = await ScratchGitRepository.create("voltis-scratch-git-test-");
        const shortHash = await repository.commit("Add the first file.", { "src/first.ts": "export {};" });

        expect(readFileSync(joinPath(repository.path, "src/first.ts"), "utf-8")).toBe("export {};");
        expect(shortHash).toBe(repository.run(["rev-parse", "--short", "HEAD"]).trim());
        expect(repository.run(["log", "-1", "--format=%an <%ae> %s"]).trim())
            .toBe("Voltis Tests <tests@voltis.invalid> Add the first file.");
    });

    gitTest("commits every change in the repository, a file written beforehand included", async () =>
    {
        const repository = await ScratchGitRepository.create("voltis-scratch-git-test-");

        await repository.writeFiles({ "README.md": "# Sample" });
        await repository.commit("Add the readme and a source file.", { "src/main.ts": "export {};" });

        expect(repository.run(["ls-files"]).trim().split("\n").sort()).toEqual(["README.md", "src/main.ts"]);
    });

    gitTest("tags the latest commit", async () =>
    {
        const repository = await ScratchGitRepository.create("voltis-scratch-git-test-");
        const firstHash = await repository.commit("The first commit.");

        repository.tag("sample@0.1.0");
        await repository.commit("The second commit.");

        expect(repository.run(["rev-parse", "--short", "sample@0.1.0^{commit}"]).trim()).toBe(firstHash);
    });

    gitTest("a git command that fails throws, naming the command and showing what git printed", async () =>
    {
        const repository = await ScratchGitRepository.create("voltis-scratch-git-test-");
        const failure = await FailureCapture.rejection(async () => repository.run(["rev-parse", "no-such-revision"]));

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toContain("git rev-parse no-such-revision failed");
        expect((failure as Error).message).toContain("no-such-revision");
    });
});
