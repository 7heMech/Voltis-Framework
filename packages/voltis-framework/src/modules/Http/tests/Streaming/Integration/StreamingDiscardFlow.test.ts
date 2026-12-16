import { beforeEach, describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { StreamedResponseBody } from "#voltis/modules/Http/Streaming/StreamedResponseBody";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import {
    flushTestLogger,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";

/**
 * The framework-discard and error paths for streamed responses through the
 * full HTTP kernel: HEAD body stripping, 304 conversion, a handler that
 * throws after arming a stream, and the quiet-abort short-circuit for
 * handlers that unwind because the client disconnected.
 *
 * The load-bearing distinction throughout: a FRAMEWORK discard (HEAD, 304,
 * error-path reset) cancels a pending stream with the identity-compared
 * discard sentinel and must NOT abort the request's composite signal — a
 * discard is not a client disconnect. Consumer-side cancellation (owned by
 * the unit tier) is the only cancel path that aborts.
 */

// A relayed upstream source that records how the framework treats it: any
// pull (the relay loop started) and every cancellation reason it receives.
type RecordingSource = {
    readonly stream: ReadableStream<Uint8Array>;
    readonly cancelReasons: unknown[];
    readonly wasPulled: () => boolean;
};

function createRecordingSource(): RecordingSource
{
    const cancelReasons: unknown[] = [];
    const encoder = new TextEncoder();
    let pulled = false;

    const stream = new ReadableStream<Uint8Array>({
        pull: (controller: ReadableStreamDefaultController<Uint8Array>): void =>
        {
            pulled = true;
            controller.enqueue(encoder.encode("relayed-chunk"));
            controller.close();
        },
        cancel: (reason: unknown): void =>
        {
            cancelReasons.push(reason);
        },
    }, {
        // highWaterMark 0 suppresses the spec's eager prefill pull() at
        // construction, so `wasPulled` means "a consumer actually read from
        // this source" — the observable the relay assertions rely on.
        highWaterMark: 0,
    });

    return {
        stream: stream,
        cancelReasons: cancelReasons,
        wasPulled: (): boolean => pulled,
    };
}

// Builds a kernel-ready Context with a test-owned abort broker threaded in,
// so tests can observe (and drive) the composite request signal the stream
// machinery shares with `context.request.signal`.
function createBrokeredContext(path: string, broker: RequestAbortBroker, init: RequestInit = {}): Context
{
    return testContext(new Request(`https://voltis.test${path}`, init), { abortBroker: broker });
}

function createBrokeredJsonContext(path: string, broker: RequestAbortBroker): Context
{
    return createBrokeredContext(path, broker, {
        method: "GET",
        headers: { "Accept": "application/json" },
    });
}

// A userland global exception handler that records its invocations and
// renders a distinctive body — if the kernel dispatches to it, the response
// is unmistakably the handler's, so "dispatch was skipped" is a hard pin.
class RecordingGlobalHandler extends HttpExceptionHandler
{
    public static reportCount: number = 0;
    public static renderCount: number = 0;

    public static reset(): void
    {
        RecordingGlobalHandler.reportCount = 0;
        RecordingGlobalHandler.renderCount = 0;
    }

    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        RecordingGlobalHandler.reportCount += 1;
        return ExceptionReport.info("Recording global handler reported.");
    }

    public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
    {
        RecordingGlobalHandler.renderCount += 1;
        return context.response.json(
            { code: "recorded_by_global_handler" },
            HttpStatus.INTERNAL_SERVER_ERROR
        );
    }
}

// A global before-middleware that records invocation — pins that the
// dispatch entry short-circuit skips the middleware stack, not just the
// route handler.
class ProbeMiddleware extends Middleware
{
    public static invocationCount: number = 0;

    public static reset(): void
    {
        ProbeMiddleware.invocationCount = 0;
    }

    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        ProbeMiddleware.invocationCount += 1;
        return next();
    }
}

