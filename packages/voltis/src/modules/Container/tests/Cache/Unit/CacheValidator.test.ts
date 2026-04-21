import { describe, expect, test } from "bun:test";
import { CacheValidator } from "@voltis/modules/Container/Cache/CacheValidator";
import type {
    DependencyMapCacheFile,
    DependencyMapCacheFileEntry,
} from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";
import { dependencyMapCacheSchemaVersion } from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";

function createCacheFile(entries: readonly DependencyMapCacheFileEntry[]): DependencyMapCacheFile
{
    return {
        schemaVersion: dependencyMapCacheSchemaVersion,
        basePath: "/app",
        entries: entries,
    };
}

function createCacheEntry(fileRelativePath: string, sha256Hash: string): DependencyMapCacheFileEntry
{
    return {
        fileRelativePath: fileRelativePath,
        sha256Hash: sha256Hash,
        classMetadata: [],
    };
}

describe("CacheValidator", () => {
    describe("when there is no cache file at all", () => {
        test("marks every scanned file as stale and returns no valid entries", () => {
            const validator = new CacheValidator();
            const freshlyScannedFileHashes = new Map<string, string>([
                ["modules/Foo.ts", "hash-foo"],
                ["modules/Bar.ts", "hash-bar"],
            ]);

            const outcome = validator.validate(null, freshlyScannedFileHashes);

            expect([...outcome.staleFilePaths].sort()).toEqual(["modules/Bar.ts", "modules/Foo.ts"]);
            expect(outcome.validCachedEntries).toEqual([]);
        });
    });

    describe("when the cache file exists", () => {
        test("classifies matching-hash files as valid and no files as stale", () => {
            const validator = new CacheValidator();
            const cacheFile = createCacheFile([
                createCacheEntry("modules/Foo.ts", "hash-foo"),
                createCacheEntry("modules/Bar.ts", "hash-bar"),
            ]);
            const freshlyScannedFileHashes = new Map<string, string>([
                ["modules/Foo.ts", "hash-foo"],
                ["modules/Bar.ts", "hash-bar"],
            ]);

            const outcome = validator.validate(cacheFile, freshlyScannedFileHashes);

            expect(outcome.staleFilePaths).toEqual([]);
            expect(outcome.validCachedEntries).toHaveLength(2);
        });

        test("marks a single hash-mismatched file as stale while keeping other valid entries", () => {
            const validator = new CacheValidator();
            const cacheFile = createCacheFile([
                createCacheEntry("modules/Foo.ts", "hash-foo-old"),
                createCacheEntry("modules/Bar.ts", "hash-bar"),
            ]);
            const freshlyScannedFileHashes = new Map<string, string>([
                ["modules/Foo.ts", "hash-foo-new"],
                ["modules/Bar.ts", "hash-bar"],
            ]);

            const outcome = validator.validate(cacheFile, freshlyScannedFileHashes);

            expect(outcome.staleFilePaths).toEqual(["modules/Foo.ts"]);
            expect(outcome.validCachedEntries).toHaveLength(1);
            expect(outcome.validCachedEntries[0]?.fileRelativePath).toBe("modules/Bar.ts");
        });

        test("silently drops files present in the cache but missing from the fresh scan (deleted files)", () => {
            const validator = new CacheValidator();
            const cacheFile = createCacheFile([
                createCacheEntry("modules/Foo.ts", "hash-foo"),
                createCacheEntry("modules/Deleted.ts", "hash-deleted"),
            ]);
            const freshlyScannedFileHashes = new Map<string, string>([
                ["modules/Foo.ts", "hash-foo"],
            ]);

            const outcome = validator.validate(cacheFile, freshlyScannedFileHashes);

            expect(outcome.staleFilePaths).toEqual([]);
            expect(outcome.validCachedEntries).toHaveLength(1);
            expect(outcome.validCachedEntries[0]?.fileRelativePath).toBe("modules/Foo.ts");
        });

        test("marks files that appear in the fresh scan but not in the cache as stale", () => {
            const validator = new CacheValidator();
            const cacheFile = createCacheFile([
                createCacheEntry("modules/Foo.ts", "hash-foo"),
            ]);
            const freshlyScannedFileHashes = new Map<string, string>([
                ["modules/Foo.ts", "hash-foo"],
                ["modules/New.ts", "hash-new"],
            ]);

            const outcome = validator.validate(cacheFile, freshlyScannedFileHashes);

            expect(outcome.staleFilePaths).toEqual(["modules/New.ts"]);
            expect(outcome.validCachedEntries).toHaveLength(1);
        });

        test("handles a complex mix of matched, mismatched, deleted, and newly-added files", () => {
            const validator = new CacheValidator();
            const cacheFile = createCacheFile([
                createCacheEntry("modules/Unchanged.ts", "hash-unchanged"),
                createCacheEntry("modules/Changed.ts", "hash-changed-old"),
                createCacheEntry("modules/Deleted.ts", "hash-deleted"),
            ]);
            const freshlyScannedFileHashes = new Map<string, string>([
                ["modules/Unchanged.ts", "hash-unchanged"],
                ["modules/Changed.ts", "hash-changed-new"],
                ["modules/BrandNew.ts", "hash-brand-new"],
            ]);

            const outcome = validator.validate(cacheFile, freshlyScannedFileHashes);

            expect([...outcome.staleFilePaths].sort()).toEqual([
                "modules/BrandNew.ts",
                "modules/Changed.ts",
            ]);
            expect(outcome.validCachedEntries).toHaveLength(1);
            expect(outcome.validCachedEntries[0]?.fileRelativePath).toBe("modules/Unchanged.ts");
        });
    });
});
