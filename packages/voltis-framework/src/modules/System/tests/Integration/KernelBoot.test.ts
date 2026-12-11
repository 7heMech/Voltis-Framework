import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { Application } from "#voltis/modules/System/Application";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import { SystemKernel } from "#voltis/modules/System/SystemKernel";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import {
    resetCompiledArtefactsForTesting,
    setCompiledArtefacts,
} from "#voltis/modules/System/CompiledArtefacts";
import type { CompiledArtefacts } from "#voltis/modules/System/CompiledArtefacts";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { dependencyMapCacheSchemaVersion } from "#voltis/modules/Container/Cache/DependencyMapCacheEntry";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * The SystemKernel's boot over a real app: the container guard before and
 * after boot; a development boot, which scans the System `app` fixture,
 * compiles its dependency map and registers its framework modules before
 * its userland module; and a production boot, which takes its modules, its
 * dependency map and its class registry from pre-installed compiled
 * artefacts instead of a scan. A boot that read from the wrong source would
 * load no modules, or the wrong ones, so these cases pin which source each
 * kind of boot reads.
 */

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-system-kernel-boot-",
});

// The copy of the System `app` fixture the running case uses, composed
// for that case alone: a development boot writes its dependency map cache
// under the app's storage/ folder, and other test files, running at the
// same time, copy the committed fixture.
let fixtureAppBasePath: string;

function createKernel(
    basePath = fixtureAppBasePath,
    options?: { readonly frameworkModules?: readonly FrameworkModule[] }
): SystemKernel
{
    const application = new Application({ basePath: basePath });
    const configRepository = new ConfigRepository();

    return new SystemKernel({
        basePath: basePath,
        application: application,
        configRepository: configRepository,
        router: new Router(),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: new CorsRequestProcessor(),
        hostname: "127.0.0.1",
        port: 0,
        ...(options?.frameworkModules === undefined
            ? {}
            : { frameworkModules: options.frameworkModules }),
    });
}

