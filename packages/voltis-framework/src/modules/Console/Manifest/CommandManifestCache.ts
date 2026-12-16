import { mkdir } from "node:fs/promises";
import { dirname as dirnamePath, resolve as resolvePath } from "node:path";

import {
    commandManifestSchemaVersion,
    type CommandManifestFile,
    type CommandManifestFileEntry,
} from "#voltis/modules/Console/Manifest/CommandManifestEntry";

const defaultCacheRelativePath = "storage/framework/cache/command-manifest.json";

/**
 * Read/write access to the on-disk command manifest, mirroring the
 * container's `DependencyMapCache` discipline exactly: schema-version
 * check, basePath check, and silent discard of anything unreadable —
 * a bad cache is never an error, just a re-extract.
 */
export class CommandManifestCache
{
    public static readonly displayName: string = "CommandManifestCache";

    private readonly basePath: string;
    private readonly cacheFileAbsolutePath: string;

    public constructor(basePath: string, cacheRelativePath: string = defaultCacheRelativePath)
    {
        this.basePath = basePath;
        this.cacheFileAbsolutePath = resolvePath(basePath, cacheRelativePath);
    }

    public async read(): Promise<CommandManifestFile | null>
    {
        const cacheFile = Bun.file(this.cacheFileAbsolutePath);

        if (await cacheFile.exists() === false)
        {
            return null;
        }

        try
        {
            const parsedCacheFile = (await cacheFile.json()) as CommandManifestFile;

            if (this.isValidCacheFile(parsedCacheFile) === false)
            {
                return null;
            }

            if (parsedCacheFile.schemaVersion !== commandManifestSchemaVersion)
            {
                return null;
            }

            if (parsedCacheFile.basePath !== this.basePath)
            {
                return null;
            }

            return parsedCacheFile;
        }
        catch
        {
            return null;
        }
    }

    public async write(entries: readonly CommandManifestFileEntry[]): Promise<CommandManifestFile>
    {
        await mkdir(dirnamePath(this.cacheFileAbsolutePath), { recursive: true });

        const cacheFilePayload: CommandManifestFile = {
            schemaVersion: commandManifestSchemaVersion,
            basePath: this.basePath,
            entries: entries,
        };

        await Bun.write(this.cacheFileAbsolutePath, JSON.stringify(cacheFilePayload));

        return cacheFilePayload;
    }

    private isValidCacheFile(candidate: unknown): candidate is CommandManifestFile
    {
        if (candidate === null || typeof candidate !== "object")
        {
            return false;
        }

        const cacheFileCandidate = candidate as Partial<CommandManifestFile>;

        return typeof cacheFileCandidate.schemaVersion === "number"
            && typeof cacheFileCandidate.basePath === "string"
            && Array.isArray(cacheFileCandidate.entries);
    }
}
