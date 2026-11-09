import { join as joinPath, resolve as resolvePath } from "node:path";

export type ResolvedEntry = {
    /** Absolute path handed to `bun` as the script to run. */
    readonly absolutePath: string;
    /** The path as the operator wrote or expects it — printed in command output. */
    readonly relativePath: string;
};

/**
 * Decides what file `server:start` and `queue:start` spawn. The default
 * is always `main.ts` — dev parity, no stale-bundle surprises — and
 * running the compiled bundle is an explicit choice: `--dist` for the
 * canonical `dist/main.compiled.js`, or `--entry <path>` for anything
 * else.
 *
 * Pure path composition — existence is the launcher's pre-flight check,
 * so a missing entry surfaces inside its report.
 */
export class EntryResolver
{
    public static readonly displayName: string = "EntryResolver";

    private static readonly DEFAULT_ENTRY_RELATIVE_PATH: string = "main.ts";
    private static readonly DIST_BUNDLE_RELATIVE_PATH: string = "dist/main.compiled.js";

    public resolve(basePath: string, explicitEntryPath: string | null, preferDistBundle: boolean): ResolvedEntry
    {
        if (explicitEntryPath !== null)
        {
            return {
                absolutePath: resolvePath(basePath, explicitEntryPath),
                relativePath: explicitEntryPath,
            };
        }

        const relativePath = preferDistBundle
            ? EntryResolver.DIST_BUNDLE_RELATIVE_PATH
            : EntryResolver.DEFAULT_ENTRY_RELATIVE_PATH;

        return {
            absolutePath: joinPath(basePath, relativePath),
            relativePath: relativePath,
        };
    }
}
