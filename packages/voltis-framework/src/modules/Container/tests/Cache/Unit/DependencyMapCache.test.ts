import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath, sep } from "node:path";
import { DependencyMapCache } from "#voltis/modules/Container/Cache/DependencyMapCache";
import { dependencyMapCacheSchemaVersion } from "#voltis/modules/Container/Cache/DependencyMapCacheEntry";

describe("DependencyMapCache", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-cache-test-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("write then read roundtrip", () => {
        test("returns the exact payload that was written", async () => {
            const cache = new DependencyMapCache(tempBasePath);

            await cache.write([
                {
                    fileRelativePath: "modules/Foo.ts",
                    sha256Hash: "hash-foo",
                    classMetadata: [],
                },
            ]);

            const roundTripped = await cache.read();

            expect(roundTripped).not.toBeNull();
            expect(roundTripped?.schemaVersion).toBe(dependencyMapCacheSchemaVersion);
            expect(roundTripped?.basePath).toBe(tempBasePath);
            expect(roundTripped?.entries).toHaveLength(1);
            expect(roundTripped?.entries[0]?.fileRelativePath).toBe("modules/Foo.ts");
        });

        test("creates the cache directory recursively when it does not exist", async () => {
            const cache = new DependencyMapCache(tempBasePath);

            await cache.write([]);

            const cacheFile = Bun.file(
                joinPath(tempBasePath, "storage", "framework", "cache", "dependency-map.json")
            );
            expect(await cacheFile.exists()).toBe(true);
        });

        test("honours a custom relative cache path", async () => {
            const cache = new DependencyMapCache(tempBasePath, "custom/path/map.json");

            await cache.write([]);

            const cacheFile = Bun.file(joinPath(tempBasePath, "custom", "path", "map.json"));
            expect(await cacheFile.exists()).toBe(true);
        });
    });

    describe("read validation", () => {
        test("returns null when the cache file does not exist", async () => {
            const cache = new DependencyMapCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when the cache file contains malformed JSON", async () => {
            const cachePath = joinPath(
                tempBasePath,
                "storage",
                "framework",
                "cache",
                "dependency-map.json"
            );
            await Bun.write(cachePath, "this is not valid json{");

            const cache = new DependencyMapCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when the cache file schemaVersion does not match the current version", async () => {
            const cache = new DependencyMapCache(tempBasePath);
            const cachePath = joinPath(
                tempBasePath,
                "storage",
                "framework",
                "cache",
                "dependency-map.json"
            );

            await Bun.write(cachePath, JSON.stringify({
                schemaVersion: dependencyMapCacheSchemaVersion + 999,
                basePath: tempBasePath,
                entries: [],
            }));

            expect(await cache.read()).toBeNull();
        });

        test("returns null when the cache file was written for a different basePath", async () => {
            const cachePath = joinPath(
                tempBasePath,
                "storage",
                "framework",
                "cache",
                "dependency-map.json"
            );

            await Bun.write(cachePath, JSON.stringify({
                schemaVersion: dependencyMapCacheSchemaVersion,
                basePath: `${tempBasePath}${sep}other-app`,
                entries: [],
            }));

            const cache = new DependencyMapCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when required top-level fields are missing from the cache file", async () => {
            const cachePath = joinPath(
                tempBasePath,
                "storage",
                "framework",
                "cache",
                "dependency-map.json"
            );

            await Bun.write(cachePath, JSON.stringify({
                schemaVersion: dependencyMapCacheSchemaVersion,
                // basePath missing
                entries: [],
            }));

            const cache = new DependencyMapCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });
    });
});
