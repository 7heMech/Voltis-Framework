import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename as baseNameOf, join as joinPath } from "node:path";
import { DeclarationBuild } from "./DeclarationBuild";
import { PackageArchive } from "./PackageArchive";
import { PackageBuildRecord } from "./PackageBuildRecord";
import { ReleaseManifest } from "./ReleaseManifest";
import type { CompilerRunResult } from "./Types/CompilerRunResult";
import type { PackageBuildOptions } from "./Types/PackageBuildOptions";
import type { PackageBuildResult } from "./Types/PackageBuildResult";
import { UntrackedFileFinder } from "./UntrackedFileFinder";

/**
 * Builds the file that is published: the package's source, as its
 * `files` list names it, with the repository's licence. For the
 * framework's package, the file also holds the declaration files an
 * application's type-check reads and a manifest that leads to them.
 *
 * The repository holds source only. The declarations and the published
 * manifest exist only in the file this builds, so the build works in a
 * temporary folder. Outside that folder it touches only the destination
 * folder:
 *
 * 1. It removes the destination folder, so a file of an older version
 *    never sits beside the new one, and a refused build leaves none.
 * 2. It packs the package and unpacks the result. The temporary folder
 *    then holds exactly the files that ship.
 * 3. It refuses the build when one of those files is not tracked by
 *    git, since a pack takes a stray file as readily as a source file.
 * 4. For a package that ships declarations, it builds them from those
 *    files alone, so a shipped file that imports a file the `files` list
 *    left out fails here, and replaces the manifest with the published
 *    one. A package that ships none keeps its manifest as committed.
 * 5. It packs the temporary folder into the destination folder.
 * 6. It writes a record beside the file of the commit it was built from,
 *    and whether the package's files had uncommitted changes
 *    (`PackageBuildRecord`), which `bun run release:status` reads to say
 *    whether the file is one a release can publish.
 *
 * A release publishes the file this hands back, so the file that was
 * checked is the file that is published.
 */
export class PackageBuilder
{
    private static readonly WORKING_DIRECTORY_PREFIX: string = "voltis-package-build-";
    private static readonly MANIFEST_FILE_NAME: string = "package.json";
    private static readonly MANIFEST_INDENTATION: number = 2;

    public constructor(private readonly options: PackageBuildOptions)
    {
    }

    /**
     * The builder of the framework's own package, given the framework
     * package's folder. The file is written into that folder's `dist/`,
     * which the repository ignores.
     */
    public static forFramework(frameworkRootPath: string): PackageBuilder
    {
        return new PackageBuilder({
            packageRootPath: frameworkRootPath,
            declarations: { kind: "built-from-source", nodeModulesPath: joinPath(frameworkRootPath, "node_modules") },
            licenceFilePath: joinPath(frameworkRootPath, "..", "..", "LICENSE"),
            destinationDirectoryPath: joinPath(frameworkRootPath, "dist"),
        });
    }

    /**
     * The builder of `create-voltis`, given its package's folder. It
     * ships no declarations, since nothing imports it. The file is
     * written into that folder's `dist/`, which the repository ignores.
     */
    public static forCreateVoltis(createVoltisRootPath: string): PackageBuilder
    {
        return new PackageBuilder({
            packageRootPath: createVoltisRootPath,
            declarations: { kind: "none" },
            licenceFilePath: joinPath(createVoltisRootPath, "..", "..", "LICENSE"),
            destinationDirectoryPath: joinPath(createVoltisRootPath, "dist"),
        });
    }

    public async build(): Promise<PackageBuildResult>
    {
        await rm(this.options.destinationDirectoryPath, { recursive: true, force: true });

        // The real path, so the declaration maps name the staged source
        // by one spelling.
        const workingDirectoryPath = await realpath(
            await mkdtemp(joinPath(tmpdir(), PackageBuilder.WORKING_DIRECTORY_PREFIX))
        );

        try
        {
            const stagedPackagePath = joinPath(workingDirectoryPath, "package");
            const sourceArchivePath = await PackageArchive.pack(
                this.options.packageRootPath,
                joinPath(workingDirectoryPath, "source-only")
            );

            await PackageArchive.unpackInto(sourceArchivePath, stagedPackagePath);

            // Checked before the licence and the declarations are added,
            // since the build makes those files itself.
            const untrackedFiles = await new UntrackedFileFinder(this.options.packageRootPath).findIn(stagedPackagePath);

            if (untrackedFiles.length > 0)
            {
                return { outcome: "untracked-files-packed", untrackedFiles: untrackedFiles };
            }

            await this.addLicenceTo(stagedPackagePath);

            if (this.options.declarations.kind === "built-from-source")
            {
                const declarationBuildResult = await this.buildDeclarationsIn(
                    stagedPackagePath,
                    this.options.declarations.nodeModulesPath
                );

                if (declarationBuildResult.outcome === "failed")
                {
                    return { outcome: "declarations-not-built", diagnostics: declarationBuildResult.diagnostics };
                }

                await this.writePublishedManifestIn(stagedPackagePath);
            }

            const archiveFilePath = await PackageArchive.pack(stagedPackagePath, this.options.destinationDirectoryPath);

            await PackageBuildRecord.writeFor(archiveFilePath, this.options.packageRootPath, this.options.licenceFilePath);

            return { outcome: "built", archiveFilePath: archiveFilePath };
        }
        finally
        {
            await rm(workingDirectoryPath, { recursive: true, force: true });
        }
    }

    /**
     * A pack takes a licence file from the package's own folder. The
     * repository keeps one, at its root, so it is copied in.
     */
    private async addLicenceTo(stagedPackagePath: string): Promise<void>
    {
        const stagedLicencePath = joinPath(stagedPackagePath, baseNameOf(this.options.licenceFilePath));

        if (existsSync(stagedLicencePath) === false)
        {
            await copyFile(this.options.licenceFilePath, stagedLicencePath);
        }
    }

    /**
     * Build the declarations of the staged source into the staged
     * package. The staged files import the package's dependencies, which
     * are not staged, so `node_modules` is linked in for the build and
     * taken out again before the package is packed.
     */
    private async buildDeclarationsIn(stagedPackagePath: string, nodeModulesPath: string): Promise<CompilerRunResult>
    {
        const linkedNodeModulesPath = joinPath(stagedPackagePath, "node_modules");

        await symlink(nodeModulesPath, linkedNodeModulesPath, "dir");

        try
        {
            return await new DeclarationBuild({
                packageRootPath: stagedPackagePath,
                outputDirectoryPath: joinPath(stagedPackagePath, ReleaseManifest.DECLARATIONS_FOLDER_NAME),
                nodeModulesPath: nodeModulesPath,
                excludedSourceGlobs: [],
            }).build();
        }
        finally
        {
            await rm(linkedNodeModulesPath, { force: true });
        }
    }

    private async writePublishedManifestIn(stagedPackagePath: string): Promise<void>
    {
        const manifestPath = joinPath(stagedPackagePath, PackageBuilder.MANIFEST_FILE_NAME);
        const committedManifest = JSON.parse(await readFile(manifestPath, "utf-8")) as unknown;
        const publishedManifest = ReleaseManifest.fromCommitted(committedManifest);

        await writeFile(
            manifestPath,
            `${JSON.stringify(publishedManifest, null, PackageBuilder.MANIFEST_INDENTATION)}\n`,
            "utf-8"
        );
    }
}
