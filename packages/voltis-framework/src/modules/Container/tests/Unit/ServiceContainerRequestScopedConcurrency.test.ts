import { describe, expect, test } from "bun:test";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import {
    createTestClassMetadata,
    createTestServiceContainer,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// Regression: the resolver coalesced concurrent first resolutions for
// singletons only. A request-scoped cache miss was followed by an awaited
// construction and an unconditional write to the request's store, so two
// resolutions of the same token started inside that window each built an
// instance, the last write won, and the caller holding the overwritten
// instance carried state the rest of the request would never see. The
// sharing cases start their second resolution while the first is still
// constructing, then assert on what each caller received, how many times
// the recipe ran, and what the store kept.

const LEDGER_CLASS_KEY = "modules/Billing/PerRequestLedger.ts#PerRequestLedger";

/** A per-request state holder built by a factory, like the framework's own request-scoped services. */
class RequestAuditTrail
{
    public readonly events: string[] = [];
}

/**
 * A container that knows a class named `PerRequestLedger` through the
 * dependency map, as every scanned userland class is known. The entry is
 * load-bearing: with it the resolver awaits constructor-argument
 * resolution — even for a zero-parameter class — before the instance
 * exists, which is the window two concurrent resolutions can both fall
 * into. Without it the construction would be synchronous and the race
 * could not open.
 */
function createContainerWithMappedLedger(): ServiceContainer
{
    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: new Map([[
            LEDGER_CLASS_KEY,
            createTestClassMetadata({ className: "PerRequestLedger", classKey: LEDGER_CLASS_KEY }),
        ]]),
        classNameIndex: new Map([["PerRequestLedger", [LEDGER_CLASS_KEY]]]),
    });
}

