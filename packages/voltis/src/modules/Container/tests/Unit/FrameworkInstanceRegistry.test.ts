import { describe, expect, test } from "bun:test";
import { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";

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

        test("registering the same constructor twice throws with the class name in the message", () => {
            const registry = new FrameworkInstanceRegistry();

            registry.register(FrameworkService, new FrameworkService());

            expect(() => {
                registry.register(FrameworkService, new FrameworkService());
            }).toThrow("already has an instance registered for 'FrameworkService'");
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
