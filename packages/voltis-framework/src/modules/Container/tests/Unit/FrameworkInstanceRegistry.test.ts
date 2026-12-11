import { describe, expect, test } from "bun:test";
import { FrameworkInstanceRegistry } from "#voltis/modules/Container/FrameworkInstanceRegistry";

class FrameworkService
{
    public label(): string
    {
        return "framework-service";
    }
}

class AnotherFrameworkService
{
    public label(): string
    {
        return "another";
    }
}

describe("FrameworkInstanceRegistry", () => {
    describe("register and lookups", () => {
        test("finds the registered instance by its constructor reference", () => {
            const registry = new FrameworkInstanceRegistry();
            const instance = new FrameworkService();

            registry.register(FrameworkService, instance);

            expect(registry.findByConstructor(FrameworkService)).toBe(instance);
        });

        test("finds the registered instance by its constructor type name string", () => {
            const registry = new FrameworkInstanceRegistry();
            const instance = new FrameworkService();

            registry.register(FrameworkService, instance);

            expect(registry.findByTypeName("FrameworkService")).toBe(instance);
        });

        test("has methods return true after registration and false before", () => {
            const registry = new FrameworkInstanceRegistry();

            expect(registry.hasConstructor(FrameworkService)).toBe(false);
            expect(registry.hasTypeName("FrameworkService")).toBe(false);

            registry.register(FrameworkService, new FrameworkService());

            expect(registry.hasConstructor(FrameworkService)).toBe(true);
            expect(registry.hasTypeName("FrameworkService")).toBe(true);
        });

        test("registering the same constructor twice names the first and second type name in the error", () => {
            const registry = new FrameworkInstanceRegistry();

            registry.register(FrameworkService, new FrameworkService());

            expect(() => {
                registry.register(FrameworkService, new FrameworkService());
            }).toThrow(
                /already has an instance registered for this constructor[\s\S]*first registered under the type name 'FrameworkService'[\s\S]*This register\(\) call used 'FrameworkService'/
            );
        });

        test("registering the same constructor twice with different explicit typeName values surfaces both strings", () => {
            const registry = new FrameworkInstanceRegistry();

            registry.register(FrameworkService, new FrameworkService(), "FirstAlias");

            expect(() => {
                registry.register(FrameworkService, new FrameworkService(), "SecondAlias");
            }).toThrow(
                /first registered under the type name 'FirstAlias'[\s\S]*This register\(\) call used 'SecondAlias'/
            );
        });

        // Regression: two distinct constructors sharing the same `.name` previously
        // passed the constructor-identity check and silently overwrote the
        // instancesByTypeName entry while both remained in instancesByConstructor.
        // findByConstructor and findByTypeName would then disagree about which instance
        // represented the service. The registry must reject this at registration time.
        test("registering two distinct constructors with the same .name throws before state is mutated", () => {
            const registry = new FrameworkInstanceRegistry();

            class CollidingFrameworkServiceFirst
            {
                public identify(): string
                {
                    return "first";
                }
            }

            class CollidingFrameworkServiceSecond
            {
                public identify(): string
                {
                    return "second";
                }
            }

            // Force the two constructors to share a `.name` — simulates the real-world
            // case of two classes independently declared with the same name across
            // bundles or post-minification.
            Object.defineProperty(CollidingFrameworkServiceSecond, "name", {
                value: "CollidingFrameworkServiceFirst",
                configurable: true,
            });

            const firstInstance = new CollidingFrameworkServiceFirst();
            registry.register(CollidingFrameworkServiceFirst, firstInstance);

            expect(() => {
                registry.register(CollidingFrameworkServiceSecond, new CollidingFrameworkServiceSecond());
            }).toThrow(/already has an instance registered under the type name 'CollidingFrameworkServiceFirst'/);

            // The failing registration must not partially mutate state: the original
            // constructor still resolves to its original instance, and the type-name
            // lookup still points at the original instance.
            expect(registry.findByConstructor(CollidingFrameworkServiceFirst)).toBe(firstInstance);
            expect(registry.findByTypeName("CollidingFrameworkServiceFirst")).toBe(firstInstance);
            expect(registry.hasConstructor(CollidingFrameworkServiceSecond)).toBe(false);
        });

        test("findByConstructor returns undefined for an unregistered class", () => {
            const registry = new FrameworkInstanceRegistry();

            expect(registry.findByConstructor(AnotherFrameworkService)).toBeUndefined();
        });

        test("findByTypeName returns undefined for an unknown type name", () => {
            const registry = new FrameworkInstanceRegistry();

            expect(registry.findByTypeName("NotRegistered")).toBeUndefined();
        });
    });
});
