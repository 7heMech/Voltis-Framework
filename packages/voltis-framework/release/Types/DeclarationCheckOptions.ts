/**
 * What one declaration check is given. Every path is absolute.
 */
export type DeclarationCheckOptions = {
    /** The package folder: its `package.json`, its `tsconfig.json` and its `src/`. */
    readonly packageRootPath: string;

    /**
     * The `node_modules` folder holding the TypeScript compiler and the
     * packages the source imports.
     */
    readonly nodeModulesPath: string;

    /**
     * The files that are type-checked against the declarations, as
     * globs relative to the package folder: the package's tests and
     * test helpers. The declarations are built without them, since
     * none of them is published.
     */
    readonly checkedSourceGlobs: readonly string[];
};
