import { describe, expect, test } from "bun:test";
import { ModuleRegistrar } from "@voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestModuleSubclass } from "@voltis/modules/Testing/Internal/System/ModuleTestHelpers";

describe("ModuleRegistrar", () => {
    describe("registerAll and bootAll", () => {
        test("registerAll calls register() on each loaded module exactly once, in order", () => {
            const registerCalls: string[] = [];
            const ModuleAlpha = createTestModuleSubclass({
                register: () => {
                    registerCalls.push("alpha");
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                register: () => {
                    registerCalls.push("beta");
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            registrar.registerAll(createTestServiceContainer());

            expect(registerCalls).toEqual(["alpha", "beta"]);
        });

        test("bootAll awaits each module's boot() and runs in order", async () => {
            const bootCalls: string[] = [];
            const ModuleAlpha = createTestModuleSubclass({
                boot: async () => {
                    bootCalls.push("alpha-start");
                    await new Promise<void>((resolve) => setTimeout(resolve, 5));
                    bootCalls.push("alpha-end");
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                boot: async () => {
                    bootCalls.push("beta-start");
                    await new Promise<void>((resolve) => setTimeout(resolve, 5));
                    bootCalls.push("beta-end");
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            await registrar.bootAll(createTestServiceContainer());

            expect(bootCalls).toEqual([
                "alpha-start",
                "alpha-end",
                "beta-start",
                "beta-end",
            ]);
        });

        test("bootAll runs after registerAll has completed on all modules (verify ordering across phases)", async () => {
            const callOrder: string[] = [];
            const ModuleAlpha = createTestModuleSubclass({
                register: () => {
                    callOrder.push("alpha-register");
                },
                boot: () => {
                    callOrder.push("alpha-boot");
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                register: () => {
                    callOrder.push("beta-register");
                },
                boot: () => {
                    callOrder.push("beta-boot");
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            const container = createTestServiceContainer();

            registrar.registerAll(container);
            await registrar.bootAll(container);

            expect(callOrder).toEqual([
                "alpha-register",
                "beta-register",
                "alpha-boot",
                "beta-boot",
            ]);
        });

        test("moduleCount returns the number of loaded modules", () => {
            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/A.ts", moduleInstance: new (createTestModuleSubclass())() },
                { sourceFilePath: "b/B.ts", moduleInstance: new (createTestModuleSubclass())() },
                { sourceFilePath: "c/C.ts", moduleInstance: new (createTestModuleSubclass())() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);

            expect(registrar.moduleCount()).toBe(3);
        });
    });
});
