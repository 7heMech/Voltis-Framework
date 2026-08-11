import { beforeEach, describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import {
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";

/**
 * The HTTP kernel's quiet-abort suppression, seen from the graceful-shutdown
 * side: when a handler unwinds because the server is draining, the layered
 * exception dispatch is skipped and a single DEBUG record is written. The
 * response depends on who is still listening — a drained request's socket is
 * live, so the caller gets an empty 503 with the same Retry-After hint the
 * drain guard gives new arrivals; a disconnected client left nobody to read
 * anything, so that placeholder stays an empty 500.
 *
 * The behaviour under test is narrow and easy to get subtly wrong: the
 * suppression itself is shared with the client-disconnect case, and the two
 * causes diverge in debug wording AND response status. So every case here
 * pins which of the two messages was emitted and which status was answered —
 * a chooser stuck on either branch would otherwise pass half this file.
 *
 * The chooser is an IDENTITY check against `RequestAbortBroker.serverShutdownReason`
 * on the SIGNAL's reason, never on the shape of the thrown error, which is what
 * the mixed cases at the bottom of the file exist to pin.
 */

const SHUTDOWN_SUPPRESSION_MESSAGE = "Server shutting down mid-request — handler unwound; answering 503 and suppressing error dispatch.";
const CLIENT_SUPPRESSION_MESSAGE = "Client disconnected mid-request — handler unwound; suppressing error dispatch.";

// A userland global exception handler that records its invocations and renders
// a distinctive body. If the kernel dispatches to it the response is
// unmistakably the handler's, so "dispatch was skipped" is a hard pin rather
// than an inference from an empty body.
class ShutdownProbeGlobalHandler extends HttpExceptionHandler
{
    public static readonly displayName: string = "ShutdownProbeGlobalHandler";

    public static reportCount: number = 0;
    public static renderCount: number = 0;

    public static reset(): void
    {
        ShutdownProbeGlobalHandler.reportCount = 0;
        ShutdownProbeGlobalHandler.renderCount = 0;
    }

    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        ShutdownProbeGlobalHandler.reportCount += 1;
        return ExceptionReport.suppress();
    }

    public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
    {
        ShutdownProbeGlobalHandler.renderCount += 1;

        return context.response.json(
            { code: "dispatched_to_global_handler" },
            HttpStatus.INTERNAL_SERVER_ERROR
        );
    }
}

// An ordinary (non-abort-class) failure a handler raises while the drain is
// already under way — the case the suppression must NOT swallow.
class OrdinaryHandlerError extends Error
{
    public static readonly displayName: string = "OrdinaryHandlerError";

    public constructor(message: string)
    {
        super(message);
        this.name = "OrdinaryHandlerError";
    }
}

/**
 * A kernel wired to the probe handler for both the abort-class and ordinary
 * error families, so any dispatch that DOES happen is observable.
 */
function buildKernelWithProbeHandler(router: Router)
{
    const mappings: ExceptionHandlerMapping[] = [
        { exceptions: [DOMException], handler: ShutdownProbeGlobalHandler },
        { exceptions: [OrdinaryHandlerError], handler: ShutdownProbeGlobalHandler },
    ];

    const serviceContainer = createTestServiceContainer();
    serviceContainer.registerFrameworkSingleton(
        ShutdownProbeGlobalHandler as never,
        new ShutdownProbeGlobalHandler()
    );

    return createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
        exceptionHandlers: mappings,
        serviceContainer: serviceContainer,
    });
}

/** A kernel-ready Context whose composite abort signal the test drives directly. */
function createBrokeredContext(path: string, broker: RequestAbortBroker): Context
{
    return testContext(new Request(`https://voltis.test${path}`, { method: "GET" }), { abortBroker: broker });
}

/** As above, but as an API client, so any dispatched render is asserted as JSON. */
function createBrokeredJsonContext(path: string, broker: RequestAbortBroker): Context
{
    return testContext(
        new Request(`https://voltis.test${path}`, { method: "GET", headers: { "Accept": "application/json" } }),
        { abortBroker: broker }
    );
}

/** Count the DEBUG-level HTTP records carrying an exact suppression message. */
function countSuppressionRecords(capturingTransport: CapturingTransport, message: string): number
{
    return capturingTransport.records().filter(
        (record) => record.channel === "HTTP"
            && record.level === LogLevel.DEBUG
            && record.message === message
    ).length;
}

