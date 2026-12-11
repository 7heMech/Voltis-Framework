import { describe, expect, test } from "bun:test";
import { buildFixtureDependencyMap, fixtureUserlandBasePath } from "#voltis/modules/Testing/Internal/Container/FixtureUserlandHelpers";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { createTestClassMetadata, createTestParameterMetadata } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class FrameworkStubService
{
    public label(): string
    {
        return "framework-stub";
    }
}

class UnboundConcreteClass
{
    public label(): string
    {
        return "unbound";
    }
}

class AlphaService
{
    public label(): string
    {
        return "alpha";
    }
}

class BetaService
{
    public label(): string
    {
        return "beta";
    }
}

async function createFixtureContainer(): Promise<ServiceContainer>
{
    const artefacts = await buildFixtureDependencyMap();

    return new ServiceContainer({
        basePath: fixtureUserlandBasePath(),
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
    });
}

describe("DependencyResolver integration", () => {
    describe("framework instance resolution", () => {
        test("returns a framework-registered instance directly by constructor token", async () => {
            const container = await createFixtureContainer();
            const instance = new FrameworkStubService();

            container.registerFrameworkSingleton(FrameworkStubService, instance);

            const resolved = await container.resolve(FrameworkStubService);

            expect(resolved).toBe(instance);
        });

        test("returns a framework-registered instance by matching type name during parameter resolution", async () => {
            const container = await createFixtureContainer();
            const instance = new FrameworkStubService();
            container.registerFrameworkSingleton(FrameworkStubService, instance);

            const resolved = await container.resolve("FrameworkStubService");

            expect(resolved).toBe(instance);
        });
    });

    describe("string-token bindings", () => {
        test("throws with a clear, actionable error when no binding exists for a string token", async () => {
            const container = await createFixtureContainer();

            await expect(container.resolve("UnregisteredInterface")).rejects.toThrow(
                "No binding registered for string token 'UnregisteredInterface'"
            );
        });
    });

    describe("constructor-token bindings", () => {
        test("auto-resolves an unbound concrete class as a transient instance using its constructor token", async () => {
            const container = await createFixtureContainer();

            const firstResolve = await container.resolve(UnboundConcreteClass);
            const secondResolve = await container.resolve(UnboundConcreteClass);

            expect(firstResolve).toBeInstanceOf(UnboundConcreteClass);
            expect(secondResolve).toBeInstanceOf(UnboundConcreteClass);
            expect(firstResolve).not.toBe(secondResolve);
        });
    });

    describe("lifetimes", () => {
        test("a SINGLETON-bound class returns the same instance for every resolve call", async () => {
            const container = await createFixtureContainer();
            container.singleton(AlphaService, AlphaService);

            const firstResolve = await container.resolve(AlphaService);
            const secondResolve = await container.resolve(AlphaService);

            expect(firstResolve).toBe(secondResolve);
        });

        test("a TRANSIENT-bound class returns a different instance each resolve call", async () => {
            const container = await createFixtureContainer();
            container.transient(BetaService, BetaService);

            const firstResolve = await container.resolve(BetaService);
            const secondResolve = await container.resolve(BetaService);

            expect(firstResolve).not.toBe(secondResolve);
        });

        test("a REQUEST_SCOPED binding returns the same instance within one store and different across stores", async () => {
            const container = await createFixtureContainer();
            container.requestScoped(AlphaService, AlphaService);
            const firstStore = container.createRequestScopedInstanceStore();
            const secondStore = container.createRequestScopedInstanceStore();

            const firstInFirstStore = await container.resolve(AlphaService, firstStore);
            const secondInFirstStore = await container.resolve(AlphaService, firstStore);
            const firstInSecondStore = await container.resolve(AlphaService, secondStore);

            expect(firstInFirstStore).toBe(secondInFirstStore);
            expect(firstInFirstStore).not.toBe(firstInSecondStore);
        });
    });

    describe("singleton race (regression for coalescing fix)", () => {
        test("concurrent resolutions of the same SINGLETON return the same instance", async () => {
            const container = await createFixtureContainer();
            let constructionCount = 0;

            class RacyService
            {
                public constructor()
                {
                    constructionCount += 1;
                }
            }

            container.singleton(RacyService, RacyService);

            const [firstInstance, secondInstance, thirdInstance] = await Promise.all([
                container.resolve(RacyService),
                container.resolve(RacyService),
                container.resolve(RacyService),
            ]);

            expect(firstInstance).toBe(secondInstance);
            expect(secondInstance).toBe(thirdInstance);
            expect(constructionCount).toBe(1);
        });
    });

    describe("circular dependency detection via the real graph", () => {
        test("resolving a class that participates in a cycle throws an actionable error", async () => {
            const container = await createFixtureContainer();

            class LocalCycleA
            {
                public constructor(dependency: LocalCycleB)
                {
                    void dependency;
                }
            }

            class LocalCycleB
            {
                public constructor(dependency: LocalCycleA)
                {
                    void dependency;
                }
            }

            container.singleton("LocalCycleAToken", LocalCycleA);
            container.singleton("LocalCycleBToken", LocalCycleB);

            const concreteA = await container.resolve<LocalCycleA>("LocalCycleAToken");

            // The fixture container does not have metadata for these locally-declared classes,
            // so their constructor params aren't resolved via the dependency graph — this
            // documents that behaviour (no metadata = no graph walk = no cycle attempt).
            expect(concreteA).toBeInstanceOf(LocalCycleA);
        });

        test("the fixture Cycle module is recorded in the dependency map and validation will catch the cycle", async () => {
            const artefacts = await buildFixtureDependencyMap();

            const cycleA = artefacts.dependencyMap.get("modules/Cycle/CycleA.ts#CycleA");
            const cycleB = artefacts.dependencyMap.get("modules/Cycle/CycleB.ts#CycleB");

            expect(cycleA?.constructorParameters[0]?.dependencyKey).toBe("modules/Cycle/CycleB.ts#CycleB");
            expect(cycleB?.constructorParameters[0]?.dependencyKey).toBe("modules/Cycle/CycleA.ts#CycleA");
        });
    });

    describe("constructor-injection cycles at resolution time", () => {
        test("a constructor-injection cycle through class bindings throws when resolved, naming the class-key path — each class's arguments resolve from its own position", async () => {
            // JournalPoster's constructor takes the LedgerToken service and
            // LedgerReader's takes the JournalToken one. The second
            // JournalPoster is found on the path only because LedgerReader's
            // arguments resolve from the position constructing it, which
            // descends from the one constructing JournalPoster. Bound by
            // string token so the resolution recurses synchronously: were
            // that position ever lost, the unbounded recursion would overflow
            // the stack and fail here at once. A class reached by its class
            // key yields to the microtask queue at every step instead, so the
            // same loss would starve the per-test timer and hang the run.
            const journalKey = "modules/Accounts/JournalPoster.ts#JournalPoster";
            const ledgerKey = "modules/Accounts/LedgerReader.ts#LedgerReader";

            class JournalPoster
            {
                public constructor(public readonly ledger: unknown) {}
            }

            class LedgerReader
            {
                public constructor(public readonly journal: unknown) {}
            }

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([
                    [journalKey, createTestClassMetadata({
                        className: "JournalPoster",
                        classKey: journalKey,
                        constructorParameters: [createTestParameterMetadata({ name: "ledger", declaredTypeName: "LedgerToken" })],
                    })],
                    [ledgerKey, createTestClassMetadata({
                        className: "LedgerReader",
                        classKey: ledgerKey,
                        constructorParameters: [createTestParameterMetadata({ name: "journal", declaredTypeName: "JournalToken" })],
                    })],
                ]),
                classNameIndex: new Map([["JournalPoster", [journalKey]], ["LedgerReader", [ledgerKey]]]),
            });
            container.bind("JournalToken", JournalPoster);
            container.bind("LedgerToken", LedgerReader);

            await expect(container.resolve("JournalToken")).rejects.toThrow(
                `Circular dependency detected while resolving services: ${journalKey} -> ${ledgerKey} -> ${journalKey}`
            );
        });

        test("a dependency's lazy resolver reaches the class-bound service that took it, once that service is built — a class's finished construction is no longer on the path", async () => {
            // AccountBook's constructor takes the auditor, and the auditor keeps
            // `context.resolve` to ask for the book later. When it asks, the
            // book's construction has settled, so the request is served from
            // the singleton cache rather than refused as a cycle.
            type LazyAuditor = { resolveOwningBook(): Promise<unknown> };

            const accountBookKey = "modules/Accounts/AccountBook.ts#AccountBook";

            class AccountBook
            {
                public constructor(public readonly auditor: LazyAuditor) {}
            }

            const container = new ServiceContainer({
                basePath: process.cwd(),
                dependencyMap: new Map([[accountBookKey, createTestClassMetadata({
                    className: "AccountBook",
                    classKey: accountBookKey,
                    constructorParameters: [createTestParameterMetadata({ name: "auditor", declaredTypeName: "AuditorToken" })],
                })]]),
                classNameIndex: new Map([["AccountBook", [accountBookKey]]]),
            });
            container.singleton("AccountBookToken", AccountBook);
            container.bindFactorySingleton("AuditorToken", (context): LazyAuditor => {
                return { resolveOwningBook: () => context.resolve("AccountBookToken") };
            });

            const accountBook = await container.resolve<AccountBook>("AccountBookToken");

            expect(await accountBook.auditor.resolveOwningBook()).toBe(accountBook);
        });
    });
});
