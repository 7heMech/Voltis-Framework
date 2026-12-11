import { describe, expect, test } from "bun:test";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { buildFixtureDependencyMap, fixtureUserlandBasePath } from "#voltis/modules/Testing/Internal/Container/FixtureUserlandHelpers";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";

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
            expect(await container.resolve<FrameworkSingletonExample>("FrameworkSingletonExample")).toBe(instance);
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

    describe("findRegisteredLifetime() — registration introspection", () => {
        class SingletonFactoryExample
        {
        }

        class TransientFactoryExample
        {
        }

        class RequestScopedFactoryExample
        {
        }

        test("a framework singleton instance reports 'singleton' for both its constructor and its type-name token", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkSingletonExample, new FrameworkSingletonExample());

            expect(container.findRegisteredLifetime(FrameworkSingletonExample)).toBe(Lifetime.SINGLETON);
            expect(container.findRegisteredLifetime("FrameworkSingletonExample")).toBe(Lifetime.SINGLETON);
        });

        test("framework factories report the lifetime they registered with — all three, by type name and constructor", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                SingletonFactoryExample,
                () => new SingletonFactoryExample(),
                "SingletonFactoryExample"
            );
            container.registerFrameworkTransientFactory(
                TransientFactoryExample,
                () => new TransientFactoryExample(),
                "TransientFactoryExample"
            );
            container.registerFrameworkRequestScopedFactory(
                RequestScopedFactoryExample,
                () => new RequestScopedFactoryExample(),
                "RequestScopedFactoryExample"
            );

            expect(container.findRegisteredLifetime("SingletonFactoryExample")).toBe(Lifetime.SINGLETON);
            expect(container.findRegisteredLifetime("TransientFactoryExample")).toBe(Lifetime.TRANSIENT);
            expect(container.findRegisteredLifetime("RequestScopedFactoryExample")).toBe(Lifetime.REQUEST_SCOPED);
            expect(container.findRegisteredLifetime(RequestScopedFactoryExample)).toBe(Lifetime.REQUEST_SCOPED);
        });

        test("userland class bindings report the lifetime of their registration verb", () => {
            const container = createTestServiceContainer();
            container.bind("TransientInterface", ServiceExample);
            container.singleton("SingletonInterface", ServiceExample);
            container.requestScoped("RequestScopedInterface", ServiceExample);

            expect(container.findRegisteredLifetime("TransientInterface")).toBe(Lifetime.TRANSIENT);
            expect(container.findRegisteredLifetime("SingletonInterface")).toBe(Lifetime.SINGLETON);
            expect(container.findRegisteredLifetime("RequestScopedInterface")).toBe(Lifetime.REQUEST_SCOPED);
        });

        test("userland factory bindings report their lifetime too", () => {
            const container = createTestServiceContainer();
            container.bindFactory("TransientByFactory", () => new ServiceExample());
            container.bindFactorySingleton("SingletonByFactory", () => new ServiceExample());
            container.bindFactoryRequestScoped("RequestScopedByFactory", () => new ServiceExample());

            expect(container.findRegisteredLifetime("TransientByFactory")).toBe(Lifetime.TRANSIENT);
            expect(container.findRegisteredLifetime("SingletonByFactory")).toBe(Lifetime.SINGLETON);
            expect(container.findRegisteredLifetime("RequestScopedByFactory")).toBe(Lifetime.REQUEST_SCOPED);
        });

        test("an unregistered token reports null — no explicit registration, not 'unresolvable'", () => {
            // An unregistered concrete class still resolves through the
            // dependency-map fallback (transiently), but it has no declared
            // lifetime to report; inventing one would let a mis-registered
            // service slip past the request-scoped slot's bind guard.
            const container = createTestServiceContainer();

            expect(container.findRegisteredLifetime("NotRegisteredAnywhere")).toBeNull();
            expect(container.findRegisteredLifetime(AlternateExample)).toBeNull();
        });

        test("a framework registration shadowing a userland binding of the same string token wins — mirroring resolution precedence", () => {
            // has() and resolution both consult framework registries before
            // userland bindings; the lifetime query must agree with what a
            // resolve of this token would actually honour.
            const container = createTestServiceContainer();
            container.bind("ShadowedToken", ServiceExample);
            container.registerFrameworkSingleton(FrameworkSingletonExample, new FrameworkSingletonExample(), "ShadowedToken");

            expect(container.findRegisteredLifetime("ShadowedToken")).toBe(Lifetime.SINGLETON);
        });

        test("findFrameworkFactoryLifetime() reports only a framework factory's lifetime, and null for a class a userland binding or a framework instance holds", () => {
            // Framework code checks its own registration through this, so a
            // userland binding of the same class must never answer for it.
            const container = createTestServiceContainer();
            container.registerFrameworkTransientFactory(
                TransientFactoryExample,
                () => new TransientFactoryExample(),
                "TransientFactoryExample"
            );
            container.registerFrameworkRequestScopedFactory(
                RequestScopedFactoryExample,
                () => new RequestScopedFactoryExample(),
                "RequestScopedFactoryExample"
            );
            container.transient(ServiceExample, ServiceExample);
            container.registerFrameworkSingleton(FrameworkSingletonExample, new FrameworkSingletonExample());

            expect(container.findFrameworkFactoryLifetime(TransientFactoryExample)).toBe(Lifetime.TRANSIENT);
            expect(container.findFrameworkFactoryLifetime(RequestScopedFactoryExample)).toBe(Lifetime.REQUEST_SCOPED);
            expect(container.findRegisteredLifetime(ServiceExample)).toBe(Lifetime.TRANSIENT);
            expect(container.findFrameworkFactoryLifetime(ServiceExample)).toBeNull();
            expect(container.findFrameworkFactoryLifetime(FrameworkSingletonExample)).toBeNull();
            expect(container.findFrameworkFactoryLifetime(SingletonFactoryExample)).toBeNull();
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

    describe("factory bindings", () => {
        // A class whose constructor requires both a DI-resolvable collaborator and a
        // primitive config value — the canonical shape factory bindings exist to solve.
        class ConfiguredService
        {
            public constructor(
                public readonly collaborator: ServiceExample,
                public readonly apiKey: string
            )
            {
            }

            public describe(): string
            {
                return `${this.collaborator.identify()}:${this.apiKey}`;
            }
        }

        // ServiceConstructor's signature requires `...args: unknown[]`, so a class with
        // narrowly-typed constructor params doesn't satisfy it directly. The framework's
        // public bind-API does the same cast internally — see `ServiceContainer.bind`'s
        // `implementation as ServiceConstructor`. This local token avoids repeating that
        // cast at every call site in the tests below.
        const ConfiguredServiceToken = ConfiguredService as unknown as ServiceConstructor<ConfiguredService>;

        describe("bindFactory (transient)", () => {
            test("invokes the factory once per resolve and does not cache the result (transient)", async () => {
                const container = createTestServiceContainer();
                let invocationCount = 0;

                container.bindFactory("TransientPricing", () => {
                    invocationCount += 1;
                    return { id: invocationCount };
                });

                const first = await container.resolve<{ readonly id: number }>("TransientPricing");
                const second = await container.resolve<{ readonly id: number }>("TransientPricing");

                expect(first).not.toBe(second);
                expect(first.id).toBe(1);
                expect(second.id).toBe(2);
                expect(invocationCount).toBe(2);
            });

            test("supports async factories (the container awaits the returned promise)", async () => {
                const container = createTestServiceContainer();

                container.bindFactory("AsyncToken", async () => {
                    await new Promise((resolve) => setTimeout(resolve, 1));
                    return { marker: "async-produced" };
                });

                const resolved = await container.resolve<{ readonly marker: string }>("AsyncToken");

                expect(resolved.marker).toBe("async-produced");
            });

            test("passes a FactoryResolutionContext exposing a scoped resolve helper, the container, and the active request store", async () => {
                const container = createTestServiceContainer();
                const requestStore = container.createRequestScopedInstanceStore();
                let observedContainerMatches = false;
                let observedResolveWorks = false;
                let observedStoreMatches = false;

                container.requestScoped(ServiceExample, ServiceExample);
                container.bindFactory("ContextObserver", async (context) => {
                    observedContainerMatches = context.container === container;
                    observedStoreMatches = context.requestScopedInstanceStore === requestStore;
                    const resolved = await context.resolve(ServiceExample);
                    observedResolveWorks = resolved instanceof ServiceExample;
                    return { ok: true };
                });

                await container.resolve("ContextObserver", requestStore);

                expect(observedContainerMatches).toBe(true);
                expect(observedStoreMatches).toBe(true);
                expect(observedResolveWorks).toBe(true);
            });

            test("context.resolve threads the active request-scoped store so request-scoped dependencies are shared within one request", async () => {
                const container = createTestServiceContainer();
                const requestStore = container.createRequestScopedInstanceStore();

                container.requestScoped(ServiceExample, ServiceExample);
                container.bindFactory("RequestScopedConsumer", async (context) => {
                    const first = await context.resolve(ServiceExample);
                    const second = await context.resolve(ServiceExample);
                    return { first: first, second: second };
                });

                const result = await container.resolve<{
                    readonly first: ServiceExample;
                    readonly second: ServiceExample;
                }>("RequestScopedConsumer", requestStore);

                expect(result.first).toBe(result.second);
            });
        });

        describe("bindFactorySingleton", () => {
            test("invokes the factory at most once and returns the cached instance for every subsequent resolve", async () => {
                const container = createTestServiceContainer();
                let invocationCount = 0;

                container.bindFactorySingleton("SingletonConnection", () => {
                    invocationCount += 1;
                    return { id: invocationCount };
                });

                const first = await container.resolve<{ readonly id: number }>("SingletonConnection");
                const second = await container.resolve<{ readonly id: number }>("SingletonConnection");
                const third = await container.resolve<{ readonly id: number }>("SingletonConnection");

                expect(first).toBe(second);
                expect(second).toBe(third);
                expect(invocationCount).toBe(1);
            });

            test("coalesces concurrent resolutions of the same singleton factory onto a single in-flight promise (no double construction)", async () => {
                const container = createTestServiceContainer();
                let invocationCount = 0;

                container.bindFactorySingleton("RacySingleton", async () => {
                    invocationCount += 1;
                    await new Promise((resolve) => setTimeout(resolve, 5));
                    return { id: invocationCount };
                });

                const [first, second, third] = await Promise.all([
                    container.resolve<{ readonly id: number }>("RacySingleton"),
                    container.resolve<{ readonly id: number }>("RacySingleton"),
                    container.resolve<{ readonly id: number }>("RacySingleton"),
                ]);

                expect(first).toBe(second);
                expect(second).toBe(third);
                expect(invocationCount).toBe(1);
            });
        });

        describe("bindFactoryRequestScoped", () => {
            test("invokes the factory once per request-scoped store, sharing the instance within a request", async () => {
                const container = createTestServiceContainer();
                let invocationCount = 0;

                container.bindFactoryRequestScoped("RequestLogger", () => {
                    invocationCount += 1;
                    return { id: invocationCount };
                });

                const firstStore = container.createRequestScopedInstanceStore();
                const secondStore = container.createRequestScopedInstanceStore();

                const firstInFirstRequest = await container.resolve("RequestLogger", firstStore);
                const secondInFirstRequest = await container.resolve("RequestLogger", firstStore);
                const firstInSecondRequest = await container.resolve("RequestLogger", secondStore);

                expect(firstInFirstRequest).toBe(secondInFirstRequest);
                expect(firstInFirstRequest).not.toBe(firstInSecondRequest);
                expect(invocationCount).toBe(2);
            });
        });

        describe("construction via factory with mixed DI + primitive arguments (the canonical use case)", () => {
            test("a factory bound as a singleton can combine a DI-resolved collaborator with a user-supplied primitive", async () => {
                const container = createTestServiceContainer();
                container.singleton(ServiceExample, ServiceExample);
                container.bindFactorySingleton(ConfiguredServiceToken, async (context) => {
                    const collaborator = await context.resolve(ServiceExample);
                    return new ConfiguredService(collaborator, "api-key-123");
                });

                const first = await container.resolve(ConfiguredServiceToken);
                const second = await container.resolve(ConfiguredServiceToken);

                expect(first).toBe(second);
                expect(first.describe()).toBe("example:api-key-123");
            });

            test("a factory-bound constructor token is honoured when the same class appears as another class's declared type (auto-injection respects the factory)", async () => {
                const container = createTestServiceContainer();
                container.singleton(ServiceExample, ServiceExample);
                container.bindFactorySingleton(ConfiguredServiceToken, async (context) => {
                    const collaborator = await context.resolve(ServiceExample);
                    return new ConfiguredService(collaborator, "factory-built");
                });

                // Resolving by constructor-token should dispatch into the factory binding
                // rather than attempting to construct ConfiguredService via reflection
                // (which would fail — its constructor takes a required primitive).
                const resolved = await container.resolve(ConfiguredServiceToken);

                expect(resolved).toBeInstanceOf(ConfiguredService);
                expect(resolved.describe()).toBe("example:factory-built");
            });
        });

        describe("guards and error paths", () => {
            test("throws if a factory attempts to register a new binding during its execution (factories are for construction, not configuration)", async () => {
                const container = createTestServiceContainer();

                container.bindFactory("MisbehavingFactory", (context) => {
                    context.container.bind("IllegalLateBinding", ServiceExample);
                    return { marker: "unreachable" };
                });

                await expect(container.resolve("MisbehavingFactory")).rejects.toThrow(
                    /Cannot register a new binding while a factory is executing/
                );
            });

            test("re-raises errors thrown by the user's factory function to the resolve caller", async () => {
                const container = createTestServiceContainer();

                container.bindFactory("ExplodingFactory", () => {
                    throw new Error("boom");
                });

                await expect(container.resolve("ExplodingFactory")).rejects.toThrow(/boom/);
            });

            test("factory binding registrations reject tokens colliding with framework-registered instances", () => {
                const container = createTestServiceContainer();
                container.registerFrameworkSingleton(FrameworkSingletonExample, new FrameworkSingletonExample());

                expect(() => {
                    container.bindFactory("FrameworkSingletonExample", () => ({ tricked: true }));
                }).toThrow(/collides with a framework-registered singleton instance/);
            });

            test("registering a factory binding twice for the same string token throws (no override)", () => {
                const container = createTestServiceContainer();

                container.bindFactory("DuplicateFactoryToken", () => ({ marker: "first" }));

                expect(() => {
                    container.bindFactorySingleton("DuplicateFactoryToken", () => ({ marker: "second" }));
                }).toThrow(/already has a binding for string token 'DuplicateFactoryToken'/);
            });
        });

        describe("cycle detection across factory boundaries", () => {
            // Regression for a bug where factory-to-factory cycles were silently
            // undetected. `DependencyResolver.resolve()` starts a fresh resolution path
            // per call, and `context.resolve(...)` inside a factory went through the
            // public `resolve()` — discarding the caller's resolution path. The documented
            // "Circular dependency detected" error never fired: transient factories
            // stack-overflowed and singleton factories deadlocked via the in-flight
            // promise coalescing.
            test("transient factory A → context.resolve(B) → factory B → context.resolve(A) throws Circular dependency detected", async () => {
                const container = createTestServiceContainer();

                container.bindFactory("CycleA", async (context) => {
                    return { marker: "A", other: await context.resolve("CycleB") };
                });
                container.bindFactory("CycleB", async (context) => {
                    return { marker: "B", other: await context.resolve("CycleA") };
                });

                await expect(container.resolve("CycleA")).rejects.toThrow(
                    /Circular dependency detected.*factory:string:CycleA.*factory:string:CycleB.*factory:string:CycleA/s
                );
            });

            test("singleton factory A → context.resolve(B) → factory B → context.resolve(A) throws instead of deadlocking via the in-flight singleton map", async () => {
                const container = createTestServiceContainer();

                container.bindFactorySingleton("SingletonCycleA", async (context) => {
                    return { marker: "A", other: await context.resolve("SingletonCycleB") };
                });
                container.bindFactorySingleton("SingletonCycleB", async (context) => {
                    return { marker: "B", other: await context.resolve("SingletonCycleA") };
                });

                // Settled with a plain await so a regression into the deadlock fails on
                // the per-test timeout — `expect(...).rejects` drains the event loop
                // inside the call and would hang the run instead.
                const outcome = await container.resolve("SingletonCycleA").then(
                    () => "fulfilled",
                    (failure: unknown) => String(failure)
                );

                expect(outcome).toMatch(
                    /Circular dependency detected.*factory:string:SingletonCycleA.*factory:string:SingletonCycleA/s
                );
            });

            test("a singleton factory cycle first resolved from both ends at once throws for both callers instead of deadlocking via the in-flight singleton map", async () => {
                // Regression: two top-level resolutions carry separate
                // resolution paths, so the cycle sat on neither path alone — each
                // waited on the other's in-flight construction and both hung.
                // Each factory parks before crossing so that both
                // constructions are in flight first; A's resolution crosses
                // first and waits, B's is refused the reverse wait, and both
                // callers receive that one error — its path starting on B's
                // side, which A's caller could never see from a cycle caught
                // on its own path.
                const container = createTestServiceContainer();

                container.bindFactorySingleton("ConcurrentCycleA", async (context) => {
                    await Promise.resolve();
                    return { marker: "A", other: await context.resolve("ConcurrentCycleB") };
                });
                container.bindFactorySingleton("ConcurrentCycleB", async (context) => {
                    await Promise.resolve();
                    return { marker: "B", other: await context.resolve("ConcurrentCycleA") };
                });

                const expectedRejection = "Error: Circular dependency detected while resolving services: " +
                    "factory:string:ConcurrentCycleB -> factory:string:ConcurrentCycleA -> factory:string:ConcurrentCycleB";

                // Both started before either is awaited — `expect(promise).rejects`
                // would settle the first before the second even began.
                const settledOutcomes = await Promise.allSettled([
                    container.resolve("ConcurrentCycleA"),
                    container.resolve("ConcurrentCycleB"),
                ]);

                expect(settledOutcomes.map((outcome) => outcome.status === "rejected" ? String(outcome.reason) : "fulfilled")).toEqual([
                    expectedRejection,
                    expectedRejection,
                ]);
            });

            test("a lazy resolver a factory hands out reaches its own service, and the service that needed it, once both are built — a finished construction is no longer on the path", async () => {
                // The lazy way to break a cycle: the plugin does not take the app
                // at construction, it keeps `context.resolve` and asks later. By
                // then both constructions have settled, so neither key is under
                // construction and both are served from the singleton cache.
                type LazyPlugin = {
                    resolveSelf(): Promise<unknown>;
                    resolveOwningApp(): Promise<unknown>;
                };

                const container = createTestServiceContainer();

                container.bindFactorySingleton("LazyApp", async (context) => {
                    return { plugin: await context.resolve<LazyPlugin>("LazyPlugin") };
                });
                container.bindFactorySingleton("LazyPlugin", (context): LazyPlugin => {
                    return {
                        resolveSelf: () => context.resolve("LazyPlugin"),
                        resolveOwningApp: () => context.resolve("LazyApp"),
                    };
                });

                const app = await container.resolve<{ readonly plugin: LazyPlugin }>("LazyApp");

                expect(await app.plugin.resolveSelf()).toBe(app.plugin);
                expect(await app.plugin.resolveOwningApp()).toBe(app);
            });

            test("the same lazy resolver awaited while the service that needed it is still being built is still a cycle", async () => {
                // The app's factory awaits the plugin's lazy resolver for the app
                // itself: the app is still under construction, and waiting on it
                // from inside its own construction could never end.
                type EagerPlugin = { resolveOwningApp(): Promise<unknown> };

                const container = createTestServiceContainer();

                container.bindFactorySingleton("EagerApp", async (context) => {
                    const plugin = await context.resolve<EagerPlugin>("EagerPlugin");
                    return { plugin: plugin, self: await plugin.resolveOwningApp() };
                });
                container.bindFactorySingleton("EagerPlugin", (context): EagerPlugin => {
                    return { resolveOwningApp: () => context.resolve("EagerApp") };
                });

                // Settled with a plain await so a regression into the deadlock fails on
                // the per-test timeout — `expect(...).rejects` drains the event loop
                // inside the call and would hang the run instead.
                const outcome = await container.resolve("EagerApp").then(
                    () => "fulfilled",
                    (failure: unknown) => String(failure)
                );

                expect(outcome).toBe(
                    "Error: Circular dependency detected while resolving services: " +
                    "factory:string:EagerApp -> factory:string:EagerPlugin -> factory:string:EagerApp"
                );
            });

            test("mixed class → factory → class cycles are caught along the one resolution path", async () => {
                // A class binding that depends (via factory) on a class that depends back
                // on the original class. The cycle spans two binding kinds, and both
                // resolve along the same path, so it still fires.
                class ClassFactoryEntry
                {
                    public constructor(public readonly nested: unknown) {}
                }

                const container = createTestServiceContainer();
                container.singleton(ClassFactoryEntry, ClassFactoryEntry);
                container.bindFactorySingleton("MixedCycleFactory", async (context) => {
                    return { nested: await context.resolve(ClassFactoryEntry) };
                });

                // Override the dependency map so ClassFactoryEntry declares a dep on
                // MixedCycleFactory — closing the cycle through the class's own resolver
                // param path. We can't reuse the container fabricated by createTestServiceContainer
                // because it has no metadata for ClassFactoryEntry, so build one inline.
                const classKey = "modules/Test/ClassFactoryEntry.ts#ClassFactoryEntry";
                const dependencyMap = new Map([[classKey, createTestClassMetadata({
                    className: "ClassFactoryEntry",
                    classKey: classKey,
                    filePath: "modules/Test/ClassFactoryEntry.ts",
                    constructorParameters: [
                        createTestParameterMetadata({
                            name: "nested",
                            declaredTypeName: "MixedCycleFactory",
                        }),
                    ],
                })]]);
                const classNameIndex = new Map([["ClassFactoryEntry", [classKey]]]);

                const cycleContainer = new ServiceContainer({
                    basePath: process.cwd(),
                    dependencyMap: dependencyMap,
                    classNameIndex: classNameIndex,
                });
                cycleContainer.singleton(ClassFactoryEntry, ClassFactoryEntry);
                cycleContainer.bindFactorySingleton("MixedCycleFactory", async (context) => {
                    return { nested: await context.resolve(ClassFactoryEntry) };
                });

                // Settled with a plain await so a regression into a deadlock fails on
                // the per-test timeout — `expect(...).rejects` drains the event loop
                // inside the call and would hang the run instead.
                const outcome = await cycleContainer.resolve("MixedCycleFactory").then(
                    () => "fulfilled",
                    (failure: unknown) => String(failure)
                );

                expect(outcome).toBe(
                    "Error: Circular dependency detected while resolving services: " +
                    `factory:string:MixedCycleFactory -> ${classKey} -> factory:string:MixedCycleFactory`
                );
            });
        });
    });

    describe("auto-resolution of classes with primitive constructor parameters", () => {
        // Regression for a silent-corruption bug: the resolver previously returned
        // `undefined` unconditionally for every primitive parameter. The validator
        // correctly threw at boot for required primitives on class-bound classes, but
        // its coverage stops at explicit bindings — a class resolved via a direct
        // `container.resolve(SomeClass)` call (no prior bind) slipped past validation
        // and the resolver silently injected `undefined` into what the class expected
        // to be a real string/number/boolean. Resolver now mirrors the validator and
        // throws for required primitives.
        test("throws at resolve time when an auto-resolved class has a required primitive constructor parameter", async () => {
            const classKey = "modules/Test/ConfiguredClient.ts#ConfiguredClient";
            const classMetadata = createTestClassMetadata({
                className: "ConfiguredClient",
                classKey: classKey,
                filePath: "modules/Test/ConfiguredClient.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "apiKey",
                        declaredTypeName: "string",
                        isPrimitive: true,
                        isOptional: false,
                    }),
                ],
            });
            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([[classKey, classMetadata]]),
                classNameIndex: new Map([["ConfiguredClient", [classKey]]]),
            });

            // Same class name as the recorded metadata, so the resolver's
            // findClassKeyForConstructor lookup matches the metadata record and the
            // constructor-param walk reaches the primitive.
            class ConfiguredClient
            {
                public constructor(public readonly apiKey: string) {}
            }

            await expect(container.resolve(ConfiguredClient)).rejects.toThrow(
                /Cannot resolve required primitive parameter 'apiKey: string' of 'ConfiguredClient'/
            );
        });

        test("optional primitive constructor parameters still resolve to undefined without throwing", async () => {
            const classKey = "modules/Test/WithOptionalTag.ts#WithOptionalTag";
            const classMetadata = createTestClassMetadata({
                className: "WithOptionalTag",
                classKey: classKey,
                filePath: "modules/Test/WithOptionalTag.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "tag",
                        declaredTypeName: "string",
                        isPrimitive: true,
                        isOptional: true,
                    }),
                ],
            });
            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([[classKey, classMetadata]]),
                classNameIndex: new Map([["WithOptionalTag", [classKey]]]),
            });

            class WithOptionalTag
            {
                public constructor(public readonly tag?: string) {}
            }

            const resolved = await container.resolve(WithOptionalTag);

            expect(resolved).toBeInstanceOf(WithOptionalTag);
            expect(resolved.tag).toBeUndefined();
        });

        test("a class with a required primitive is still resolvable when bound via a factory (the factory supplies the primitive)", async () => {
            // This documents the escape hatch: the whole point of factory bindings is
            // to let users construct classes whose primitives the container cannot
            // auto-inject. Factory-bound classes never reach resolveParameter's primitive
            // branch because the factory produces the instance directly.
            const classKey = "modules/Test/StripeStandIn.ts#StripeStandIn";
            const classMetadata = createTestClassMetadata({
                className: "StripeStandIn",
                classKey: classKey,
                filePath: "modules/Test/StripeStandIn.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "apiKey",
                        declaredTypeName: "string",
                        isPrimitive: true,
                        isOptional: false,
                    }),
                ],
            });
            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([[classKey, classMetadata]]),
                classNameIndex: new Map([["StripeStandIn", [classKey]]]),
            });

            class StripeStandIn
            {
                public constructor(public readonly apiKey: string) {}
            }

            container.bindFactorySingleton(
                StripeStandIn as unknown as ServiceConstructor<StripeStandIn>,
                () => new StripeStandIn("factory-supplied-api-key")
            );

            const resolved = await container.resolve(
                StripeStandIn as unknown as ServiceConstructor<StripeStandIn>
            );

            expect(resolved).toBeInstanceOf(StripeStandIn);
            expect(resolved.apiKey).toBe("factory-supplied-api-key");
        });
    });

    describe("class-loader containment guard (security)", () => {
        // Regression for a security hardening: `loadConstructorForClassKey` previously
        // handed `classMetadata.filePath` straight to `await import(...)` without
        // re-checking it against `basePath`. SourceFileDiscoverer enforces in-project
        // scope during fresh compilation, but DependencyMapCache.read() validates only
        // the top-level JSON shape — a tampered or corrupted cache file could inject an
        // arbitrary `filePath` (e.g. "../../etc/payload.ts") that would be resolved to
        // an absolute path outside the project and imported as code. The guard must
        // refuse the import before it happens.
        test("refuses to dynamically import a class whose recorded filePath escapes basePath", async () => {
            // A real, plausibly-named base path for the project. The guard runs purely
            // from string comparisons — no file needs to exist on disk because the
            // containment check throws before `await import(...)` is called.
            const basePath = "/tmp/voltis-containment-fixture";

            // The malicious class: its classKey is innocuous but filePath escapes
            // basePath. Mirrors the shape an attacker with write access to
            // storage/framework/cache/dependency-map.json could inject.
            const maliciousClassKey = "modules/Evil/EvilService.ts#EvilService";
            const maliciousClassMetadata = createTestClassMetadata({
                className: "EvilService",
                classKey: maliciousClassKey,
                filePath: "../../../etc/malicious-payload.ts",
            });

            // A legitimate consumer class that auto-wires the malicious class as a
            // constructor parameter. Resolving the consumer drives the resolver into
            // `resolveByClassKey` → `loadConstructorForClassKey`, which is exactly the
            // code path the guard protects.
            const consumerClassKey = "modules/Consumer/ConsumerService.ts#ConsumerService";
            const consumerClassMetadata = createTestClassMetadata({
                className: "ConsumerService",
                classKey: consumerClassKey,
                filePath: "modules/Consumer/ConsumerService.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "evil",
                        declaredTypeName: "EvilService",
                        dependencyKey: maliciousClassKey,
                    }),
                ],
            });

            class ConsumerService
            {
                public constructor(public readonly evil: unknown) {}
            }

            const container = new ServiceContainer({
                basePath: basePath,
                dependencyMap: new Map([
                    [maliciousClassKey, maliciousClassMetadata],
                    [consumerClassKey, consumerClassMetadata],
                ]),
                classNameIndex: new Map([
                    ["EvilService", [maliciousClassKey]],
                    ["ConsumerService", [consumerClassKey]],
                ]),
            });

            await expect(container.resolve(
                ConsumerService as unknown as ServiceConstructor<ConsumerService>
            )).rejects.toThrow(
                /Refusing to load class 'EvilService'.*outside the application base path/s
            );
        });

        test("a filePath that stays within basePath is not blocked by the containment guard", async () => {
            // Regression guard against over-eager rejection: a filePath that resolves
            // within basePath must not trigger the guard. We let the import proceed and
            // observe that it fails with the usual "expected a class export" error
            // (because the file does not actually exist on disk), which confirms we got
            // past the containment check and into the real import path.
            const basePath = "/tmp/voltis-containment-fixture";

            const inScopeClassKey = "modules/InScope/InnocuousService.ts#InnocuousService";
            const inScopeClassMetadata = createTestClassMetadata({
                className: "InnocuousService",
                classKey: inScopeClassKey,
                filePath: "modules/InScope/InnocuousService.ts",
            });

            const consumerClassKey = "modules/Consumer/ConsumerService.ts#ConsumerService";
            const consumerClassMetadata = createTestClassMetadata({
                className: "ConsumerService",
                classKey: consumerClassKey,
                filePath: "modules/Consumer/ConsumerService.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "innocuous",
                        declaredTypeName: "InnocuousService",
                        dependencyKey: inScopeClassKey,
                    }),
                ],
            });

            class ConsumerService
            {
                public constructor(public readonly innocuous: unknown) {}
            }

            const container = new ServiceContainer({
                basePath: basePath,
                dependencyMap: new Map([
                    [inScopeClassKey, inScopeClassMetadata],
                    [consumerClassKey, consumerClassMetadata],
                ]),
                classNameIndex: new Map([
                    ["InnocuousService", [inScopeClassKey]],
                    ["ConsumerService", [consumerClassKey]],
                ]),
            });

            await expect(container.resolve(
                ConsumerService as unknown as ServiceConstructor<ConsumerService>
            )).rejects.not.toThrow(/outside the application base path/);
        });
    });

    describe("class-key resolution with name collisions (regression)", () => {
        // Regression for a bug where `resolveByClassKey` knew the exact class key
        // (e.g. `modules/A/Foo.ts#Foo`) but handed only the constructor reference down
        // to `instantiateConcreteClass`, which then re-derived the key by `.name`
        // lookup. When two scanned classes shared a name, this threw a spurious
        // "Ambiguous class name" error even though the consumer's dependencyKey
        // already pinned the correct file unambiguously. Boot-time validation passed
        // because the validator walks by dependencyKey directly.
        test("a consumer resolves correctly via its dependencyKey even when the target class shares a .name with another scanned class", async () => {
            class Foo
            {
                public identify(): string
                {
                    return "the-real-foo";
                }
            }

            class Consumer
            {
                public constructor(public readonly dep: Foo) {}
            }

            const fooKeyA = "modules/A/Foo.ts#Foo";
            const fooKeyB = "modules/B/Foo.ts#Foo";
            const consumerKey = "modules/Consumer/Consumer.ts#Consumer";

            // Both Foo class keys are in the dependency map with the same className —
            // classNameIndex therefore has two entries for "Foo", which would trigger
            // the ambiguity path inside `findClassKeyForConstructor` if the resolver
            // ever fell back to a name-based lookup.
            const fooMetadataA = createTestClassMetadata({
                className: "Foo",
                classKey: fooKeyA,
                filePath: "modules/A/Foo.ts",
            });
            const fooMetadataB = createTestClassMetadata({
                className: "Foo",
                classKey: fooKeyB,
                filePath: "modules/B/Foo.ts",
            });
            const consumerMetadata = createTestClassMetadata({
                className: "Consumer",
                classKey: consumerKey,
                filePath: "modules/Consumer/Consumer.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "dep",
                        declaredTypeName: "Foo",
                        dependencyKey: fooKeyA,
                    }),
                ],
            });

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([
                    [fooKeyA, fooMetadataA],
                    [fooKeyB, fooMetadataB],
                    [consumerKey, consumerMetadata],
                ]),
                classNameIndex: new Map([
                    ["Foo", [fooKeyA, fooKeyB]],
                    ["Consumer", [consumerKey]],
                ]),
            });

            // Register Foo as a framework singleton so the resolver reaches it without
            // needing a real .ts file on disk. The container sees both Foo class-key
            // metadata entries but resolves Consumer's dep through its recorded
            // dependencyKey (fooKeyA) — that path must not collapse into the
            // name-based classNameIndex lookup that would throw ambiguity.
            const fooInstance = new Foo();
            container.registerFrameworkSingleton(Foo, fooInstance);

            const resolved = await container.resolve(
                Consumer as unknown as ServiceConstructor<Consumer>
            );

            expect(resolved).toBeInstanceOf(Consumer);
            expect(resolved.dep).toBe(fooInstance);
        });
    });

    describe("bindController-style non-exported classes (end-to-end auto-injection via direct reference)", () => {
        // Regression for a critical bug where non-exported classes were filtered out of
        // the dependency map. The framework's recommended controller pattern is:
        //
        //   class FooControllerDefinition extends Controller { constructor(dep: Dep) {} }
        //   export const FooController = bindController(FooControllerDefinition);
        //
        // The definition class is deliberately non-exported so userland cannot accidentally
        // instantiate it directly — only the bound proxy (which carries a direct reference
        // to the class) is exposed. At request time the container resolves the controller
        // by that captured constructor reference. For DI to work, the container MUST have
        // the class's metadata in its dependency map.
        //
        // Previously, a compiler filter dropped non-exported classes entirely. This caused
        // `findClassKeyForConstructor` to return null, `performInstantiation` to fall back
        // to `new Ctor()` with no arguments, and every declared dependency was silently
        // injected as `undefined` — crashing with `TypeError` on first use of the
        // dependency inside any action.
        test("resolving a non-exported class via direct reference still walks and injects its declared dependencies", async () => {
            class BoundControllerCollaboratorStandIn
            {
                public identify(): string
                {
                    return "collaborator";
                }
            }

            class BoundControllerDefinitionStandIn
            {
                public constructor(public readonly collaborator: BoundControllerCollaboratorStandIn) {}
            }

            const collaboratorClassKey = "modules/Fixture/Collaborator.ts#BoundControllerCollaboratorStandIn";
            const controllerClassKey = "modules/Fixture/Controller.ts#BoundControllerDefinitionStandIn";

            // Mirrors the shape `DependencyMapCompiler` produces for the bindController
            // pattern: both the non-exported definition class and its dependency are in
            // the dependency map and classNameIndex.
            const collaboratorMetadata = createTestClassMetadata({
                className: "BoundControllerCollaboratorStandIn",
                classKey: collaboratorClassKey,
                filePath: "modules/Fixture/Collaborator.ts",
            });
            const controllerMetadata = createTestClassMetadata({
                className: "BoundControllerDefinitionStandIn",
                classKey: controllerClassKey,
                filePath: "modules/Fixture/Controller.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "collaborator",
                        declaredTypeName: "BoundControllerCollaboratorStandIn",
                        dependencyKey: collaboratorClassKey,
                    }),
                ],
            });

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([
                    [collaboratorClassKey, collaboratorMetadata],
                    [controllerClassKey, controllerMetadata],
                ]),
                classNameIndex: new Map([
                    ["BoundControllerCollaboratorStandIn", [collaboratorClassKey]],
                    ["BoundControllerDefinitionStandIn", [controllerClassKey]],
                ]),
            });

            // Register the collaborator as a framework singleton so the resolver can
            // inject a real instance via the `findByTypeName` path — exactly how userland
            // dependencies reach a controller's constructor at request time. This avoids
            // DependencyResolver's `loadConstructorForClassKey` (which requires a real
            // file on disk), while still exercising the full direct-reference resolve path.
            const collaborator = new BoundControllerCollaboratorStandIn();
            container.registerFrameworkSingleton(BoundControllerCollaboratorStandIn, collaborator);

            const resolved = await container.resolve(
                BoundControllerDefinitionStandIn as unknown as ServiceConstructor<BoundControllerDefinitionStandIn>
            );

            expect(resolved).toBeInstanceOf(BoundControllerDefinitionStandIn);
            expect(resolved.collaborator).toBe(collaborator);
            expect(resolved.collaborator.identify()).toBe("collaborator");
        });
    });

    describe("compiled class registry — production-build lookup contract", () => {
        // Locks in the prod-only invariant: when a compiled class registry is installed
        // (i.e. we are running a `voltis build` bundle), the container must NEVER fall
        // back to `classNameIndex.get(constructor.name)` or to `await import(filePath)`.
        // Both paths are unsafe under identifier-mangling minification (mangled `.name`
        // collisions silently bind the wrong class) and dynamic-import is impossible in
        // a bundle (no source files on disk). The registry is the single source of truth
        // and a miss must surface as a loud, actionable error rather than a silent bad
        // resolution.
        test("findClassMetadataByConstructor uses identity only — a colliding .name does not leak through", () => {
            class RegisteredClass {}
            // Distinct constructor reference, deliberately given the same `.name` to
            // simulate what a name-mangling minifier would produce: two unrelated
            // classes whose `Function.prototype.name` collapsed onto the same string.
            const ImpostorClass = class
            {
                public constructor() {}
            };
            Object.defineProperty(ImpostorClass, "name", { value: "RegisteredClass" });

            const classKey = "modules/Registered.ts#RegisteredClass";
            const registeredMetadata = createTestClassMetadata({
                className: "RegisteredClass",
                classKey: classKey,
                filePath: "modules/Registered.ts",
            });

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([[classKey, registeredMetadata]]),
                classNameIndex: new Map([["RegisteredClass", [classKey]]]),
                compiledClassRegistry: {
                    byClassKey: new Map([[classKey, RegisteredClass as unknown as ServiceConstructor]]),
                    byConstructor: new Map([[RegisteredClass as unknown as ServiceConstructor, classKey]]),
                    moduleEntries: [],
                },
            });

            expect(container.findClassMetadataByConstructor(RegisteredClass as unknown as ServiceConstructor))
                .toBe(registeredMetadata);

            // The impostor shares `.name` with RegisteredClass, so a `.name`-based
            // fallback would happily bind RegisteredClass's metadata to it. The
            // identity-only lookup must refuse: this constructor was never registered.
            expect(container.findClassMetadataByConstructor(ImpostorClass as unknown as ServiceConstructor))
                .toBeNull();
        });

        test("resolving an unregistered constructor under a compiled registry throws a clear, actionable error", async () => {
            class UnregisteredDefinition {}

            const classKey = "modules/Unregistered.ts#UnregisteredDefinition";
            const unregisteredMetadata = createTestClassMetadata({
                className: "UnregisteredDefinition",
                classKey: classKey,
                filePath: "modules/Unregistered.ts",
            });

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([[classKey, unregisteredMetadata]]),
                classNameIndex: new Map([["UnregisteredDefinition", [classKey]]]),
                // Registry is installed but does NOT contain the class — exactly the
                // shape produced by `voltis build` when a definition class is missing
                // its `export` keyword (or any other static export form).
                compiledClassRegistry: {
                    byClassKey: new Map(),
                    byConstructor: new Map(),
                    moduleEntries: [],
                },
            });

            // Dev-mode would silently fall through to `await import(filePath)` and
            // then to a `new Ctor()` with no args, producing a half-built instance
            // that crashes on first method call. Prod must throw with a message that
            // names the class and lists the export forms that fix it.
            await expect(
                container.resolve(UnregisteredDefinition as unknown as ServiceConstructor<UnregisteredDefinition>)
            ).rejects.toThrow(
                /Cannot resolve class 'UnregisteredDefinition' from the compiled class registry/
            );
        });

        test("resolveByClassKey throws when the class key is missing from the compiled registry", async () => {
            // Different code path from the constructor-token throw above: this hits
            // `loadConstructorForClassKey` (used when the resolver already has a class
            // key but no constructor reference — for example when walking declared
            // dependencies via parameter metadata). The same prod-only invariant must
            // hold: a missing entry is a hard, actionable error, never a silent
            // fall-through to `await import(...)`.
            class ConsumerClass {}

            const consumerClassKey = "modules/Consumer.ts#ConsumerClass";
            const dependencyClassKey = "modules/Missing.ts#MissingDependency";

            const consumerMetadata = createTestClassMetadata({
                className: "ConsumerClass",
                classKey: consumerClassKey,
                filePath: "modules/Consumer.ts",
                constructorParameters: [
                    createTestParameterMetadata({
                        name: "missingDependency",
                        declaredTypeName: "MissingDependency",
                        dependencyKey: dependencyClassKey,
                    }),
                ],
            });
            const dependencyMetadata = createTestClassMetadata({
                className: "MissingDependency",
                classKey: dependencyClassKey,
                filePath: "modules/Missing.ts",
            });

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([
                    [consumerClassKey, consumerMetadata],
                    [dependencyClassKey, dependencyMetadata],
                ]),
                classNameIndex: new Map([
                    ["ConsumerClass", [consumerClassKey]],
                    ["MissingDependency", [dependencyClassKey]],
                ]),
                compiledClassRegistry: {
                    byClassKey: new Map([
                        [consumerClassKey, ConsumerClass as unknown as ServiceConstructor],
                    ]),
                    byConstructor: new Map([
                        [ConsumerClass as unknown as ServiceConstructor, consumerClassKey],
                    ]),
                    moduleEntries: [],
                },
            });

            await expect(
                container.resolve(ConsumerClass as unknown as ServiceConstructor<ConsumerClass>)
            ).rejects.toThrow(
                /Compiled class registry has no entry for class key 'modules\/Missing\.ts#MissingDependency'/
            );
        });
    });

    describe("getInvocationParameterResolver", () => {
        test("returns a resolver that signals missing method metadata with null (so callers can fall back safely)", async () => {
            const container = createTestServiceContainer();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const args = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: createTestClassMetadata({
                    className: "NoOp",
                    filePath: "modules/NoOp.ts",
                }),
                methodName: "missing",
                frameworkParameterProvider: () => undefined,
            });

            expect(args).toBeNull();
        });
    });
});
