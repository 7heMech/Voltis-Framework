import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";
import { ScratchGitRepository } from "#voltis/modules/Testing/Internal/Git/ScratchGitRepository";
import { GitHistoryError } from "../Errors/GitHistoryError";
import type { UnreleasedChanges } from "../Types/UnreleasedChanges";
import { UnreleasedChangeFinder } from "../UnreleasedChangeFinder";

/**
 * What `bun run release:status` reports for a package: the commits since
 * its newest release tag that change a file it ships. A maintainer decides
 * from it whether a release is due, so a commit counted that ships nothing
 * (a test, another package) or a shipped change left out would both
 * mislead. Each case builds a repository holding two packages, `voltis`
 * and `create-voltis`, the first with a `files` list that leaves its tests
 * out, and pins which commits count, which tag counts as the newest
 * release, and that everything is read at the ref asked about.
 */

const gitTest = test.skipIf(Bun.which("git") === null);

const FRAMEWORK_FOLDER = "packages/framework";

const STARTER_FOLDER = "packages/starter";

/** A `package.json` for the framework's stand-in, with a `files` list like the real one's. */
function frameworkManifest(version: string): string
{
    return JSON.stringify({ name: "voltis", version: version, files: ["src", "docs", "!src/**/tests/**"] });
}

/** A repository with both packages in their first commit, which is tagged when `firstReleaseTags` names tags. */
async function createRepositoryWithBothPackages(firstReleaseTags: readonly string[] = []): Promise<ScratchGitRepository>
{
    const repository = await ScratchGitRepository.create("voltis-release-unreleased-changes-");

    await repository.commit("Add both packages.", {
        "LICENSE": "Apache-2.0",
        [`${FRAMEWORK_FOLDER}/package.json`]: frameworkManifest("0.1.0"),
        [`${FRAMEWORK_FOLDER}/README.md`]: "# voltis",
        [`${FRAMEWORK_FOLDER}/src/main.ts`]: "export {};",
        [`${STARTER_FOLDER}/package.json`]: JSON.stringify({ name: "create-voltis", version: "0.1.0", files: ["bin"] }),
        [`${STARTER_FOLDER}/bin/create-voltis.ts`]: "export {};",
    });

    for (const tag of firstReleaseTags)
    {
        repository.tag(tag);
    }

    return repository;
}

function subjectsOf(changes: UnreleasedChanges): readonly string[]
{
    return changes.commits.map((commit) => commit.subject);
}

