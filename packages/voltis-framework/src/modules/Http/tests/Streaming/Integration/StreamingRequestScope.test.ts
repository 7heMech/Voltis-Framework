import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { RequestScopedServiceSlot } from "#voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { GarbageCollectionProbe } from "#voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { StoreDisposalRecorder } from "#voltis/modules/Testing/Internal/Container/StoreDisposalRecorder";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import {
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// Producer-failure paths log via log().channel("HTTP") — a global logger
// must exist even in tests that do not install the capturing one.
ensureTestLoggerBootstrapped();

/**
 * Streamed responses and the request scope: a streaming producer is a
 * first-class citizen of the scope its request opened. The engine
 * captures the frame active when the stream is armed and re-enters it
 * around the producer's lazy start, and the kernel keeps the request's
 * store live until the stream settles — so a producer resolves the SAME
 * request-scoped instances the handler did, for the stream's whole life.
 * The scope ends WITH the stream: producer completion, an explicit
 * writer close, a client disconnect, or a producer failure each dispose
 * the store exactly once, and only reads that outlive that settlement
 * fail with the ended-scope error. Requests whose armed stream never
 * leaves the kernel (HEAD discard, error reset) and plain buffered
 * responses keep the immediate at-return disposal.
 */

class ScopedSession
{
    public readonly sessionTag: symbol = Symbol("streaming-session");
}

const sessionSlot = new RequestScopedServiceSlot<ScopedSession>({
    slotKey: "voltis.test.streamingRequestScope.sessionSlot",
    serviceLabel: "session() / ScopedSession",
    bootHint: "was used before the test bound a recipe. Bind one with sessionSlot.bind(...) first.",
});

type ProducerScopeObservation = {
    readonly scopeLive: boolean;
    readonly channel: string | null;
    readonly frameChannelContext: object | null;
    readonly sessionTag: symbol;
};

function createContainerWithScopedSession(): ServiceContainer
{
    const container = createTestServiceContainer();
    container.requestScoped(ScopedSession, ScopedSession);

    return container;
}

type Deferred<ValueType = void> = {
    readonly promise: Promise<ValueType>;
    readonly resolve: (value: ValueType) => void;
};

function deferred<ValueType = void>(): Deferred<ValueType>
{
    let capturedResolve!: (value: ValueType) => void;

    const promise = new Promise<ValueType>((resolve) =>
    {
        capturedResolve = resolve;
    });

    return { promise: promise, resolve: capturedResolve };
}

function waitMilliseconds(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * A request whose streamed response has settled and been read to its
 * end, with the kernel, the container and the response still in hand,
 * beside a `WeakRef` to the session its producer read.
 */
type SettledStreamedRequest = {
    readonly sessionReference: WeakRef<ScopedSession>;
    readonly response: Response;
    readonly kernel: ReturnType<typeof createTestHttpKernel>;
    readonly container: ServiceContainer;
};

/** Streams one request whose producer reads the request's session, and reads the stream to its end. */
async function streamOneRequestReadingItsSession(): Promise<SettledStreamedRequest>
{
    const container = createContainerWithScopedSession();
    sessionSlot.bind(ScopedSession, container);

    const router = new Router();
    const sessionReferences: Array<WeakRef<ScopedSession>> = [];

    router.get("/collectable", (context) =>
    {
        return context.response.eventStream(async (stream) =>
        {
            sessionReferences.push(new WeakRef(await sessionSlot.get()));
            await stream.send({ observed: true });
        }, { heartbeatIntervalMs: 0 });
    });
    router.compile(container);

    const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
        serviceContainer: container,
    });

    const response = await kernel.handle(createRequestContext("/collectable", { method: "GET" }));

    expect(await response.text()).toContain("data: {\"observed\":true}");
    expect(sessionReferences).toHaveLength(1);

    return { sessionReference: sessionReferences[0]!, response: response, kernel: kernel, container: container };
}

/** Answers a throw from the rest of the request with an event stream of its own, which completes. */
class StreamingRecoveryMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        try
        {
            return await next();
        }
        catch (handlerError)
        {
            context.set("recoveredFrom", handlerError);

            return context.response.eventStream(async (stream) =>
            {
                await stream.send({ recovered: true });
            }, { heartbeatIntervalMs: 0 });
        }
    }
}

function requireCapturedStore(capturedStore: RequestScopedInstanceStore | null): RequestScopedInstanceStore
{
    if (capturedStore === null)
    {
        throw new Error("The route handler never ran — no store was captured.");
    }

    return capturedStore;
}

