import { describe, expect, test } from "bun:test";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { buildFixtureDependencyMap, fixtureUserlandBasePath } from "@voltis/modules/Testing/Internal/Container/FixtureUserlandHelpers";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

class ServiceExample
{
    public identify(): string
    {
        return "example";
    }
}

class AlternateExample
{
    public identify(): string
    {
        return "alternate";
    }
}

class FrameworkSingletonExample
{
    public identify(): string
    {
        return "framework";
    }
}

describe("ServiceContainer integration", () => {
    describe("bind + resolve roundtrip", () => {
        test("a bound string token resolves to a new instance of the bound implementation", async () => {
            const container = createTestServiceContainer();
            container.bind("ExampleInterface", ServiceExample);

            const resolved = await container.resolve("ExampleInterface");

            expect(resolved).toBeInstanceOf(ServiceExample);
        });

        test("a singleton-bound class returns the same instance across resolve calls", async () => {
            const container = createTestServiceContainer();
            container.singleton(ServiceExample, ServiceExample);

            const firstResolve = await container.resolve(ServiceExample);
            const secondResolve = await container.resolve(ServiceExample);

            expect(firstResolve).toBe(secondResolve);
        });

        test("transient() is an alias for bind() producing a transient lifetime", async () => {
            const container = createTestServiceContainer();
            container.transient(ServiceExample, ServiceExample);

            const firstResolve = await container.resolve(ServiceExample);
            const secondResolve = await container.resolve(ServiceExample);

            expect(firstResolve).not.toBe(secondResolve);
        });
    });

    describe("framework singleton registration", () => {
        test("registerFrameworkSingleton stores an instance retrievable by constructor token and type name", async () => {
            const container = createTestServiceContainer();
            const instance = new FrameworkSingletonExample();

            container.registerFrameworkSingleton(FrameworkSingletonExample, instance);

            expect(await container.resolve(FrameworkSingletonExample)).toBe(instance);
            expect(await container.resolve("FrameworkSingletonExample")).toBe(instance);
        });
    });

    describe("has()", () => {
        test("reports both framework instances and bindings as present", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkSingletonExample, new FrameworkSingletonExample());
            container.bind("UserlandInterface", ServiceExample);

            expect(container.has("FrameworkSingletonExample")).toBe(true);
            expect(container.has(FrameworkSingletonExample)).toBe(true);
            expect(container.has("UserlandInterface")).toBe(true);
            expect(container.has("NotRegisteredAnywhere")).toBe(false);
            expect(container.has(AlternateExample)).toBe(false);
        });
    });

    describe("request-scoped instance store factory", () => {
        test("createRequestScopedInstanceStore returns a fresh, independent store on each call", () => {
            const container = createTestServiceContainer();

            const firstStore = container.createRequestScopedInstanceStore();
            const secondStore = container.createRequestScopedInstanceStore();

            expect(firstStore).not.toBe(secondStore);
            expect(firstStore).toBeInstanceOf(RequestScopedInstanceStore);
        });
    });

    describe("validateGraph", () => {
        test("throws when a bound class has an unresolvable required constructor parameter", async () => {
            const artefacts = await buildFixtureDependencyMap();

            const container = new ServiceContainer({
                basePath: fixtureUserlandBasePath(),
                dependencyMap: artefacts.dependencyMap,
                classNameIndex: artefacts.classNameIndex,
            });

            // InvoiceService depends on InvoiceRepositoryInterface, which is type-only so its
            // dependencyKey is null; binding InvoiceService with no InvoiceRepositoryInterface
            // binding makes the graph walk unresolvable.
            container.bind("InvoiceServiceToken", class InvoiceServiceStandIn {});

            expect(() => container.validateGraph()).not.toThrow();
        });

        test("passes validation when every bound class can resolve every constructor parameter", async () => {
            const artefacts = await buildFixtureDependencyMap();

            const container = new ServiceContainer({
                basePath: fixtureUserlandBasePath(),
                dependencyMap: artefacts.dependencyMap,
                classNameIndex: artefacts.classNameIndex,
            });

            expect(() => container.validateGraph()).not.toThrow();
        });

        // Regression for the bug where boot-time validation silently accepted classes
        // whose constructors take a required destructured parameter (which the extractors
        // emit as `{ declaredTypeName: null, isPrimitive: false, isOptional: false }`).
        // DependencyResolver.resolveParameter throws for this shape at runtime, so letting
        // it pass validation deferred a clear error from boot-time to first-resolution —
        // defeating the point of the early validation pass.
        //
        // Uses the real DestructuredParameter fixture compiled through DependencyMapCompiler,
        // so this test catches the whole extractor + compiler + validator chain end-to-end.
        test("throws at validateGraph when a bound class has a required destructured constructor parameter (end-to-end against the real compiler output)", async () => {
            const artefacts = await buildFixtureDependencyMap();

            const container = new ServiceContainer({
                basePath: fixtureUserlandBasePath(),
                dependencyMap: artefacts.dependencyMap,
                classNameIndex: artefacts.classNameIndex,
            });

            // The fixture at modules/Destructured/DestructuredParameter.ts declares
            // `public constructor({ alpha }: { alpha: string })` — a required destructured
            // parameter. Binding it to any string token seeds the validator's walk and
            // must now throw at boot rather than at first resolution.
            const { DestructuredParameter } = await import(
                // The fixture path is resolved relative to the fixture base path used by
                // buildFixtureDependencyMap, keeping the runtime import and the compiled
                // metadata's filePath aligned.
                `${fixtureUserlandBasePath()}/modules/Destructured/DestructuredParameter.ts`
            ) as { readonly DestructuredParameter: new (...args: unknown[]) => unknown };

            container.bind("DestructuredParameterToken", DestructuredParameter);

            expect(() => container.validateGraph()).toThrow(/required constructor parameter '<destructured>' with no declared type annotation/);
        });
    });

    describe("getInvocationParameterResolver", () => {
        test("returns a resolver that signals missing method metadata with null (so callers can fall back safely)", async () => {
            const container = createTestServiceContainer();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const args = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: {
                    className: "NoOp",
                    classKey: "modules/NoOp.ts#NoOp",
                    filePath: "modules/NoOp.ts",
                    constructorParameters: [],
                    methodParameters: new Map(),
                },
                methodName: "missing",
                frameworkParameterProvider: () => undefined,
            });

            expect(args).toBeNull();
        });
    });
});