describe("UnreleasedChangeFinder", () =>
{
    TemporaryFolders.installTeardown();

    describe("which commits count", () =>
    {
        gitTest("only commits that change a file the package ships, newest first: its listed files, package.json, README.md and the repository's licence", async () =>
        {
            const repository = await createRepositoryWithBothPackages(["voltis@0.1.0"]);

            await repository.commit("Change the source.", { [`${FRAMEWORK_FOLDER}/src/main.ts`]: "export const changed = true;" });
            await repository.commit("Change a test.", { [`${FRAMEWORK_FOLDER}/src/tests/main.test.ts`]: "export {};" });
            await repository.commit("Change the other package.", { [`${STARTER_FOLDER}/bin/create-voltis.ts`]: "export const changed = true;" });
            await repository.commit("Change a script the package does not ship.", { [`${FRAMEWORK_FOLDER}/scripts/tidy.ts`]: "export {};" });
            await repository.commit("Change the readme.", { [`${FRAMEWORK_FOLDER}/README.md`]: "# voltis, changed" });
            await repository.commit("Change the licence.", { "LICENSE": "Apache-2.0, changed" });
            await repository.commit("Add a docs page.", { [`${FRAMEWORK_FOLDER}/docs/page.md`]: "# Page" });

            const changes = await new UnreleasedChangeFinder(repository.path).findFor(FRAMEWORK_FOLDER, "master");

            expect(changes.outcome).toBe("released");
            expect(subjectsOf(changes)).toEqual(["Add a docs page.", "Change the licence.", "Change the readme.", "Change the source."]);
        });

        gitTest("a package with no files list ships its whole folder, so a change anywhere in it counts", async () =>
        {
            const repository = await ScratchGitRepository.create("voltis-release-unreleased-changes-");

            await repository.commit("Add the package.", { "packages/plain/package.json": JSON.stringify({ name: "plain", version: "0.1.0" }) });
            repository.tag("plain@0.1.0");
            await repository.commit("Add a script.", { "packages/plain/scripts/tidy.ts": "export {};" });

            const changes = await new UnreleasedChangeFinder(repository.path).findFor("packages/plain", "master");

            expect(subjectsOf(changes)).toEqual(["Add a script."]);
        });
    });

    describe("which tag marks the newest release", () =>
    {
        gitTest("with no tag of the package, it is never released, and every commit that changed what it ships counts", async () =>
        {
            const repository = await createRepositoryWithBothPackages();

            await repository.commit("Change the source.", { [`${FRAMEWORK_FOLDER}/src/main.ts`]: "export const changed = true;" });

            const changes = await new UnreleasedChangeFinder(repository.path).findFor(FRAMEWORK_FOLDER, "master");

            expect(changes).toEqual({
                outcome: "never-released",
                packageName: "voltis",
                versionAtRef: "0.1.0",
                commits: [expect.objectContaining({ subject: "Change the source." }), expect.objectContaining({ subject: "Add both packages." })],
            });
        });

        gitTest("a tag of another package whose name ends the same way is not a release of this one", async () =>
        {
            const repository = await createRepositoryWithBothPackages(["create-voltis@0.1.0"]);

            const changes = await new UnreleasedChangeFinder(repository.path).findFor(FRAMEWORK_FOLDER, "master");

            expect(changes.outcome).toBe("never-released");
        });

        gitTest("the highest version counts as the newest release, compared as numbers, so 0.1.10 is newer than 0.1.9", async () =>
        {
            const repository = await createRepositoryWithBothPackages(["voltis@0.1.9"]);

            await repository.commit("The fix 0.1.10 released.", { [`${FRAMEWORK_FOLDER}/src/main.ts`]: "export const fixed = true;" });
            repository.tag("voltis@0.1.10");
            await repository.commit("Change the source after it.", { [`${FRAMEWORK_FOLDER}/src/main.ts`]: "export const later = true;" });

            const changes = await new UnreleasedChangeFinder(repository.path).findFor(FRAMEWORK_FOLDER, "master");

            expect(changes.outcome === "released" ? changes.latestTag : changes.outcome).toBe("voltis@0.1.10");
            expect(subjectsOf(changes)).toEqual(["Change the source after it."]);
        });

        gitTest("a release on the latest commit leaves nothing unreleased", async () =>
        {
            const repository = await createRepositoryWithBothPackages(["voltis@0.1.0"]);

            const changes = await new UnreleasedChangeFinder(repository.path).findFor(FRAMEWORK_FOLDER, "master");

            expect(changes).toEqual({ outcome: "released", packageName: "voltis", versionAtRef: "0.1.0", latestTag: "voltis@0.1.0", commits: [] });
        });
    });

    describe("what is read", () =>
    {
        gitTest("everything is read at the ref, so another branch's commits and the working tree's changes play no part", async () =>
        {
            const repository = await createRepositoryWithBothPackages(["voltis@0.1.0"]);

            repository.run(["checkout", "--quiet", "-b", "feature"]);
            await repository.commit("Raise the version and change the source on a branch.", {
                [`${FRAMEWORK_FOLDER}/package.json`]: frameworkManifest("0.1.1"),
                [`${FRAMEWORK_FOLDER}/src/main.ts`]: "export const changed = true;",
            });
            await writeFile(joinPath(repository.path, FRAMEWORK_FOLDER, "package.json"), frameworkManifest("9.9.9"), "utf-8");

            const finder = new UnreleasedChangeFinder(repository.path);
            const onMaster = await finder.findFor(FRAMEWORK_FOLDER, "master");
            const onFeature = await finder.findFor(FRAMEWORK_FOLDER, "feature");

            expect({ version: onMaster.versionAtRef, commits: subjectsOf(onMaster) }).toEqual({ version: "0.1.0", commits: [] });
            expect({ version: onFeature.versionAtRef, commits: subjectsOf(onFeature) })
                .toEqual({ version: "0.1.1", commits: ["Raise the version and change the source on a branch."] });
        });

        gitTest("a ref that does not exist is refused with GitHistoryError, naming the git command", async () =>
        {
            const repository = await createRepositoryWithBothPackages();
            const failure = await FailureCapture.rejection(async () =>
            {
                return await new UnreleasedChangeFinder(repository.path).findFor(FRAMEWORK_FOLDER, "no-such-branch");
            });

            expect(failure).toBeInstanceOf(GitHistoryError);
            expect((failure as GitHistoryError).message).toContain("git show no-such-branch:packages/framework/package.json failed");
        });
    });
});
