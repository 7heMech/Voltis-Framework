import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { ModuleLoader } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import type { DiscoveredModuleFile } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";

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

describe("ModuleLoader", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-module-loader-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("loadAll", () => {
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
});
