import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import {
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";

// ---------------------------------------------------------------------------
// Test handlers
// ---------------------------------------------------------------------------

class ValidationGlobalHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.info("Validation failed at global layer.");
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof ValidationException)
        {
            return context.response.json(
                { code: "global_validation_failed", fields: error.errors },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        return null;
    }
}

class CatchAllAuditHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit: caught at global reporting layer.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }
}

class ThrowingHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error("Should not be reached.");
    }

    public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
    {
        throw new Error("Handler crashed during render.");
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function readJson(response: Response): Promise<Record<string, unknown>>
{
    return JSON.parse(await response.text());
}

function buildContainerWithHandlers(
    handlerClasses: ReadonlyArray<new () => object>
)
{
    const container = createTestServiceContainer();

    for (const HandlerClass of handlerClasses)
    {
        container.registerFrameworkSingleton(
            HandlerClass as never,
            new HandlerClass()
        );
    }

    return container;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Global exception handler flow through HttpKernel (integration)", () => {
    describe("layer ordering: global handler runs after per-controller, before framework default", () => {
        test("global handler renders a custom response for a matching exception", async () => {
            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
            ];
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                {
                    exceptionHandlers: mappings,
                    serviceContainer: buildContainerWithHandlers([ValidationGlobalHandler]),
                }
            );

            router.post("/users", () => {
                throw new ValidationException({ email: ["required"] });
            });
            router.compile();

            const response = await httpKernel.handle(
                createRequestContext("/users", { method: "POST" })
            );
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
            expect(body.code).toBe("global_validation_failed");
            expect(body.fields).toEqual({ email: ["required"] });
        });

        test("framework default still runs when no global handler matches", async () => {
            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
            ];
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                {
                    exceptionHandlers: mappings,
                    serviceContainer: buildContainerWithHandlers([ValidationGlobalHandler]),
                }
            );

            router.get("/missing", () => { throw new NotFoundException("Gone."); });
            router.compile();

            const response = await httpKernel.handle(createRequestContext("/missing"));
            const body = await readJson(response);

            // Framework default produces the standard envelope — unchanged from before.
            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
            expect(body.message).toBe("404 Gone.");
        });

        test("specific class beats base class regardless of registration order (broad mapping declared first)", async () => {
            const router = new Router();
            // Register the broad HttpException mapping FIRST — under prototype-walk
            // dispatch this must NOT shadow the more specific ValidationException
            // mapping. Closest registered ancestor wins, regardless of order.
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [HttpException],       handler: CatchAllAuditHandler },
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
            ];

            const installed = installCapturingLogger();

            try
            {
                const httpKernel = createTestHttpKernel(
                    router,
                    new MiddlewareGlobalRegistry(),
                    null,
                    {
                        exceptionHandlers: mappings,
                        serviceContainer: buildContainerWithHandlers([
                            ValidationGlobalHandler,
                            CatchAllAuditHandler,
                        ]),
                    }
                );

                router.post("/x", () => {
                    throw new ValidationException({ a: ["b"] });
                });
                router.compile();

                const response = await httpKernel.handle(
                    createRequestContext("/x", { method: "POST" })
                );
                const body = await readJson(response);

                // ValidationGlobalHandler rendered (specific wins) → CatchAllAuditHandler
                // never ran, even though it was registered first.
                expect(body.code).toBe("global_validation_failed");

                await flushTestLogger();
                // ValidationGlobalHandler matched: under the new
                // render+report symmetry, its report() runs even though
                // render produced a response — exactly one log entry,
                // from ValidationGlobalHandler's report().
                // CatchAllAuditHandler never ran (specific won the
                // dispatch), so no audit entry is emitted.
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.message).toBe("Validation failed at global layer.");
                // Sanity: no audit entry from the catch-all handler.
                expect(records.some((r) => r.message === "Audit: caught at global reporting layer.")).toBe(false);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("reporting-only handler pattern", () => {
        test("reporting-only handler logs and falls through to framework default for the response", async () => {
            const installed = installCapturingLogger();

            try
            {
                const router = new Router();
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: CatchAllAuditHandler },
                ];

                const httpKernel = createTestHttpKernel(
                    router,
                    new MiddlewareGlobalRegistry(),
                    null,
                    {
                        exceptionHandlers: mappings,
                        serviceContainer: buildContainerWithHandlers([CatchAllAuditHandler]),
                    }
                );

                router.get("/boom", () => { throw new Error("bang"); });
                router.compile();

                const response = await httpKernel.handle(createRequestContext("/boom"));
                const body = await readJson(response);

                // Framework default rendered the response shape.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");

                await flushTestLogger();
                const records = installed.transport.records();

                // Single log entry — from the reporting-only handler. The framework
                // default's report() did NOT fire because alreadyReported was true
                // by the time it would have been called.
                const auditRecords = records.filter(r => r.message === "Audit: caught at global reporting layer.");
                expect(auditRecords).toHaveLength(1);
                expect(auditRecords[0]?.level).toBe(LogLevel.WARN);

                // No DefaultExceptionHandler "Unhandled exception" entry was written
                // — single-log-entry rule is preserved.
                const defaultRecords = records.filter(r => typeof r.message === "string" && r.message.startsWith("Unhandled exception"));
                expect(defaultRecords).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("safety net: handler crash is logged", () => {
        test("a handler crash is logged at ERROR level before the plain 500 is returned — not silently swallowed", async () => {
            // Regression: the inner safety-net catch used to produce a 500
            // response but write nothing to the log, making the failure
            // invisible in production. This test proves the crash is now
            // always emitted to the HTTP channel so operators can diagnose it.
            const installed = installCapturingLogger();

            try
            {
                const router = new Router();
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [ForbiddenException], handler: ThrowingHandler },
                ];
                const httpKernel = createTestHttpKernel(
                    router,
                    new MiddlewareGlobalRegistry(),
                    null,
                    {
                        exceptionHandlers: mappings,
                        serviceContainer: buildContainerWithHandlers([ThrowingHandler]),
                    }
                );

                router.get("/crash-log", () => { throw new ForbiddenException(); });
                router.compile();

                const response = await httpKernel.handle(createRequestContext("/crash-log"));
                const body = await readJson(response);

                // Request completes with a 500 — no hang.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");

                // And the handler crash is visible in the log.
                await flushTestLogger();
                const crashRecords = installed.transport.records().filter(
                    (r) => r.message === "Exception handler crashed — falling back to plain 500."
                );
                expect(crashRecords).toHaveLength(1);
                expect(crashRecords[0]?.level).toBe(LogLevel.ERROR);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("safety net: handler render() throws", () => {
        test("framework falls back to a generic 500 when a global handler crashes mid-render", async () => {
            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ForbiddenException], handler: ThrowingHandler },
            ];
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                {
                    exceptionHandlers: mappings,
                    serviceContainer: buildContainerWithHandlers([ThrowingHandler]),
                }
            );

            router.get("/admin", () => { throw new ForbiddenException(); });
            router.compile();

            const response = await httpKernel.handle(createRequestContext("/admin"));
            const body = await readJson(response);

            // Safety net behaviour preserved — request never hangs and the
            // response is a 500 with the standard { code, message } envelope.
            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(body.code).toBe("internal_server_error");
            expect(body.message).toBe("500 Internal Server Error");
        });

        test("safety net catches render() failure via an awaited async rejection", async () => {
            // The existing ThrowingHandler throws synchronously. This test
            // explicitly verifies the async path — an awaited promise rejection
            // inside render() is semantically equivalent and must also be caught
            // by the safety net without hanging the request.
            class AsyncThrowingHandler extends HttpExceptionHandler
            {
                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    await Promise.reject(new Error("Async render step failed."));
                    return null;
                }
            }

            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ForbiddenException], handler: AsyncThrowingHandler },
            ];
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                {
                    exceptionHandlers: mappings,
                    serviceContainer: buildContainerWithHandlers([AsyncThrowingHandler]),
                }
            );

            router.get("/async-crash", () => { throw new ForbiddenException(); });
            router.compile();

            const response = await httpKernel.handle(createRequestContext("/async-crash"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(body.code).toBe("internal_server_error");
            expect(body.message).toBe("500 Internal Server Error");
        });

        test("safety net catches report() crashing mid-handler", async () => {
            // If a handler's report() itself throws before render() is reached,
            // the safety net must still produce a clean 500. The request must
            // never hang, even when the logging step fails.
            class CrashingReportHandler extends HttpExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    throw new Error("report() itself crashed.");
                }
            }

            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ForbiddenException], handler: CrashingReportHandler },
            ];
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                {
                    exceptionHandlers: mappings,
                    serviceContainer: buildContainerWithHandlers([CrashingReportHandler]),
                }
            );

            router.get("/report-crash", () => { throw new ForbiddenException(); });
            router.compile();

            const response = await httpKernel.handle(createRequestContext("/report-crash"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(body.code).toBe("internal_server_error");
            expect(body.message).toBe("500 Internal Server Error");
        });
    });
});
