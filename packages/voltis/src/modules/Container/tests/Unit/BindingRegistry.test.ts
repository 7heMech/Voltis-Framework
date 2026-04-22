import { describe, expect, mock, test } from "bun:test";
import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { BindingKind } from "@voltis/modules/Container/Types/Binding";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceFactory } from "@voltis/modules/Container/Types/ServiceFactory";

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
    describe("register (class bindings)", () => {
        test("stores a string-token class binding retrievable by the same string token", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "ExampleInterface",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            const binding = bindingRegistry.findByToken("ExampleInterface");

            expect(binding).not.toBeNull();
            expect(binding?.kind).toBe(BindingKind.CLASS);
            expect(binding?.lifetime).toBe(Lifetime.TRANSIENT);

            if (binding?.kind === BindingKind.CLASS)
            {
                expect(binding.implementation).toBe(ExampleImplementation);
            }
        });

        test("stores a constructor-token class binding retrievable by the class reference", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: ExampleImplementation,
                implementation: ExampleImplementation,
                lifetime: Lifetime.SINGLETON,
            });

            const binding = bindingRegistry.findByToken(ExampleImplementation);

            expect(binding).not.toBeNull();
            expect(binding?.kind).toBe(BindingKind.CLASS);
            expect(binding?.lifetime).toBe(Lifetime.SINGLETON);
        });

        test("throws when the same string token is registered twice (regardless of kind)", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "DuplicateToken",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(() => {
                bindingRegistry.register({
                    kind: BindingKind.CLASS,
                    token: "DuplicateToken",
                    implementation: AlternateImplementation,
                    lifetime: Lifetime.TRANSIENT,
                });
            }).toThrow("already has a binding for string token 'DuplicateToken'");
        });

        test("throws when the same constructor token is registered twice, naming the class in the message", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: ExampleImplementation,
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(() => {
                bindingRegistry.register({
                    kind: BindingKind.CLASS,
                    token: ExampleImplementation,
                    implementation: AlternateImplementation,
                    lifetime: Lifetime.TRANSIENT,
                });
            }).toThrow("already has a binding for constructor token 'ExampleImplementation'");
        });
    });

    describe("register (factory bindings)", () => {
        test("stores a string-token factory binding retrievable by the same string token", () => {
            const bindingRegistry = new BindingRegistry();
            const factory: ServiceFactory = mock(() => new ExampleImplementation());

            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: "ExampleInterface",
                factory: factory,
                lifetime: Lifetime.SINGLETON,
            });

            const binding = bindingRegistry.findByToken("ExampleInterface");

            expect(binding).not.toBeNull();
            expect(binding?.kind).toBe(BindingKind.FACTORY);
            expect(binding?.lifetime).toBe(Lifetime.SINGLETON);

            if (binding?.kind === BindingKind.FACTORY)
            {
                expect(binding.factory).toBe(factory);
            }
        });

        test("stores a constructor-token factory binding retrievable by the class reference", () => {
            const bindingRegistry = new BindingRegistry();
            const factory: ServiceFactory = mock(() => new ExampleImplementation());

            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: ExampleImplementation,
                factory: factory,
                lifetime: Lifetime.REQUEST_SCOPED,
            });

            const binding = bindingRegistry.findByToken(ExampleImplementation);

            expect(binding?.kind).toBe(BindingKind.FACTORY);
            expect(binding?.lifetime).toBe(Lifetime.REQUEST_SCOPED);
        });

        test("a string-token factory binding still collides with a pre-existing class binding on the same token", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "SharedToken",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(() => {
                bindingRegistry.register({
                    kind: BindingKind.FACTORY,
                    token: "SharedToken",
                    factory: mock(() => new AlternateImplementation()),
                    lifetime: Lifetime.TRANSIENT,
                });
            }).toThrow("already has a binding for string token 'SharedToken'");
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

        test("has returns true after a string class binding is registered", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RegisteredString",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(bindingRegistry.has("RegisteredString")).toBe(true);
        });

        test("has returns true after a constructor class binding is registered", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: ExampleImplementation,
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            expect(bindingRegistry.has(ExampleImplementation)).toBe(true);
        });

        test("has returns true after a factory binding is registered (class/factory are indistinguishable to has())", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: "FactoryOnlyToken",
                factory: mock(() => new ExampleImplementation()),
                lifetime: Lifetime.TRANSIENT,
            });

            expect(bindingRegistry.has("FactoryOnlyToken")).toBe(true);
        });
    });

    describe("allBindings", () => {
        test("returns both string-token and constructor-token class bindings in one list", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "StringTokenOne",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: AlternateImplementation,
                implementation: AlternateImplementation,
                lifetime: Lifetime.SINGLETON,
            });

            const bindings = bindingRegistry.allBindings();

            expect(bindings).toHaveLength(2);
            expect(bindings.some((binding) => binding.token === "StringTokenOne")).toBe(true);
            expect(bindings.some((binding) => binding.token === AlternateImplementation)).toBe(true);
        });

        test("returns a mix of class and factory bindings together", () => {
            const bindingRegistry = new BindingRegistry();

            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "StringClassToken",
                implementation: ExampleImplementation,
                lifetime: Lifetime.TRANSIENT,
            });
            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: "StringFactoryToken",
                factory: mock(() => new AlternateImplementation()),
                lifetime: Lifetime.SINGLETON,
            });

            const bindings = bindingRegistry.allBindings();

            expect(bindings).toHaveLength(2);
            const classBindingCount = bindings.filter((binding) => binding.kind === BindingKind.CLASS).length;
            const factoryBindingCount = bindings.filter((binding) => binding.kind === BindingKind.FACTORY).length;

            expect(classBindingCount).toBe(1);
            expect(factoryBindingCount).toBe(1);
        });

        test("returns an empty list when no bindings are registered", () => {
            const bindingRegistry = new BindingRegistry();

            expect(bindingRegistry.allBindings()).toEqual([]);
        });
    });
});
