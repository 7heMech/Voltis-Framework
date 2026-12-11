/**
 * What one build of the published package is given. Every path is
 * absolute.
 */
export type PackageBuildOptions = {
    /** The package folder in the repository: its `package.json`, with its `files` list, and its source. */
    readonly packageRootPath: string;

    /**
     * The `node_modules` folder holding the TypeScript compiler and the
     * packages the source imports.
     */
    readonly nodeModulesPath: string;

    /**
     * The repository's licence file. It is copied into the package,
     * which holds no copy of its own.
     */
    readonly licenceFilePath: string;

    /** The folder the finished file is written into. It is created when it is not there. */
    readonly destinationDirectoryPath: string;
};
