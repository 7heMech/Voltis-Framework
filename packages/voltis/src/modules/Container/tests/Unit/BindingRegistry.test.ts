import { describe, expect, test } from "bun:test";
import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";

class ExampleImplementation
{
    public label(): string
    {
        return "example";
    }
}

class AlternateImplementation
{
    public label(): string
    {
        return "alternate";
    }
}

describe("BindingRegistry", () => {
    describe("register", () => {
        test("stores a string-token binding retrievable by the same string token", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: "ExampleInterface",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            const binding = bindingRegistry.findByToken("ExampleInterface");

            expect(binding).not.toBeNull();
            expect(binding?.implementation).toBe(ExampleImplementation);
            expect(binding?.lifetime).toBe(Lifetime.TRANSIENT);
        });

        test("stores a constructor-token binding retrievable by the class reference", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: ExampleImplementation,
                implementation: ExampleImplementation,
                lifetime: Lifetime.SINGLETON,
            });

            const binding = bindingRegistry.findByToken(ExampleImplementation);

            expect(binding).not.toBeNull();
            expect(binding?.lifetime).toBe(Lifetime.SINGLETON);
        });

        test("throws when the same string token is registered twice", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: "DuplicateToken",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(() => {
                bindingRegistry.register({
                    token: "DuplicateToken",
                    implementation: AlternateImplementation,
                    lifetime: Lifetime.TRANSIENT,
                });
            }).toThrow("already has a binding for string token 'DuplicateToken'");
        });

        test("throws when the same constructor token is registered twice, naming the class in the message", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: ExampleImplementation,
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(() => {
                bindingRegistry.register({
                    token: ExampleImplementation,
                    implementation: AlternateImplementation,
                    lifetime: Lifetime.TRANSIENT,
                });
            }).toThrow("already has a binding for constructor token 'ExampleImplementation'");
        });
    });

    describe("findByToken and has", () => {
        test("returns null and false for an unknown string token", () => {
            const bindingRegistry = new BindingRegistry();

            expect(bindingRegistry.findByToken("NotRegistered")).toBeNull();
            expect(bindingRegistry.has("NotRegistered")).toBe(false);
        });

        test("returns null and false for an unknown constructor token", () => {
            const bindingRegistry = new BindingRegistry();

            expect(bindingRegistry.findByToken(ExampleImplementation)).toBeNull();
            expect(bindingRegistry.has(ExampleImplementation)).toBe(false);
        });

        test("has returns true after a string binding is registered", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: "RegisteredString",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(bindingRegistry.has("RegisteredString")).toBe(true);
        });

        test("has returns true after a constructor binding is registered", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: ExampleImplementation,
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(bindingRegistry.has(ExampleImplementation)).toBe(true);
        });
    });

    describe("allBindings", () => {
        test("returns both string-token and constructor-token bindings in one list", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                token: "StringTokenOne",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });
            bindingRegistry.register({
                token: AlternateImplementation,
                implementation: AlternateImplementation,
                lifetime: Lifetime.SINGLETON,
            });

            const bindings = bindingRegistry.allBindings();

            expect(bindings).toHaveLength(2);
            expect(bindings.some((binding) => binding.token === "StringTokenOne")).toBe(true);
            expect(bindings.some((binding) => binding.token === AlternateImplementation)).toBe(true);
        });

        test("returns an empty list when no bindings are registered", () => {
            const bindingRegistry = new BindingRegistry();

            expect(bindingRegistry.allBindings()).toEqual([]);
        });
    });
});
