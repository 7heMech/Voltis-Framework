import { describe, expect, test } from "bun:test";
import { CaptiveResolutionError } from "@voltis/modules/Container/Errors/CaptiveResolutionError";
import { RequestScopedResolutionWithoutStoreError } from "@voltis/modules/Container/Errors/RequestScopedResolutionWithoutStoreError";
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

/**
 * A resolve that is given no per-request store, inside a live request
 * scope. Built there, a request-scoped service would be a second
 * instance that only the caller holds, while the controller, the
 * middleware and the facades of the same request share the one in the
 * scope's store, so state written to either is missing from the other.
 * This file pins that the container refuses the build, for every way a
 * request-scoped registration is reached, and that everything beside
 * it still resolves: a resolve that passes the store, registrations of
 * the other lifetimes, and a resolve outside any live scope.
 */

/** Per-request state, of the kind request-scoped registrations exist for. */
class UnitOfWork
{
    public readonly changes: string[] = [];
}

/** A framework-style per-request service, registered by constructor and type name. */
class RequestAuditTrail
{
    public readonly events: string[] = [];
}

/**
 * The refusal a resolution rejects with. Settled with a plain await,
 * never `expect(...).rejects`, so that a resolution which built the
 * service is reported with what it returned.
 */
async function storeRefusalOf(resolution: Promise<unknown>): Promise<RequestScopedResolutionWithoutStoreError>
{
    const outcome = await resolution.then(
        (resolved: unknown) => ({ resolved }),
        (failure: unknown) => failure
    );

    if (outcome instanceof RequestScopedResolutionWithoutStoreError)
    {
        return outcome;
    }

    throw new Error(
        `Expected a RequestScopedResolutionWithoutStoreError, but the resolution settled with: ${String(outcome)}`
    );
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

/** Runs `work` inside a live request scope of its own, as a kernel runs a request. */
async function insideLiveScope<ResultType>(
    container: ServiceContainer,
    work: (frame: RequestScopeFrame) => Promise<ResultType>
): Promise<ResultType>
{
    const frame = createRequestFrame(container);

    return await RequestScope.run(frame, () => work(frame));
}

describe("ServiceContainer — a request-scoped service is not built without the request's store", () => {
    describe("inside a live request scope, a resolve with no store is refused", () => {
        test("a request-scoped factory binding asked for directly is refused before its factory runs, and the error names it", async () => {
            const container = createTestServiceContainer();
            let unitOfWorkFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", () => {
                unitOfWorkFactoryRuns += 1;
                return new UnitOfWork();
            });

            const refusal = await insideLiveScope(container, () => storeRefusalOf(container.resolve("UnitOfWork")));

            expect(refusal.name).toBe("RequestScopedResolutionWithoutStoreError");
            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
            expect(refusal.dependencyPath).toEqual([
                { label: "factory:string:UnitOfWork", lifetime: Lifetime.REQUEST_SCOPED },
            ]);
            expect(refusal.message).toContain("'factory:string:UnitOfWork' was resolved with no per-request store");
            expect(unitOfWorkFactoryRuns).toBe(0);
        });

        test("a request-scoped class binding asked for directly is refused before the class is constructed", async () => {
            let ledgersConstructed = 0;

            class PerRequestLedger
            {
                public constructor()
                {
                    ledgersConstructed += 1;
                }
            }

            const container = createTestServiceContainerWith({
                classMetadataEntries: [createTestClassMetadata({ className: "PerRequestLedger" })],
            });
            container.requestScoped(PerRequestLedger, PerRequestLedger);

            const refusal = await insideLiveScope(container, () => storeRefusalOf(container.resolve(PerRequestLedger)));

            expect(refusal.requestScopedLabel).toBe("modules/test/PerRequestLedger.ts#PerRequestLedger");
            expect(ledgersConstructed).toBe(0);
        });

        test("a framework request-scoped factory is refused the same way, by constructor and by type name", async () => {
            const container = createTestServiceContainer();

            container.registerFrameworkRequestScopedFactory(
                RequestAuditTrail,
                () => new RequestAuditTrail(),
                "RequestAuditTrail"
            );

            const [byConstructor, byTypeName] = await insideLiveScope(container, async () => [
                await storeRefusalOf(container.resolve(RequestAuditTrail)),
                await storeRefusalOf(container.resolve("RequestAuditTrail")),
            ]);

            expect(byConstructor?.requestScopedLabel).toBe("factory:string:RequestAuditTrail");
            expect(byTypeName?.requestScopedLabel).toBe("factory:string:RequestAuditTrail");
        });

        test("a transient class whose constructor takes a request-scoped service is refused, and the path names both", async () => {
            class ReportBuilder
            {
                public constructor(public readonly unitOfWork: UnitOfWork) {}
            }

            const container = createTestServiceContainerWith({
                classMetadataEntries: [
                    createTestClassMetadata({
                        className: "ReportBuilder",
                        constructorParameters: [
                            createTestParameterMetadata({ name: "unitOfWork", declaredTypeName: "UnitOfWork" }),
                        ],
                    }),
                ],
            });
            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());

            const refusal = await insideLiveScope(container, () => storeRefusalOf(container.resolve(ReportBuilder)));

            // The service was never asked for by name: the check sits where
            // the request-scoped registration is built, so a dependency
            // reached with no store is refused like a direct resolve.
            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
            expect(refusal.dependencyPath).toEqual([
                { label: "modules/test/ReportBuilder.ts#ReportBuilder", lifetime: Lifetime.TRANSIENT },
                { label: "factory:string:UnitOfWork", lifetime: Lifetime.REQUEST_SCOPED },
            ]);
            expect(refusal.message).toContain(
                "modules/test/ReportBuilder.ts#ReportBuilder (transient) -> factory:string:UnitOfWork (request-scoped)"
            );
        });

        test("a transient factory that resolves a request-scoped service through its context is refused", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactory("ReportBuilder", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const refusal = await insideLiveScope(container, () => storeRefusalOf(container.resolve("ReportBuilder")));

            expect(refusal.dependencyPath.map((step) => step.label)).toEqual([
                "factory:string:ReportBuilder",
                "factory:string:UnitOfWork",
            ]);
        });

        test("a resolve inside runInScope's work is refused too, since the work is handed the store to pass", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());

            const refusal = await container.runInScope(() => storeRefusalOf(container.resolve("UnitOfWork")));

            expect(refusal.requestScopedLabel).toBe("factory:string:UnitOfWork");
        });

        test("a singleton that reaches the service is still refused as a capture, the more specific of the two refusals", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());
            container.bindFactorySingleton("ReportService", async (context) => ({
                unitOfWork: await context.resolve<UnitOfWork>("UnitOfWork"),
            }));

            const failure = await insideLiveScope(container, () => container.resolve("ReportService").then(
                () => "fulfilled",
                (rejection: unknown) => rejection
            ));

            expect(failure).toBeInstanceOf(CaptiveResolutionError);
        });
    });

    describe("what still resolves", () => {
        test("with the scope's store passed, the service is built once and every resolve in the request shares it", async () => {
            const container = createTestServiceContainer();
            let unitOfWorkFactoryRuns = 0;

            container.bindFactoryRequestScoped("UnitOfWork", () => {
                unitOfWorkFactoryRuns += 1;
                return new UnitOfWork();
            });

            const [first, second] = await insideLiveScope(container, async (frame) => [
                await container.resolve<UnitOfWork>("UnitOfWork", frame.requestScopedInstanceStore),
                await container.resolve<UnitOfWork>("UnitOfWork", frame.requestScopedInstanceStore),
            ]);

            expect(second).toBe(first);
            expect(unitOfWorkFactoryRuns).toBe(1);
        });

        test("the store handed to runInScope's work gives the scope one instance", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());

            const [first, second] = await container.runInScope(async (requestScopedInstanceStore) => [
                await container.resolve<UnitOfWork>("UnitOfWork", requestScopedInstanceStore),
                await container.resolve<UnitOfWork>("UnitOfWork", requestScopedInstanceStore),
            ]);

            expect(second).toBe(first);
        });

        test("singleton and transient registrations resolve with no store inside a live scope: neither is kept per request", async () => {
            const container = createTestServiceContainer();

            container.bindFactorySingleton("Clock", () => ({ kind: "clock" }));
            container.bindFactory("Formatter", () => ({ kind: "formatter" }));

            const [clock, formatter] = await insideLiveScope(container, async () => [
                await container.resolve<{ kind: string }>("Clock"),
                await container.resolve<{ kind: string }>("Formatter"),
            ]);

            expect(clock).toEqual({ kind: "clock" });
            expect(formatter).toEqual({ kind: "formatter" });
        });

        test("outside any scope, as at boot, a resolve with no store builds the service for the call: no request holds another", async () => {
            const container = createTestServiceContainer();

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());

            const first = await container.resolve<UnitOfWork>("UnitOfWork");
            const second = await container.resolve<UnitOfWork>("UnitOfWork");

            expect(first).toBeInstanceOf(UnitOfWork);
            expect(second).not.toBe(first);
        });

        test("in work left running after its scope ended, a resolve with no store builds the service for the call: the request's store is gone", async () => {
            const container = createTestServiceContainer();
            const frame = createRequestFrame(container);

            container.bindFactoryRequestScoped("UnitOfWork", () => new UnitOfWork());

            const builtAfterTheScopeEnded = await RequestScope.run(frame, async () => {
                frame.requestScopedInstanceStore.dispose({ outcome: "completed" });

                return await container.resolve<UnitOfWork>("UnitOfWork");
            });

            expect(builtAfterTheScopeEnded).toBeInstanceOf(UnitOfWork);
        });
    });
});
