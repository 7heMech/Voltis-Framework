import { basename, join as joinPath } from "node:path";
import type { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";

const CONFIG_FILE_GLOB = "config/*.ts";

export class ConfigLoader
{
    public async loadInto(basePath: string, configRepository: ConfigRepository): Promise<void>
    {
        const discoveredRelativePaths = await this.discoverConfigFiles(basePath);

        for (const relativePath of discoveredRelativePaths)
        {
            await this.loadConfigFile(basePath, relativePath, configRepository);
        }
    }

    private async discoverConfigFiles(basePath: string): Promise<readonly string[]>
    {
        const configFilesGlob = new Bun.Glob(CONFIG_FILE_GLOB);
        const discoveredPaths: string[] = [];

        const scanIterator = configFilesGlob.scan({
            cwd: basePath,
            onlyFiles: true,
            absolute: false,
        });

        for await (const relativePath of scanIterator)
        {
            discoveredPaths.push(relativePath);
        }

        discoveredPaths.sort();

        return discoveredPaths;
    }

    private async loadConfigFile(
        basePath: string,
        relativePath: string,
        configRepository: ConfigRepository
    ): Promise<void>
    {
        const absolutePath = joinPath(basePath, relativePath);
        const namespace = basename(relativePath, ".ts");
        const importedModule: Record<string, unknown> = await import(absolutePath);
        const configValue = this.extractConfigExport(importedModule, relativePath);

        configRepository.register(namespace, configValue, relativePath);
    }

    private extractConfigExport(importedModule: Record<string, unknown>, relativePath: string): unknown
    {
        const exportEntries = Object.entries(importedModule).filter(

            function filterOutDefaultExport(entry): boolean
            {
                return entry[0] !== "default";
            }
        );

        if (exportEntries.length === 0)
        {
            throw new Error(
                `Config file '${relativePath}' does not export any values. ` +
                `Expected a single named export, e.g. export const appConfig = { ... };`
            );
        }

        if (exportEntries.length > 1)
        {
            const exportNames = exportEntries.map(

                function readExportName(entry): string
                {
                    return entry[0];
                }

            ).join(", ");

            throw new Error(
                `Config file '${relativePath}' exports multiple values (${exportNames}). ` +
                `Expected a single named export containing the config object.`
            );
        }

        const onlyExport = exportEntries[0];

        if (onlyExport === undefined)
        {
            throw new Error(`Config file '${relativePath}' produced no usable export.`);
        }

        return onlyExport[1];
    }
}
