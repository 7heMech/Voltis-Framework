import { afterEach, describe, expect, test } from "bun:test";
import { CaptiveResolutionError } from "@voltis/modules/Container/Errors/CaptiveResolutionError";
import { RequestScopedServiceSlot } from "@voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// Regression: a singleton resolved its constructor dependencies once,
// with the first caller's request store, and kept them for good — so a
// singleton first built during one request held that request's
// request-scoped instances and handed them to every request after it,
// and one built outside a request held a private instance no request
// owned. A lazy resolver its factory handed out was no way round it: it
// resolves against the store of the request that built the singleton.
// The resolution path now refuses a request-scoped service anywhere
// below a singleton. These cases pin that refusal through the real
// container, every way the service could have been served, and what
// stays legal beside it.

/** Per-request state, of the kind request-scoped registrations exist for. */
class UnitOfWork
{
    public readonly changes: string[] = [];
}

/**
 * A framework-style per-request service, registered by constructor and
 * type name.
 */
class RequestAuditTrail
{
    public readonly events: string[] = [];
}

class AuditExporter
{
    public constructor(public readonly auditTrail: RequestAuditTrail) {}
}

type LazyReportService = {
    readonly currentUnitOfWork: () => Promise<UnitOfWork>;
};

const unitOfWorkSlot = new RequestScopedServiceSlot<UnitOfWork>({
    slotKey: "voltis.test.captiveResolution.unitOfWorkSlot",
    serviceLabel: "unitOfWork() / UnitOfWork",
    bootHint: "was used before the test bound a recipe. Bind one with unitOfWorkSlot.bind(...) first.",
});

/**
 * The capture refusal a resolution rejects with. Settled with a plain
 * await, never `expect(...).rejects`: that drains the event loop inside
 * the call, so a regression that waited on a construction instead of
 * refusing would hang the run there rather than fail on the per-test
 * timeout.
 */
async function captiveRefusalOf(resolution: Promise<unknown>): Promise<CaptiveResolutionError>
{
    const outcome = await resolution.then(
        () => "fulfilled",
        (failure: unknown) => failure
    );

    if (outcome instanceof CaptiveResolutionError)
    {
        return outcome;
    }

    throw new Error(`Expected a CaptiveResolutionError, but the resolution settled with: ${String(outcome)}`);
}

function createRequestFrame(container: ServiceContainer): RequestScopeFrame
{
    return {
        requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
        channel: RequestScopeChannel.TEST,
        channelContext: {},
        parentFrame: null,
    };
}

