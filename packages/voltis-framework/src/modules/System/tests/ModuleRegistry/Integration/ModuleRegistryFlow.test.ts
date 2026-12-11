import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { ModuleDiscoverer } from "#voltis/modules/System/ModuleRegistry/ModuleDiscoverer";
import { ModuleLoader } from "#voltis/modules/System/ModuleRegistry/ModuleLoader";
import { ModuleRegistrar } from "#voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

const systemFixtureAppBasePath = fileURLToPath(
    new URL("../../fixtures/app", import.meta.url)
);

describe("ModuleRegistry flow integration", () => {
    test("discover, load, register, and boot runs end-to-end on a fixture app", async () => {
        const discoverer = new ModuleDiscoverer();
        const loader = new ModuleLoader();
        const discoveredFiles = await discoverer.discover(systemFixtureAppBasePath);
        const loadedModules = await loader.loadAll(discoveredFiles);
        const registrar = new ModuleRegistrar(loadedModules);

        const container = createTestServiceContainer();

        expect(registrar.moduleCount()).toBe(1);

        registrar.registerAll(container);
        await registrar.bootAll(container);

        // HelloModule binds "HelloService" in register(); verify via has().
        expect(container.has("HelloService")).toBe(true);
    });
});
