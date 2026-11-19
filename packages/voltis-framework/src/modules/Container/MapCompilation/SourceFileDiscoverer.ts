import { join as joinPath } from "node:path";

export type DiscoveredSourceFile = {
    readonly absolutePath: string;
    readonly relativePath: string;
};

const scanRootDirectories: readonly string[] = ["modules", "shared"];
const excludedFilePatterns: readonly string[] = [
    "**/node_modules/**",
    "**/tests/**",
    "**/*.test.ts",
    "**/*.spec.ts",
    "**/dist/**",
    "**/build/**",
    // An application's browser code: a module's own `resources/` folder
    // and the shared one. Those files import stylesheets, components and
    // the browser's own APIs, which the server cannot load, and every
    // exported class the scan finds is imported into the server's
    // bundle. Both patterns are anchored and lowercase, and `Bun.Glob`
    // matches case as written, so a module's `Interface/Resources/`
    // folder, which holds server classes, is still scanned.
    "modules/*/resources/**",
    "shared/resources/**",
];

// Pre-compile exclusion glob patterns once at module load. These are static and never change,
// so recreating them per file (potentially hundreds of times) would waste allocations.
const excludedFileGlobs: readonly Bun.Glob[] = excludedFilePatterns.map((pattern) => new Bun.Glob(pattern));

export class SourceFileDiscoverer
{
    public async discover(basePath: string): Promise<readonly DiscoveredSourceFile[]>
    {
        const discoveredFiles: DiscoveredSourceFile[] = [];

        for (const rootDirectory of scanRootDirectories)
        {
            const glob = new Bun.Glob(`${rootDirectory}/**/*.ts`);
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

        return discoveredFiles;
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
