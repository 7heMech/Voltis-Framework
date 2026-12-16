import { describe, expect, test } from "bun:test";
import { ConfigNamespaceCollisionError } from "#voltis/modules/Config/ConfigNamespaceCollisionError";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import type { ConfigModuleContribution } from "#voltis/modules/Config/Types/ConfigModuleContribution";
import type { LoadedModule } from "#voltis/modules/System/ModuleRegistry/ModuleLoader";
import { ModuleRegistrar } from "#voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestModuleSubclass } from "#voltis/modules/Testing/Internal/System/ModuleTestHelpers";

function createLoadedModule(
    sourceFilePath: string,
    ModuleSubclass: new () => { config: () => ConfigModuleContribution | null }
): LoadedModule
{
    return {
        sourceFilePath: sourceFilePath,
        moduleInstance: new ModuleSubclass() as LoadedModule["moduleInstance"],
    };
}

describe("ModuleRegistrar.collectConfigContributions (integration)", () => {
    describe("config hook invocation", () => {
        test("invokes config() on every loaded module and merges returned namespaces into the ConfigRepository", () => {
            const CalendarModule = createTestModuleSubclass({
                config: () => ({ calendar: { defaultView: "month" } }),
            });
            const BillingModule = createTestModuleSubclass({
                config: () => ({ billing: { currency: "GBP" } }),
            });
            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/Calendar/CalendarModule.ts", CalendarModule),
                createLoadedModule("modules/Billing/BillingModule.ts", BillingModule),
            ]);
            const repository = new ConfigRepository();

            registrar.collectConfigContributions(repository);

            expect(repository.get<string>("calendar.defaultView")).toBe("month");
            expect(repository.get<string>("billing.currency")).toBe("GBP");
        });

        test("skips modules whose config() returns null (the default when a module does not override the hook)", () => {
            const SilentModule = createTestModuleSubclass();
            const VocalModule = createTestModuleSubclass({
                config: () => ({ vocal: { pitch: "high" } }),
            });
            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/Silent/SilentModule.ts", SilentModule),
                createLoadedModule("modules/Vocal/VocalModule.ts", VocalModule),
            ]);
            const repository = new ConfigRepository();

            registrar.collectConfigContributions(repository);

            expect(repository.has("silent")).toBe(false);
            expect(repository.get<string>("vocal.pitch")).toBe("high");
        });

        test("supports multiple namespaces from a single module in one call", () => {
            // A module can expose several related config trees by returning multiple
            // top-level keys. The plan explicitly allows this shape.
            const MultiModule = createTestModuleSubclass({
                config: () => ({
                    feature: { enabled: true },
                    featureIntegrations: { google: "oauth2" },
                }),
            });
            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/Feature/FeatureModule.ts", MultiModule),
            ]);
            const repository = new ConfigRepository();

            registrar.collectConfigContributions(repository);

            expect(repository.get<boolean>("feature.enabled")).toBe(true);
            expect(repository.get<string>("featureIntegrations.google")).toBe("oauth2");
        });

        test("throws when two modules declare the same top-level namespace (duplicate config names fail at boot)", () => {
            // Duplicate top-level config names are almost always a bug. The registrar
            // should surface them during boot instead of silently overwriting one module's
            // config with another's. The error names the first registrant so the developer
            // knows exactly which module claimed the namespace.
            const FirstModule = createTestModuleSubclass({
                config: () => ({ shared: { owner: "first" } }),
            });
            const SecondModule = createTestModuleSubclass({
                config: () => ({ shared: { owner: "second" } }),
            });
            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/First/FirstModule.ts", FirstModule),
                createLoadedModule("modules/Second/SecondModule.ts", SecondModule),
            ]);
            const repository = new ConfigRepository();

            try
            {
                registrar.collectConfigContributions(repository);
                throw new Error("collectConfigContributions should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(ConfigNamespaceCollisionError);
                const collisionError = error as ConfigNamespaceCollisionError;
                expect(collisionError.namespace).toBe("shared");
                // The source should name the FIRST module that registered it.
                expect(collisionError.registeredBy).toContain("modules/First/FirstModule.ts");
                expect(collisionError.registeredBy).toContain("config() hook");
            }

            expect(repository.get<string>("shared.owner")).toBe("first");
        });
    });

    describe("lifecycle ordering", () => {
        test("runs config() BEFORE register() — module register() may read config() values without ordering concerns", async () => {
            // The plan locks in that config contributions are merged before any module's
            // register() runs, so bindings can branch on config without worrying about
            // which other module has or has not registered yet.
            const callSequence: string[] = [];

            const ConfigFirstModule = createTestModuleSubclass({
                config: () => {
                    callSequence.push("config-first");
                    return { first: { flag: true } };
                },
                register: () => {
                    callSequence.push("register-first");
                },
            });
            const ConfigSecondModule = createTestModuleSubclass({
                config: () => {
                    callSequence.push("config-second");
                    return { second: { flag: true } };
                },
                register: () => {
                    callSequence.push("register-second");
                },
            });

            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/ConfigFirst/ConfigFirstModule.ts", ConfigFirstModule),
                createLoadedModule("modules/ConfigSecond/ConfigSecondModule.ts", ConfigSecondModule),
            ]);
            const repository = new ConfigRepository();
            const container = createTestServiceContainer();

            registrar.collectConfigContributions(repository);
            registrar.registerAll(container);

            expect(callSequence).toEqual([
                "config-first",
                "config-second",
                "register-first",
                "register-second",
            ]);
        });

        test("runs config() in module discovery order (deterministic), so collision errors are predictable", () => {
            const captured: string[] = [];
            const ModuleA = createTestModuleSubclass({
                config: () => {
                    captured.push("A");
                    return null;
                },
            });
            const ModuleB = createTestModuleSubclass({
                config: () => {
                    captured.push("B");
                    return null;
                },
            });
            const ModuleC = createTestModuleSubclass({
                config: () => {
                    captured.push("C");
                    return null;
                },
            });

            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/A/AModule.ts", ModuleA),
                createLoadedModule("modules/B/BModule.ts", ModuleB),
                createLoadedModule("modules/C/CModule.ts", ModuleC),
            ]);

            registrar.collectConfigContributions(new ConfigRepository());

            expect(captured).toEqual(["A", "B", "C"]);
        });
    });

    describe("validation gate (namespace rules)", () => {
        test("propagates ConfigRepository.register errors when a module returns an invalid namespace (empty string)", () => {
            // A module returning { '': ... } is invalid. The registrar does not catch
            // register errors — they bubble up to abort boot, so the developer sees the
            // problem at discovery time instead of in a mysterious lookup failure later.
            const BrokenModule = createTestModuleSubclass({
                config: () => ({ "": { bogus: true } }),
            });
            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/Broken/BrokenModule.ts", BrokenModule),
            ]);

            expect(() => registrar.collectConfigContributions(new ConfigRepository())).toThrow(
                "empty namespace"
            );
        });

        test("propagates ConfigRepository.register errors when a module returns a dot-containing namespace", () => {
            const BrokenModule = createTestModuleSubclass({
                config: () => ({ "bad.name": { bogus: true } }),
            });
            const registrar = new ModuleRegistrar([
                createLoadedModule("modules/Broken/BrokenModule.ts", BrokenModule),
            ]);

            expect(() => registrar.collectConfigContributions(new ConfigRepository())).toThrow(
                "contains a dot"
            );
        });
    });
});
