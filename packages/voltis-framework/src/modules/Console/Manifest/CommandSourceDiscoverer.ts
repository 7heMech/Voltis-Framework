import { join as joinPath } from "node:path";

export type DiscoveredCommandSourceFile = {
    readonly absolutePath: string;
    readonly relativePath: string;
};

/**
 * Where userland commands live, by convention: a module's
 * `Interface/Commands/` directory or the shared equivalent. The narrow
 * roots keep manifest compilation proportional to command count, not
 * app size.
 */
const commandSourceGlobPatterns: readonly string[] = [
    "modules/*/Interface/Commands/**/*.ts",
    "shared/Interface/Commands/**/*.ts",
];

const excludedFilePatterns: readonly string[] = [
    "**/node_modules/**",
    "**/tests/**",
    "**/*.test.ts",
    "**/*.spec.ts",
    "**/dist/**",
    "**/build/**",
];

// Pre-compiled once at module load — static patterns, hot per-file loop.
const excludedFileGlobs: readonly Bun.Glob[] = excludedFilePatterns.map((pattern) => new Bun.Glob(pattern));

/**
 * Finds every userland command source file for the manifest compiler,
 * using the same exclusion discipline as the container's
 * `SourceFileDiscoverer`.
 */
export class CommandSourceDiscoverer
{
    public static readonly displayName: string = "CommandSourceDiscoverer";

    public async discover(basePath: string): Promise<readonly DiscoveredCommandSourceFile[]>
    {
        const discoveredFiles: DiscoveredCommandSourceFile[] = [];

        for (const globPattern of commandSourceGlobPatterns)
        {
            const glob = new Bun.Glob(globPattern);
            const scanIterator = glob.scan({
                cwd: basePath,
                onlyFiles: true,
                absolute: false,
            });

            for await (const relativePath of scanIterator)
            {
                if (this.isExcluded(relativePath))
                {
                    continue;
                }

                discoveredFiles.push({
                    absolutePath: joinPath(basePath, relativePath),
                    relativePath: relativePath,
                });
            }
        }

        return discoveredFiles.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    }

    private isExcluded(relativePath: string): boolean
    {
        for (const patternGlob of excludedFileGlobs)
        {
            if (patternGlob.match(relativePath))
            {
                return true;
            }
        }

        return false;
    }
}
