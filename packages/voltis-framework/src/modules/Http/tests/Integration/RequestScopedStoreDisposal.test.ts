import { describe, expect, test } from "bun:test";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { Context } from "@voltis/modules/Http/Context";
import { bindController } from "@voltis/modules/Http/Controllers/ControllerBinder";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { StoreDisposalRecorder } from "@voltis/modules/Testing/Internal/Container/StoreDisposalRecorder";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * Pins the per-request lifetime of the request-scoped instance store created in
 * `HttpKernel.handle()`, and the outcome it is disposed with. The kernel creates
 * exactly one store at the top of `handle()` and settles the scope in a `finally`
 * block: buffered responses — every case in this suite — dispose the store there,
 * so disposal must happen exactly once on EVERY buffered exit path, the
 * successful return and the error catch alike. (A response leaving with a
 * pending streamed body defers disposal to the stream's settlement instead —
 * pinned in `Streaming/Integration/StreamingRequestScope.test.ts`.) A store
 * leaked across a thrown request would accumulate per-request instances over
 * the life of the server.
 *
 * The outcome is how the request ended, read by the store's disposal listeners
 * (the unit of work's request-end report among them): `threw` for a handler's
 * throw, whatever answered it — a middleware that swallowed it, a controller's
 * own exception handler, or the kernel's layers — the abort's reason when the
 * throw is the request's own abort unwinding the handler, and `completed`
 * otherwise, whatever status the response carries.
 *
 * The container is real; a `StoreDisposalRecorder` counts the stores its
 * factory makes and records every disposal with its outcome.
 */

/** A kernel over `router` and a real container whose stores are recorded. */
function recordedKernel(router: Router, middlewareGlobalRegistry: MiddlewareGlobalRegistry = new MiddlewareGlobalRegistry(), container: ServiceContainer = createTestServiceContainer())
{
    const recorder = new StoreDisposalRecorder(container);
    router.compile(container);

    return {
        kernel: createTestHttpKernel(router, middlewareGlobalRegistry, null, { serviceContainer: container }),
        recorder: recorder,
    };
}

/** A context whose abort signal the test fires through the broker. */
function brokeredContext(path: string, broker: RequestAbortBroker): Context
{
    return testContext(new Request(`https://voltis.test${path}`, { headers: { Accept: "application/json" } }), { abortBroker: broker });
}

/** Catches whatever the rest of the request throws and answers a 503 of its own, as a recovering middleware does. */
class RecoveringMiddleware extends Middleware
{
    public static recoveredFrom: unknown[] = [];

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        try
        {
            return await next();
        }
        catch (handlerError)
        {
            RecoveringMiddleware.recoveredFrom.push(handlerError);
            return context.response.text("recovered", HttpStatus.SERVICE_UNAVAILABLE);
        }
    }
}

/** Fails before the route handler runs, so only the kernel's own catch can see the throw. */
class ThrowingMiddleware extends Middleware
{
    public async handle(): Promise<HttpResponse>
    {
        throw new Error("middleware blew up");
    }
}

/** Aborts the request as its client leaves, then unwinds with the signal's reason, before the route handler runs. */
class AbortingMiddleware extends Middleware
{
    public static abortRequest: (() => void) | null = null;

    public async handle(context: Context): Promise<HttpResponse>
    {
        AbortingMiddleware.abortRequest?.();
        throw context.request.signal.reason;
    }
}

/** Reports a throw, then passes it on: render() returns null, so the invoker throws AlreadyReportedError around it. */
class PassingOnExceptionHandler extends ControllerExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }
}

class AbortUnwindingControllerDefinition extends Controller
{
    protected static override exceptionHandler = PassingOnExceptionHandler;

    /** The broker behind the request the next action runs for, which the action aborts as its client leaves. */
    public static brokerToAbort: RequestAbortBroker | null = null;

    public async index(context: Context): Promise<HttpResponse>
    {
        AbortUnwindingControllerDefinition.brokerToAbort?.abortForClientDisconnect();

        // The unwind an aborted upstream call produces: the signal's own reason.
        throw context.request.signal.reason;
    }
}

const AbortUnwindingController = bindController(AbortUnwindingControllerDefinition);

