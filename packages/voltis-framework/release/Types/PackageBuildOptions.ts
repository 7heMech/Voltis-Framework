import type { PackageDeclarations } from "./PackageDeclarations";

/**
 * What one build of the published package is given. Every path is
 * absolute.
 */
export type PackageBuildOptions = {
    /** The package folder in the repository: its `package.json`, with its `files` list, and its source. */
    readonly packageRootPath: string;

    /** Whether the package ships declaration files, and where the compiler that builds them is. */
    readonly declarations: PackageDeclarations;

    /**
     * The repository's licence file. It is copied into the package,
     * which holds no copy of its own.
     */
    readonly licenceFilePath: string;

    /**
     * The folder the finished file is written into, with the record of
     * what it was built from. The build removes it first, with everything
     * in it, so a file of an older version never sits beside the new one,
     * and a refused build leaves no file there.
     */
    readonly destinationDirectoryPath: string;
};
