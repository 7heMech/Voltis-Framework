import { describe, expect, test } from "bun:test";
import { FrameworkFactoryRegistry } from "#voltis/modules/Container/FrameworkFactoryRegistry";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

const stubFactory = (): object => ({});

describe("FrameworkFactoryRegistry", () => {
    describe("register", () => {
        test("registers an entry retrievable by typeName", () => {
            const registry = new FrameworkFactoryRegistry();

            registry.register("DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            const entry = registry.findByTypeName("DatabaseConnection");
            expect(entry).toBeDefined();
            expect(entry?.typeName).toBe("DatabaseConnection");
            expect(entry?.lifetime).toBe(Lifetime.SINGLETON);
            expect(entry?.factory).toBe(stubFactory);
        });

        test("registers entries with all three lifetime values", () => {
            const registry = new FrameworkFactoryRegistry();

            registry.register("SingletonService", stubFactory, Lifetime.SINGLETON);
            registry.register("TransientService", stubFactory, Lifetime.TRANSIENT);
            registry.register("ScopedService", stubFactory, Lifetime.REQUEST_SCOPED);

            expect(registry.findByTypeName("SingletonService")?.lifetime).toBe(Lifetime.SINGLETON);
            expect(registry.findByTypeName("TransientService")?.lifetime).toBe(Lifetime.TRANSIENT);
            expect(registry.findByTypeName("ScopedService")?.lifetime).toBe(Lifetime.REQUEST_SCOPED);
        });

        test("throws when the same typeName is registered twice", () => {
            const registry = new FrameworkFactoryRegistry();

            registry.register("DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(() =>
            {
                registry.register("DatabaseConnection", stubFactory, Lifetime.TRANSIENT);
            }).toThrow(/already has an entry registered under the type name 'DatabaseConnection'/);
        });
    });

    describe("findByTypeName", () => {
        test("returns undefined for an unregistered typeName", () => {
            const registry = new FrameworkFactoryRegistry();

            expect(registry.findByTypeName("Unknown")).toBeUndefined();
        });
    });

    describe("hasTypeName", () => {
        test("returns false before registration and true after", () => {
            const registry = new FrameworkFactoryRegistry();

            expect(registry.hasTypeName("DatabaseConnection")).toBe(false);
            registry.register("DatabaseConnection", stubFactory, Lifetime.SINGLETON);
            expect(registry.hasTypeName("DatabaseConnection")).toBe(true);
        });
    });
});
