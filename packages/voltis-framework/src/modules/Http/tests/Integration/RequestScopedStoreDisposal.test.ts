import { describe, expect, test } from "bun:test";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

/**
 * Pins the per-request lifetime of the request-scoped instance store created in
 * `HttpKernel.handle()`. The kernel creates exactly one store at the top of
 * `handle()` and settles the scope in a `finally` block: buffered responses —
 * every case in this suite — dispose the store there, so disposal must happen
 * exactly once on EVERY buffered exit path, the successful return and the
 * error catch alike. (A response leaving with a pending streamed body defers
 * disposal to the stream's settlement instead — pinned in
 * `Streaming/Integration/StreamingRequestScope.test.ts`.) A store leaked
 * across a thrown request would accumulate per-request instances over the
 * life of the server.
 *
 * The store interface the kernel depends on is small: it calls
 * `createRequestScopedInstanceStore()` once and `dispose()` once, with the
 * request's outcome. This suite wraps a real {@link ServiceContainer} so its
 * factory hands back a genuine {@link RequestScopedInstanceStore} whose
 * `dispose()` is counted and whose outcomes are recorded — the store behaves
 * exactly as in production, only its disposal is observable.
 */
type DisposalProbe = {
    readonly container: ServiceContainer;
    disposeCallCount(): number;
    disposedOutcomes(): readonly ScopeOutcome[];
    storesCreated(): number;
};

// Wraps a real ServiceContainer so every store it vends is the genuine
// RequestScopedInstanceStore (real get/set/dispose semantics), with a counting
// shim around dispose() that forwards the outcome. Wrapping rather than
// substituting keeps the kernel's store contract honest — anything the kernel
// does to the store hits real code.
function createDisposalProbe(): DisposalProbe
{
    const container = createTestServiceContainer();
    let disposeCallCount = 0;
    const disposedOutcomes: ScopeOutcome[] = [];
    let storesCreated = 0;

    container.createRequestScopedInstanceStore = function(): RequestScopedInstanceStore
    {
        storesCreated += 1;

        const store = new RequestScopedInstanceStore();
        const realDispose = store.dispose.bind(store);

        store.dispose = function(outcome: ScopeOutcome): void
        {
            disposeCallCount += 1;
            disposedOutcomes.push(outcome);
            realDispose(outcome);
        };

        return store;
    };

    return {
        container: container,
        disposeCallCount: function(): number
        {
            return disposeCallCount;
        },
        disposedOutcomes: function(): readonly ScopeOutcome[]
        {
            return disposedOutcomes;
        },
        storesCreated: function(): number
        {
            return storesCreated;
        },
    };
}

describe("Request-scoped instance store disposal through HttpKernel", () => {
    test("a successful request disposes the request-scoped store exactly once, as completed", async () => {
        const probe = createDisposalProbe();
        const router = new Router();

        router.get("/ok", (context) => context.response.json({ ok: true }));
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: probe.container,
        });

        const response = await kernel.handle(createJsonRequestContext("/ok"));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ ok: true });
        expect(probe.storesCreated()).toBe(1);
        expect(probe.disposeCallCount()).toBe(1);
        expect(probe.disposedOutcomes()).toEqual([{ outcome: "completed" }]);
    });

    test("a request whose handler throws still disposes the store exactly once, as failed because it threw, and still produces an error response", async () => {
        // Guards the `finally` block in HttpKernel.handle(): an exception
        // unwinding out of the handler must not leak the request-scoped store.
        // Disposal must fire exactly once — zero would leak the store (its
        // instances never released, and a later get/has/set would then throw
        // through the store's assert-not-disposed guard). dispose() itself is
        // idempotent — it only clears the map and flags `disposed`, never
        // re-entering the guard — so this pins the call count, not a throw.
        const probe = createDisposalProbe();
        const router = new Router();

        router.get("/boom", () => {
            throw new Error("handler blew up");
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: probe.container,
        });

        const response = await kernel.handle(createJsonRequestContext("/boom"));

        // The error path produced the framework's negotiated 500 — proof the
        // request actually ran through the catch block, not that disposal
        // happened on a request that never dispatched.
        expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        const body = await response.json() as { code: string };
        expect(body.code).toBe("internal_server_error");

        expect(probe.storesCreated()).toBe(1);
        expect(probe.disposeCallCount()).toBe(1);
        expect(probe.disposedOutcomes()).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("each request gets its own store, and each is disposed exactly once across multiple requests", async () => {
        // The store is per-request, not per-kernel: two sequential requests
        // through the same kernel must create two stores and dispose two
        // stores. A per-kernel store reused across requests would create only
        // one and leak the first request's instances — and the second
        // request's get/set against the already-disposed store would throw
        // through its assert-not-disposed guard.
        const probe = createDisposalProbe();
        const router = new Router();

        router.get("/ok", (context) => context.response.json({ ok: true }));
        router.get("/boom", () => {
            throw new Error("handler blew up");
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: probe.container,
        });

        const successResponse = await kernel.handle(createJsonRequestContext("/ok"));
        const errorResponse = await kernel.handle(createJsonRequestContext("/boom"));

        expect(successResponse.status).toBe(HttpStatus.OK);
        expect(errorResponse.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        expect(probe.storesCreated()).toBe(2);
        expect(probe.disposeCallCount()).toBe(2);
        expect(probe.disposedOutcomes()).toEqual([
            { outcome: "completed" },
            { outcome: "failed", reason: "threw" },
        ]);
    });
});