describe("Kernel suppression of handler unwinds caused by the graceful-shutdown drain (integration)", () =>
{
    beforeEach(() =>
    {
        ShutdownProbeGlobalHandler.reset();
    });

    describe("a handler unwinding while the request signal carries the shutdown sentinel", () =>
    {
        test("takes the quiet path — an empty 503 with a Retry-After hint, no userland handler dispatch, and one DEBUG record naming the SHUTDOWN rather than a client disconnect", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/draining", (context) =>
            {
                // Exactly what the drain does to an in-flight request: the
                // signal fires with the shared sentinel and the handler
                // unwinds with it.
                broker.abortForServerShutdown();
                throw context.request.signal.reason;
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            // The capturing logger boots at INFO — drop to DEBUG so the
            // quiet-suppression record is observable at all.
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/draining", broker));
                await flushTestLogger();

                // Fixture sanity: the handler really did unwind with the
                // shared sentinel, not some look-alike DOMException.
                expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);

                // A drained request's socket is still live, so the answer is
                // the retryable drain status — the same story the server's
                // refusal path tells new arrivals — never an app-bug 500.
                expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
                expect(response.headers.get("Retry-After")).toBe("1");
                expect(await response.text()).toBe("");
                expect(ShutdownProbeGlobalHandler.reportCount).toBe(0);
                expect(ShutdownProbeGlobalHandler.renderCount).toBe(0);

                expect(countSuppressionRecords(capturingTransport, SHUTDOWN_SUPPRESSION_MESSAGE)).toBe(1);
                expect(countSuppressionRecords(capturingTransport, CLIENT_SUPPRESSION_MESSAGE)).toBe(0);

                // Quiet means debug — a drain must not produce error-level noise.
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

        test("re-applies CORS headers on the shutdown 503 — a cross-origin caller must be able to READ the retryable status rather than hit an opaque CORS failure", async () =>
        {
            // The CORS after-phase only runs after a successful next(), so
            // a handler unwound by the drain never had its CORS headers
            // applied — the kernel must re-derive them from the prepared
            // per-request state. Without the re-apply, the 503 arrives with
            // no Access-Control-Allow-Origin, the browser blocks it,
            // fetch() rejects with a TypeError, and the caller's
            // retry-on-503 logic never sees the status this branch exists
            // to deliver.
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const corsRequestProcessor = new CorsRequestProcessor();

            corsRequestProcessor.configureGlobalPolicy({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });
            middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(corsRequestProcessor));

            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor);

            router.get("/draining", (context) =>
            {
                broker.abortForServerShutdown();
                throw context.request.signal.reason;
            });
            router.compile(createTestServiceContainer());

            const corsContext = testContext(
                new Request("https://voltis.test/draining", {
                    method: "GET",
                    headers: { Origin: "http://frontend.voltis.test" },
                }),
                { abortBroker: broker }
            );

            const { restore: restoreLogger } = installCapturingLogger();

            try
            {
                const response = await httpKernel.handle(corsContext);
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
                expect(response.headers.get("Retry-After")).toBe("1");
                expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
            }
            finally
            {
                restoreLogger();
            }
        });

        test("records the request's method and path alongside the suppression message, so a drained request is identifiable in the log", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/reports/daily", () =>
            {
                broker.abortForServerShutdown();
                throw RequestAbortBroker.serverShutdownReason;
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                await httpKernel.handle(createBrokeredContext("/reports/daily", broker));
                await flushTestLogger();

                const suppressionRecord = capturingTransport.records().find(
                    (record) => record.message === SHUTDOWN_SUPPRESSION_MESSAGE
                );

                expect(suppressionRecord).toBeDefined();
                expect(suppressionRecord?.context).toMatchObject({
                    method: "GET",
                    path: "/reports/daily",
                });
            }
            finally
            {
                restoreLogger();
            }
        });

        test("answers 503 and is worded as a shutdown even when the handler unwinds with a FRESH AbortError rather than the sentinel — both follow the signal's reason, not the thrown error", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/drain-via-upstream", () =>
            {
                broker.abortForServerShutdown();

                // What an upstream client library throws when the signal it
                // was handed fires: its own abort-class error, never the
                // framework's sentinel instance.
                throw new DOMException("The operation was aborted.", "AbortError");
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/drain-via-upstream", broker));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
                expect(response.headers.get("Retry-After")).toBe("1");
                expect(await response.text()).toBe("");
                expect(ShutdownProbeGlobalHandler.renderCount).toBe(0);

                expect(countSuppressionRecords(capturingTransport, SHUTDOWN_SUPPRESSION_MESSAGE)).toBe(1);
                expect(countSuppressionRecords(capturingTransport, CLIENT_SUPPRESSION_MESSAGE)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });

    describe("the wording chooser is gated on the signal's reason identity", () =>
    {
        test("a client-disconnect unwind through the SAME suppression path is worded as a disconnect and keeps the empty 500 — no retry hint for a caller who left", async () =>
        {
            // The companion to the shutdown cases above: without this, a
            // chooser hard-wired to the shutdown branch would pass every
            // other test in this file.
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/abandoned", (context) =>
            {
                broker.abortForClientDisconnect();
                throw context.request.signal.reason;
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/abandoned", broker));
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(response.headers.get("Retry-After")).toBeNull();
                expect(countSuppressionRecords(capturingTransport, CLIENT_SUPPRESSION_MESSAGE)).toBe(1);
                expect(countSuppressionRecords(capturingTransport, SHUTDOWN_SUPPRESSION_MESSAGE)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("a request that disconnected BEFORE the drain reached it keeps the disconnect wording and the empty 500, even though the handler unwinds with the shutdown sentinel", async () =>
        {
            // The abort reason is frozen at the first abort, so a drain that
            // arrives second cannot claim a request the client already
            // abandoned. The log stays truthful about what actually happened.
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/disconnected-then-drained", () =>
            {
                broker.abortForClientDisconnect();
                broker.abortForServerShutdown();

                throw RequestAbortBroker.serverShutdownReason;
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredContext("/disconnected-then-drained", broker));
                await flushTestLogger();

                // Fixture sanity: the surviving reason really is the
                // disconnect, so this exercises the identity mismatch and
                // not simply "no sentinel anywhere".
                expect(broker.signal.reason).not.toBe(RequestAbortBroker.serverShutdownReason);

                // The response follows the frozen reason too: the client left
                // first, so no drain status and no retry hint are owed.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(response.headers.get("Retry-After")).toBeNull();
                expect(await response.text()).toBe("");
                expect(ShutdownProbeGlobalHandler.renderCount).toBe(0);

                expect(countSuppressionRecords(capturingTransport, CLIENT_SUPPRESSION_MESSAGE)).toBe(1);
                expect(countSuppressionRecords(capturingTransport, SHUTDOWN_SUPPRESSION_MESSAGE)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });

    describe("suppression is gated on the fired signal, not on the error alone", () =>
    {
        test("a handler throwing the shutdown sentinel while the signal never fired takes the NORMAL exception path — userland handlers dispatch and render", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/sentinel-without-drain", () =>
            {
                // No drain happened: a stale or misused sentinel reference is
                // an application failure like any other. Suppression requires
                // BOTH a fired signal and an abort-class unwind.
                throw RequestAbortBroker.serverShutdownReason;
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            // DEBUG so a zero-record assertion can only mean the branch never
            // ran, rather than its record being filtered out by the level.
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredJsonContext("/sentinel-without-drain", broker));
                await flushTestLogger();

                // Fixture sanity: the composite signal really never fired.
                expect(broker.isAborted).toBe(false);

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.json()).toEqual({ code: "dispatched_to_global_handler" });
                expect(ShutdownProbeGlobalHandler.reportCount).toBe(1);
                expect(ShutdownProbeGlobalHandler.renderCount).toBe(1);

                expect(countSuppressionRecords(capturingTransport, SHUTDOWN_SUPPRESSION_MESSAGE)).toBe(0);
                expect(countSuppressionRecords(capturingTransport, CLIENT_SUPPRESSION_MESSAGE)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("an ordinary error raised while the drain is under way still dispatches to userland handlers — a shutdown must never swallow a genuine failure", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = buildKernelWithProbeHandler(router);

            router.get("/real-failure-during-drain", () =>
            {
                broker.abortForServerShutdown();
                throw new OrdinaryHandlerError("A genuine bug that happened to coincide with the drain.");
            });
            router.compile(createTestServiceContainer());

            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const response = await httpKernel.handle(createBrokeredJsonContext("/real-failure-during-drain", broker));
                await flushTestLogger();

                // Fixture sanity: the drain really did fire the signal, so
                // this is the "aborted signal + unrelated error" case and not
                // an ordinary un-aborted failure.
                expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.json()).toEqual({ code: "dispatched_to_global_handler" });
                expect(ShutdownProbeGlobalHandler.reportCount).toBe(1);
                expect(ShutdownProbeGlobalHandler.renderCount).toBe(1);

                expect(countSuppressionRecords(capturingTransport, SHUTDOWN_SUPPRESSION_MESSAGE)).toBe(0);
                expect(countSuppressionRecords(capturingTransport, CLIENT_SUPPRESSION_MESSAGE)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });
});
