import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { RequestScopedServiceSlot } from "@voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { NoActiveRequestScopeError } from "@voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

/**
 * The HTTP kernel's request scope: one frame per request, carrying that
 * request's Context and the kernel's own per-request store, spanning
 * global middleware, plain route closures, and the global exception
 * layer. Also pins the two deferred-callback contracts that bound the
 * streaming validity window: an in-frame continuation that outlives the
 * handler fails with the ended-scope error, and a detached closure
 * invoked later fails with the no-active-scope error.
 */

class ScopedSession
{
    public readonly sessionTag: symbol = Symbol("http-session");
}

const sessionSlot = new RequestScopedServiceSlot<ScopedSession>({
    slotKey: "voltis.test.httpRequestScope.sessionSlot",
    serviceLabel: "session() / ScopedSession",
    bootHint: "was used before the test bound a recipe. Bind one with sessionSlot.bind(...) first.",
});

let sessionsSeenByMiddleware: ScopedSession[] = [];

class SessionReadingMiddleware extends Middleware
{
    public override async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        sessionsSeenByMiddleware.push(await sessionSlot.get());

        return await next();
    }
}

class ScopeProbeError extends Error
{
    public static readonly displayName: string = "ScopeProbeError";

    public constructor(message: string)
    {
        super(message);
        this.name = "ScopeProbeError";
    }
}

let sessionsSeenByExceptionHandler: ScopedSession[] = [];

class SessionReadingExceptionHandler extends HttpExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
    {
        sessionsSeenByExceptionHandler.push(await sessionSlot.get());

        return context.response.json({ handled: true }, HttpStatus.CONFLICT);
    }
}

function createContainerWithScopedSession(): ServiceContainer
{
    const container = createTestServiceContainer();
    container.requestScoped(ScopedSession, ScopedSession);

    return container;
}

