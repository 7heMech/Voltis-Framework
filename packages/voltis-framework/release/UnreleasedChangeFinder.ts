import { GitHistoryError } from "./Errors/GitHistoryError";
import { InvalidPackageManifestError } from "./Errors/InvalidPackageManifestError";
import type { ListedCommit, UnreleasedChanges } from "./Types/UnreleasedChanges";

type ShippingManifest = {
    readonly name: string;
    readonly version: string;
    readonly files: readonly string[] | null;
};

/**
 * Finds what a package holds that no release has published: the commits
 * since its newest release tag that change a file the package ships.
 *
 * Every release is tagged `<package>@<version>` on the commit it was built
 * from, so the newest such tag in a branch's history marks what the branch
 * has already released. One repository holds both packages, so a commit
 * counts for a package only when it changes a file that package ships:
 * the files its `package.json` `files` list names, with that list's `!`
 * entries left out, plus the `package.json` and `README.md` a pack always
 * takes and the repository's `LICENSE`, which the build copies in. A commit
 * that changes only the package's tests or release tooling changes nothing
 * a user installs.
 *
 * Everything is read from git at the ref asked about, the `package.json`
 * included, so the working tree's own changes play no part.
 */
export class UnreleasedChangeFinder
{
    public static readonly displayName: string = "UnreleasedChangeFinder";

    /** Files a pack takes whatever the `files` list says. */
    private static readonly ALWAYS_PACKED_FILES: readonly string[] = ["package.json", "README.md"];

    /** The repository's licence, which the build copies into every package. */
    private static readonly REPOSITORY_LICENCE: string = "LICENSE";

    /** A commit's short hash and subject, with a NUL between them. */
    private static readonly COMMIT_FORMAT: string = "--format=%h%x00%s";

    /** A character that makes a `files` entry a pattern rather than one path. */
    private static readonly GLOB_CHARACTER_PATTERN: RegExp = /[*?[]/u;

    public constructor(private readonly repositoryRootPath: string)
    {
    }

    /**
     * What the package in `packageFolder` (a path from the repository's
     * root) holds unreleased as of `ref`, a branch, tag or commit.
     */
    public async findFor(packageFolder: string, ref: string): Promise<UnreleasedChanges>
    {
        const manifest = await this.readManifestAt(ref, packageFolder);
        const releaseTags = await this.listReleaseTagsNewestFirst(manifest.name, ref);
        const pathspecs = this.shippedPathspecsOf(packageFolder, manifest);
        const latestTag = releaseTags[0];

        if (latestTag === undefined)
        {
            return {
                outcome: "never-released",
                packageName: manifest.name,
                versionAtRef: manifest.version,
                commits: await this.listCommits(ref, pathspecs),
            };
        }

        return {
            outcome: "released",
            packageName: manifest.name,
            versionAtRef: manifest.version,
            latestTag: latestTag,
            commits: await this.listCommits(`${latestTag}..${ref}`, pathspecs),
        };
    }

    /** The package's `package.json` as it stands at `ref`, read to the fields this needs. */
    private async readManifestAt(ref: string, packageFolder: string): Promise<ShippingManifest>
    {
        const manifestText = await this.runGit(["show", `${ref}:${packageFolder}/package.json`]);
        const manifest = JSON.parse(manifestText) as Readonly<Record<string, unknown>>;
        const files = manifest["files"];

        if (typeof manifest["name"] !== "string" || manifest["name"] === "")
        {
            throw new InvalidPackageManifestError("name", "it is not a package name.");
        }

        if (typeof manifest["version"] !== "string")
        {
            throw new InvalidPackageManifestError("version", "it is not a version.");
        }

        if (files !== undefined && (Array.isArray(files) === false || files.some((entry) => typeof entry !== "string")))
        {
            throw new InvalidPackageManifestError("files", "it is not a list of paths.");
        }

        return {
            name: manifest["name"],
            version: manifest["version"],
            files: files === undefined ? null : (files as readonly string[]),
        };
    }

    /**
     * The package's release tags in `ref`'s history, the highest version
     * first. A tag of another package never matches, since the pattern is
     * anchored at the start: `voltis@*` leaves out `create-voltis@0.1.0`.
     */
    private async listReleaseTagsNewestFirst(packageName: string, ref: string): Promise<readonly string[]>
    {
        const printedTags = await this.runGit(["tag", "--list", `${packageName}@*`, "--merged", ref, "--sort=-version:refname"]);

        return printedTags.split("\n").filter((tag) => tag.length > 0);
    }

    /**
     * The git pathspecs of what the package ships, from the repository's
     * root. A package with no `files` list ships its whole folder.
     */
    private shippedPathspecsOf(packageFolder: string, manifest: ShippingManifest): readonly string[]
    {
        const listedEntries = manifest.files ?? ["."];
        const includedEntries = [...UnreleasedChangeFinder.ALWAYS_PACKED_FILES, ...listedEntries.filter((entry) => entry.startsWith("!") === false)];
        const excludedEntries = listedEntries.filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1));

        return [
            UnreleasedChangeFinder.REPOSITORY_LICENCE,
            ...includedEntries.map((entry) => UnreleasedChangeFinder.pathspecFor(`${packageFolder}/${entry}`)),
            ...excludedEntries.map((pattern) => `:(exclude,glob)${packageFolder}/${pattern}`),
        ];
    }

    /**
     * A plain path matches itself and everything under it, as a folder in
     * a `files` list does. A pattern needs git's glob matching, where `**`
     * crosses folders.
     */
    private static pathspecFor(path: string): string
    {
        return UnreleasedChangeFinder.GLOB_CHARACTER_PATTERN.test(path) ? `:(glob)${path}` : path;
    }

    private async listCommits(revisionRange: string, pathspecs: readonly string[]): Promise<readonly ListedCommit[]>
    {
        const printedCommits = await this.runGit(["log", UnreleasedChangeFinder.COMMIT_FORMAT, revisionRange, "--", ...pathspecs]);

        return printedCommits
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) =>
            {
                const [shortHash = "", subject = ""] = line.split("\0");

                return { shortHash: shortHash, subject: subject };
            });
    }

    /**
     * Runs `git` in the repository's root and hands back what it printed.
     * A command that fails, or a git that cannot be started, throws
     * `GitHistoryError` with what git printed.
     */
    private async runGit(gitArguments: readonly string[]): Promise<string>
    {
        let gitProcess: Bun.Subprocess<"ignore", "pipe", "pipe">;

        try
        {
            gitProcess = Bun.spawn(["git", ...gitArguments], {
                cwd: this.repositoryRootPath,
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
