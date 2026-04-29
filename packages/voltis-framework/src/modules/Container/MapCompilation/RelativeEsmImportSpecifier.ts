import { relative as relativePath } from "node:path";

/**
 * Builds a relative ESM import specifier from a directory (expressed as a path
 * string, typically relative to the app root) to a second path (also relative
 * to the app root). Used for generated `import` lines where specifiers must
 * be valid in both `allowImportingTsExtensions: true` and `false` setups.
 */
export class RelativeEsmImportSpecifier
{
    /**
     * 1. Compute `path.relative` from `fromDirectoryPath` to `targetRelativePath`.
     * 2. Normalise backslashes to forward slashes.
     * 3. Strip a trailing `.ts` extension when present.
     * 4. Prepend `./` when the result is not already a `../` chain (Node’s
     *    `path.relative` can return a bare filename for same-directory targets,
     *    which is not a valid relative ESM specifier on its own).
     */
    public static fromDirectoryToTarget(
        fromDirectoryPath: string,
        targetRelativePath: string
    ): string
    {
        const computedRelative = relativePath(fromDirectoryPath, targetRelativePath);
        const normalisedPath = computedRelative.split("\\").join("/");
        const withoutTypeScriptExtension = normalisedPath.endsWith(".ts")
            ? normalisedPath.slice(0, -".ts".length)
            : normalisedPath;

        if (withoutTypeScriptExtension.startsWith(".."))
        {
            return withoutTypeScriptExtension;
        }

        return `./${withoutTypeScriptExtension}`;
    }
}
