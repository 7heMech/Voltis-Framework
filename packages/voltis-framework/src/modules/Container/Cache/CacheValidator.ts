import type { DependencyMapCacheFile, DependencyMapCacheFileEntry } from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";

export type FreshlyScannedFileHashes = ReadonlyMap<string, string>;

export type CacheValidationOutcome = {
    readonly staleFilePaths: readonly string[];
    readonly validCachedEntries: readonly DependencyMapCacheFileEntry[];
};

export class CacheValidator
{
    public validate(
        cacheFile: DependencyMapCacheFile | null,
        freshlyScannedFileHashes: FreshlyScannedFileHashes
    ): CacheValidationOutcome
    {
        if (cacheFile === null)
        {
            // If the cache file is null, we assume all files are stale.
            return {
                staleFilePaths: [...freshlyScannedFileHashes.keys()],
                validCachedEntries: [],
            };
        }

        const validCachedEntries: DependencyMapCacheFileEntry[] = [];
        const staleFilePaths: string[] = [];
        const filePathsPresentInCache = new Set<string>();

        // Compare every cached entry against the fresh scan to classify it as reusable or stale.
        // Deleted files (no longer present on disk) are silently dropped so they never re-enter the map.
        // Entries whose hash still matches are kept; entries whose hash changed are marked stale for recompilation.
        for (const cachedEntry of cacheFile.entries)
        {
            filePathsPresentInCache.add(cachedEntry.fileRelativePath);

            const freshlyScannedHash = freshlyScannedFileHashes.get(cachedEntry.fileRelativePath);

            if (freshlyScannedHash === undefined)
            {
                continue;
            }

            if (freshlyScannedHash === cachedEntry.sha256Hash)
            {
                validCachedEntries.push(cachedEntry);
                continue;
            }

            staleFilePaths.push(cachedEntry.fileRelativePath);
        }

        // Catch brand-new files that exist in the fresh scan but were never recorded in the cache.
        // Without this pass, newly added source files would be silently skipped during recompilation.
        for (const scannedFileRelativePath of freshlyScannedFileHashes.keys())
        {
            if (!filePathsPresentInCache.has(scannedFileRelativePath))
            {
                staleFilePaths.push(scannedFileRelativePath);
            }
        }

        return {
            staleFilePaths: staleFilePaths,
            validCachedEntries: validCachedEntries,
        };
    }
}
