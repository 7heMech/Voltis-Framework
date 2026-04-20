import { join as joinPath } from "node:path";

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

        return discoveredModuleFiles;
    }
}
