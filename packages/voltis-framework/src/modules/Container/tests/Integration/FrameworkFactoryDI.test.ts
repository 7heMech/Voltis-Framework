import { describe, expect, test } from "bun:test";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { FactoryResolutionContext } from "#voltis/modules/Container/Types/ServiceFactory";
import {
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// ── Fixtures ─────────────────────────────────────────────────────────────────

class FrameworkQueryBuilder
{
    public identify(): string { return "QueryBuilder"; }
}

class FrameworkUnitOfWork
{
    public identify(): string { return "UnitOfWork"; }
}

class FrameworkTransientService
{
    public identify(): string { return "TransientService"; }
}

class CollidingUserlandService
{
    public identify(): string { return "userland"; }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Framework factory registration and resolution", () => {
    describe("registerFrameworkSingletonFactory", () => {
        test("resolve by constructor token returns singleton instance", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            const first = await container.resolve(FrameworkQueryBuilder);
            const second = await container.resolve(FrameworkQueryBuilder);

            expect(first).toBeInstanceOf(FrameworkQueryBuilder);
            expect(first).toBe(second);
        });

        test("resolve by string typeName returns same singleton instance", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            const byConstructor = await container.resolve(FrameworkQueryBuilder);
            const byString = await container.resolve<FrameworkQueryBuilder>("FrameworkQueryBuilder");

            expect(byConstructor).toBe(byString);
        });
    });

    describe("registerFrameworkTransientFactory", () => {
        test("resolve by constructor token returns a fresh instance each time", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkTransientFactory(
                FrameworkTransientService,
                () => new FrameworkTransientService(),
                "FrameworkTransientService"
            );

            const first = await container.resolve(FrameworkTransientService);
            const second = await container.resolve(FrameworkTransientService);

            expect(first).toBeInstanceOf(FrameworkTransientService);
            expect(first).not.toBe(second);
        });

        test("resolve by string typeName also returns a fresh instance each time", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkTransientFactory(
                FrameworkTransientService,
                () => new FrameworkTransientService(),
                "FrameworkTransientService"
            );

            const first = await container.resolve("FrameworkTransientService");
            const second = await container.resolve("FrameworkTransientService");

            expect(first).not.toBe(second);
        });
    });

    describe("FactoryResolutionContext for framework factories", () => {
        test("matches userland factory threading when resolve passes a request store", async () => {
            const container = createTestServiceContainer();
            const requestStore = container.createRequestScopedInstanceStore();
            let observedContainerMatches = false;
            let observedStoreMatches = false;

            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                async (context: FactoryResolutionContext) => {
                    observedContainerMatches = context.container === container;
                    observedStoreMatches = context.requestScopedInstanceStore === requestStore;
                    return new FrameworkQueryBuilder();
                },
                "FrameworkQueryBuilder"
            );

            await container.resolve(FrameworkQueryBuilder, requestStore);

            expect(observedContainerMatches).toBe(true);
            expect(observedStoreMatches).toBe(true);
        });
    });

    describe("registerFrameworkRequestScopedFactory", () => {
        test("same request-scoped store returns the same instance within the scope", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkRequestScopedFactory(
                FrameworkUnitOfWork,
                () => new FrameworkUnitOfWork(),
                "FrameworkUnitOfWork"
            );

            const store = new RequestScopedInstanceStore();

            const first = await container.resolve(FrameworkUnitOfWork, store);
            const second = await container.resolve(FrameworkUnitOfWork, store);

            expect(first).toBeInstanceOf(FrameworkUnitOfWork);
            expect(first).toBe(second);
        });

        test("different request-scoped stores produce different instances", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkRequestScopedFactory(
                FrameworkUnitOfWork,
                () => new FrameworkUnitOfWork(),
                "FrameworkUnitOfWork"
            );

            const storeA = new RequestScopedInstanceStore();
            const storeB = new RequestScopedInstanceStore();

            const fromA = await container.resolve(FrameworkUnitOfWork, storeA);
            const fromB = await container.resolve(FrameworkUnitOfWork, storeB);

            expect(fromA).not.toBe(fromB);
        });
    });

    describe("has() with framework factory services", () => {
        test("reports true by string typeName and constructor token after registration", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(container.has("FrameworkQueryBuilder")).toBe(true);
            expect(container.has(FrameworkQueryBuilder)).toBe(true);
        });

        test("reports false before registration", () => {
            const container = createTestServiceContainer();

            expect(container.has("FrameworkQueryBuilder")).toBe(false);
            expect(container.has(FrameworkQueryBuilder)).toBe(false);
        });

        test("has() returns true for framework factory services alongside singletons and userland bindings", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );
            container.bind("CollidingUserlandInterface", CollidingUserlandService);

            expect(container.has("FrameworkQueryBuilder")).toBe(true);
            expect(container.has("CollidingUserlandInterface")).toBe(true);
            expect(container.has("NotRegistered")).toBe(false);
        });
    });

    describe("auto-DI parameter injection of framework factory services", () => {
        test("a class whose constructor declares a framework factory service is auto-injected", async () => {
            class ConsumerService
            {
                public constructor(public readonly queryBuilder: FrameworkQueryBuilder) {}

                public describeQueryBuilder(): string
                {
                    return this.queryBuilder.identify();
                }
            }

            const container = createTestServiceContainerWith({
                classMetadataEntries: [
                    {
                        className: "ConsumerService",
                        classKey: "modules/test/ConsumerService.ts#ConsumerService",
                        filePath: "modules/test/ConsumerService.ts",
                        exportKind: "named" as const,
                        registryNamedExportIdentifier: "ConsumerService",
                        constructorParameters: [
                            {
                                name: "queryBuilder",
                                declaredTypeName: "FrameworkQueryBuilder",
                                dependencyKey: null,
                                isOptional: false,
                                isPrimitive: false,
                            },
                        ],
                        methodParameters: new Map(),
                    },
                ],
            });

            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            const consumer = await container.resolve(ConsumerService);

            expect(consumer).toBeInstanceOf(ConsumerService);
            expect(consumer.queryBuilder).toBeInstanceOf(FrameworkQueryBuilder);
            expect(consumer.describeQueryBuilder()).toBe("QueryBuilder");
        });
    });

    describe("collision guards — userland vs framework factory", () => {
        test("userland bind() throws when the string token matches a registered framework factory typeName", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.bind("FrameworkQueryBuilder", CollidingUserlandService);
            }).toThrow(/collides with a framework-registered factory service/);
        });

        test("userland bindFactory() throws when the string token matches a registered framework factory typeName", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.bindFactory("FrameworkQueryBuilder", () => new CollidingUserlandService());
            }).toThrow(/collides with a framework-registered factory service/);
        });
    });

    describe("cross-registry collision guards — singleton vs factory", () => {
        test("registerFrameworkSingleton throws when typeName is already registered as a factory", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.registerFrameworkSingleton(
                    FrameworkQueryBuilder,
                    new FrameworkQueryBuilder(),
                    "FrameworkQueryBuilder"
                );
            }).toThrow(/Cannot register framework singleton for type name 'FrameworkQueryBuilder'[\s\S]*factory/);
        });

        test("registerFrameworkSingleton throws when constructor is already registered as a factory", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.registerFrameworkSingleton(
                    FrameworkQueryBuilder,
                    new FrameworkQueryBuilder(),
                    "DifferentTypeName"
                );
            }).toThrow(/already registered as a framework factory service/);
        });

        test("registerFrameworkSingletonFactory throws when typeName is already registered as a singleton", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(
                FrameworkQueryBuilder,
                new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.registerFrameworkSingletonFactory(
                    FrameworkUnitOfWork,
                    () => new FrameworkUnitOfWork(),
                    "FrameworkQueryBuilder"
                );
            }).toThrow(/Cannot register framework factory for type name 'FrameworkQueryBuilder'[\s\S]*singleton/);
        });

        test("registerFrameworkSingletonFactory throws when constructor is already registered as a singleton", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(
                FrameworkQueryBuilder,
                new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.registerFrameworkSingletonFactory(
                    FrameworkQueryBuilder,
                    () => new FrameworkQueryBuilder(),
                    "AnotherName"
                );
            }).toThrow(/already registered as a framework singleton instance/);
        });

        test("registering the same factory typeName twice throws", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.registerFrameworkTransientFactory(
                    FrameworkUnitOfWork,
                    () => new FrameworkUnitOfWork(),
                    "FrameworkQueryBuilder"
                );
            }).toThrow(/already has an entry registered under the type name 'FrameworkQueryBuilder'/);
        });

        test("registerFrameworkTransientFactory throws when the constructor is already a framework factory under another typeName", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkQueryBuilder,
                () => new FrameworkQueryBuilder(),
                "FrameworkQueryBuilder"
            );

            expect(() =>
            {
                container.registerFrameworkTransientFactory(
                    FrameworkQueryBuilder,
                    () => new FrameworkQueryBuilder(),
                    "AlternateFrameworkQueryBuilder"
                );
            }).toThrow(/already registered as a framework factory service under type name 'FrameworkQueryBuilder'/);
        });
    });
});
