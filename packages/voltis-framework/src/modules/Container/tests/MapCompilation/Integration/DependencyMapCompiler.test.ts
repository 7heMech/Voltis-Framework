import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { DependencyMapCompiler } from "#voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";
import { fixtureUserlandBasePath } from "#voltis/modules/Testing/Internal/Container/FixtureUserlandHelpers";

const fixtureBasePath = fixtureUserlandBasePath();
const fixtureCacheFilePath = joinPath(fixtureBasePath, "storage/framework/cache/dependency-map.json");

async function clearFixtureCache(): Promise<void>
{
    await rm(fixtureCacheFilePath, { force: true });
}

describe("DependencyMapCompiler integration", () => {
    beforeEach(async () => {
        await clearFixtureCache();
    });

    afterEach(async () => {
        await clearFixtureCache();
    });

    describe("happy path (cold, no cache)", () => {
        test("compiles every source file in the fixture userland into the dependency map", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            expect(artefacts.dependencyMap.has("modules/Billing/Application/Services/InvoiceService.ts#InvoiceService")).toBe(true);
            expect(artefacts.dependencyMap.has("modules/Billing/Application/Services/BillingOrchestrator.ts#BillingOrchestrator")).toBe(true);
            expect(artefacts.dependencyMap.has("modules/Billing/Infrastructure/Persistence/InMemoryInvoiceRepository.ts#InMemoryInvoiceRepository")).toBe(true);
            expect(artefacts.dependencyMap.has("shared/Base.ts#BaseSharedService")).toBe(true);
        });

        test("resolves cross-file class references into dependency keys for non-primitive parameters", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            const orchestrator = artefacts.dependencyMap.get(
                "modules/Billing/Application/Services/BillingOrchestrator.ts#BillingOrchestrator"
            );

            expect(orchestrator?.constructorParameters[0]?.dependencyKey).toBe(
                "modules/Billing/Application/Services/InvoiceService.ts#InvoiceService"
            );
        });

        test("marks primitive parameters as isPrimitive: true and leaves dependencyKey null", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            const primitiveConsumer = artefacts.dependencyMap.get(
                "modules/Primitives/PrimitiveConsumer.ts#PrimitiveConsumer"
            );

            expect(primitiveConsumer?.constructorParameters).toEqual([
                { name: "id", declaredTypeName: "string", dependencyKey: null, isOptional: false, isPrimitive: true },
                { name: "count", declaredTypeName: "number", dependencyKey: null, isOptional: false, isPrimitive: true },
                { name: "active", declaredTypeName: "boolean", dependencyKey: null, isOptional: false, isPrimitive: true },
                { name: "tag", declaredTypeName: "string", dependencyKey: null, isOptional: true, isPrimitive: true },
            ]);
        });

        test("builds a classNameIndex mapping each class name to its canonical key(s)", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            const invoiceServiceKeys = artefacts.classNameIndex.get("InvoiceService");
            expect(invoiceServiceKeys).toEqual([
                "modules/Billing/Application/Services/InvoiceService.ts#InvoiceService",
            ]);
        });

        test("records both occurrences of a duplicate class name across different files", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            const duplicateNameKeys = artefacts.classNameIndex.get("DuplicateName");
            expect(duplicateNameKeys).not.toBeUndefined();
            expect(duplicateNameKeys?.length).toBe(2);
            expect(duplicateNameKeys).toContain("modules/Collisions/FirstHome/DuplicateName.ts#DuplicateName");
            expect(duplicateNameKeys).toContain("modules/Collisions/SecondHome/DuplicateName.ts#DuplicateName");
        });

        // Relies on `DefaultExportService.ts` using `export default class` on purpose
        // (see file comment there). Userland should still prefer named exports.
        test("records default export kind for export default class declarations", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            const defaultExportClassKey =
                "modules/DefaultExportService/DefaultExportService.ts#DefaultExportService";
            const metadata = artefacts.dependencyMap.get(defaultExportClassKey);

            expect(metadata).not.toBeUndefined();
            expect(metadata?.exportKind).toBe(ClassExportKind.DEFAULT);
        });

        // The `export const Alias = LocalClass` form is one of the supported static
        // export paths the bundler can follow into a production class registry: the
        // class declaration has no `export` keyword, but the exported alias is a bare
        // identifier referencing the class, so the bundler keeps the class alive AND
        // exposes it through the alias name. The compiler must therefore classify
        // such a class as a NAMED export whose registry import binding is the alias
        // identifier — otherwise the class would be missing from the compiled class
        // registry in production and `findClassKeyForConstructor` would silently fall
        // back to the minification-unsafe classNameIndex path.
        test("classifies a class as NAMED-via-alias when reached through `export const Alias = Class`", async () => {
            const compiler = new DependencyMapCompiler();

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            const classKey = "modules/BindController/BoundControllerDefinition.ts#BoundControllerDefinition";
            const classMetadata = artefacts.dependencyMap.get(classKey);

            expect(classMetadata).not.toBeUndefined();
            expect(classMetadata?.exportKind).toBe(ClassExportKind.NAMED);
            expect(classMetadata?.registryNamedExportIdentifier).toBe("boundControllerHandle");
            expect(artefacts.classNameIndex.get("BoundControllerDefinition")).toEqual([classKey]);

            // Dependency metadata is walked too — the definition class's constructor
            // takes a BoundControllerCollaborator, which the container will need to
            // auto-inject when the wrapper value is resolved via direct reference.
            expect(classMetadata?.constructorParameters).toHaveLength(1);
            expect(classMetadata?.constructorParameters[0]?.declaredTypeName).toBe("BoundControllerCollaborator");
        });
    });

    describe("cache behaviour", () => {
        test("writes a cache file when useCache is true and the cache did not exist", async () => {
            const compiler = new DependencyMapCompiler();

            await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            expect(await Bun.file(fixtureCacheFilePath).exists()).toBe(true);
        });

        test("returns the same dependency map content on a second run using the cache", async () => {
            const compiler = new DependencyMapCompiler();

            const firstRun = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });
            const secondRun = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            expect(secondRun.dependencyMap.size).toBe(firstRun.dependencyMap.size);
            for (const [key, firstMetadata] of firstRun.dependencyMap)
            {
                const secondMetadata = secondRun.dependencyMap.get(key);
                expect(secondMetadata?.className).toBe(firstMetadata.className);
                expect(secondMetadata?.exportKind).toBe(firstMetadata.exportKind);
                expect(secondMetadata?.registryNamedExportIdentifier).toBe(
                    firstMetadata.registryNamedExportIdentifier
                );
                expect(secondMetadata?.constructorParameters).toEqual(firstMetadata.constructorParameters);
            }
        });

        test("rebuilds the map when the cache schemaVersion on disk is invalid", async () => {
            const compiler = new DependencyMapCompiler();
            await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            const cacheContent = await Bun.file(fixtureCacheFilePath).json() as { schemaVersion: number };
            cacheContent.schemaVersion = 999;
            await Bun.write(fixtureCacheFilePath, JSON.stringify(cacheContent));

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            expect(artefacts.dependencyMap.size).toBeGreaterThan(0);
        });

        test("rebuilds the map when the cache basePath on disk does not match the current basePath", async () => {
            const compiler = new DependencyMapCompiler();
            await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            const cacheContent = await Bun.file(fixtureCacheFilePath).json() as { basePath: string };
            cacheContent.basePath = "/somewhere/else";
            await Bun.write(fixtureCacheFilePath, JSON.stringify(cacheContent));

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            expect(artefacts.dependencyMap.size).toBeGreaterThan(0);
        });

        test("does not write a cache file when useCache is false", async () => {
            const compiler = new DependencyMapCompiler();

            await compiler.compile({
                basePath: fixtureBasePath,
                useCache: false,
            });

            expect(await Bun.file(fixtureCacheFilePath).exists()).toBe(false);
        });

        test("rebuilds the entire map when at least one cached entry's hash does not match the fresh scan", async () => {
            const compiler = new DependencyMapCompiler();
            await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            const cacheContent = await Bun.file(fixtureCacheFilePath).json() as {
                readonly entries: { readonly fileRelativePath: string; sha256Hash: string }[];
            };
            const firstEntry = cacheContent.entries[0];
            if (firstEntry === undefined)
            {
                throw new Error("Fixture cache was empty; cannot run stale-entry test.");
            }
            firstEntry.sha256Hash = "0".repeat(64);
            await Bun.write(fixtureCacheFilePath, JSON.stringify(cacheContent));

            const artefacts = await compiler.compile({
                basePath: fixtureBasePath,
                useCache: true,
            });

            expect(artefacts.dependencyMap.size).toBeGreaterThan(0);
        });
    });
});