describe("ServiceContainer — a singleton cannot capture a request-scoped service", () => {
    afterEach(() => {
        unitOfWorkSlot.reset();
    });

    describe("while the singleton is being built", () => {
        test("a singleton factory's resolve of a request-scoped service is refused before that service's factory runs, naming both", async () => {
            const container = createTestServiceContainer();
            let unitOfWorkFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", () => {
                unitOfWorkFactoryRuns += 1;
                return new UnitOfWork();
            });
            container.bindFactorySingleton("ReportService", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const refusal = await captiveRefusalOf(
                container.resolve("ReportService", container.createRequestScopedInstanceStore())
            );

            expect(refusal.name).toBe("CaptiveResolutionError");
            expect(CaptiveResolutionError.displayName).toBe("CaptiveResolutionError");
            expect(refusal.singletonLabel).toBe("factory:string:ReportService");
            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
            expect(refusal.isSingletonUnderConstruction).toBe(true);
            expect(refusal.message).toContain(
                "Register 'factory:string:ReportService' as request-scoped or transient, or take " +
                "'factory:string:UnitOfWork' per call: as a method argument, or through a request-scoped " +
                "facade read inside the method."
            );
            expect(unitOfWorkFactoryRuns).toBe(0);
        });

        test("the refused construction caches nothing — every later resolution of the singleton is refused again", async () => {
            const container = createTestServiceContainer();
            let reportServiceFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactorySingleton("ReportService", async (context) => {
                reportServiceFactoryRuns += 1;
                return { unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork") };
            });

            await captiveRefusalOf(container.resolve("ReportService", container.createRequestScopedInstanceStore()));
            await captiveRefusalOf(container.resolve("ReportService", container.createRequestScopedInstanceStore()));

            expect(reportServiceFactoryRuns).toBe(2);
        });

        test("an instance already in the request's store is refused just the same — a cache hit captures as surely as a construction", async () => {
            const container = createTestServiceContainer();
            let unitOfWorkFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", () => {
                unitOfWorkFactoryRuns += 1;
                return new UnitOfWork();
            });
            container.bindFactorySingleton("ReportService", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const requestStore = container.createRequestScopedInstanceStore();
            const requestUnitOfWork = await container.resolve<UnitOfWork>("UnitOfWork", requestStore);
            const refusal = await captiveRefusalOf(container.resolve("ReportService", requestStore));

            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
            expect(unitOfWorkFactoryRuns).toBe(1);
            expect(await container.resolve<UnitOfWork>("UnitOfWork", requestStore)).toBe(requestUnitOfWork);
        });

        test("a construction of the request-scoped service already in flight is refused rather than waited on — the wait would capture what it settles with", async () => {
            // The refusal must arrive while the unit of work is still parked:
            // the gate only opens after it, so a regression that waited on
            // the in-flight construction would never settle.
            const container = createTestServiceContainer();
            const constructionGate = Promise.withResolvers<void>();
            let unitOfWorkFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", async () => {
                unitOfWorkFactoryRuns += 1;
                await constructionGate.promise;
                return new UnitOfWork();
            });
            container.bindFactorySingleton("ReportService", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const requestStore = container.createRequestScopedInstanceStore();
            const unitOfWorkResolution = container.resolve<UnitOfWork>("UnitOfWork", requestStore);
            const refusal = await captiveRefusalOf(container.resolve("ReportService", requestStore));

            constructionGate.resolve();
            const requestUnitOfWork = await unitOfWorkResolution;

            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
            expect(unitOfWorkFactoryRuns).toBe(1);
            expect(await container.resolve<UnitOfWork>("UnitOfWork", requestStore)).toBe(requestUnitOfWork);
        });

        test("outside any request — no store, as at boot — the capture is refused too: the singleton would keep a private instance no request owns", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactorySingleton("ReportService", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const refusal = await captiveRefusalOf(container.resolve("ReportService"));

            expect(refusal.singletonLabel).toBe("factory:string:ReportService");
            expect(refusal.isSingletonUnderConstruction).toBe(true);
        });

        test("a transient between the two does not shield the capture — the path names every step with its lifetime", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactory("AuditTrail", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));
            container.bindFactorySingleton("ReportService", async (context) => ({
                auditTrail: await context.resolve("AuditTrail"),
            }));

            const refusal = await captiveRefusalOf(
                container.resolve("ReportService", container.createRequestScopedInstanceStore())
            );

            expect(refusal.singletonLabel).toBe("factory:string:ReportService");
            expect(refusal.dependencyPath).toEqual([
                { label: "factory:string:ReportService", lifetime: Lifetime.SINGLETON },
                { label: "factory:string:AuditTrail", lifetime: Lifetime.TRANSIENT },
                { label: "factory:string:UnitOfWork", lifetime: Lifetime.REQUEST_SCOPED },
            ]);
        });

        test("framework factories are held to it too — a framework singleton factory is refused a framework request-scoped one", async () => {
            // The Database module registers its per-request state with the
            // same shape: a constructor token, a synchronous factory, an
            // explicit type name.
            const container = createTestServiceContainer();

            container.registerFrameworkRequestScopedFactory(
                RequestAuditTrail,
                () => new RequestAuditTrail(),
                "RequestAuditTrail"
            );
            container.registerFrameworkSingletonFactory(
                AuditExporter,
                async (context) => new AuditExporter(await context.resolve(RequestAuditTrail)),
                "AuditExporter"
            );

            const refusal = await captiveRefusalOf(
                container.resolve(AuditExporter, container.createRequestScopedInstanceStore())
            );

            expect(refusal.singletonLabel).toBe("factory:string:AuditExporter");
            expect(refusal.requestScopedLabel).toBe("factory:string:RequestAuditTrail");
        });

        test("a class-built singleton is refused at resolution as well, so the capture fails even when no boot validation ran first", async () => {
            class ReportService
            {
                public constructor(public readonly unitOfWork: UnitOfWork) {}
            }

            const container = createTestServiceContainerWith({
                classMetadataEntries: [
                    createTestClassMetadata({
                        className: "ReportService",
                        constructorParameters: [
                            createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWork" }),
                        ],
                    }),
                ],
            });
            container.singleton(ReportService, ReportService);
            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());

            const refusal = await captiveRefusalOf(
                container.resolve(ReportService, container.createRequestScopedInstanceStore())
            );

            expect(refusal.singletonLabel).toBe("modules/test/ReportService.ts#ReportService");
            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
        });
    });

    describe("through a resolver the singleton's construction handed out", () => {
        test("a lazy resolver is refused a request-scoped service, whether the request that built the singleton is still open or has ended", async () => {
            // Regression: the resolver resolved against the store of the
            // request that built the singleton. While that request was open
            // it handed that request's instance to any caller; once it ended
            // it failed on the disposed store.
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactorySingleton("ReportService", (context): LazyReportService => ({
                currentUnitOfWork: () => context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const buildingRequestStore = container.createRequestScopedInstanceStore();
            const reportService = await container.resolve<LazyReportService>("ReportService", buildingRequestStore);
            await container.resolve<UnitOfWork>("UnitOfWork", buildingRequestStore);

            const refusalWhileOpen = await captiveRefusalOf(reportService.currentUnitOfWork());

            buildingRequestStore.dispose({ outcome: "completed" });
            const refusalAfterEnd = await captiveRefusalOf(reportService.currentUnitOfWork());

            expect(refusalWhileOpen.isSingletonUnderConstruction).toBe(false);
            expect(refusalWhileOpen.singletonLabel).toBe("factory:string:ReportService");
            expect(refusalWhileOpen.message).toContain(
                "through a resolver handed out while singleton 'factory:string:ReportService' was being built"
            );
            expect(refusalAfterEnd.isSingletonUnderConstruction).toBe(false);
        });

        test("a lazy resolver of a singleton built outside any request is refused too — it would build an instance no request shares on every call", async () => {
            const container = createTestServiceContainer();
            let unitOfWorkFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", () => {
                unitOfWorkFactoryRuns += 1;
                return new UnitOfWork();
            });
            container.bindFactorySingleton("ReportService", (context): LazyReportService => ({
                currentUnitOfWork: () => context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const reportService = await container.resolve<LazyReportService>("ReportService");
            const refusal = await captiveRefusalOf(reportService.currentUnitOfWork());

            expect(refusal.isSingletonUnderConstruction).toBe(false);
            expect(unitOfWorkFactoryRuns).toBe(0);
        });

        test("the same lazy resolver still reaches singletons and transients — only request-scoped services are refused through it", async () => {
            const container = createTestServiceContainer();

            container.bindFactory("Formatter", () => ({ kind: "formatter" }));
            container.bindFactorySingleton("Clock", () => ({ kind: "clock" }));
            container.bindFactorySingleton("ReportService", (context) => ({
                formatter: () => context.resolve("Formatter"),
                clock: () => context.resolve("Clock"),
            }));

            const reportService = await container.resolve<{
                readonly formatter: () => Promise<unknown>;
                readonly clock: () => Promise<unknown>;
            }>("ReportService");

            expect(await reportService.formatter()).toEqual({ kind: "formatter" });
            expect(await reportService.clock()).toBe(await container.resolve("Clock"));
        });
    });

    describe("what stays legal", () => {
        test("a singleton reads each request's own instance through a request-scoped facade inside its method", async () => {
            // Built once, outside any request, and never handed an instance:
            // every call reads the instance of the request it runs in.
            class ReportService
            {
                public async recordChange(change: string): Promise<UnitOfWork>
                {
                    const unitOfWork = await unitOfWorkSlot.get();
                    unitOfWork.changes.push(change);

                    return unitOfWork;
                }
            }

            const container = createTestServiceContainer();
            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactorySingleton("ReportService", () => new ReportService());
            unitOfWorkSlot.bind("UnitOfWork", container);

            const reportService = await container.resolve<ReportService>("ReportService");
            const firstRequestFrame = createRequestFrame(container);
            const secondRequestFrame = createRequestFrame(container);

            const firstRequestUnitOfWork = await RequestScope.run(firstRequestFrame, () => reportService.recordChange("first"));
            const secondRequestUnitOfWork = await RequestScope.run(secondRequestFrame, () => reportService.recordChange("second"));

            expect(secondRequestUnitOfWork).not.toBe(firstRequestUnitOfWork);
            expect(firstRequestUnitOfWork.changes).toEqual(["first"]);
            expect(secondRequestUnitOfWork.changes).toEqual(["second"]);
            expect(await container.resolve<UnitOfWork>("UnitOfWork", firstRequestFrame.requestScopedInstanceStore))
                .toBe(firstRequestUnitOfWork);
        });

        test("request-scoped services and transients still take request-scoped services, and a request-scoped service may take a singleton", async () => {
            const container = createTestServiceContainer();

            container.bindFactorySingleton("Clock", () => ({ kind: "clock" }));
            container.bindFactoryRequestScoped("UnitOfWork", async (context) => ({
                clock: await context.resolve("Clock"),
            }));
            container.bindFactoryRequestScoped("AuditTrail", async (context) => ({
                unitOfWork: await context.resolve("UnitOfWork"),
            }));
            container.bindFactory("InvoiceController", async (context) => ({
                unitOfWork: await context.resolve("UnitOfWork"),
                auditTrail: await context.resolve<{ readonly unitOfWork: unknown }>("AuditTrail"),
            }));

            const requestStore = container.createRequestScopedInstanceStore();
            const controller = await container.resolve<{
                readonly unitOfWork: { readonly clock: unknown };
                readonly auditTrail: { readonly unitOfWork: unknown };
            }>("InvoiceController", requestStore);

            expect(controller.auditTrail.unitOfWork).toBe(controller.unitOfWork);
            expect(controller.unitOfWork.clock).toBe(await container.resolve("Clock"));
        });

        test("the documented blind spot: context.container.resolve(...) inside a singleton factory starts a fresh resolution path, so its capture is not seen", async () => {
            // Pins the limitation the docs state, so closing it later fails
            // this case and the docs are revised with it.
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactorySingleton("ReportService", async (context) => ({
                unitOfWork: await context.container.resolve<UnitOfWork>("UnitOfWork", context.requestScopedInstanceStore),
            }));

            const requestStore = container.createRequestScopedInstanceStore();
            const reportService = await container.resolve<{ readonly unitOfWork: UnitOfWork }>("ReportService", requestStore);

            expect(reportService.unitOfWork).toBe(await container.resolve<UnitOfWork>("UnitOfWork", requestStore));
        });
    });
});
