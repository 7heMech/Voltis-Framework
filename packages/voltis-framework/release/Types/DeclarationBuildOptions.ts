/**
 * What one declaration build is given. Every path is absolute.
 */
export type DeclarationBuildOptions = {
    /** The package folder. Its `src/` is built, under its own `tsconfig.json`. */
    readonly packageRootPath: string;

    /**
     * The folder the declarations are written into, laid out as `src/`
     * is. The build adds to it and never clears it.
     */
    readonly outputDirectoryPath: string;

    /**
     * The `node_modules` folder holding the TypeScript compiler and the
     * type packages the package's `tsconfig.json` names.
     */
    readonly nodeModulesPath: string;

    /**
     * The source the build leaves out, as globs relative to the package
     * folder. With an empty list, every file under `src/` is built.
     */
    readonly excludedSourceGlobs: readonly string[];
};