describe("ServiceContainer request-scoped resolution under concurrency", () => {
    describe("concurrent first resolutions within one request share one instance", () => {
        test("a request-scoped class binding is constructed once, and both callers hold the instance the store keeps", async () => {
            let ledgersConstructed = 0;

            class PerRequestLedger
            {
                public readonly entries: string[] = [];

                public constructor()
                {
                    ledgersConstructed += 1;
                }
            }

            const container = createContainerWithMappedLedger();
            container.requestScoped(PerRequestLedger, PerRequestLedger);
            const requestStore = container.createRequestScopedInstanceStore();

            // Anti-vacuity: the dependency-map path (and with it the awaited
            // construction) must be the one in play.
            expect(container.findClassMetadataByConstructor(PerRequestLedger)?.classKey).toBe(LEDGER_CLASS_KEY);

            const [firstLedger, secondLedger] = await Promise.all([
                container.resolve(PerRequestLedger, requestStore),
                container.resolve(PerRequestLedger, requestStore),
            ]);
            firstLedger.entries.push("charge recorded by the first caller");
            const ledgerSeenLaterInTheRequest = await container.resolve(PerRequestLedger, requestStore);

            expect(secondLedger).toBe(firstLedger);
            expect(ledgersConstructed).toBe(1);
            expect(ledgerSeenLaterInTheRequest).toBe(firstLedger);
            expect(ledgerSeenLaterInTheRequest.entries).toEqual(["charge recorded by the first caller"]);
        });

        test("a synchronous request-scoped factory runs once — it is still awaited through the factory runner, so the window is real", async () => {
            const container = createTestServiceContainer();
            let factoryRuns = 0;

            container.bindFactoryRequestScoped("RequestAuditTrail", () => {
                factoryRuns += 1;
                return new RequestAuditTrail();
            });

            const requestStore = container.createRequestScopedInstanceStore();
            const [firstTrail, secondTrail] = await Promise.all([
                container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore),
                container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore),
            ]);
            firstTrail.events.push("signed in");
            const trailSeenLaterInTheRequest = await container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore);

            expect(secondTrail).toBe(firstTrail);
            expect(factoryRuns).toBe(1);
            expect(trailSeenLaterInTheRequest).toBe(firstTrail);
            expect(trailSeenLaterInTheRequest.events).toEqual(["signed in"]);
        });

        test("an async request-scoped factory runs once when the second resolution starts while the first is parked mid-construction", async () => {
            const container = createTestServiceContainer();
            const constructionGate = Promise.withResolvers<void>();
            let factoryRuns = 0;

            container.bindFactoryRequestScoped("RequestAuditTrail", async () => {
                factoryRuns += 1;
                await constructionGate.promise;
                return new RequestAuditTrail();
            });

            const requestStore = container.createRequestScopedInstanceStore();
            const firstResolution = container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore);
            const secondResolution = container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore);
            constructionGate.resolve();
            const [firstTrail, secondTrail] = await Promise.all([firstResolution, secondResolution]);

            expect(secondTrail).toBe(firstTrail);
            expect(factoryRuns).toBe(1);
            expect(await container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore)).toBe(firstTrail);
        });

        test("a framework request-scoped factory runs once — the registration shape per-request framework state relies on", async () => {
            // The Database module registers its per-request routing and
            // leak-net state exactly like this: a constructor token, a
            // synchronous zero-argument factory, an explicit type name.
            const container = createTestServiceContainer();
            let factoryRuns = 0;

            container.registerFrameworkRequestScopedFactory(
                RequestAuditTrail,
                () => {
                    factoryRuns += 1;
                    return new RequestAuditTrail();
                },
                "RequestAuditTrail"
            );

            const requestStore = container.createRequestScopedInstanceStore();
            const [byConstructor, byTypeName] = await Promise.all([
                container.resolve(RequestAuditTrail, requestStore),
                container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore),
            ]);

            expect(byTypeName).toBe(byConstructor);
            expect(factoryRuns).toBe(1);
            expect(await container.resolve(RequestAuditTrail, requestStore)).toBe(byConstructor);
        });
    });

    describe("a shared construction fails or cycles loudly for every caller", () => {
        test("a failing request-scoped factory rejects every caller waiting on it with its one failure, and the next resolution in the request runs it again", async () => {
            const container = createTestServiceContainer();
            const constructionGate = Promise.withResolvers<void>();
            let factoryRuns = 0;

            container.bindFactoryRequestScoped("RequestAuditTrail", async () => {
                factoryRuns += 1;

                if (factoryRuns === 1)
                {
                    await constructionGate.promise;
                    throw new Error("audit storage unavailable");
                }

                return new RequestAuditTrail();
            });

            const requestStore = container.createRequestScopedInstanceStore();
            const firstResolution = container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore);
            const secondResolution = container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore);
            constructionGate.resolve();

            // Settled together on purpose: `expect(promise).rejects` settles
            // its promise at the call, which would leave the other caller's
            // rejection unhandled in the meantime.
            const settledOutcomes = await Promise.allSettled([firstResolution, secondResolution]);

            expect(settledOutcomes.map((outcome) => outcome.status === "rejected" ? String(outcome.reason) : "fulfilled")).toEqual([
                "Error: audit storage unavailable",
                "Error: audit storage unavailable",
            ]);
            expect(factoryRuns).toBe(1);

            // The failure was never cached: the request retries, and the
            // retried instance is the one the request keeps.
            const retriedTrail = await container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore);

            expect(factoryRuns).toBe(2);
            expect(await container.resolve<RequestAuditTrail>("RequestAuditTrail", requestStore)).toBe(retriedTrail);
        });

        test("a request-scoped factory cycle first resolved from both ends at once throws for both callers, instead of each waiting on the other", async () => {
            // Each factory parks before crossing to the other, so both
            // constructions are in flight before either needs the other's.
            // The two resolutions carry separate resolution paths, so the cycle
            // is on neither path alone: the draft's resolution crosses first
            // and waits on the snapshot's construction, then the snapshot's
            // is refused the reverse wait. Both callers therefore receive
            // that one error, whose path starts on the snapshot's side — a
            // path the draft's caller could never see from a cycle caught on
            // its own path. Without the cross-resolution check this hangs
            // rather than throws, and the runner's per-test timeout is what
            // fails it.
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("InvoiceDraft", async (context) => {
                await Promise.resolve();
                return { pricing: await context.resolve("PricingSnapshot") };
            });
            container.bindFactoryRequestScoped("PricingSnapshot", async (context) => {
                await Promise.resolve();
                return { draft: await context.resolve("InvoiceDraft") };
            });

            const requestStore = container.createRequestScopedInstanceStore();
            const expectedRejection = "Error: Circular dependency detected while resolving services: " +
                "factory:string:PricingSnapshot -> factory:string:InvoiceDraft -> factory:string:PricingSnapshot";

            // Both started before either is awaited — `expect(promise).rejects`
            // would settle the first before the second even began.
            const settledOutcomes = await Promise.allSettled([
                container.resolve("InvoiceDraft", requestStore),
                container.resolve("PricingSnapshot", requestStore),
            ]);

            expect(settledOutcomes.map((outcome) => outcome.status === "rejected" ? String(outcome.reason) : "fulfilled")).toEqual([
                expectedRejection,
                expectedRejection,
            ]);
        });
    });

    describe("sharing never crosses a request boundary", () => {
        test("concurrent first resolutions in two different stores still produce one instance per store", async () => {
            const container = createTestServiceContainer();
            let factoryRuns = 0;

            container.bindFactoryRequestScoped("RequestAuditTrail", () => {
                factoryRuns += 1;
                return new RequestAuditTrail();
            });

            const firstRequestStore = container.createRequestScopedInstanceStore();
            const secondRequestStore = container.createRequestScopedInstanceStore();
            const [firstRequestTrail, secondRequestTrail] = await Promise.all([
                container.resolve<RequestAuditTrail>("RequestAuditTrail", firstRequestStore),
                container.resolve<RequestAuditTrail>("RequestAuditTrail", secondRequestStore),
            ]);

            expect(secondRequestTrail).not.toBe(firstRequestTrail);
            expect(factoryRuns).toBe(2);
            expect(await container.resolve<RequestAuditTrail>("RequestAuditTrail", firstRequestStore)).toBe(firstRequestTrail);
            expect(await container.resolve<RequestAuditTrail>("RequestAuditTrail", secondRequestStore)).toBe(secondRequestTrail);
        });

        test("frameless resolutions are never shared — with no store there is no request to share an instance within", async () => {
            // Without a store a request-scoped binding degrades to per-call
            // construction. Sharing an instance between concurrent
            // frameless callers would hand state across unrelated work.
            const container = createTestServiceContainer();
            let factoryRuns = 0;

            container.bindFactoryRequestScoped("RequestAuditTrail", () => {
                factoryRuns += 1;
                return new RequestAuditTrail();
            });

            const [firstTrail, secondTrail] = await Promise.all([
                container.resolve<RequestAuditTrail>("RequestAuditTrail"),
                container.resolve<RequestAuditTrail>("RequestAuditTrail"),
            ]);

            expect(secondTrail).not.toBe(firstTrail);
            expect(factoryRuns).toBe(2);
        });
    });
});
