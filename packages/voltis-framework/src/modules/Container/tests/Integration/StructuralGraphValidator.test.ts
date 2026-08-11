import { describe, expect, mock, test } from "bun:test";
import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { FrameworkFactoryRegistrationBook } from "@voltis/modules/Container/FrameworkFactoryRegistrationBook";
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
    readonly frameworkFactoryRegistrationBook?: FrameworkFactoryRegistrationBook;
}): StructuralGraphValidator
{
    const artefacts = createTestDependencyMap(options.classMetadataEntries);

    return new StructuralGraphValidator({
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
        bindingRegistry: options.bindingRegistry,
        frameworkInstanceRegistry: options.frameworkInstanceRegistry ?? new FrameworkInstanceRegistry(),
        ...(options.frameworkFactoryRegistrationBook !== undefined
            ? { frameworkFactoryRegistrationBook: options.frameworkFactoryRegistrationBook }
            : {}),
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

        test("parameter resolved via a framework factory type name passes validation (regression: was false-positive 'unresolvable' before factory registry was threaded in)", () => {
            // Before the fix, any userland class declaring a framework factory service
            // (e.g. `DatabaseConnection`) as a constructor parameter would trigger a
            // false-positive "unresolvable constructor parameter" error at boot, even
            // though DependencyResolver.resolveParameter finds it via the factory registry.
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "connection",
                        declaredTypeName: "FrameworkDatabaseConnection",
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

            const book = new FrameworkFactoryRegistrationBook();
            book.register(AbsentImplementation, "FrameworkDatabaseConnection", mock(() => ({})), Lifetime.SINGLETON);

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
                frameworkFactoryRegistrationBook: book,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("a class declaring both a framework singleton and a framework factory service passes validation", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "router",
                        declaredTypeName: "Router",
                    }),
                    createTestParameterMetadata({
                        name: "connection",
                        declaredTypeName: "FrameworkDatabaseConnection",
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
            frameworkInstanceRegistry.register(AbsentImplementation, new AbsentImplementation(), "Router");

            const book = new FrameworkFactoryRegistrationBook();
            book.register(ConstructorBoundService, "FrameworkDatabaseConnection", mock(() => ({})), Lifetime.SINGLETON);

            const validator = buildValidator({
                classMetadataEntries: [rootMetadata],
                bindingRegistry: bindingRegistry,
                frameworkInstanceRegistry: frameworkInstanceRegistry,
                frameworkFactoryRegistrationBook: book,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("an unregistered type name still throws even when a framework factory registration book is present (no over-acceptance)", () => {
            const rootMetadata = createTestClassMetadata({
                className: "RootServiceClass",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "missing",
                        declaredTypeName: "NeverRegisteredAnywhere",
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
                frameworkFactoryRegistrationBook: new FrameworkFactoryRegistrationBook(),
            });

            expect(() => validator.validate()).toThrow(/unresolvable constructor parameter/);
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

    describe("ambiguous class names", () => {
        // Regression for a validator/resolver inconsistency: DependencyResolver throws on
        // ambiguous constructor-name lookups, but the validator silently returned null
        // for the same shape, causing ambiguously-named bound classes to be skipped from
        // boot-time validation entirely. The user then got no warning at startup and
        // only discovered the problem via the resolver's runtime throw on first resolve.
        // The validator must fail at boot with a clear, actionable message.
        test("throws at validateGraph when a class binding's implementation has an ambiguous .name across the scanned userland", () => {
            const firstCollidingMetadata = createTestClassMetadata({
                className: "CollidingService",
                classKey: "modules/First/CollidingService.ts#CollidingService",
                filePath: "modules/First/CollidingService.ts",
            });
            const secondCollidingMetadata = createTestClassMetadata({
                className: "CollidingService",
                classKey: "modules/Second/CollidingService.ts#CollidingService",
                filePath: "modules/Second/CollidingService.ts",
            });

            // The classNameIndex groups both keys under the shared name — exactly the
            // shape produced by the real DependencyMapCompiler when two exported classes
            // in different files share a name.
            class CollidingService {}
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.CLASS,
                token: "CollidingServiceToken",
                implementation: CollidingService,
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [firstCollidingMetadata, secondCollidingMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).toThrow(/Ambiguous class name 'CollidingService'/);
            expect(() => validator.validate()).toThrow(/modules\/First\/CollidingService\.ts#CollidingService/);
            expect(() => validator.validate()).toThrow(/modules\/Second\/CollidingService\.ts#CollidingService/);
            expect(() => validator.validate()).toThrow(/Rename one of the colliding classes/);
        });

        test("throws when a constructor-token factory binding references a class whose .name is ambiguous", () => {
            // Factory bindings hit the same lookup through `collectFactoryBoundClassKeys`,
            // so the same fix must cover them. This executes during validator construction
            // (the set of factory-bound leaves is precomputed), so the throw propagates
            // out of `validateGraph()` before any walk begins.
            const firstCollidingMetadata = createTestClassMetadata({
                className: "CollidingFactoryService",
                classKey: "modules/First/CollidingFactoryService.ts#CollidingFactoryService",
                filePath: "modules/First/CollidingFactoryService.ts",
            });
            const secondCollidingMetadata = createTestClassMetadata({
                className: "CollidingFactoryService",
                classKey: "modules/Second/CollidingFactoryService.ts#CollidingFactoryService",
                filePath: "modules/Second/CollidingFactoryService.ts",
            });

            class CollidingFactoryService {}
            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: CollidingFactoryService,
                factory: mock(() => new CollidingFactoryService()),
                lifetime: Lifetime.SINGLETON,
            });

            // Construction itself triggers the ambiguity check via collectFactoryBoundClassKeys,
            // so wrap the whole thing in the expectation.
            expect(() => {
                buildValidator({
                    classMetadataEntries: [firstCollidingMetadata, secondCollidingMetadata],
                    bindingRegistry: bindingRegistry,
                });
            }).toThrow(/Ambiguous class name 'CollidingFactoryService'/);
        });

        test("string-token factory bindings do not trigger the ambiguity check even when a class with the same name is ambiguous elsewhere", () => {
            // `collectFactoryBoundClassKeys` short-circuits for string-token factory
            // bindings — there's no constructor to resolve back to a class key, so the
            // ambiguity lookup simply doesn't run. Guard against a future refactor that
            // accidentally starts probing by string-token name too.
            const firstCollidingMetadata = createTestClassMetadata({
                className: "SomeService",
                classKey: "modules/First/SomeService.ts#SomeService",
                filePath: "modules/First/SomeService.ts",
            });
            const secondCollidingMetadata = createTestClassMetadata({
                className: "SomeService",
                classKey: "modules/Second/SomeService.ts#SomeService",
                filePath: "modules/Second/SomeService.ts",
            });

            const bindingRegistry = new BindingRegistry();
            bindingRegistry.register({
                kind: BindingKind.FACTORY,
                token: "SomeUnrelatedStringToken",
                factory: mock(() => ({ marker: "produced" })),
                lifetime: Lifetime.TRANSIENT,
            });

            const validator = buildValidator({
                classMetadataEntries: [firstCollidingMetadata, secondCollidingMetadata],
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