async function captureRejection(pendingRead: Promise<unknown>): Promise<unknown>
{
    try
    {
        await pendingRead;
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("Expected the promise to reject, but it resolved.");
}

function waitMilliseconds(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("HttpKernel request scope (integration)", () => {
    beforeEach(() => {
        sessionsSeenByMiddleware = [];
        sessionsSeenByExceptionHandler = [];
    });

    afterEach(() => {
        GlobalServiceSlot.unsealBinds();
        sessionSlot.reset();
    });

    test("a plain route closure observes the http frame — channel, the request's own Context, and a store the kernel disposes after dispatch", async () => {
        const container = createTestServiceContainer();
        const router = new Router();

        const observedFrames: Array<RequestScopeFrame | null> = [];
        // Captured for identity comparison only — the closure receives the
        // router's typed RouteContext view over the same Context instance.
        const observedContexts: object[] = [];
        const storeWasLiveDuringHandler: boolean[] = [];

        router.get("/scope", (context) => {
            const activeFrame = RequestScope.currentFrame();

            observedFrames.push(activeFrame);
            observedContexts.push(context);
            storeWasLiveDuringHandler.push(
                activeFrame !== null && activeFrame.requestScopedInstanceStore.isDisposed === false
            );

            return context.response.json({ ok: true });
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createJsonRequestContext("/scope"));

        expect(response.status).toBe(HttpStatus.OK);

        const observedFrame = observedFrames[0] ?? null;
        expect(observedFrame).not.toBeNull();
        expect(observedFrame?.channel).toBe(RequestScopeChannel.HTTP);
        // The frame's channel context IS the Context the closure received —
        // one request, one context, one frame.
        expect(observedFrame?.channelContext).toBe(observedContexts[0] as object);
        // The store is live while the handler runs and disposed once the
        // kernel's finally settles — the scope's validity window is exactly
        // the dispatch.
        expect(storeWasLiveDuringHandler).toEqual([true]);
        expect(observedFrame?.requestScopedInstanceStore.isDisposed).toBe(true);
    });

    test("middleware, the route handler, and a global exception handler share one request's scope — the same instance at every layer", async () => {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        const sessionsSeenByHandler: ScopedSession[] = [];

        router.get("/explode", async () => {
            sessionsSeenByHandler.push(await sessionSlot.get());

            throw new ScopeProbeError("scope probe boom");
        });
        router.compile(createTestServiceContainer());

        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        middlewareGlobalRegistry.registerBeforeMiddleware(SessionReadingMiddleware);

        const kernel = createTestHttpKernel(router, middlewareGlobalRegistry, null, {
            serviceContainer: container,
            exceptionHandlers: [{ exceptions: [ScopeProbeError], handler: SessionReadingExceptionHandler }],
        });

        const response = await kernel.handle(createJsonRequestContext("/explode"));

        // The conflict status proves the userland exception handler rendered —
        // the scope observation below happened on the error path, inside the
        // frame, not on some earlier layer.
        expect(response.status).toBe(HttpStatus.CONFLICT);

        expect(sessionsSeenByMiddleware).toHaveLength(1);
        expect(sessionsSeenByHandler).toHaveLength(1);
        expect(sessionsSeenByExceptionHandler).toHaveLength(1);

        const sessionSeenByMiddleware = sessionsSeenByMiddleware[0] as ScopedSession;
        expect(sessionsSeenByHandler[0]).toBe(sessionSeenByMiddleware);
        expect(sessionsSeenByExceptionHandler[0]).toBe(sessionSeenByMiddleware);
    });

    test("sequential requests get fresh scopes — the slot hands each request its own instance", async () => {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        const observedSessions: ScopedSession[] = [];

        router.get("/session", async (context) => {
            observedSessions.push(await sessionSlot.get());
            observedSessions.push(await sessionSlot.get());

            return context.response.json({ ok: true });
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        expect((await kernel.handle(createJsonRequestContext("/session"))).status).toBe(HttpStatus.OK);
        expect((await kernel.handle(createJsonRequestContext("/session"))).status).toBe(HttpStatus.OK);

        expect(observedSessions).toHaveLength(4);
        // Memoised within a request…
        expect(observedSessions[1]).toBe(observedSessions[0] as ScopedSession);
        expect(observedSessions[3]).toBe(observedSessions[2] as ScopedSession);
        // …fresh across requests.
        expect(observedSessions[2]).not.toBe(observedSessions[0] as ScopedSession);
    });

    test("concurrent requests stay isolated — interleaved handlers never observe each other's instance", async () => {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();

        router.get("/staggered", async (context) => {
            const delayMilliseconds = Number(context.request.query.get("delay") ?? "0");

            const firstRead = await sessionSlot.get();
            await waitMilliseconds(delayMilliseconds);
            const secondRead = await sessionSlot.get();

            return context.response.json({ stable: firstRead === secondRead });
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const [firstResponse, secondResponse] = await Promise.all([
            kernel.handle(createJsonRequestContext("/staggered?delay=10")),
            kernel.handle(createJsonRequestContext("/staggered?delay=1")),
        ]);

        // Each request's two reads stayed on its own instance even while the
        // other request's handler interleaved between them.
        expect(await firstResponse.json()).toEqual({ stable: true });
        expect(await secondResponse.json()).toEqual({ stable: true });
    });

    test("an in-frame continuation that outlives the handler fails with the ended-scope error — the streaming validity window", async () => {
        // The SSE-producer shape: async work started inside the request keeps
        // the frame through AsyncLocalStorage propagation, but by the time it
        // runs the kernel's finally has disposed the store. The read must
        // surface the ended-scope explanation, never resolve a fresh
        // instance that silently spans invocations.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let delayedRead: Promise<ScopedSession> | null = null;

        router.get("/deferred", (context) => {
            delayedRead = (async () => {
                await waitMilliseconds(25);

                return sessionSlot.get();
            })();

            return context.response.json({ scheduled: true });
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        expect((await kernel.handle(createJsonRequestContext("/deferred"))).status).toBe(HttpStatus.OK);
        expect(delayedRead).not.toBeNull();

        const thrown = await captureRejection(delayedRead as unknown as Promise<ScopedSession>);

        expect(thrown).toBeInstanceOf(RequestScopeEndedError);
        expect((thrown as RequestScopeEndedError).serviceLabel).toBe("session() / ScopedSession");
        expect((thrown as RequestScopeEndedError).message).toContain("streaming producer");
    });

    test("a detached callback invoked after the response does not inherit the frame — reading fails with the no-active-scope error", async () => {
        // AsyncLocalStorage context follows async execution, not closure
        // creation: a plain function captured during the request but called
        // later from outside runs in the caller's (frameless) context.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedRead: (() => Promise<ScopedSession>) | null = null;

        router.get("/capture", (context) => {
            capturedRead = () => sessionSlot.get();

            return context.response.json({ captured: true });
        });
        router.compile(createTestServiceContainer());

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        expect((await kernel.handle(createJsonRequestContext("/capture"))).status).toBe(HttpStatus.OK);
        expect(capturedRead).not.toBeNull();

        const thrown = await captureRejection((capturedRead as unknown as () => Promise<ScopedSession>)());

        expect(thrown).toBeInstanceOf(NoActiveRequestScopeError);
        expect((thrown as NoActiveRequestScopeError).accessDescription).toBe("session() / ScopedSession");
    });
});