describe("Streamed responses and the request scope (integration)", () =>
{
    beforeEach(() =>
    {
        GlobalServiceSlot.unsealBinds();
        sessionSlot.reset();
    });

    afterEach(() =>
    {
        GlobalServiceSlot.unsealBinds();
        sessionSlot.reset();
    });

    test("an SSE producer resolves the handler's own request-scoped instance inside a live scope, and the store is disposed only once the stream completes", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;
        const handlerContexts: object[] = [];
        const handlerSessionTags: symbol[] = [];
        const producerObservations: ProducerScopeObservation[] = [];

        router.get("/ticker", async (context) =>
        {
            handlerContexts.push(context);
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;
            handlerSessionTags.push((await sessionSlot.get()).sessionTag);

            return context.response.eventStream(async (stream) =>
            {
                const currentFrame = RequestScope.currentFrame();
                const session = await sessionSlot.get();

                producerObservations.push({
                    scopeLive: RequestScope.hasActiveFrame(),
                    channel: currentFrame?.channel ?? null,
                    frameChannelContext: currentFrame?.channelContext ?? null,
                    sessionTag: session.sessionTag,
                });

                await stream.send({ ready: true });
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/ticker", { method: "GET" }));

        // The handler has returned but the stream is pending — the scope
        // must still be live, because the producer has not even started
        // yet (it starts on the first consumer pull).
        expect(response.status).toBe(HttpStatus.OK);
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(false);
        expect(producerObservations).toHaveLength(0);

        const streamedBody = await response.text();

        // Consuming the body ran the producer to completion inside the
        // request's own frame, resolving the SAME per-request instance the
        // handler resolved — and completion settled the scope.
        expect(streamedBody).toContain("data: {\"ready\":true}");
        expect(producerObservations).toHaveLength(1);
        expect(producerObservations[0]!.scopeLive).toBe(true);
        expect(producerObservations[0]!.channel).toBe(RequestScopeChannel.HTTP);
        expect(producerObservations[0]!.frameChannelContext).toBe(handlerContexts[0]!);
        expect(producerObservations[0]!.sessionTag).toBe(handlerSessionTags[0]!);
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
    });

    test("a raw stream() producer shares the request's scope the same way — same instance as the handler, disposal at stream completion", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;
        const handlerSessionTags: symbol[] = [];
        const producerSessionTags: symbol[] = [];

        router.get("/download", async (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;
            handlerSessionTags.push((await sessionSlot.get()).sessionTag);

            return context.response.stream(async (stream) =>
            {
                producerSessionTags.push((await sessionSlot.get()).sessionTag);
                await stream.write("chunk-1");
            }, { contentType: "text/plain" });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/download", { method: "GET" }));

        expect(requireCapturedStore(capturedStore).isDisposed).toBe(false);
        expect(await response.text()).toBe("chunk-1");
        expect(producerSessionTags).toHaveLength(1);
        expect(producerSessionTags[0]!).toBe(handlerSessionTags[0]!);
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
    });

    test("an explicit writer close() settles the scope mid-producer — a scoped read after close fails with the ended-scope error", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;
        const postCloseOutcome = deferred<unknown>();

        router.get("/early-close", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            return context.response.eventStream(async (stream) =>
            {
                await stream.send({ first: true });
                stream.close();

                // close() IS the stream's settlement: the store is disposed
                // synchronously with it, so scoped reads after close fail
                // exactly as they would after any other settlement.
                try
                {
                    await sessionSlot.get();
                    postCloseOutcome.resolve(null);
                }
                catch (thrown)
                {
                    postCloseOutcome.resolve(thrown);
                }
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/early-close", { method: "GET" }));

        expect(await response.text()).toContain("data: {\"first\":true}");

        const thrownAfterClose = await postCloseOutcome.promise;

        expect(thrownAfterClose).toBeInstanceOf(RequestScopeEndedError);
        expect((thrownAfterClose as RequestScopeEndedError).message).toContain("work that outlived the request");
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
    });

    test("a client disconnect (consumer cancel) settles the scope — the producer's next scoped read fails with the ended-scope error", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;
        const postDisconnectOutcome = deferred<unknown>();

        router.get("/live-feed", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            return context.response.eventStream(async (stream) =>
            {
                await stream.send({ tick: 1 });

                // Wide enough for the test body to cancel the reader first;
                // the scoped read below then observes the settled scope.
                await waitMilliseconds(30);

                try
                {
                    await sessionSlot.get();
                    postDisconnectOutcome.resolve(null);
                }
                catch (thrown)
                {
                    postDisconnectOutcome.resolve(thrown);
                }
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/live-feed", { method: "GET" }));
        const reader = response.body!.getReader();

        const firstRead = await reader.read();
        expect(firstRead.done).toBe(false);

        // Bun's guaranteed client-disconnect path: cancelling the response
        // body cancels the framework stream, which settles the request.
        await reader.cancel();
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);

        const thrownAfterDisconnect = await postDisconnectOutcome.promise;

        expect(thrownAfterDisconnect).toBeInstanceOf(RequestScopeEndedError);
        expect((thrownAfterDisconnect as RequestScopeEndedError).serviceLabel).toBe("session() / ScopedSession");
    });

    test("a producer failure settles the scope — the store is disposed once the stream errors", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;

        router.get("/flaky", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            return context.response.eventStream(async (stream) =>
            {
                await stream.send({ tick: 1 });
                throw new Error("Producer exploded mid-stream.");
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        // Capture the engine's single error-level log entry so the failure
        // stays observable to this test without polluting the runner output.
        const { restore: restoreLogger } = installCapturingLogger();

        try
        {
            const response = await kernel.handle(createRequestContext("/flaky", { method: "GET" }));

            expect(requireCapturedStore(capturedStore).isDisposed).toBe(false);

            // Truncation is detectable: the errored stream rejects the read.
            await expect(response.text()).rejects.toThrow("Producer exploded mid-stream.");
            expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
        }
        finally
        {
            restoreLogger();
        }
    });

    test("a relayed source participates identically — the scope settles when the relay ends", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;

        router.get("/relay", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            const upstreamSource = new ReadableStream<string>({
                start: function(controller: ReadableStreamDefaultController<string>): void
                {
                    controller.enqueue("relayed-payload");
                    controller.close();
                },
            });

            return context.response.stream(upstreamSource);
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/relay", { method: "GET" }));

        expect(requireCapturedStore(capturedStore).isDisposed).toBe(false);
        expect(await response.text()).toBe("relayed-payload");
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
    });

    test("a HEAD request discards the armed stream and disposes the store immediately — the producer never runs, so nothing defers", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;
        let producerRan = false;

        router.get("/events", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            return context.response.eventStream(async (stream) =>
            {
                producerRan = true;
                await stream.send({ never: "delivered" });
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/events", { method: "HEAD" }));

        // The kernel's HEAD branch discarded the armed stream before the
        // scope settled, so there is no pending stream to defer to — the
        // store is disposed at return, exactly like a buffered response.
        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.text()).toBe("");
        expect(producerRan).toBe(false);
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
    });

    test("a handler that arms a stream but then throws still disposes the store at return — the error reset discards the pending stream", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;
        let producerRan = false;

        router.get("/armed-then-boom", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            context.response.eventStream(async () =>
            {
                producerRan = true;
            }, { heartbeatIntervalMs: 0 });

            throw new Error("handler failed after arming the stream");
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        // Capture the exception pipeline's error log entry so the deliberate
        // failure stays out of the runner output.
        const { restore: restoreLogger } = installCapturingLogger();

        try
        {
            const response = await kernel.handle(createRequestContext("/armed-then-boom", { method: "GET" }));

            // The error render replaced the streamed body with a buffered
            // 500, so the scope settled at return — a disposal listener on
            // the discarded stream would never have fired.
            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(producerRan).toBe(false);
            expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
        }
        finally
        {
            restoreLogger();
        }
    });

    test("concurrent streamed requests stay isolated — each producer resolves its own request's instance while both streams are in flight", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        type StreamScopeObservation = {
            handlerTag?: symbol;
            producerTag?: symbol;
            scopeLiveInProducer?: boolean;
        };

        const router = new Router();
        const observationsByStream = new Map<string, StreamScopeObservation>();

        router.get("/feed", async (context) =>
        {
            const streamName = String(context.request.query.get("stream"));
            const observation: StreamScopeObservation = {};
            observationsByStream.set(streamName, observation);

            observation.handlerTag = (await sessionSlot.get()).sessionTag;

            return context.response.eventStream(async (stream) =>
            {
                await stream.send({ tick: 1 });

                // Yield long enough for the OTHER stream's producer to run
                // between this producer's two scoped reads — the interleaving
                // that would surface any cross-stream frame bleed.
                await waitMilliseconds(15);

                observation.producerTag = (await sessionSlot.get()).sessionTag;
                observation.scopeLiveInProducer = RequestScope.hasActiveFrame();

                await stream.send({ tick: 2 });
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const [alphaResponse, betaResponse] = await Promise.all([
            kernel.handle(createRequestContext("/feed?stream=alpha", { method: "GET" })),
            kernel.handle(createRequestContext("/feed?stream=beta", { method: "GET" })),
        ]);

        await Promise.all([alphaResponse.text(), betaResponse.text()]);

        const alphaObservation = observationsByStream.get("alpha");
        const betaObservation = observationsByStream.get("beta");

        if (alphaObservation === undefined || betaObservation === undefined)
        {
            throw new Error("Both streamed requests must have recorded observations.");
        }

        // Each producer stayed on its own request's instance across the
        // interleaving, inside a live scope — and the two requests never
        // shared one.
        expect(alphaObservation.scopeLiveInProducer).toBe(true);
        expect(betaObservation.scopeLiveInProducer).toBe(true);
        expect(alphaObservation.producerTag).toBe(alphaObservation.handlerTag as unknown as symbol);
        expect(betaObservation.producerTag).toBe(betaObservation.handlerTag as unknown as symbol);
        expect(alphaObservation.handlerTag).not.toBe(betaObservation.handlerTag as unknown as symbol);
    });

    test("the deferred disposal fires exactly once, as completed — never zero, never doubled with the immediate branch", async () =>
    {
        // isDisposed pins the state but dispose() is idempotent, so state
        // alone would mask a regression where the kernel both disposes in
        // its finally AND registers the settlement listener. Counting the
        // calls is the only way to tell one settlement from two.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const recorder = new StoreDisposalRecorder(container);
        const router = new Router();

        router.get("/counted", (context) =>
        {
            return context.response.eventStream(async (stream) =>
            {
                await sessionSlot.get();
                await stream.send({ counted: true });
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/counted", { method: "GET" }));

        // The handler returned with the stream pending: the kernel must have
        // taken the deferred branch, so no disposal has happened yet.
        expect(recorder.storesCreated).toBe(1);
        expect(recorder.disposeCallCount).toBe(0);

        await response.text();

        // The producer completed, so the stream's settlement reports the
        // request completed.
        expect(recorder.disposeCallCount).toBe(1);
        expect(recorder.disposedOutcomes).toEqual([{ outcome: "completed" }]);
    });

    test("settled streams leave their request-scoped instances collectable — no framework reference outlives a disposed store", async () =>
    {
        // The leak-relevant invariant behind dispose-at-settlement: the
        // request's scoped instances are held ONLY through the request's
        // store, so once the stream settles and dispose() clears it,
        // nothing framework-side — the frame the engine captured, the
        // broker's release listeners, the kernel, the container or the
        // response still in hand — may retain them. The last three are
        // held through the collections below, and each session is
        // observed through a WeakRef alone: a session that survives them
        // is held by the streamed path, and per-request memory would
        // accumulate for the life of the server.
        //
        // The requests repeat and every one but the last is asked about,
        // since the runtime may still hold what the most recent request
        // touched; a reference the streamed path kept to each request's
        // state would hold every one of them.
        const settledRequests: SettledStreamedRequest[] = [];

        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(async () =>
        {
            const settledRequest = await streamOneRequestReadingItsSession();

            settledRequests.push(settledRequest);

            return settledRequest.sessionReference;
        });

        expect(stillHeld).toEqual([]);

        // Read after the collections, so each of them ran with all three still held.
        for (const settledRequest of settledRequests)
        {
            expect(settledRequest.response.status).toBe(HttpStatus.OK);
            expect(settledRequest.kernel).toBeDefined();
            expect(settledRequest.container).toBeDefined();
        }
    }, 15_000);

    test("a buffered response keeps the immediate at-return disposal — deferral is only for pending streams", async () =>
    {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const router = new Router();
        let capturedStore: RequestScopedInstanceStore | null = null;

        router.get("/plain", (context) =>
        {
            capturedStore = RequestScope.requireFrame().requestScopedInstanceStore;

            return context.response.json({ buffered: true });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const response = await kernel.handle(createRequestContext("/plain", { method: "GET" }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(requireCapturedStore(capturedStore).isDisposed).toBe(true);
    });

    test("a producer failure after the headers were sent ends the request failed with producer-failed", async () =>
    {
        const container = createContainerWithScopedSession();
        const recorder = new StoreDisposalRecorder(container);
        const router = new Router();

        router.get("/flaky", (context) =>
        {
            return context.response.eventStream(async (stream) =>
            {
                await stream.send({ tick: 1 });
                throw new Error("Producer exploded mid-stream.");
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
        });

        const { restore: restoreLogger } = installCapturingLogger();

        try
        {
            const response = await kernel.handle(createRequestContext("/flaky", { method: "GET" }));

            await expect(response.text()).rejects.toThrow("Producer exploded mid-stream.");
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "producer-failed" }]);
        }
        finally
        {
            restoreLogger();
        }
    });

    test("a failure recorded before the stream settles wins: a throw a middleware answered with a stream ends the request threw, though the stream completed", async () =>
    {
        const container = createContainerWithScopedSession();
        const recorder = new StoreDisposalRecorder(container);
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry().registerBeforeMiddleware(StreamingRecoveryMiddleware);

        const handlerFailure = new Error("handler blew up");

        router.get("/recovered", () =>
        {
            throw handlerFailure;
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, middlewareGlobalRegistry, null, {
            serviceContainer: container,
        });

        const context = createRequestContext("/recovered", { method: "GET" });
        const response = await kernel.handle(context);

        expect(await response.text()).toContain("data: {\"recovered\":true}");
        expect(context.get<unknown>("recoveredFrom")).toBe(handlerFailure);
        expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });
});
