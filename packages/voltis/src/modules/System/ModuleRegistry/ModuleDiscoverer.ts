import { dirname as dirnamePath, join as joinPath } from "node:path";

export type DiscoveredModuleFile = {
    readonly absolutePath: string;
    readonly relativePath: string;
};

export class ModuleDiscoverer
{
    public async discover(basePath: string): Promise<readonly DiscoveredModuleFile[]>
    {
        const moduleFilesGlob = new Bun.Glob("modules/*/*Module.ts");
        const discoveredModuleFiles: DiscoveredModuleFile[] = [];

        const scanIterator = moduleFilesGlob.scan({
            cwd: basePath,
            onlyFiles: true,
            absolute: false,
        });

        for await (const relativePath of scanIterator)
        {
            discoveredModuleFiles.push({
                absolutePath: joinPath(basePath, relativePath),
                relativePath: relativePath,
            });
        }

        this.assertOneModuleFilePerDirectory(discoveredModuleFiles);

        return discoveredModuleFiles;
    }

    private assertOneModuleFilePerDirectory(discoveredModuleFiles: readonly DiscoveredModuleFile[]): void
    {
        // Group every discovered *Module.ts file by its immediate parent directory
        // (e.g. modules/Calendar). Each userland module must declare exactly one
        // *Module.ts entry point so boot behaviour stays predictable.
        const filesByModuleDirectory = new Map<string, string[]>();

        for (const discoveredModuleFile of discoveredModuleFiles)
        {
            const moduleDirectory = dirnamePath(discoveredModuleFile.relativePath);
            let pathsForDirectory = filesByModuleDirectory.get(moduleDirectory);

            if (pathsForDirectory === undefined)
            {
                pathsForDirectory = [];
                filesByModuleDirectory.set(moduleDirectory, pathsForDirectory);
            }

            pathsForDirectory.push(discoveredModuleFile.relativePath);
        }

        for (const [moduleDirectory, relativePaths] of filesByModuleDirectory)
        {
            if (relativePaths.length <= 1)
            {
                continue;
            }

            throw new Error(
                `Module directory '${moduleDirectory}/' contains multiple *Module.ts files: ${relativePaths.join(", ")}. ` +
                `Each userland module must contain exactly one *Module.ts file.`
            );
        }
    }
}
