import { describe, expect, mock, test } from "bun:test";
import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { CaptiveDependencyError } from "@voltis/modules/Container/Errors/CaptiveDependencyError";
import { UnplaceableRootClassError } from "@voltis/modules/Container/Errors/UnplaceableRootClassError";
import { FrameworkFactoryRegistrationBook } from "@voltis/modules/Container/FrameworkFactoryRegistrationBook";
import { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import { StructuralGraphValidator } from "@voltis/modules/Container/StructuralGraphValidator";
import { BindingKind } from "@voltis/modules/Container/Types/Binding";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceFactory } from "@voltis/modules/Container/Types/ServiceFactory";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";
import {
    createTestClassMetadata,
    createTestDependencyMap,
    createTestParameterMetadata,
    createTestServiceContainerWith,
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
    readonly compiledClassRegistry?: CompiledClassRegistry;
    readonly additionalRootConstructors?: readonly ServiceConstructor[];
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
        ...(options.compiledClassRegistry !== undefined
            ? { compiledClassRegistry: options.compiledClassRegistry }
            : {}),
        ...(options.additionalRootConstructors !== undefined
            ? { additionalRootConstructors: options.additionalRootConstructors }
            : {}),
    });
}

function registerClassBinding(
    bindingRegistry: BindingRegistry,
    token: ServiceToken,
    implementation: ServiceConstructor,
    lifetime: Lifetime
): void
{
    bindingRegistry.register({
        kind: BindingKind.CLASS,
        token: token,
        implementation: implementation,
        lifetime: lifetime,
    });
}

function registerFactoryBinding(bindingRegistry: BindingRegistry, token: ServiceToken, lifetime: Lifetime): void
{
    bindingRegistry.register({
        kind: BindingKind.FACTORY,
        token: token,
        factory: mock(() => ({ marker: "factory-produced" })),
        lifetime: lifetime,
    });
}

/**
 * The captive-dependency refusal `validate()` throws — failing the test
 * when it throws nothing, or something else.
 */