describe("Request-scoped instance store disposal through HttpKernel", () => {
    test("a successful request disposes the request-scoped store exactly once, as completed", async () => {
        const router = new Router();

        router.get("/ok", (context) => context.response.json({ ok: true }));

        const { kernel, recorder } = recordedKernel(router);

        const response = await kernel.handle(createJsonRequestContext("/ok"));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ ok: true });
        expect(recorder.storesCreated).toBe(1);
        expect(recorder.disposeCallCount).toBe(1);
        expect(recorder.disposedOutcomes).toEqual([{ outcome: "completed" }]);
    });

    test("a request whose handler throws still disposes the store exactly once, as failed because it threw, and still produces an error response", async () => {
        // Guards the `finally` block in HttpKernel.handle(): an exception
        // unwinding out of the handler must not leak the request-scoped store.
        // Disposal must fire exactly once — zero would leak the store (its
        // instances never released, and a later get/has/set would then throw
        // through the store's assert-not-disposed guard). dispose() itself is
        // idempotent — it only clears the map and flags `disposed`, never
        // re-entering the guard — so this pins the call count, not a throw.
        const router = new Router();

        router.get("/boom", () => {
            throw new Error("handler blew up");
        });

        const { kernel, recorder } = recordedKernel(router);

        const response = await kernel.handle(createJsonRequestContext("/boom"));

        // The error path produced the framework's negotiated 500 — proof the
        // request actually ran through the catch block, not that disposal
        // happened on a request that never dispatched.
        expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        const body = await response.json() as { code: string };
        expect(body.code).toBe("internal_server_error");

        expect(recorder.storesCreated).toBe(1);
        expect(recorder.disposeCallCount).toBe(1);
        expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("each request gets its own store, and each is disposed exactly once across multiple requests", async () => {
        // The store is per-request, not per-kernel: two sequential requests
        // through the same kernel must create two stores and dispose two
        // stores. A per-kernel store reused across requests would create only
        // one and leak the first request's instances — and the second
        // request's get/set against the already-disposed store would throw
        // through its assert-not-disposed guard.
        const router = new Router();

        router.get("/ok", (context) => context.response.json({ ok: true }));
        router.get("/boom", () => {
            throw new Error("handler blew up");
        });

        const { kernel, recorder } = recordedKernel(router);

        const successResponse = await kernel.handle(createJsonRequestContext("/ok"));
        const errorResponse = await kernel.handle(createJsonRequestContext("/boom"));

        expect(successResponse.status).toBe(HttpStatus.OK);
        expect(errorResponse.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        expect(recorder.storesCreated).toBe(2);
        expect(recorder.disposeCallCount).toBe(2);
        expect(recorder.disposedOutcomes).toEqual([
            { outcome: "completed" },
            { outcome: "failed", reason: "threw" },
        ]);
    });

    describe("the outcome a request ends with", () => {
        test("a handler's throw that a global middleware swallows still ends the request failed because it threw", async () => {
            RecoveringMiddleware.recoveredFrom = [];
            const handlerFailure = new Error("handler blew up");
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry().registerBeforeMiddleware(RecoveringMiddleware);

            router.get("/swallowed", () => {
                throw handlerFailure;
            });

            const { kernel, recorder } = recordedKernel(router, middlewareGlobalRegistry);

            const response = await kernel.handle(createJsonRequestContext("/swallowed"));

            // The middleware answered, so the kernel's catch never ran: only
            // the route handler's own wrapper saw the throw.
            expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            expect(RecoveringMiddleware.recoveredFrom).toEqual([handlerFailure]);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });

        test("so does one a route middleware swallows", async () => {
            RecoveringMiddleware.recoveredFrom = [];
            const router = new Router();

            router.get("/swallowed", () => {
                throw new Error("handler blew up");
            }).middleware(RecoveringMiddleware);

            const { kernel, recorder } = recordedKernel(router);

            const response = await kernel.handle(createJsonRequestContext("/swallowed"));

            expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });

        test.each([
            ["a client disconnect", (broker: RequestAbortBroker) => broker.abortForClientDisconnect(), "disconnected"],
            ["the shutdown drain", (broker: RequestAbortBroker) => broker.abortForServerShutdown(), "shutdown"],
        ] as const)("a handler unwinding from %s, swallowed by a middleware, ends with the abort's reason, never threw", async (_, abortRequest, expectedReason) => {
            RecoveringMiddleware.recoveredFrom = [];
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry().registerBeforeMiddleware(RecoveringMiddleware);

            router.get("/aborted", (context) => {
                abortRequest(broker);
                throw context.request.signal.reason;
            });

            const { kernel, recorder } = recordedKernel(router, middlewareGlobalRegistry);

            await kernel.handle(brokeredContext("/aborted", broker));

            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: expectedReason }]);
        });

        test("the abort a controller's exception handler passes on is unwrapped from AlreadyReportedError, so it ends disconnected, not threw", async () => {
            RecoveringMiddleware.recoveredFrom = [];
            const broker = RequestAbortBroker.standalone();
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(AbortUnwindingControllerDefinition, new AbortUnwindingControllerDefinition());
            container.registerFrameworkSingleton(PassingOnExceptionHandler, new PassingOnExceptionHandler());

            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry().registerBeforeMiddleware(RecoveringMiddleware);

            router.get("/aborted", AbortUnwindingController.index);

            const { kernel, recorder } = recordedKernel(router, middlewareGlobalRegistry, container);

            AbortUnwindingControllerDefinition.brokerToAbort = broker;
            await kernel.handle(brokeredContext("/aborted", broker));
            AbortUnwindingControllerDefinition.brokerToAbort = null;

            // The middleware swallowed the wrapped error, so the wrapper's
            // own reading of it is the only one recorded.
            expect(RecoveringMiddleware.recoveredFrom).toHaveLength(1);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "disconnected" }]);
        });

        test.each([
            ["a client disconnect", (broker: RequestAbortBroker) => broker.abortForClientDisconnect(), "disconnected"],
            ["the shutdown drain", (broker: RequestAbortBroker) => broker.abortForServerShutdown(), "shutdown"],
        ] as const)("a request already aborted by %s at dispatch never runs its handler, and ends with the abort's reason", async (_, abortRequest, expectedReason) => {
            const broker = RequestAbortBroker.standalone();
            let handlerRuns = 0;
            const router = new Router();

            router.get("/late", (context) => {
                handlerRuns += 1;
                return context.response.json({ ran: true });
            });

            const { kernel, recorder } = recordedKernel(router);

            abortRequest(broker);
            await kernel.handle(brokeredContext("/late", broker));

            expect(handlerRuns).toBe(0);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: expectedReason }]);
        });

        test.each([
            ["a client disconnect", (broker: RequestAbortBroker) => broker.abortForClientDisconnect(), "disconnected"],
            ["the shutdown drain", (broker: RequestAbortBroker) => broker.abortForServerShutdown(), "shutdown"],
        ] as const)("a handler unwinding from %s to the kernel ends with the abort's reason", async (_, abortRequest, expectedReason) => {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();

            router.get("/aborted", (context) => {
                abortRequest(broker);
                throw context.request.signal.reason;
            });

            const { kernel, recorder } = recordedKernel(router);

            await kernel.handle(brokeredContext("/aborted", broker));

            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: expectedReason }]);
        });

        test("a middleware's own throw, which the route handler's wrapper never sees, is recorded by the kernel's catch as a throw", async () => {
            // Recorded only when it reaches the kernel: one an outer
            // middleware swallows is not recorded today (VOLT-579).
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry().registerBeforeMiddleware(ThrowingMiddleware);

            router.get("/guarded", (context) => context.response.json({ ok: true }));

            const { kernel, recorder } = recordedKernel(router, middlewareGlobalRegistry);

            const response = await kernel.handle(createJsonRequestContext("/guarded"));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });

        test.each([
            ["a client disconnect", (broker: RequestAbortBroker) => broker.abortForClientDisconnect(), "disconnected"],
            ["the shutdown drain", (broker: RequestAbortBroker) => broker.abortForServerShutdown(), "shutdown"],
        ] as const)("a middleware unwinding from %s reaches the kernel's catch, which records the abort's reason", async (_, abortRequest, expectedReason) => {
            const broker = RequestAbortBroker.standalone();
            AbortingMiddleware.abortRequest = () => abortRequest(broker);
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry().registerBeforeMiddleware(AbortingMiddleware);

            router.get("/guarded", (context) => context.response.json({ ok: true }));

            const { kernel, recorder } = recordedKernel(router, middlewareGlobalRegistry);

            await kernel.handle(brokeredContext("/guarded", broker));
            AbortingMiddleware.abortRequest = null;

            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: expectedReason }]);
        });

        test("an unrelated error thrown after the client left is still a throw", async () => {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();

            router.get("/aborted", () => {
                broker.abortForClientDisconnect();
                throw new Error("an ordinary failure, after the abort");
            });

            const { kernel, recorder } = recordedKernel(router);

            await kernel.handle(brokeredContext("/aborted", broker));

            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });

        test("an HttpException the handler throws, rendered by the exception layers, ends the request failed because it threw", async () => {
            const router = new Router();

            router.get("/missing", () => {
                throw new NotFoundException("Event not found.");
            });

            const { kernel, recorder } = recordedKernel(router);

            const response = await kernel.handle(createJsonRequestContext("/missing"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });

        test("an unmatched route's 404 and a wrong method's 405 are the router's answers, not failures: both complete", async () => {
            const router = new Router();

            router.post("/events", (context) => context.response.json({ created: true }));

            const { kernel, recorder } = recordedKernel(router);

            const unmatchedResponse = await kernel.handle(createJsonRequestContext("/nowhere"));
            const wrongMethodResponse = await kernel.handle(createJsonRequestContext("/events"));

            expect(unmatchedResponse.status).toBe(HttpStatus.NOT_FOUND);
            expect(wrongMethodResponse.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "completed" }, { outcome: "completed" }]);
        });

        test("a handler that returns a 500 itself completed: the status is the handler's answer, not a failure", async () => {
            const router = new Router();

            router.get("/degraded", (context) => context.response.json({ error: "upstream down" }, HttpStatus.INTERNAL_SERVER_ERROR));

            const { kernel, recorder } = recordedKernel(router);

            const response = await kernel.handle(createJsonRequestContext("/degraded"));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "completed" }]);
        });
    });
});
