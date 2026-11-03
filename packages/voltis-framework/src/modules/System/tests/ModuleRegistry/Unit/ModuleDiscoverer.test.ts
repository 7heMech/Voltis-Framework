import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { ModuleDiscoverer } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";
import {
    userlandModuleFileGlob,
    userlandModuleFilePattern,
    userlandSharedModuleFileGlob,
} from "@voltis/modules/System/ModuleRegistry/UserlandModuleConventions";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import { ClassRegistryEmitter } from "@voltis/modules/Container/MapCompilation/ClassRegistryEmitter";
import { compareByCodeUnits } from "@voltis/modules/Container/MapCompilation/Helpers/compareByCodeUnits";
import { createTestClassMetadata, createTestDependencyMap } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

async function writeFixtureFile(absolutePath: string, contents: string = ""): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

function makeRegistry(moduleFilePaths: readonly string[]): CompiledClassRegistry
{
    return {
        byClassKey: new Map(),
        byConstructor: new Map(),
        moduleEntries: moduleFilePaths.map((sourceFilePath) => ({
            sourceFilePath: sourceFilePath,
            candidateModuleConstructors: [],
        })),
    };
}

describe("ModuleDiscoverer", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-module-discoverer-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("discover — filesystem (no compiled registry)", () => {
        test("finds each modules/<Name>/<Name>Module.ts file at the one-level depth", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual([
                "modules/Billing/BillingModule.ts",
                "modules/Calendar/CalendarModule.ts",
            ]);
        });

        test("does NOT discover module files nested deeper than one level (current MVP rule)", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/Sub/NestedModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
        });

        test("does not discover a basename of exactly Module.ts (prefix before Module.ts is required)", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/Module.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual(["modules/Billing/BillingModule.ts"]);
            expect(userlandModuleFilePattern.test("modules/Billing/Module.ts")).toBe(false);
            expect(new Bun.Glob(userlandModuleFileGlob).match("modules/Billing/Module.ts")).toBe(false);
        });

        test("throws with a clear error when a single module directory contains multiple *Module.ts files", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/LegacyBillingModule.ts"));

            const discoverer = new ModuleDiscoverer();

            await expect(discoverer.discover(tempBasePath)).rejects.toThrow(
                /Each userland module must contain exactly one \*Module\.ts file/
            );
        });

        test("returns an empty array when no module files exist", async () => {
            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
        });

        test("returns absolute and relative paths for each discovered module file", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const [discoveredFile] = await discoverer.discover(tempBasePath);

            expect(discoveredFile?.relativePath).toBe("modules/Calendar/CalendarModule.ts");
            expect(discoveredFile?.absolutePath.endsWith("modules/Calendar/CalendarModule.ts")).toBe(true);
        });
    });

    describe("discover — compiled registry (prod build path, no filesystem)", () => {
        // In a production bundle the modules/ directory is not on disk.
        // ModuleDiscoverer must synthesise DiscoveredModuleFile entries directly
        // from the registry's moduleEntries, skipping Bun.Glob entirely.

        test("returns DiscoveredModuleFile entries synthesised from the registry moduleEntries", async () => {
            const registry = makeRegistry([
                "modules/Calendar/CalendarModule.ts",
                "modules/Billing/BillingModule.ts",
            ]);

            const discoverer = new ModuleDiscoverer();
            // No files written to disk — ensures the filesystem is not consulted.
            const discovered = await discoverer.discover(tempBasePath, registry);

            const relativePaths = discovered.map((d) => d.relativePath).sort();
            expect(relativePaths).toEqual([
                "modules/Billing/BillingModule.ts",
                "modules/Calendar/CalendarModule.ts",
            ]);
        });

        test("absolutePath is basePath + relativePath for registry-synthesised entries", async () => {
            const registry = makeRegistry(["modules/Calendar/CalendarModule.ts"]);

            const discoverer = new ModuleDiscoverer();
            const [discovered] = await discoverer.discover(tempBasePath, registry);

            expect(discovered?.relativePath).toBe("modules/Calendar/CalendarModule.ts");
            expect(discovered?.absolutePath).toBe(
                joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts")
            );
        });

        test("returns an empty array when the registry has no moduleEntries", async () => {
            const registry = makeRegistry([]);

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath, registry);

            expect(discovered).toHaveLength(0);
        });

        test("applies the one-module-per-directory guard to registry entries too", async () => {
            // The guard must be enforced even in prod — a corrupted or hand-edited
            // registry with two entries in the same directory should fail loudly.
            const registry = makeRegistry([
                "modules/Billing/BillingModule.ts",
                "modules/Billing/LegacyBillingModule.ts",
            ]);

            const discoverer = new ModuleDiscoverer();

            await expect(discoverer.discover(tempBasePath, registry)).rejects.toThrow(
                /Each userland module must contain exactly one \*Module\.ts file/
            );
        });

        test("does not fall through to Bun.Glob when the registry is provided — no disk files needed", async () => {
            // The temp directory has no modules/ folder at all.
            // If Bun.Glob were called it would return nothing and the test would pass anyway,
            // but the entries returned must come from the registry, not from the scan.
            const registry = makeRegistry(["modules/Orders/OrdersModule.ts"]);

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath, registry);

            // One entry from the registry — proves the disk was not consulted.
            expect(discovered).toHaveLength(1);
            expect(discovered[0]?.relativePath).toBe("modules/Orders/OrdersModule.ts");
        });

        test("null is treated the same as no registry — falls back to filesystem scan", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath, null);

            expect(discovered).toHaveLength(1);
            expect(discovered[0]?.relativePath).toBe("modules/Billing/BillingModule.ts");
        });
    });

    describe("discover — the order modules come back in", () => {
        // Modules register, run their events() hooks and boot in this
        // order, so it decides the order listeners from different modules
        // run in: development and a build must agree on it.
        const MIXED_CASE_MODULE_FILES = [
            "modules/alpha/alphaModule.ts",
            "modules/Zeta/ZetaModule.ts",
            "shared/SharedModule.ts",
            "modules/Beta/BetaModule.ts",
        ];

        test("the filesystem scan sorts the files it finds by code unit — upper case first — whatever order the filesystem yields them in", async () => {
            for (const moduleFile of MIXED_CASE_MODULE_FILES)
            {
                await writeFixtureFile(joinPath(tempBasePath, moduleFile));
            }

            const discovered = await new ModuleDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Beta/BetaModule.ts",
                "modules/Zeta/ZetaModule.ts",
                "modules/alpha/alphaModule.ts",
                "shared/SharedModule.ts",
            ]);
        });

        test("the scan's order is the order a build writes its module entries in, so modules boot in one order in development and in a build", async () => {
            for (const moduleFile of MIXED_CASE_MODULE_FILES)
            {
                await writeFixtureFile(joinPath(tempBasePath, moduleFile));
            }

            const moduleMetadata = MIXED_CASE_MODULE_FILES.map((moduleFile) => createTestClassMetadata({
                className: moduleFile.split("/").at(-1)!.replace(".ts", ""),
                filePath: moduleFile,
            }));
            const { dependencyMap } = createTestDependencyMap(moduleMetadata);
            const registryText = new ClassRegistryEmitter().buildRegistryFileText(
                { basePath: tempBasePath, dependencyMap: dependencyMap, exportedClassKeys: new Set(moduleMetadata.map((metadata) => metadata.classKey)) },
                "storage/framework/cache/class-registry.generated.ts"
            );
            const emittedOrder = [...registryText.matchAll(/sourceFilePath: "([^"]+)"/g)].map((match) => match[1]);

            const discovered = await new ModuleDiscoverer().discover(tempBasePath);

            expect(emittedOrder).toEqual(MIXED_CASE_MODULE_FILES.toSorted(compareByCodeUnits));
            expect(discovered.map((file) => file.relativePath)).toEqual(emittedOrder);
        });

        test("with a compiled registry, the registry's order is kept as the build wrote it", async () => {
            const registryOrder = ["modules/Beta/BetaModule.ts", "modules/alpha/alphaModule.ts"];

            const discovered = await new ModuleDiscoverer().discover(tempBasePath, makeRegistry(registryOrder));

            expect(discovered.map((file) => file.relativePath)).toEqual(registryOrder);
        });
    });

    describe("discover — shared/SharedModule.ts support", () => {
        test("discovers shared/SharedModule.ts alongside feature modules", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "shared/SharedModule.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual([
                "modules/Calendar/CalendarModule.ts",
                "shared/SharedModule.ts",
            ]);
        });

        test("discovers shared/SharedModule.ts even when no feature modules exist", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "shared/SharedModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toHaveLength(1);
            expect(discovered[0]?.relativePath).toBe("shared/SharedModule.ts");
        });

        test("throws when shared/ contains multiple *Module.ts files", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "shared/SharedModule.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "shared/AnotherSharedModule.ts"));

            const discoverer = new ModuleDiscoverer();

            await expect(discoverer.discover(tempBasePath)).rejects.toThrow(
                /Each userland module must contain exactly one \*Module\.ts file/
            );
        });

        test("does not discover a shared/Module.ts — prefix before Module.ts is required", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "shared/Module.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
            expect(userlandModuleFilePattern.test("shared/Module.ts")).toBe(false);
            expect(new Bun.Glob(userlandSharedModuleFileGlob).match("shared/Module.ts")).toBe(false);
        });

        test("does not discover *Module.ts nested inside shared/ subdirectories", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "shared/Interface/Middleware/WebMiddleware.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
        });

        test("userlandModuleFilePattern matches shared/SharedModule.ts", () => {
            expect(userlandModuleFilePattern.test("shared/SharedModule.ts")).toBe(true);
        });

        test("userlandModuleFilePattern does not match shared/Interface/Middleware/WebMiddleware.ts", () => {
            expect(userlandModuleFilePattern.test("shared/Interface/Middleware/WebMiddleware.ts")).toBe(false);
        });

        test("userlandSharedModuleFileGlob matches shared/SharedModule.ts", () => {
            expect(new Bun.Glob(userlandSharedModuleFileGlob).match("shared/SharedModule.ts")).toBe(true);
        });

        test("userlandSharedModuleFileGlob does NOT match modules/Calendar/CalendarModule.ts", () => {
            expect(new Bun.Glob(userlandSharedModuleFileGlob).match("modules/Calendar/CalendarModule.ts")).toBe(false);
        });

        test("userlandModuleFileGlob does NOT match shared/SharedModule.ts — it only covers modules/", () => {
            expect(new Bun.Glob(userlandModuleFileGlob).match("shared/SharedModule.ts")).toBe(false);
        });

        test("compiled registry path: shared/SharedModule.ts is returned when listed in moduleEntries", async () => {
            const registry = makeRegistry([
                "modules/Calendar/CalendarModule.ts",
                "shared/SharedModule.ts",
            ]);

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath, registry);

            const relativePaths = discovered.map((d) => d.relativePath).sort();
            expect(relativePaths).toEqual([
                "modules/Calendar/CalendarModule.ts",
                "shared/SharedModule.ts",
            ]);
        });
    });
});
