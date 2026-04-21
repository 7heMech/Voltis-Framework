import { describe, expect, mock, test } from "bun:test";
import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import { StructuralGraphValidator } from "@voltis/modules/Container/StructuralGraphValidator";
import { BindingKind } from "@voltis/modules/Container/Types/Binding";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceFactory } from "@voltis/modules/Container/Types/ServiceFactory";
import {
    createTestClassMetadata,
    createTestDependencyMap,
    createTestParameterMetadata,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class RootServiceClass
{
    public identify(): string
    {
        return "root";
    }
}

class ConstructorBoundService
{
    public identify(): string
    {
        return "constructor-bound";
    }
}

class AbsentImplementation
{
    public identify(): string
    {
        return "absent";
    }
}

function buildValidator(options: {
    readonly classMetadataEntries: Parameters<typeof createTestDependencyMap>[0];
    readonly bindingRegistry: BindingRegistry;
    readonly frameworkInstanceRegistry?: FrameworkInstanceRegistry;
}): StructuralGraphValidator
{
    const artefacts = createTestDependencyMap(options.classMetadataEntries);

    return new StructuralGraphValidator({
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
        bindingRegistry: options.bindingRegistry,
        frameworkInstanceRegistry: options.frameworkInstanceRegistry ?? new FrameworkInstanceRegistry(),
    });
}

describe("StructuralGraphValidator", () => {
    describe("empty or trivial graphs", () => {
        test("validates successfully when there are no bindings and no classes", () => {
            const validator = buildValidator({
                classMetadataEntries: [],
                bindingRegistry: new BindingRegistry(),
            });

            expect(() => validator.validate()).not.toThrow();
        });
    });

    describe("reachability from bindings", () => {
        test("classes not reachable from any binding are NOT validated (design: reachability only)", () => {
            const unreachable = createTestClassMetadata({
                className: "NotReachable",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "missingDep",
                        declaredTypeName: "SomeMissingType",
                    }),
                ],
            });

            const validator = buildValidator({
                classMetadataEntries: [unreachable],
                bindingRegistry: new BindingRegistry(),
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("string-token binding seeds the walk and validates dependencies of the bound class", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "missingDep",
                        declaredTypeName: "SomeUnresolvableType",
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootInterfaceToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).toThrow(/unresolvable constructor parameter/);
        });

        test("constructor-token binding also seeds the walk (regression: includes all bindings, not just string tokens)", () => {
            const constructorBoundMetadata = createTestClassMetadata({
                className: "ConstructorBoundService",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "missingDep",
                        declaredTypeName: "SomeMissingType",
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: ConstructorBoundService,
                implementation: ConstructorBoundService,
                lifetime: Lifetime.SINGLETON,
            });

            const validator = buildValidator({
                classMetadataEntries: [constructorBoundMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).toThrow(/unresolvable constructor parameter/);
        });
    });

    describe("parameter resolution matching", () => {
        // Before this behaviour was tightened, the validator accepted required primitive
        // parameters and the resolver silently injected `undefined` for them — leaving
        // the bound class with a broken constructor invariant and no boot-time signal.
        // Now required primitives must throw at validation because the container cannot
        // auto-inject them; the user is expected to register a factory binding that
        // supplies the primitive value explicitly.
        test("required primitive parameters throw at validation and point the user to bindFactory*", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                classKey: "modules/Example/RootServiceClass.ts#RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "apiKey",
                        declaredTypeName: "string",
                        isPrimitive: true,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).toThrow(/required primitive constructor parameter 'apiKey: string'/);
            expect(() => validator.validate()).toThrow(/RootServiceClass/);
            expect(() => validator.validate()).toThrow(/bindFactorySingleton/);
        });

        test("optional primitive parameters still pass validation (the resolver returns undefined for them, which is valid)", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "traceId",
                        declaredTypeName: "string",
                        isPrimitive: true,
                        isOptional: true,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("a required primitive parameter does NOT throw when the owning class is bound via a constructor-token factory (factory takes responsibility)", () => {
            // RootServiceClass here has a required primitive constructor param. The user
            // has elected to build it via a factory, so the container does not walk its
            // declared parameters at all — the factory is opaque to the graph validator.
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                classKey: "modules/Example/RootServiceClass.ts#RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "apiKey",
                        declaredTypeName: "string",
                        isPrimitive: true,
                    }),
                ],
            });

            const classNameIndex = new Map<string, readonly string[]>([
                [RootServiceClass.name, [rootMetadata.classKey]],
            ]);

            const bindingRegistry = new BindingRegistry();
            const factory: ServiceFactory = mock(() => new RootServiceClass());
            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: RootServiceClass,
                factory: factory,
                lifetime: Lifetime.SINGLETON,
            });

            const dependencyMap = new Map([[rootMetadata.classKey, rootMetadata]]);
            const validator = new StructuralGraphValidator({
                dependencyMap: dependencyMap,
                classNameIndex: classNameIndex,
                bindingRegistry: bindingRegistry,
                frameworkInstanceRegistry: new FrameworkInstanceRegistry(),
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("factory-bound classes reached via another class's dependencyKey are treated as opaque leaves (their constructor params are not walked)", () => {
            // `ConsumerClass` has a dependencyKey pointing at `FactoryBoundService`, which
            // has an unresolvable required dependency of its own. Without factory-awareness
            // the validator would recurse into FactoryBoundService and throw; with the
            // factory binding in place, FactoryBoundService is an opaque leaf and
            // ConsumerClass validates fine.
            const factoryBoundMetadata = createTestClassMetadata({
                className: "FactoryBoundService",
                classKey: "modules/Example/FactoryBoundService.ts#FactoryBoundService",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "hopelesslyUnresolvable",
                        declaredTypeName: "NeverBoundType",
                    }),
                ],
            });
            const consumerMetadata = createTestClassMetadata({
                className: "ConsumerClass",
                classKey: "modules/Example/ConsumerClass.ts#ConsumerClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "delegate",
                        declaredTypeName: "FactoryBoundService",
                        dependencyKey: factoryBoundMetadata.classKey,
                    }),
                ],
            });

            const classNameIndex = new Map<string, readonly string[]>([
                [RootServiceClass.name, [consumerMetadata.classKey]],
                ["FactoryBoundService", [factoryBoundMetadata.classKey]],
            ]);
            const dependencyMap = new Map([
                [factoryBoundMetadata.classKey, factoryBoundMetadata],
                [consumerMetadata.classKey, consumerMetadata],
            ]);

            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "ConsumerToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            class FactoryBoundService {}
            const factory: ServiceFactory = mock(() => new FactoryBoundService());
            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: FactoryBoundService,
                factory: factory,
                lifetime: Lifetime.SINGLETON,
            });

            const validator = new StructuralGraphValidator({
                dependencyMap: dependencyMap,
                classNameIndex: classNameIndex,
                bindingRegistry: bindingRegistry,
                frameworkInstanceRegistry: new FrameworkInstanceRegistry(),
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("string-token factory bindings do not seed the graph walk (regression: only class bindings are validation roots)", () => {
            // RootServiceClass has an unresolvable required dependency. If string-token
            // factory bindings were mistakenly treated as validation roots, the walk
            // would seed from the (unrelated) factory binding and somehow find
            // RootServiceClass. Instead, with no class binding pointing at it, the walk
            // should be empty and validation must pass.
            const unreachableMetadata = createTestClassMetadata({
                className: "UnreachableService",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "missing",
                        declaredTypeName: "NeverBoundType",
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: "SomeFactoryToken",
                factory: mock(() => ({ marker: "factory-produced" })),
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [unreachableMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("optional parameters with no resolvable target are ignored (no throw)", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "maybe",
                        declaredTypeName: "UnknownType",
                        isOptional: true,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        // Regression for a bug where the validator returned early for every parameter
        // with `declaredTypeName === null` without checking `isOptional`. Meanwhile
        // DependencyResolver.resolveParameter throws for non-optional null-typed params,
        // meaning boot-time validation silently green-lit graphs that would crash on
        // first-resolution. The fix mirrors the resolver's logic: optional null-typed
        // params still pass (they resolve to undefined at runtime), required null-typed
        // params throw with an actionable boot-time error.
        //
        // This combination is produced for real by ConstructorParameterExtractor and
        // MethodParameterExtractor for destructured parameters (e.g. `constructor({ a }: ...)`),
        // which emit `{ name: "<destructured>", declaredTypeName: null, isPrimitive: false }`.
        test("a required parameter with null declaredTypeName (e.g. destructured) throws at validation with an actionable message", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "<destructured>",
                        declaredTypeName: null,
                        isOptional: false,
                        isPrimitive: false,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).toThrow(/required constructor parameter '<destructured>' with no declared type annotation/);
        });

        test("an optional parameter with null declaredTypeName still passes validation (regression guard: do not over-throw)", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "<destructured>",
                        declaredTypeName: null,
                        isOptional: true,
                        isPrimitive: false,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("the null-typed required throw includes the owning class name and key in the error message (actionable boot-time signal)", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                classKey: "modules/Billing/RootServiceClass.ts#RootServiceClass",
                filePath: "modules/Billing/RootServiceClass.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "destructuredOptions",
                        declaredTypeName: null,
                        isOptional: false,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).toThrow(/RootServiceClass/);
            expect(() => validator.validate()).toThrow(/modules\/Billing\/RootServiceClass\.ts#RootServiceClass/);
            expect(() => validator.validate()).toThrow(/'destructuredOptions'/);
        });

        test("parameter resolved via a framework instance type name passes validation", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "collaborator",
                        declaredTypeName: "AbsentImplementation",
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });
            const frameworkInstanceRegistry = new FrameworkInstanceRegistry();
            frameworkInstanceRegistry.register(AbsentImplementation, new AbsentImplementation());

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
                frameworkInstanceRegistry: frameworkInstanceRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("parameter resolved via a binding type name passes validation", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "collaborator",
                        declaredTypeName: "CollaboratorInterface",
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "CollaboratorInterface",
                implementation: AbsentImplementation,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("parameter resolved via a dependencyKey into the dependency map passes validation", () => {
            const dependencyMetadata = createTestClassMetadata({ className: "Dependency" });
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "dependency",
                        declaredTypeName: "Dependency",
                        dependencyKey: dependencyMetadata.classKey,
                    }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "RootToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata, dependencyMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });
    });

    describe("cycle detection", () => {
        test("detects A->B->A and includes the full cycle path in the error", () => {
            const classA = createTestClassMetadata({
                className: "CycleA",
                filePath: "modules/Cycle/A.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "b",
                        declaredTypeName: "CycleB",
                        dependencyKey: "modules/Cycle/B.ts#CycleB",
                    }),
                ],
            });
            const classB = createTestClassMetadata({
                className: "CycleB",
                filePath: "modules/Cycle/B.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "a",
                        declaredTypeName: "CycleA",
                        dependencyKey: "modules/Cycle/A.ts#CycleA",
                    }),
                ],
            });

            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "CycleEntryToken",
                implementation: RootServiceClass,
                lifetime: Lifetime.TRANSIENT,
            });

            const artefacts = createTestDependencyMap([classA, classB]);
            const classNameIndex = new Map([
                ["RootServiceClass", [classA.classKey]],
                ...artefacts.classNameIndex,
            ]);

            const validator = new StructuralGraphValidator({
                dependencyMap: artefacts.dependencyMap,
                classNameIndex: classNameIndex,
                bindingRegistry: bindingRegistry,
                frameworkInstanceRegistry: new FrameworkInstanceRegistry(),
            });

            expect(() => validator.validate()).toThrow(/Circular dependency detected in dependency graph/);
        });
    });
});