// An ordinary (non-abort-class) error a handler throws while the signal
// happens to be aborted — the case the short-circuit must NOT swallow.
class OrdinaryHandlerError extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "OrdinaryHandlerError";
    }
}

function buildKernelWithRecordingHandler(router: Router)
{
    const mappings: ExceptionHandlerMapping[] = [
        { exceptions: [DOMException], handler: RecordingGlobalHandler },
        { exceptions: [OrdinaryHandlerError], handler: RecordingGlobalHandler },
    ];

    const serviceContainer = createTestServiceContainer();
    serviceContainer.registerFrameworkSingleton(
        RecordingGlobalHandler as never,
        new RecordingGlobalHandler()
    );

    return createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
        exceptionHandlers: mappings,
        serviceContainer: serviceContainer,
    });
}

describe("Streamed-body discard flow through the HTTP kernel (integration)", () =>
{
    describe("HEAD requests to streaming routes", () =>
    {
        test("a HEAD request returns 200 with an empty body and the lazy producer never runs", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            let producerRan = false;

            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/download", (context) =>
            {
                return context.response.stream(async (stream) =>
                {
                    producerRan = true;
                    await stream.write("never-sent");
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/download", broker, { method: "HEAD" }));

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.text()).toBe("");
            // Lazy-producer contract: a discarded body runs no user code.
            expect(producerRan).toBe(false);
            // A framework discard is not a client disconnect.
            expect(broker.isAborted).toBe(false);
        });

        test("a HEAD request to a relay-streaming route cancels the relayed source with the discard sentinel (by identity), not a disconnect abort", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const relaySource = createRecordingSource();

            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/relay", (context) =>
            {
                return context.response.stream(relaySource.stream);
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/relay", broker, { method: "HEAD" }));

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.text()).toBe("");
            // The relay loop never started — the source was never pulled.
            expect(relaySource.wasPulled()).toBe(false);
            // The source was cancelled exactly once, with the sentinel ITSELF
            // (identity comparison, not just any AbortError-shaped reason).
            expect(relaySource.cancelReasons).toHaveLength(1);
            expect(relaySource.cancelReasons[0]).toBe(StreamedResponseBody.bodyDiscardedReason);
            expect(broker.isAborted).toBe(false);
        });
    });

    describe("304 Not Modified conversion over an armed stream", () =>
    {
        test("convertToNotModified discards the armed stream: 304 with an empty body, the producer never runs, and the request signal is not aborted", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            let producerRan = false;

            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/resource", (context) =>
            {
                context.response.etag("v1");

                context.response.stream(async (stream) =>
                {
                    producerRan = true;
                    await stream.write("fresh representation");
                });

                context.response.isNotModified(context.request, { convertToNotModified: true });

                return context.response;
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/resource", broker, {
                method: "GET",
                headers: { "If-None-Match": "\"v1\"" },
            }));

            expect(response.status).toBe(HttpStatus.NOT_MODIFIED);
            expect(await response.text()).toBe("");
            // 304 strips representation metadata; the validator survives.
            expect(response.headers.get("Content-Type")).toBeNull();
            expect(response.headers.get("ETag")).toBe("\"v1\"");
            expect(producerRan).toBe(false);
            expect(broker.isAborted).toBe(false);
        });
    });

    describe("a handler that arms a stream and then throws", () =>
    {
        test("the kernel renders the negotiated JSON 500, the error-path reset cancels the armed stream with the discard sentinel, and exactly one log entry is written (the exception pipeline's, never the engine's)", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const relaySource = createRecordingSource();

            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/boom", (context) =>
            {
                context.response.stream(relaySource.stream);
                throw new Error("Handler exploded after arming the stream.");
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

            try
            {
                const response = await httpKernel.handle(createBrokeredJsonContext("/boom", broker));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.json()).toEqual({
                    code: "internal_server_error",
                    message: "500 Internal Server Error",
                });

                // reset() routed the armed stream through the discard path.
                expect(relaySource.cancelReasons).toHaveLength(1);
                expect(relaySource.cancelReasons[0]).toBe(StreamedResponseBody.bodyDiscardedReason);
                expect(broker.isAborted).toBe(false);

                // Single-log rule: one HTTP-channel entry from the exception
                // pipeline. The stream engine must not also log — its producer
                // never ran, so there was no mid-stream failure to report.
                const httpRecords = capturingTransport.records().filter((record) => record.channel === "HTTP");
                expect(httpRecords).toHaveLength(1);
                expect(httpRecords[0]!.level).toBe(LogLevel.ERROR);
                expect(httpRecords[0]!.message).toContain("Unhandled exception");

                const engineRecords = capturingTransport.records().filter(
                    (record) => record.message.includes("Streamed response producer")
                );
                expect(engineRecords).toHaveLength(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });

    describe("the quiet-abort short-circuit for client-disconnect unwinds", () =>
    {
        beforeEach(() =>
        {
            RecordingGlobalHandler.reset();
        });

        test("a handler throwing the aborted signal's own reason short-circuits: empty 500, one debug-level log, and userland exception handlers are never invoked", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithRecordingHandler(router);

            router.get("/abandoned", (context) =>
            {
                broker.abortForClientDisconnect();
                throw context.request.signal.reason;
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            // The capturing logger boots at INFO — drop to DEBUG so the
            // quiet-abort record (deliberately debug-level) is observable.
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/abandoned", broker, { method: "GET" }));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                // Empty 500 — nobody is listening; had dispatch run, the
                // recording handler's distinctive JSON body would be here.
                expect(await response.text()).toBe("");
                expect(RecordingGlobalHandler.reportCount).toBe(0);
                expect(RecordingGlobalHandler.renderCount).toBe(0);

                const quietAbortRecords = capturingTransport.records().filter(
                    (record) => record.channel === "HTTP"
                        && record.level === LogLevel.DEBUG
                        && record.message.includes("Client disconnected mid-request")
                );
                expect(quietAbortRecords).toHaveLength(1);

                // Debug, never a noisy error-level 500.
                const errorRecords = capturingTransport.records().filter(
                    (record) => record.level === LogLevel.ERROR
                );
                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("a handler throwing a fresh AbortError-named DOMException while the signal is aborted also short-circuits", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithRecordingHandler(router);

            router.get("/abandoned-fresh", () =>
            {
                broker.abortForClientDisconnect();
                // Not the signal's reason instance — a fresh abort-class error,
                // e.g. what an upstream client library throws on cancellation.
                throw new DOMException("The operation was aborted.", "AbortError");
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/abandoned-fresh", broker, { method: "GET" }));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.text()).toBe("");
                expect(RecordingGlobalHandler.reportCount).toBe(0);
                expect(RecordingGlobalHandler.renderCount).toBe(0);

                const quietAbortRecords = capturingTransport.records().filter(
                    (record) => record.level === LogLevel.DEBUG
                        && record.message.includes("Client disconnected mid-request")
                );
                expect(quietAbortRecords).toHaveLength(1);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("an AbortError-named DOMException thrown while the signal is NOT aborted takes the normal dispatch path — abort-class shape alone is never treated as a disconnect", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithRecordingHandler(router);

            router.get("/spurious-abort", () =>
            {
                // The request signal has NOT fired — an AbortError alone
                // (a handler's own misused AbortController, an upstream
                // timeout library) is an application failure, not the
                // unwind of a client disconnect. The short-circuit needs
                // BOTH the fired signal and the abort-class error.
                throw new DOMException("aborted", "AbortError");
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            // DEBUG level so the zero-record assertion below can only mean
            // the quiet-abort branch did not run — not that its debug
            // record was filtered out by the level.
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredJsonContext("/spurious-abort", broker));
                await flushTestLogger();

                // Fixture sanity: the composite signal really never fired.
                expect(broker.isAborted).toBe(false);

                // Dispatch ran: the recording handler reported and rendered
                // its distinctive body — nothing was quietly swallowed.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.json()).toEqual({ code: "recorded_by_global_handler" });
                expect(RecordingGlobalHandler.reportCount).toBe(1);
                expect(RecordingGlobalHandler.renderCount).toBe(1);

                const quietAbortRecords = capturingTransport.records().filter(
                    (record) => record.message.includes("Client disconnected mid-request")
                );
                expect(quietAbortRecords).toHaveLength(0);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("an ordinary error thrown while the signal is aborted still takes the normal path WITH handler dispatch — the short-circuit must not swallow real failures", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithRecordingHandler(router);

            router.get("/real-failure", () =>
            {
                broker.abortForClientDisconnect();
                throw new OrdinaryHandlerError("A genuine bug, not the disconnect unwind.");
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

            try
            {
                const response = await httpKernel.handle(createBrokeredJsonContext("/real-failure", broker));
                await flushTestLogger();

                // The recording handler ran and rendered its distinctive body —
                // dispatch happened despite the aborted signal.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.json()).toEqual({ code: "recorded_by_global_handler" });
                expect(RecordingGlobalHandler.reportCount).toBe(1);
                expect(RecordingGlobalHandler.renderCount).toBe(1);

                const quietAbortRecords = capturingTransport.records().filter(
                    (record) => record.message.includes("Client disconnected mid-request")
                );
                expect(quietAbortRecords).toHaveLength(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });

    describe("the already-aborted-at-dispatch short-circuit", () =>
    {
        // A request can arrive with its signal already fired (the client
        // vanished between accept and dispatch). The kernel answers it
        // before the forwarded-header policy, routing, middleware, or the
        // handler run — nobody can receive the response. Best-effort by
        // nature: a disconnect racing dispatch is covered by the
        // quiet-abort catch cases above, not by this entry check.

        beforeEach(() =>
        {
            ProbeMiddleware.reset();
        });

        test("a request whose signal is already aborted at dispatch gets an empty 500 and neither middleware nor the handler ever runs", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            broker.abortForClientDisconnect();

            let handlerRan = false;
            const router = new Router();
            const middlewareRegistry = new MiddlewareGlobalRegistry();
            middlewareRegistry.registerBeforeMiddleware(ProbeMiddleware);
            const httpKernel = createTestHttpKernel(router, middlewareRegistry);

            router.get("/dead-on-arrival", (context) =>
            {
                handlerRan = true;
                return context.response.json({ reached: true });
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/dead-on-arrival", broker, { method: "GET" }));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.text()).toBe("");
                expect(handlerRan).toBe(false);
                expect(ProbeMiddleware.invocationCount).toBe(0);

                // Pinned to THIS branch's message — distinct from the
                // mid-request quiet-abort record asserted above.
                const entryRecords = capturingTransport.records().filter(
                    (record) => record.channel === "HTTP"
                        && record.level === LogLevel.DEBUG
                        && record.message.includes("already aborted at dispatch")
                );
                expect(entryRecords).toHaveLength(1);

                const errorRecords = capturingTransport.records().filter(
                    (record) => record.level === LogLevel.ERROR
                );
                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("a live request through the same kernel takes the full path — middleware and handler both run, and no entry record is logged", async () =>
        {
            const broker = RequestAbortBroker.standalone();

            let handlerRan = false;
            const router = new Router();
            const middlewareRegistry = new MiddlewareGlobalRegistry();
            middlewareRegistry.registerBeforeMiddleware(ProbeMiddleware);
            const httpKernel = createTestHttpKernel(router, middlewareRegistry);

            router.get("/alive", (context) =>
            {
                handlerRan = true;
                return context.response.json({ reached: true });
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            // DEBUG so an absent entry record can only mean the branch did
            // not run — not that its record was filtered out by the level.
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/alive", broker, { method: "GET" }));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.OK);
                expect(await response.json()).toEqual({ reached: true });
                expect(handlerRan).toBe(true);
                expect(ProbeMiddleware.invocationCount).toBe(1);

                const entryRecords = capturingTransport.records().filter(
                    (record) => record.message.includes("already aborted at dispatch")
                );
                expect(entryRecords).toHaveLength(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });
});