describe("SystemKernel boot integration", () => {
    beforeEach(async () => {
        fixtureAppBasePath = await composer.compose("app");
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
        resetCompiledArtefactsForTesting();
    });

    describe("container getter guard (regression)", () => {
        test("throws a clear error when accessed before boot completes", () => {
            const kernel = createKernel();

            expect(() => kernel.container).toThrow(
                "Cannot access the service container before the system kernel has booted."
            );
        });

        test("returns the live container after boot completes successfully", async () => {
            const kernel = createKernel();

            await kernel.boot();

            expect(kernel.container).toBeDefined();
            expect(kernel.container.has("HelloService")).toBe(true);
        });
    });

    describe("full async boot — dev mode (no compiled artefacts)", () => {
        test("boot compiles the dependency map, loads modules, registers and boots them", async () => {
            const kernel = createKernel();

            await kernel.boot();

            // The HelloModule binds HelloService; validate end-to-end wiring.
            expect(kernel.container.has("HelloService")).toBe(true);
        });

        test("kernel invokes each FrameworkModule.register during boot before userland modules", async () => {
            class StubFrameworkInjectableService
            {
                public readonly probeToken = "framework-module-boot-probe";
            }

            class StubProbeFrameworkModule extends FrameworkModule
            {
                public register(container: ServiceContainer): void
                {
                    container.registerFrameworkSingletonFactory(
                        StubFrameworkInjectableService,
                        () => new StubFrameworkInjectableService(),
                        "StubFrameworkInjectableService"
                    );
                }
            }

            const kernel = createKernel(fixtureAppBasePath, {
                frameworkModules: [new StubProbeFrameworkModule()],
            });

            await kernel.boot();

            expect(kernel.container.has("StubFrameworkInjectableService")).toBe(true);

            const resolved = await kernel.container.resolve(StubFrameworkInjectableService);

            expect(resolved).toBeInstanceOf(StubFrameworkInjectableService);
            expect((resolved as StubFrameworkInjectableService).probeToken).toBe(
                "framework-module-boot-probe"
            );
        });
    });

    describe("boot with pre-installed compiled artefacts (production path)", () => {
        // These tests verify the SystemKernel short-circuit path: when setCompiledArtefacts()
        // is called before boot(), the kernel must use the embedded dependency-map
        // payload and the compiled class registry instead of running the AST scan
        // or Bun.Glob discovery.

        function makeMinimalArtefactsWithModule(
            moduleClass: new () => Module,
            sourceFilePath: string
        ): CompiledArtefacts
        {
            return {
                classRegistry: {
                    byClassKey: new Map(),
                    byConstructor: new Map(),
                    moduleEntries: [
                        {
                            sourceFilePath: sourceFilePath,
                            candidateModuleConstructors: [moduleClass as never],
                        },
                    ],
                },
                dependencyMapPayload: {
                    schemaVersion: dependencyMapCacheSchemaVersion,
                    basePath: "/irrelevant",
                    entries: [],
                },
                applicationBasePath: "/irrelevant",
            };
        }

        test("System kernel uses the pre-installed artefacts — module binding registered during boot", async () => {
            class ProdTestModule extends Module
            {
                public register(container: ServiceContainer): void
                {
                    // Bind a marker so we can confirm this module's register() ran.
                    container.bind("ProdTestMarker", class MarkerService {});
                }
            }

            setCompiledArtefacts(makeMinimalArtefactsWithModule(ProdTestModule, "modules/ProdTest/ProdTestModule.ts"));

            // Use a temp base path that has no modules/ directory — if the kernel
            // fell through to Bun.Glob it would find nothing and the marker would
            // be absent from the container.
            const kernel = createKernel("/tmp/voltis-kernel-prod-test");

            await kernel.boot();

            expect(kernel.container.has("ProdTestMarker")).toBe(true);
        });

        test("System kernel builds the dependency map from the embedded payload, not from AST scan", async () => {
            // We install artefacts with a non-empty dependency-map payload and no
            // actual module. The container should have the class from the payload
            // even though no source file exists on disk.
            class ProdDummyModule extends Module
            {
                public register(): void {}
            }

            const classKey = "modules/Billing/InvoiceService.ts#InvoiceService";

            const artefacts: CompiledArtefacts = {
                classRegistry: {
                    byClassKey: new Map(),
                    byConstructor: new Map(),
                    moduleEntries: [
                        {
                            sourceFilePath: "modules/Prod/ProdDummyModule.ts",
                            candidateModuleConstructors: [ProdDummyModule as never],
                        },
                    ],
                },
                dependencyMapPayload: {
                    schemaVersion: dependencyMapCacheSchemaVersion,
                    basePath: "/app",
                    entries: [
                        {
                            fileRelativePath: "modules/Billing/InvoiceService.ts",
                            sha256Hash: "a".repeat(64),
                            classMetadata: [
                                {
                                    className: "InvoiceService",
                                    classKey: classKey,
                                    filePath: "modules/Billing/InvoiceService.ts",
                                    exportKind: "named" as never,
                                    registryNamedExportIdentifier: "InvoiceService",
                                    constructorParameters: [],
                                    methodParameters: [],
                                },
                            ],
                        },
                    ],
                },
                applicationBasePath: "/app",
            };

            setCompiledArtefacts(artefacts);

            const kernel = createKernel("/tmp/voltis-kernel-payload-test");
            await kernel.boot();

            // The class from the payload is present in the dependency map.
            expect(kernel.container.getClassMetadata(classKey)).not.toBeNull();
            expect(kernel.container.getClassMetadata(classKey)?.className).toBe("InvoiceService");
        });

        test("System kernel installs the compiled class registry in the ServiceContainer", async () => {
            class ProdRegistryModule extends Module
            {
                public register(): void {}
            }

            class RegistryTrackedService {}

            const classKey = "modules/Tracked/TrackedService.ts#RegistryTrackedService";

            const artefacts: CompiledArtefacts = {
                classRegistry: {
                    byClassKey: new Map([[classKey, RegistryTrackedService as never]]),
                    byConstructor: new Map([[RegistryTrackedService as never, classKey]]),
                    moduleEntries: [
                        {
                            sourceFilePath: "modules/Prod/ProdRegistryModule.ts",
                            candidateModuleConstructors: [ProdRegistryModule as never],
                        },
                    ],
                },
                dependencyMapPayload: {
                    schemaVersion: dependencyMapCacheSchemaVersion,
                    basePath: "/app",
                    entries: [
                        {
                            fileRelativePath: "modules/Tracked/TrackedService.ts",
                            sha256Hash: "a".repeat(64),
                            classMetadata: [
                                {
                                    className: "RegistryTrackedService",
                                    classKey: classKey,
                                    filePath: "modules/Tracked/TrackedService.ts",
                                    exportKind: "named" as never,
                                    registryNamedExportIdentifier: "RegistryTrackedService",
                                    constructorParameters: [],
                                    methodParameters: [],
                                },
                            ],
                        },
                    ],
                },
                applicationBasePath: "/app",
            };

            setCompiledArtefacts(artefacts);
            const kernel = createKernel("/tmp/voltis-kernel-registry-test");
            await kernel.boot();

            // The compiled registry is the source of truth for identity lookups.
            // findClassMetadataByConstructor should resolve via the registry, not .name.
            const metadata = kernel.container.findClassMetadataByConstructor(
                RegistryTrackedService as never
            );
            expect(metadata?.classKey).toBe(classKey);
        });
    });
});