function captureCaptiveDependency(validator: StructuralGraphValidator): CaptiveDependencyError
{
    try
    {
        validator.validate();
    }
    catch (thrown)
    {
        if (thrown instanceof CaptiveDependencyError)
        {
            return thrown;
        }

        throw new Error(`Expected a CaptiveDependencyError, but validation threw: ${String(thrown)}`);
    }

    throw new Error("Expected a CaptiveDependencyError, but validation passed.");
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

    describe("roots no binding names — the event listeners and subscribers the modules registered", () => {
        // The container resolves a listener class for each dispatch though
        // no binding names it, so the kernel hands every registered listener
        // and subscriber class to validation as a root of its own: a wiring
        // error below one fails the boot, as one below a binding does.
        class SendWelcomeEmail {}

        const mailerTakingListener = (): ReturnType<typeof createTestClassMetadata> => createTestClassMetadata({
            className: "SendWelcomeEmail",
            constructorParameters: [createTestParameterMetadata({ name: "mailer", declaredTypeName: "MailerInterface" })],
        });

        test("a dependency nothing binds below a root fails the validation, naming the root and the parameter", () => {
            const validator = buildValidator({
                classMetadataEntries: [mailerTakingListener()],
                bindingRegistry: new BindingRegistry(),
                additionalRootConstructors: [SendWelcomeEmail],
            });

            expect(() => validator.validate()).toThrow(
                "Class 'SendWelcomeEmail' (modules/test/SendWelcomeEmail.ts#SendWelcomeEmail) has an unresolvable constructor parameter 'mailer: MailerInterface'."
            );
        });

        test("the same class, handed over as no root, is never walked: only what is reached from a root is checked", () => {
            const validator = buildValidator({
                classMetadataEntries: [mailerTakingListener()],
                bindingRegistry: new BindingRegistry(),
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("a root whose dependencies are all bound passes, and one a binding also names is walked once", () => {
            const bindingRegistry = new BindingRegistry();

            registerClassBinding(bindingRegistry, "MailerInterface", RootServiceClass, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, SendWelcomeEmail, SendWelcomeEmail, Lifetime.TRANSIENT);

            const validator = buildValidator({
                classMetadataEntries: [mailerTakingListener(), createTestClassMetadata({ className: "RootServiceClass" })],
                bindingRegistry: bindingRegistry,
                additionalRootConstructors: [SendWelcomeEmail, SendWelcomeEmail],
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("a root the scan never saw — declared outside modules/ and shared/ — fails as not-found, named by its displayName", () => {
            class UnscannedListener
            {
                public static readonly displayName: string = "AuditSignIns";
            }

            const validator = buildValidator({
                classMetadataEntries: [],
                bindingRegistry: new BindingRegistry(),
                additionalRootConstructors: [UnscannedListener],
            });

            let refusal: unknown = null;

            try
            {
                validator.validate();
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(UnplaceableRootClassError);
            expect([(refusal as UnplaceableRootClassError).reason, (refusal as UnplaceableRootClassError).className]).toEqual(["not-found", "AuditSignIns"]);
            expect((refusal as Error).message).toContain("the container knows no class it could be among those scanned from modules/ and shared/");
        });

        test("a root its file does not export fails as not-exported, since a production build would not register it", () => {
            class HiddenListener {}

            const validator = buildValidator({
                classMetadataEntries: [createTestClassMetadata({ className: "HiddenListener", exportKind: ClassExportKind.NONE })],
                bindingRegistry: new BindingRegistry(),
                additionalRootConstructors: [HiddenListener],
            });

            let refusal: unknown = null;

            try
            {
                validator.validate();
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(UnplaceableRootClassError);
            expect((refusal as UnplaceableRootClassError).reason).toBe("not-exported");
            expect((refusal as Error).message).toBe(
                "'HiddenListener' is resolved by the container at runtime, as an event listener or subscriber is, so the " +
                "boot checks its dependencies, but its file does not export it, so a production build would not register " +
                "it. Declare it as `export class HiddenListener` in a file under modules/ or shared/."
            );
        });

        test("in a compiled build, a root is placed by identity, so a minified name still finds it, and the error names the declared class", () => {
            const minifiedListener = class {};

            Object.defineProperty(minifiedListener, "name", { value: "a" });

            const listenerMetadata = mailerTakingListener();
            const validator = buildValidator({
                classMetadataEntries: [listenerMetadata],
                bindingRegistry: new BindingRegistry(),
                additionalRootConstructors: [minifiedListener],
                compiledClassRegistry: {
                    byClassKey: new Map([[listenerMetadata.classKey, minifiedListener]]),
                    byConstructor: new Map([[minifiedListener, listenerMetadata.classKey]]),
                    moduleEntries: [],
                },
            });

            expect(() => validator.validate()).toThrow("Class 'SendWelcomeEmail'");
        });

        test("in a compiled build, a root the build did not register fails as not-found, whatever its name", () => {
            const unregisteredListener = class SendWelcomeEmail {};
            const validator = buildValidator({
                classMetadataEntries: [mailerTakingListener()],
                bindingRegistry: new BindingRegistry(),
                additionalRootConstructors: [unregisteredListener],
                compiledClassRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
            });

            expect(() => validator.validate()).toThrow(UnplaceableRootClassError);
        });

        test("a root whose name several scanned classes share fails as ambiguous, naming bindings and listeners alike", () => {
            const validator = buildValidator({
                classMetadataEntries: [
                    createTestClassMetadata({ className: "SendWelcomeEmail", classKey: "modules/Users/SendWelcomeEmail.ts#SendWelcomeEmail" }),
                    createTestClassMetadata({ className: "SendWelcomeEmail", classKey: "modules/Teams/SendWelcomeEmail.ts#SendWelcomeEmail" }),
                ],
                bindingRegistry: new BindingRegistry(),
                additionalRootConstructors: [SendWelcomeEmail],
            });

            expect(() => validator.validate()).toThrow("cannot tell which of them a binding or a registered listener means");
        });

        test("ServiceContainer.validateGraph() hands its additionalRootConstructors to the validation", () => {
            const container = createTestServiceContainerWith({ classMetadataEntries: [mailerTakingListener()] });

            expect(() => container.validateGraph()).not.toThrow();
            expect(() => container.validateGraph({ additionalRootConstructors: [SendWelcomeEmail] })).toThrow("'mailer: MailerInterface'");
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

    describe("captive dependencies — a singleton whose class dependencies reach a request-scoped registration", () => {
        // A singleton is built once and kept, so a request-scoped service it
        // takes — directly or through a transient it holds — would be shared
        // with every request after the one that built it. The JS class names
        // below match their metadata, which is how dev-mode validation maps
        // a binding's constructor to its scanned class.
        class ReportService {}
        class AuditTrail {}
        class UnitOfWork {}
        class Dashboard {}

        const reportServiceTakes = (declaredTypeName: string, dependencyKey: string | null = null) => createTestClassMetadata({
            className: "ReportService",
            constructorParameters: [
                createTestParameterMetadata({ name: "dependency", declaredTypeName: declaredTypeName, dependencyKey: dependencyKey }),
            ],
        });
        const unitOfWorkMetadata = createTestClassMetadata({ className: "UnitOfWork" });

        test("a singleton taking a request-scoped binding fails validation, naming both ends, the path, and the per-call alternatives", () => {
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [reportServiceTakes("UnitOfWorkInterface"), unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.name).toBe("CaptiveDependencyError");
            expect(CaptiveDependencyError.displayName).toBe("CaptiveDependencyError");
            expect(refusal.singletonLabel).toBe("ReportService");
            expect(refusal.requestScopedLabel).toBe("UnitOfWork");
            expect(refusal.dependencyPath).toEqual([
                { label: "ReportService", lifetime: Lifetime.SINGLETON },
                { label: "UnitOfWork", lifetime: Lifetime.REQUEST_SCOPED },
            ]);
            expect(refusal.message).toContain("ReportService (singleton) -> UnitOfWork (request-scoped)");
            expect(refusal.message).toContain(
                "Register 'ReportService' as request-scoped or transient, or take 'UnitOfWork' per call instead of " +
                "in a constructor: as a method argument, or through a request-scoped facade read inside the method."
            );
        });

        test("a transient between them does not shield the capture — an unregistered class the singleton takes is walked as the transient it resolves to", () => {
            const auditTrailMetadata = createTestClassMetadata({
                className: "AuditTrail",
                constructorParameters: [
                    createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWorkInterface" }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [
                    reportServiceTakes("AuditTrail", auditTrailMetadata.classKey),
                    auditTrailMetadata,
                    unitOfWorkMetadata,
                ],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.dependencyPath).toEqual([
                { label: "ReportService", lifetime: Lifetime.SINGLETON },
                { label: "AuditTrail", lifetime: Lifetime.TRANSIENT },
                { label: "UnitOfWork", lifetime: Lifetime.REQUEST_SCOPED },
            ]);
        });

        test("a transient interface binding between them is followed to its implementation", () => {
            const auditTrailMetadata = createTestClassMetadata({
                className: "AuditTrail",
                constructorParameters: [
                    createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWorkInterface" }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "AuditTrailInterface", AuditTrail, Lifetime.TRANSIENT);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [reportServiceTakes("AuditTrailInterface"), auditTrailMetadata, unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.dependencyPath.map((step) => step.label)).toEqual(["ReportService", "AuditTrail", "UnitOfWork"]);
        });

        test("a request-scoped registration on the class's own constructor is found through the parameter's class key", () => {
            // container.requestScoped(UnitOfWork, UnitOfWork) — the parameter
            // is typed by the class itself, so auto-injection reaches the
            // binding through the class key, not a type-name token.
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, UnitOfWork, UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [reportServiceTakes("UnitOfWork", unitOfWorkMetadata.classKey), unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.requestScopedLabel).toBe("UnitOfWork");
        });

        test("request-scoped factory bindings are caught on either token kind, labelled by their token", () => {
            const byTypeName = new BindingRegistry();
            registerClassBinding(byTypeName, ReportService, ReportService, Lifetime.SINGLETON);
            registerFactoryBinding(byTypeName, "UnitOfWorkInterface", Lifetime.REQUEST_SCOPED);

            const byConstructor = new BindingRegistry();
            registerClassBinding(byConstructor, ReportService, ReportService, Lifetime.SINGLETON);
            registerFactoryBinding(byConstructor, UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusalByTypeName = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [reportServiceTakes("UnitOfWorkInterface")],
                bindingRegistry: byTypeName,
            }));
            const refusalByConstructor = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [reportServiceTakes("UnitOfWork", unitOfWorkMetadata.classKey), unitOfWorkMetadata],
                bindingRegistry: byConstructor,
            }));

            expect(refusalByTypeName.requestScopedLabel).toBe("UnitOfWorkInterface");
            expect(refusalByConstructor.requestScopedLabel).toBe("UnitOfWork");
        });

        test("a framework request-scoped factory is caught by its type name — the shape the framework's own per-request state is registered with", () => {
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            const book = new FrameworkFactoryRegistrationBook();
            book.register(AbsentImplementation, "DatabaseRequestState", mock(() => ({})), Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [reportServiceTakes("DatabaseRequestState")],
                bindingRegistry: bindingRegistry,
                frameworkFactoryRegistrationBook: book,
            }));

            expect(refusal.requestScopedLabel).toBe("DatabaseRequestState");
        });

        test("an optional parameter is no exemption — the resolver injects an optional dependency whenever it can resolve one", () => {
            const optionalTaker = createTestClassMetadata({
                className: "ReportService",
                constructorParameters: [
                    createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWorkInterface", isOptional: true }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [optionalTaker, unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.requestScopedLabel).toBe("UnitOfWork");
        });

        test("a transient the structural walk already visited from a transient binding is still walked from the singleton", () => {
            // The structural walk marks a class visited the first time any
            // binding reaches it. String-token bindings are walked first, so
            // AuditTrail is visited from its own transient binding before the
            // singleton's walk reaches it — the lifetime pass must not reuse
            // that visit state.
            const auditTrailMetadata = createTestClassMetadata({
                className: "AuditTrail",
                constructorParameters: [
                    createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWorkInterface" }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, "AuditTrailInterface", AuditTrail, Lifetime.TRANSIENT);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [
                    reportServiceTakes("AuditTrail", auditTrailMetadata.classKey),
                    auditTrailMetadata,
                    unitOfWorkMetadata,
                ],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.dependencyPath.map((step) => step.label)).toEqual(["ReportService", "AuditTrail", "UnitOfWork"]);
        });

        test("another singleton ends the walk — the capture is reported from the singleton that holds the request-scoped service", () => {
            // Dashboard → ReportService (singleton) → UnitOfWork. Dashboard is
            // registered first, so its walk runs first and must stop at the
            // ReportService singleton rather than blame Dashboard.
            const dashboardMetadata = createTestClassMetadata({
                className: "Dashboard",
                constructorParameters: [
                    createTestParameterMetadata({ name: "reports", declaredTypeName: "ReportService", dependencyKey: "modules/test/ReportService.ts#ReportService" }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, Dashboard, Dashboard, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [dashboardMetadata, reportServiceTakes("UnitOfWorkInterface"), unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
            }));

            expect(refusal.singletonLabel).toBe("ReportService");
            expect(refusal.dependencyPath.map((step) => step.label)).toEqual(["ReportService", "UnitOfWork"]);
        });

        test("a binding on the declared type name wins over a binding on the class, in the order the resolver dispatches — no capture is invented", () => {
            // The parameter is typed `UnitOfWork`: the resolver takes the
            // transient string-token binding of that name before it ever
            // reaches the request-scoped binding on the class's constructor.
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "UnitOfWork", UnitOfWork, Lifetime.TRANSIENT);
            registerClassBinding(bindingRegistry, UnitOfWork, UnitOfWork, Lifetime.REQUEST_SCOPED);

            const validator = buildValidator({
                classMetadataEntries: [reportServiceTakes("UnitOfWork", unitOfWorkMetadata.classKey), unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("factories are opaque here — a singleton taking a factory-built service passes, left to the resolution-time check", () => {
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerFactoryBinding(bindingRegistry, "AuditTrailInterface", Lifetime.TRANSIENT);

            const validator = buildValidator({
                classMetadataEntries: [reportServiceTakes("AuditTrailInterface")],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("graphs without a singleton above the request-scoped registration pass", () => {
            // AuditTrail (transient) → UnitOfWork (request-scoped) → ReportService
            // (singleton) → Clock (framework instance): every request-scoped
            // edge here has no singleton holding it.
            const auditTrailMetadata = createTestClassMetadata({
                className: "AuditTrail",
                constructorParameters: [
                    createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWorkInterface" }),
                ],
            });
            const unitOfWorkTakingReports = createTestClassMetadata({
                className: "UnitOfWork",
                constructorParameters: [
                    createTestParameterMetadata({ name: "reports", declaredTypeName: "ReportService", dependencyKey: "modules/test/ReportService.ts#ReportService" }),
                ],
            });
            const reportServiceTakingClock = createTestClassMetadata({
                className: "ReportService",
                constructorParameters: [createTestParameterMetadata({ name: "clock", declaredTypeName: "Clock" })],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, "AuditTrailInterface", AuditTrail, Lifetime.TRANSIENT);
            registerClassBinding(bindingRegistry, "UnitOfWorkInterface", UnitOfWork, Lifetime.REQUEST_SCOPED);
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            const frameworkInstanceRegistry = new FrameworkInstanceRegistry();
            frameworkInstanceRegistry.register(AbsentImplementation, new AbsentImplementation(), "Clock");

            const validator = buildValidator({
                classMetadataEntries: [auditTrailMetadata, unitOfWorkTakingReports, reportServiceTakingClock],
                bindingRegistry: bindingRegistry,
                frameworkInstanceRegistry: frameworkInstanceRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("a cycle through interface bindings, which the structural walk cannot see, ends the lifetime walk instead of looping it", () => {
            // ReportService → AuditTrailInterface (AuditTrail) → JournalInterface
            // (Journal) → AuditTrailInterface again. Interface-typed parameters
            // carry no class key, so the structural walk never follows them.
            class Journal {}
            const auditTrailMetadata = createTestClassMetadata({
                className: "AuditTrail",
                constructorParameters: [createTestParameterMetadata({ name: "journal", declaredTypeName: "JournalInterface" })],
            });
            const journalMetadata = createTestClassMetadata({
                className: "Journal",
                constructorParameters: [createTestParameterMetadata({ name: "auditTrail", declaredTypeName: "AuditTrailInterface" })],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, ReportService, ReportService, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, "AuditTrailInterface", AuditTrail, Lifetime.TRANSIENT);
            registerClassBinding(bindingRegistry, "JournalInterface", Journal, Lifetime.TRANSIENT);

            const validator = buildValidator({
                classMetadataEntries: [reportServiceTakes("AuditTrailInterface"), auditTrailMetadata, journalMetadata],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("a binding token whose name several scanned classes share does not fail the boot — the resolver matches tokens by identity", () => {
            // bind(Repository, CalendarRepository) where two scanned classes are
            // named Repository. Only the token is ambiguous; the implementation
            // is not, and the resolver never looks a token up by name.
            class Repository {}
            class CalendarRepository {}
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, Repository, CalendarRepository, Lifetime.TRANSIENT);

            const validator = buildValidator({
                classMetadataEntries: [
                    createTestClassMetadata({ className: "Repository", filePath: "modules/Calendar/Repository.ts" }),
                    createTestClassMetadata({ className: "Repository", filePath: "shared/Repository.ts" }),
                    createTestClassMetadata({ className: "CalendarRepository" }),
                ],
                bindingRegistry: bindingRegistry,
            });

            expect(() => validator.validate()).not.toThrow();
        });

        test("in a compiled build classes are matched by identity, so the capture is caught even when minification gave both classes one name", () => {
            const mangledSingleton = class {};
            const mangledRequestScoped = class {};
            Object.defineProperty(mangledSingleton, "name", { value: "a" });
            Object.defineProperty(mangledRequestScoped, "name", { value: "a" });

            const singletonMetadata = createTestClassMetadata({
                className: "ReportService",
                constructorParameters: [
                    createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWork", dependencyKey: unitOfWorkMetadata.classKey }),
                ],
            });
            const bindingRegistry = new BindingRegistry();
            registerClassBinding(bindingRegistry, mangledSingleton, mangledSingleton, Lifetime.SINGLETON);
            registerClassBinding(bindingRegistry, mangledRequestScoped, mangledRequestScoped, Lifetime.REQUEST_SCOPED);

            const refusal = captureCaptiveDependency(buildValidator({
                classMetadataEntries: [singletonMetadata, unitOfWorkMetadata],
                bindingRegistry: bindingRegistry,
                compiledClassRegistry: {
                    byClassKey: new Map([
                        [singletonMetadata.classKey, mangledSingleton],
                        [unitOfWorkMetadata.classKey, mangledRequestScoped],
                    ]),
                    byConstructor: new Map([
                        [mangledSingleton, singletonMetadata.classKey],
                        [mangledRequestScoped, unitOfWorkMetadata.classKey],
                    ]),
                    moduleEntries: [],
                },
            }));

            expect(refusal.singletonLabel).toBe("ReportService");
            expect(refusal.requestScopedLabel).toBe("UnitOfWork");
        });

        test("ServiceContainer.validateGraph() refuses the capture from the container's own registrations", () => {
            const container = createTestServiceContainerWith({
                classMetadataEntries: [reportServiceTakes("RequestAuditTrail")],
            });
            container.singleton(ReportService, ReportService);
            container.registerFrameworkRequestScopedFactory(AbsentImplementation, () => new AbsentImplementation(), "RequestAuditTrail");

            expect(() => container.validateGraph()).toThrow(CaptiveDependencyError);
            expect(() => container.validateGraph()).toThrow(
                "Singleton 'ReportService' depends on request-scoped 'RequestAuditTrail': " +
                "ReportService (singleton) -> RequestAuditTrail (request-scoped)."
            );
        });
    });
});
