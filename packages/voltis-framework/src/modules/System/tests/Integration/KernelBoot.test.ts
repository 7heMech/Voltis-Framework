import { afterEach, describe, expect, test } from "bun:test";
import { resolve as resolvePath } from "node:path";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { Application } from "@voltis/modules/System/Application";
import { Kernel } from "@voltis/modules/System/Kernel";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";

const systemFixtureAppBasePath = fileURLToPath(
    new URL("../fixtures/app", import.meta.url)
);

function createKernel(): Kernel
{
    const application = new Application({ basePath: systemFixtureAppBasePath });
    const configRepository = new ConfigRepository();

    return new Kernel({
        basePath: systemFixtureAppBasePath,
        application: application,
        configRepository: configRepository,
        router: new Router(),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: new CorsRequestProcessor(),
        hostname: "127.0.0.1",
        port: 0,
    });
}

describe("Kernel boot integration", () => {
    afterEach(async () => {
        await rm(resolvePath(systemFixtureAppBasePath, "storage"), { recursive: true, force: true });
    });

    describe("container getter guard (regression)", () => {
        test("throws a clear error when accessed before boot completes", () => {
            const kernel = createKernel();

            expect(() => kernel.container).toThrow(
                "Cannot access the service container before the kernel has booted."
            );
        });

        test("returns the live container after boot completes successfully", async () => {
            const kernel = createKernel();

            await kernel.boot();

            expect(kernel.container).toBeDefined();
            expect(kernel.container.has("HelloService")).toBe(true);
        });
    });

    describe("full async boot", () => {
        test("boot compiles the dependency map, loads modules, registers and boots them", async () => {
            const kernel = createKernel();

            await kernel.boot();

            // The HelloModule binds HelloService; validate end-to-end wiring.
            expect(kernel.container.has("HelloService")).toBe(true);
        });
    });
});
