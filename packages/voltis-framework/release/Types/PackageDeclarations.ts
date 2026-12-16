/**
 * Whether a published package ships declaration files. The framework's
 * package does: an application's type-check reads them, so a build makes
 * them from the source that ships and publishes a manifest that leads to
 * them. `create-voltis` is a command nothing imports, so it ships none,
 * and its manifest is published as the repository commits it.
 */
export type PackageDeclarations =
    | {
        readonly kind: "built-from-source";

        /**
         * The `node_modules` folder holding the TypeScript compiler and
         * the packages the source imports.
         */
        readonly nodeModulesPath: string;
    }
    | { readonly kind: "none" };
