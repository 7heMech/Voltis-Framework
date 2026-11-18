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
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";
import { AlreadyReportedError } from "@voltis/modules/ExceptionHandling/AlreadyReportedError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext, createRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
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

class RecordNotFoundGlobalHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof RecordNotFoundError)
        {
            return context.response.json({ code: "record_missing" }, HttpStatus.NOT_FOUND);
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
            router.compile(createTestServiceContainer());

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
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/missing"));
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
                router.compile(createTestServiceContainer());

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

    describe("the database module's not-found error: a 404 by default, and a userland mapping first", () => {
        // A repository's findOrFail() throws EntityNotFoundError, a
        // RecordNotFoundError. The route throws it as findOrFail() would.
        const statementText = 'select "users"."id" from "users" where "users"."id" = $1 limit 1';

        test("with no userland mapping, the framework default answers a findOrFail() miss with the generic 404", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null);

            router.get("/users/:id", () => {
                throw new EntityNotFoundError("findOrFail()", "users", statementText);
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/users/7"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(await readJson(response)).toEqual({ code: "not_found", message: "404 Not Found" });
        });

        test("a userland mapping of RecordNotFoundError renders first, and catches the repository's subclass through the prototype chain", async () => {
            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [RecordNotFoundError], handler: RecordNotFoundGlobalHandler },
            ];
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                {
                    exceptionHandlers: mappings,
                    serviceContainer: buildContainerWithHandlers([RecordNotFoundGlobalHandler]),
                }
            );

            router.get("/users/:id", () => {
                throw new EntityNotFoundError("findOrFail()", "users", statementText);
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/users/7"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(await readJson(response)).toEqual({ code: "record_missing" });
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
                router.compile(createTestServiceContainer());

                const response = await httpKernel.handle(createJsonRequestContext("/boom"));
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
        test("a handler crash is logged at ERROR level before the fallback 500 is returned — not silently swallowed", async () => {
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
                router.compile(createTestServiceContainer());

                const response = await httpKernel.handle(createJsonRequestContext("/crash-log"));
                const body = await readJson(response);

                // Request completes with a 500 — no hang.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");

                // And the handler crash is visible in the log.
                await flushTestLogger();
                const crashRecords = installed.transport.records().filter(
                    (r) => r.message === "Exception handler crashed — falling back to a negotiated 500."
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
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/admin"));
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
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/async-crash"));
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
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/report-crash"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(body.code).toBe("internal_server_error");
            expect(body.message).toBe("500 Internal Server Error");
        });

        test("a browser (Accept: text/html) hitting a handler crash gets the negotiated HTML error page, not JSON", async () => {
            // The negotiation-consistency fix: the crash fallback renders through
            // the same negotiated path as every other error, so a browser gets the
            // HTML error page (with Vary: Accept) instead of a JSON body it can't
            // display. A JSON client still gets the envelope (the tests above).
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

            router.get("/admin-html", () => { throw new ForbiddenException(); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createRequestContext("/admin-html", { headers: { accept: "text/html" } })
            );
            const text = await response.text();

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(response.headers.get("content-type")).toContain("text/html");
            // Negotiated errors vary on Accept — signal it to caches, like every
            // other negotiated 5xx.
            expect(response.headers.get("vary")).toContain("Accept");
            // The HTML page carries the status message; it is not the JSON envelope.
            expect(text).toContain("<h1>500</h1>");
            expect(text).toContain("<p>Internal Server Error</p>");
            expect(text.trimStart().startsWith("{")).toBe(false);
        });
    });

    describe("AlreadyReportedError unwrapping at the global handler boundary", () => {
        // The contract: when ControllerActionInvoker reports via a per-
        // controller handler and re-throws AlreadyReportedError(original),
        // HttpKernel.handle must (a) unwrap to the original exception before
        // dispatching to the global resolver — so a mapping registered for
        // the original exception type matches, not the wrapper — and (b)
        // propagate `errorWasAlreadyReported` into the resolver so the
        // matched global handler's report() is skipped. Together this is
        // what preserves the single-log-entry rule across all three layers.
        //
        // ExceptionFlow.test.ts already covers the AlreadyReportedError +
        // framework-default path (no global handler involved). What this
        // test pins is the unwrap-then-global-handler path that nothing else
        // covers — and pins the report-skip specifically by asserting on the
        // distinctive message that handler's report() WOULD have written.

        class GlobalHandlerThatWouldReport extends HttpExceptionHandler
        {
            public static readonly displayName = "GlobalHandlerThatWouldReport";

            public override report(_error: unknown, _context: Context): ExceptionReport
            {
                // If this report() ever runs, the test should fail because
                // errorWasAlreadyReported propagation broke. We use a
                // distinctive message so the assertion can prove which
                // report() wrote the entry — not just "some report ran".
                return ExceptionReport.error("Global report() ran — this should not happen for AlreadyReportedError.");
            }

            public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
            {
                if (error instanceof ForbiddenException)
                {
                    return context.response.json(
                        { code: "global_handler_unwrapped_and_rendered" },
                        HttpStatus.FORBIDDEN
                    );
                }

                return null;
            }
        }

        test("HttpKernel unwraps AlreadyReportedError, dispatches the matched global handler against the original exception, and skips the handler's report()", async () => {
            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ForbiddenException], handler: GlobalHandlerThatWouldReport },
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
                        serviceContainer: buildContainerWithHandlers([GlobalHandlerThatWouldReport]),
                    }
                );

                // Throw AlreadyReportedError directly to simulate the wrapper
                // ControllerActionInvoker produces after a per-controller
                // handler's report() runs and its render() returns null. The
                // wrapper's .original carries the real exception that the
                // global resolver should match against.
                router.get("/already-reported-with-global-handler", () => {
                    throw new AlreadyReportedError(new ForbiddenException());
                });
                router.compile(createTestServiceContainer());

                const response = await httpKernel.handle(
                    createRequestContext("/already-reported-with-global-handler")
                );
                const body = await readJson(response);

                await flushTestLogger();

                // Render: the global handler matched the UNWRAPPED
                // ForbiddenException and produced its custom response. If
                // unwrap had failed, the resolver would have seen
                // AlreadyReportedError (which is not mapped) and the
                // framework default would have rendered a generic 500.
                expect(response.status).toBe(HttpStatus.FORBIDDEN);
                expect(body.code).toBe("global_handler_unwrapped_and_rendered");

                // Report: pinned by the absence of the distinctive message
                // the global handler's report() would have written. If
                // errorWasAlreadyReported propagation broke, this message
                // would appear. Asserting on the message text — not just
                // record count — pins the failure path so the test cannot
                // pass for the wrong reason (e.g. a different log entry
                // happening to be absent for unrelated reasons).
                const records = installed.transport.records();
                const wouldHaveBeenReported = records.find((record) =>
                    typeof record.message === "string"
                    && record.message.includes("Global report() ran — this should not happen")
                );
                expect(wouldHaveBeenReported).toBeUndefined();
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("safety net: global handler returns a fresh HttpResponse instance (not context.response)", () => {
        // The contract: assertHandlerResponseIsContextResponse is unit-tested
        // in GlobalExceptionResolver's suite, but that proves only the
        // assertion's logic in isolation. This test pins the integration —
        // when a global handler returns `new HttpResponse()...` from
        // render() instead of mutating context.response, the resolver
        // throws, HttpKernel.handle's outer safety net catches it, and the
        // client sees the fallback 500. Never the misbehaving fresh response,
        // never a hang, never a partial state.
        //
        // The render()/report() crash variants are already covered in the
        // "handler render() throws" describe block above. This is a
        // distinct failure mode (no exception from user code — the
        // assertion itself trips), so it warrants its own pin.

        test("a global handler returning a fresh HttpResponse trips the assertion and the outer safety net renders the fallback 500", async () => {
            class FreshResponseGlobalHandler extends HttpExceptionHandler
            {
                public static readonly displayName = "FreshResponseGlobalHandler";

                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    // Anti-pattern: build a fresh HttpResponse instead of
                    // mutating context.response. The assertion rejects this.
                    const freshResponse = new HttpResponse();
                    return freshResponse.json(
                        { code: "should_never_be_delivered" },
                        HttpStatus.OK
                    );
                }
            }

            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ForbiddenException], handler: FreshResponseGlobalHandler },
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
                        serviceContainer: buildContainerWithHandlers([FreshResponseGlobalHandler]),
                    }
                );

                router.get("/fresh-from-global", () => { throw new ForbiddenException(); });
                router.compile(createTestServiceContainer());

                const response = await httpKernel.handle(createJsonRequestContext("/fresh-from-global"));
                const body = await readJson(response);

                await flushTestLogger();

                // Safety net produced the fallback 500 — never the handler's
                // fresh-instance payload.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
                expect(body.message).toBe("500 Internal Server Error");

                // And the "Exception handler crashed" log entry fires —
                // pinning that this case routes through the SAME outer
                // safety net as render()/report() crashes, not some other
                // code path. Asserting on the specific message rules out
                // the test passing because of an unrelated 500.
                const crashRecords = installed.transport.records().filter(
                    (r) => r.message === "Exception handler crashed — falling back to a negotiated 500."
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

    describe("ExceptionReport.suppress() with a successful render", () => {
        // The contract being pinned: render() and report() are independent.
        // A matching global handler can produce a custom response from
        // render() AND choose to suppress logging by returning
        // ExceptionReport.suppress() from report(). The framework default
        // does not write a fallback log entry, because the suppress() came
        // from a handler that explicitly matched (alreadyReported=true is
        // propagated downstream regardless of suppress vs error).
        //
        // GlobalExceptionResolver's unit suite covers suppress() in
        // isolation. The existing "reporting-only handler" integration test
        // covers a handler that returns null from render() and logs at WARN.
        // The handler-renders-AND-suppresses combination is the case nothing
        // covers — and it's the cleanest expression of "logging is never
        // skipped because you 'claimed' the response; if you want silence,
        // ask for it explicitly via suppress()."

        test("a global handler that renders a response AND returns suppress() from report() produces no log entry — at any level", async () => {
            class SilentRenderingHandler extends HttpExceptionHandler
            {
                public static readonly displayName = "SilentRenderingHandler";

                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    if (error instanceof NotFoundException)
                    {
                        return context.response.json(
                            { code: "silently_handled_not_found" },
                            HttpStatus.NOT_FOUND
                        );
                    }

                    return null;
                }
            }

            const router = new Router();
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [NotFoundException], handler: SilentRenderingHandler },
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
                        serviceContainer: buildContainerWithHandlers([SilentRenderingHandler]),
                    }
                );

                router.get("/silent-handler", () => {
                    throw new NotFoundException("Gone — but silently.");
                });
                router.compile(createTestServiceContainer());

                const response = await httpKernel.handle(createRequestContext("/silent-handler"));
                const body = await readJson(response);

                await flushTestLogger();

                // Render: the handler's custom response is delivered.
                expect(response.status).toBe(HttpStatus.NOT_FOUND);
                expect(body.code).toBe("silently_handled_not_found");

                // Report: suppress() must produce zero log entries from any
                // handler in the chain. Asserting that nothing was written
                // (not even at debug/info level) is the strongest possible
                // statement of the suppress() contract. If a regression
                // re-introduced a fallback log path, even one debug-level
                // entry would fail this.
                const records = installed.transport.records();
                expect(records).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });
    });
});
