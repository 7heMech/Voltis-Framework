import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { ModuleLoader } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import type { DiscoveredModuleFile } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

const moduleBaseClassAbsolutePath = fileURLToPath(
    new URL("../../../ModuleRegistry/Module.ts", import.meta.url)
);

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

function discoveredFileFor(absolutePath: string, relativePath: string): DiscoveredModuleFile
{
    return {
        absolutePath: absolutePath,
        relativePath: relativePath,
    };
}

function makeRegistryWithCandidates(
    sourceFilePath: string,
    candidateConstructors: readonly ServiceConstructor[]
): CompiledClassRegistry
{
    return {
        byClassKey: new Map(),
        byConstructor: new Map(),
        moduleEntries: [
            {
                sourceFilePath: sourceFilePath,
                candidateModuleConstructors: candidateConstructors,
            },
        ],
    };
}

describe("ModuleLoader", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-module-loader-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("loadAll — filesystem (no compiled registry)", () => {
        test("loads a direct Module subclass export and instantiates it", async () => {
            const moduleFilePath = joinPath(tempBasePath, "modules/Direct/DirectModule.ts");
            await writeFixtureFile(
                moduleFilePath,
                `
                import { Module } from "${moduleBaseClassAbsolutePath}";
                export class DirectModule extends Module {
                    public register() { /* no-op */ }
                }
                `
            );

            const loader = new ModuleLoader();
            const loadedModules = await loader.loadAll([
                discoveredFileFor(moduleFilePath, "modules/Direct/DirectModule.ts"),
            ]);

            expect(loadedModules).toHaveLength(1);
            expect(loadedModules[0]?.moduleInstance).toBeInstanceOf(Module);
            expect(loadedModules[0]?.sourceFilePath).toBe("modules/Direct/DirectModule.ts");
        });

        test("loads a deep-chain Module subclass (extends Intermediate extends Module)", async () => {
            const moduleFilePath = joinPath(tempBasePath, "modules/Deep/DeepModule.ts");
            await writeFixtureFile(
                moduleFilePath,
                `
                import { Module } from "${moduleBaseClassAbsolutePath}";
                abstract class Intermediate extends Module {}
                export class DeepModule extends Intermediate {
                    public register() { /* no-op */ }
                }
                `
            );

            const loader = new ModuleLoader();
            const loadedModules = await loader.loadAll([
                discoveredFileFor(moduleFilePath, "modules/Deep/DeepModule.ts"),
            ]);

            expect(loadedModules[0]?.moduleInstance).toBeInstanceOf(Module);
        });

        test("throws with a clear error when the file does not export a Module subclass", async () => {
            const moduleFilePath = joinPath(tempBasePath, "modules/NonModule/NonModule.ts");
            await writeFixtureFile(
                moduleFilePath,
                `
                export class NotAModule {}
                `
            );

            const loader = new ModuleLoader();

            await expect(
                loader.loadAll([discoveredFileFor(moduleFilePath, "modules/NonModule/NonModule.ts")])
            ).rejects.toThrow(/does not export a class that extends Module/);
        });

        test("tolerates files with arrow-function exports without throwing a TypeError (regression)", async () => {
            const moduleFilePath = joinPath(tempBasePath, "modules/Arrow/ArrowModule.ts");
            await writeFixtureFile(
                moduleFilePath,
                `
                export const arrowHelper = () => "hello";
                export const anotherHelper = function namedExpr() { return 1; };
                `
            );

            const loader = new ModuleLoader();

            // Should fail with the "no Module subclass" error, NOT a TypeError from
            // Object.getPrototypeOf(undefined) when an arrow function has no .prototype.
            await expect(
                loader.loadAll([discoveredFileFor(moduleFilePath, "modules/Arrow/ArrowModule.ts")])
            ).rejects.toThrow(/does not export a class that extends Module/);
        });

        test("supports a file that exports both helper functions and the Module subclass", async () => {
            const moduleFilePath = joinPath(tempBasePath, "modules/Mixed/MixedModule.ts");
            await writeFixtureFile(
                moduleFilePath,
                `
                import { Module } from "${moduleBaseClassAbsolutePath}";
                export const helper = () => "hi";
                export class MixedModule extends Module {
                    public register() { /* no-op */ }
                }
                `
            );

            const loader = new ModuleLoader();
            const [loaded] = await loader.loadAll([
                discoveredFileFor(moduleFilePath, "modules/Mixed/MixedModule.ts"),
            ]);

            expect(loaded?.moduleInstance).toBeInstanceOf(Module);
        });
    });

    describe("loadAll — compiled registry (prod build path)", () => {
        // The prod path skips dynamic import() entirely and selects the module
        // class by walking each candidate constructor's prototype chain — the same
        // structural selection used dev-side via Object.values(importedModule).

        test("instantiates a module via the registry candidate list without touching the filesystem", async () => {
            // Note: no file is written to disk. The registry supplies the constructor directly.
            class ProdCalendarModule extends Module
            {
                public register(): void {}
            }

            const sourceFilePath = "modules/Calendar/CalendarModule.ts";
            const registry = makeRegistryWithCandidates(sourceFilePath, [ProdCalendarModule]);

            const loader = new ModuleLoader();
            const loadedModules = await loader.loadAll(
                [discoveredFileFor(joinPath(tempBasePath, sourceFilePath), sourceFilePath)],
                registry
            );

            expect(loadedModules).toHaveLength(1);
            expect(loadedModules[0]?.moduleInstance).toBeInstanceOf(ProdCalendarModule);
            expect(loadedModules[0]?.moduleInstance).toBeInstanceOf(Module);
            expect(loadedModules[0]?.sourceFilePath).toBe(sourceFilePath);
        });

        test("selects the correct Module subclass when the candidate list also contains non-module classes", async () => {
            // Mirrors a real *Module.ts file that exports a helper class alongside the module.
            class HelperClass {}
            class ProdBillingModule extends Module
            {
                public register(): void {}
            }

            const sourceFilePath = "modules/Billing/BillingModule.ts";
            const registry = makeRegistryWithCandidates(sourceFilePath, [HelperClass, ProdBillingModule]);

            const loader = new ModuleLoader();
            const [loaded] = await loader.loadAll(
                [discoveredFileFor(joinPath(tempBasePath, sourceFilePath), sourceFilePath)],
                registry
            );

            expect(loaded?.moduleInstance).toBeInstanceOf(ProdBillingModule);
        });

        test("resolves a deep-chain module through candidates (class extends Intermediate extends Module)", async () => {
            abstract class BaseModule extends Module {}
            class DeepProdModule extends BaseModule
            {
                public register(): void {}
            }

            const sourceFilePath = "modules/Deep/DeepModule.ts";
            const registry = makeRegistryWithCandidates(sourceFilePath, [DeepProdModule]);

            const loader = new ModuleLoader();
            const [loaded] = await loader.loadAll(
                [discoveredFileFor(joinPath(tempBasePath, sourceFilePath), sourceFilePath)],
                registry
            );

            expect(loaded?.moduleInstance).toBeInstanceOf(Module);
            expect(loaded?.moduleInstance).toBeInstanceOf(DeepProdModule);
        });

        test("throws when no candidate in the registry list inherits from Module", async () => {
            class NotAModule {}
            class AlsoNotAModule {}

            const sourceFilePath = "modules/Bad/BadModule.ts";
            const registry = makeRegistryWithCandidates(sourceFilePath, [NotAModule, AlsoNotAModule]);

            const loader = new ModuleLoader();

            await expect(
                loader.loadAll(
                    [discoveredFileFor(joinPath(tempBasePath, sourceFilePath), sourceFilePath)],
                    registry
                )
            ).rejects.toThrow(/does not export a class that extends Module/);
        });

        test("throws when the registry has no entry for the requested module file", async () => {
            // The registry was generated for a different snapshot — the module file is
            // present in discoveredModuleFiles but absent from registry.moduleEntries.
            class SomeModule extends Module
            {
                public register(): void {}
            }

            const registrySourceFilePath = "modules/Calendar/CalendarModule.ts";
            const registry = makeRegistryWithCandidates(registrySourceFilePath, [SomeModule]);

            const missingFilePath = "modules/Missing/MissingModule.ts";
            const loader = new ModuleLoader();

            await expect(
                loader.loadAll(
                    [discoveredFileFor(joinPath(tempBasePath, missingFilePath), missingFilePath)],
                    registry
                )
            ).rejects.toThrow(
                /Compiled class registry has no module entry for 'modules\/Missing\/MissingModule\.ts'/
            );
        });

        test("error message for missing registry entry mentions re-running voltis compile", async () => {
            const registry = makeRegistryWithCandidates("modules/Other/OtherModule.ts", []);
            const loader = new ModuleLoader();

            await expect(
                loader.loadAll(
                    [discoveredFileFor(joinPath(tempBasePath, "modules/X/XModule.ts"), "modules/X/XModule.ts")],
                    registry
                )
            ).rejects.toThrow(/re-run 'voltis compile' or 'voltis build'/);
        });

        test("loads multiple modules from the registry in the order they appear in discoveredModuleFiles", async () => {
            class AlphaModule extends Module { public register(): void {} }
            class BetaModule extends Module { public register(): void {} }

            const alphaPath = "modules/Alpha/AlphaModule.ts";
            const betaPath = "modules/Beta/BetaModule.ts";

            const registry: CompiledClassRegistry = {
                byClassKey: new Map(),
                byConstructor: new Map(),
                moduleEntries: [
                    { sourceFilePath: alphaPath, candidateModuleConstructors: [AlphaModule] },
                    { sourceFilePath: betaPath, candidateModuleConstructors: [BetaModule] },
                ],
            };

            const loader = new ModuleLoader();
            const loadedModules = await loader.loadAll(
                [
                    discoveredFileFor(joinPath(tempBasePath, alphaPath), alphaPath),
                    discoveredFileFor(joinPath(tempBasePath, betaPath), betaPath),
                ],
                registry
            );

            expect(loadedModules).toHaveLength(2);
            expect(loadedModules[0]?.moduleInstance).toBeInstanceOf(AlphaModule);
            expect(loadedModules[1]?.moduleInstance).toBeInstanceOf(BetaModule);
        });
    });
});
