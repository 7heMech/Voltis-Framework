import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CaptiveDependencyError } from "@voltis/modules/Container/Errors/CaptiveDependencyError";
import { CaptiveResolutionError } from "@voltis/modules/Container/Errors/CaptiveResolutionError";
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
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

/**
 * The HTTP kernel's request scope: one frame per request, carrying that
 * request's Context and the kernel's own per-request store, spanning
 * global middleware, plain route closures, and the global exception
 * layer. Also pins the two deferred-callback contracts that bound a
 * buffered request's scope: an in-frame continuation that outlives the
 * response fails with the ended-scope error, and a detached closure
 * invoked later fails with the no-active-scope error. (Streamed
 * responses settle later — their scope lives until the stream ends,
 * pinned in the Streaming integration suite.)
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

let sessionsInjectedIntoMiddleware: ScopedSession[] = [];

class SessionInjectingMiddleware extends Middleware
{
    public constructor(private readonly session: ScopedSession)
    {
        super();
    }

    public override async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        sessionsInjectedIntoMiddleware.push(this.session);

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
        sessionsInjectedIntoMiddleware = [];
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

    test("middleware constructor injection shares the request's instances — global stack, route stack, and the handler's facade read agree", async () => {
        // Middleware is a full participant in the request scope: both the
        // global and route-level stacks resolve through the kernel's store,
        // so a middleware's constructor-injected request-scoped dependency
        // IS the instance the handler's facade read returns.
        const container = createTestServiceContainerWith({
            classMetadataEntries: [
                createTestClassMetadata({
                    className: "SessionInjectingMiddleware",
                    constructorParameters: [
                        createTestParameterMetadata({ name: "session", declaredTypeName: "ScopedSession" }),
                    ],
                }),
            ],
        });
        container.requestScoped("ScopedSession", ScopedSession);
        sessionSlot.bind("ScopedSession", container);

        const router = new Router();
        const sessionsSeenByHandler: ScopedSession[] = [];

        router.get("/injected", async (context) => {
            sessionsSeenByHandler.push(await sessionSlot.get());

            return context.response.json({ ok: true });
        }).middleware(SessionInjectingMiddleware);
        // Compile against the SAME container: the router's own middleware
        // resolver comes from compile(), and the route-level stack must see
        // the metadata and bindings the global stack sees.
        router.compile(container);

        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        middlewareGlobalRegistry.registerBeforeMiddleware(SessionInjectingMiddleware);

        const kernel = createTestHttpKernel(router, middlewareGlobalRegistry, null, {
            serviceContainer: container,
        });

        expect((await kernel.handle(createJsonRequestContext("/injected"))).status).toBe(HttpStatus.OK);

        // The global stack and the route stack each constructed the
        // middleware once, and both constructions received the SAME
        // per-request instance the handler's facade read resolves.
        expect(sessionsInjectedIntoMiddleware).toHaveLength(2);

        const injectedSession = sessionsInjectedIntoMiddleware[0] as ScopedSession;
        expect(sessionsInjectedIntoMiddleware[1]).toBe(injectedSession);
        expect(sessionsSeenByHandler[0]).toBe(injectedSession);

        // A second request re-injects fresh instances — the sharing is
        // per request, never per process.
        expect((await kernel.handle(createJsonRequestContext("/injected"))).status).toBe(HttpStatus.OK);
        expect(sessionsInjectedIntoMiddleware).toHaveLength(4);
        expect(sessionsInjectedIntoMiddleware[2]).not.toBe(injectedSession);
    });

    test("a middleware class registered as a singleton is refused its request-scoped dependency — at boot, and on every request dispatched anyway", async () => {
        // Regression: a singleton-registered middleware was constructed
        // once, so the request-scoped dependency it received on its FIRST
        // construction was served to every request after — the
        // cross-request sharing the scope exists to prevent. Graph
        // validation now refuses the registration at boot, and a kernel
        // that skips validation is refused at resolution instead: no
        // middleware instance ever forms, so none can be shared.
        // Unregistered (per-dispatch) construction is the correct
        // default, proven by the sibling test above.
        const container = createTestServiceContainerWith({
            classMetadataEntries: [
                createTestClassMetadata({
                    className: "SessionInjectingMiddleware",
                    constructorParameters: [
                        createTestParameterMetadata({ name: "session", declaredTypeName: "ScopedSession" }),
                    ],
                }),
            ],
        });
        container.requestScoped("ScopedSession", ScopedSession);
        container.singleton(SessionInjectingMiddleware, SessionInjectingMiddleware);

        expect(() => container.validateGraph()).toThrow(CaptiveDependencyError);

        const router = new Router();

        router.get("/frozen", (context) => context.response.json({ ok: true }));
        router.compile(container);

        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        middlewareGlobalRegistry.registerBeforeMiddleware(SessionInjectingMiddleware);

        const kernel = createTestHttpKernel(router, middlewareGlobalRegistry, null, {
            serviceContainer: container,
        });

        expect((await kernel.handle(createJsonRequestContext("/frozen"))).status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        expect((await kernel.handle(createJsonRequestContext("/frozen"))).status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        expect(sessionsInjectedIntoMiddleware).toHaveLength(0);

        // The 500s above are the resolution-time refusal: the same
        // resolution the kernel makes, made directly, names it.
        const directResolution = await captureRejection(
            container.resolve(SessionInjectingMiddleware, container.createRequestScopedInstanceStore())
        );

        expect(directResolution).toBeInstanceOf(CaptiveResolutionError);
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

    test("concurrent requests stay isolated — interleaved handlers hold distinct instances and never observe each other's", async () => {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        const firstReadsByRequest = new Map<string, ScopedSession>();

        router.get("/staggered", async (context) => {
            const delayMilliseconds = Number(context.request.query.get("delay") ?? "0");

            const firstRead = await sessionSlot.get();
            firstReadsByRequest.set(String(delayMilliseconds), firstRead);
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

        // The isolation half, by identity: the two concurrent requests
        // resolved DISTINCT instances. A frame leak that ran request B
        // wholly under request A's scope would leave both bodies reporting
        // stable while sharing ONE session — green above, caught here.
        const slowRequestRead = firstReadsByRequest.get("10");
        const fastRequestRead = firstReadsByRequest.get("1");

        expect(slowRequestRead).toBeInstanceOf(ScopedSession);
        expect(fastRequestRead).toBeInstanceOf(ScopedSession);
        expect(slowRequestRead).not.toBe(fastRequestRead);
    });

    test("an in-frame continuation that outlives a buffered request fails with the ended-scope error — the scope settles with the response", async () => {
        // The fire-and-forget shape: async work started inside the request
        // keeps the frame through AsyncLocalStorage propagation, but for a
        // buffered response the kernel disposes the store as the handler
        // returns. The read must surface the ended-scope explanation, never
        // resolve a fresh instance that silently spans invocations. (A
        // streaming producer is NOT this shape — its scope lives until the
        // stream settles, pinned in StreamingRequestScope.test.ts.)
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let delayedRead: Promise<ScopedSession> | null = null;
        const livenessObservedAfterHandle: Array<{ framePresent: boolean; scopeLive: boolean }> = [];

        router.get("/deferred", (context) => {
            delayedRead = (async () => {
                await waitMilliseconds(25);

                livenessObservedAfterHandle.push({
                    framePresent: RequestScope.currentFrame() !== null,
                    scopeLive: RequestScope.hasActiveFrame(),
                });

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
        expect((thrown as RequestScopeEndedError).message).toContain("work that outlived the request");

        // The continuation still inherits the frame, but the liveness read
        // reports the scope as over — the distinction hybrid consumers
        // branch on.
        expect(livenessObservedAfterHandle).toEqual([{ framePresent: true, scopeLive: false }]);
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
