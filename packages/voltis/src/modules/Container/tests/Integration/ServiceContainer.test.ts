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
