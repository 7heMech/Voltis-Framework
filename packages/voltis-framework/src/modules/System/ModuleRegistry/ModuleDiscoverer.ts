import { dirname as dirnamePath, join as joinPath } from "node:path";
import { compareByCodeUnits } from "#voltis/modules/Container/MapCompilation/Helpers/compareByCodeUnits";
import type { CompiledClassRegistry } from "#voltis/modules/Container/Types/CompiledClassRegistry";
import { userlandModuleFileGlob, userlandSharedModuleFileGlob } from "#voltis/modules/System/ModuleRegistry/UserlandModuleConventions";

export type DiscoveredModuleFile = {
    readonly absolutePath: string;
    readonly relativePath: string;
};

export class ModuleDiscoverer
{
    public async discover(
        basePath: string,
        compiledClassRegistry?: CompiledClassRegistry | null
    ): Promise<readonly DiscoveredModuleFile[]>
    {
        // In bundled production, the filesystem under `modules/` is not present —
        // the user's code has been compiled into a single bundle. The compiled
        // class registry lists every userland *Module.ts that was discovered at
        // build time, so we synthesise the discovered-files list from it instead
        // of scanning. The shape returned here matches the dev-time scan exactly,
        // so downstream loaders (and error-message paths) need no special-casing.
        if (compiledClassRegistry !== undefined && compiledClassRegistry !== null)
        {
            const discoveredFromRegistry: DiscoveredModuleFile[] = compiledClassRegistry.moduleEntries.map(
                (compiledModuleEntry) => ({
                    absolutePath: joinPath(basePath, compiledModuleEntry.sourceFilePath),
                    relativePath: compiledModuleEntry.sourceFilePath,
                })
            );

            this.assertOneModuleFilePerDirectory(discoveredFromRegistry);

            return discoveredFromRegistry;
        }

        const discoveredModuleFiles: DiscoveredModuleFile[] = [];
        const scanOptions = { cwd: basePath, onlyFiles: true, absolute: false } as const;

        for await (const relativePath of new Bun.Glob(userlandModuleFileGlob).scan(scanOptions))
        {
            discoveredModuleFiles.push({
                absolutePath: joinPath(basePath, relativePath),
                relativePath: relativePath,
            });
        }

        for await (const relativePath of new Bun.Glob(userlandSharedModuleFileGlob).scan(scanOptions))
        {
            discoveredModuleFiles.push({
                absolutePath: joinPath(basePath, relativePath),
                relativePath: relativePath,
            });
        }

        this.assertOneModuleFilePerDirectory(discoveredModuleFiles);

        // The order a glob scan yields files in is the filesystem's. Sorted
        // by code unit, as a build lists its module entries, modules
        // register, run their events() hooks and boot in one order in
        // development and in a build — which fixes, among other things,
        // the order listeners from different modules run in.
        return discoveredModuleFiles.sort((firstFile, secondFile) =>
            compareByCodeUnits(firstFile.relativePath, secondFile.relativePath)
        );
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
