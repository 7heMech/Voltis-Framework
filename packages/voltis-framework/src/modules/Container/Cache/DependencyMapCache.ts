import { mkdir } from "node:fs/promises";
import { dirname as dirnamePath, resolve as resolvePath } from "node:path";
import type { DependencyMapCacheFile, DependencyMapCacheFileEntry } from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";
import { dependencyMapCacheSchemaVersion } from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";

const defaultCacheRelativePath = "storage/framework/cache/dependency-map.json";

export class DependencyMapCache
{
    private readonly basePath: string;
    private readonly cacheFileAbsolutePath: string;

    public constructor(basePath: string, cacheRelativePath: string = defaultCacheRelativePath)
    {
        this.basePath = basePath;
        this.cacheFileAbsolutePath = resolvePath(basePath, cacheRelativePath);
    }

    public async read(): Promise<DependencyMapCacheFile | null>
    {
        const cacheFile = Bun.file(this.cacheFileAbsolutePath);

        if (!(await cacheFile.exists()))
        {
            return null;
        }

        try
        {
            const parsedCacheFile = (await cacheFile.json()) as DependencyMapCacheFile;

            if (!this.isValidCacheFile(parsedCacheFile))
            {
                return null;
            }

            if (parsedCacheFile.schemaVersion !== dependencyMapCacheSchemaVersion)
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

    public async write(entries: readonly DependencyMapCacheFileEntry[]): Promise<void>
    {
        await mkdir(dirnamePath(this.cacheFileAbsolutePath), { recursive: true });

        const cacheFilePayload: DependencyMapCacheFile = {
            schemaVersion: dependencyMapCacheSchemaVersion,
            basePath: this.basePath,
            entries: entries,
        };

        await Bun.write(this.cacheFileAbsolutePath, JSON.stringify(cacheFilePayload));
    }

    private isValidCacheFile(candidate: unknown): candidate is DependencyMapCacheFile
    {
        if (candidate === null || typeof candidate !== "object")
        {
            return false;
        }

        const cacheFileCandidate = candidate as Partial<DependencyMapCacheFile>;

        if (typeof cacheFileCandidate.schemaVersion !== "number")
        {
            return false;
        }

        if (typeof cacheFileCandidate.basePath !== "string")
        {
            return false;
        }

        if (!Array.isArray(cacheFileCandidate.entries))
        {
            return false;
        }

        return true;
    }
}
