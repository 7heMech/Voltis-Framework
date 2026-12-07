import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { Instant } from "voltis/datetime";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext, createRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import {
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { AlreadyReportedError } from "@voltis/modules/ExceptionHandling/AlreadyReportedError";
import { InternalServerErrorException } from "@voltis/modules/Http/Exceptions/InternalServerErrorException";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

async function readJson(response: Response): Promise<Record<string, unknown>>
{
    return JSON.parse(await response.text());
}

describe("Exception flow through HttpKernel (integration)", () => {
    describe("HttpException subclasses thrown from route handlers", () => {
        test("NotFoundException thrown from a handler produces a JSON 404 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/events/:id", () => {
                throw new NotFoundException("Event not found.");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/events/99"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
            expect(body.message).toBe("404 Event not found.");
        });

        test("BadRequestException produces a JSON 400 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.post("/submit", () => { throw new BadRequestException("Missing field."); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createJsonRequestContext("/submit", { method: "POST" })
            );
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("bad_request");
            expect(body.message).toBe("400 Missing field.");
        });

        test("UnauthorisedException produces a JSON 401 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/secure", () => { throw new UnauthorisedException(); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/secure"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
            expect(body.code).toBe("unauthorised");
        });

        test("ForbiddenException produces a JSON 403 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/admin", () => { throw new ForbiddenException(); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/admin"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(body.code).toBe("forbidden");
        });

        test("ConflictException produces a JSON 409 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.post("/register", () => { throw new ConflictException("Email already taken."); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createJsonRequestContext("/register", { method: "POST" })
            );
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.CONFLICT);
            expect(body.code).toBe("conflict");
            expect(body.message).toBe("409 Email already taken.");
        });

        test("GoneException produces a JSON 410 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/deprecated", () => { throw new GoneException(); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/deprecated"));

            expect(response.status).toBe(HttpStatus.GONE);
        });

        test("plain HttpException with arbitrary status renders its code and prefixed message", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/custom", () => {
                throw new HttpException(HttpStatus.BAD_REQUEST, "custom_code", "Custom error.");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/custom"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("custom_code");
            expect(body.message).toBe("400 Custom error.");
        });
    });

    describe("ValidationException", () => {
        test("ValidationException produces a JSON 422 response with errors payload", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const errors = { email: ["required", "invalid format"], name: ["too short"] };

            router.post("/validate", () => { throw new ValidationException(errors); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createJsonRequestContext("/validate", { method: "POST" })
            );
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
            expect(body.code).toBe("validation_failed");
            expect(body.message).toBe("422 The given data was invalid.");
            expect(body.errors).toEqual(errors);
        });
    });

    describe("InvalidHttpDateError — framework-default 400 mapping", () => {
        // `InvalidHttpDateError` lives in the datetime module and is
        // channel-agnostic — it doesn't extend `HttpException`. The
        // HTTP boundary owns the translation: a thrown
        // InvalidHttpDateError must land as a 400 Bad Request, not
        // the generic 500 the fallback would otherwise produce.
        //
        // Realistic source: any handler that calls
        // `Instant.fromHttpDate(headerValue)` (the throwing variant)
        // on a peer-supplied value, or `tryDateHeader(...).unwrap()`
        // without an isError branch. The Result-discipline path via
        // `tryDateHeader(...)` returns a Result and never reaches
        // this handler — these tests cover the *throw escape* path.

        test("a thrown InvalidHttpDateError from a handler produces a JSON 400 response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/parse-date", () => {
                // The shape userland code hits when reading a peer-
                // supplied date header through the throwing parser.
                // Real callers should use `tryDateHeader(...)` or
                // `tryFromHttpDate(...)`, but the throwing path must
                // also degrade gracefully when reached.
                Instant.fromHttpDate("definitely not a date");
                throw new Error("unreachable");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/parse-date"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("invalid-http-date");
            expect(body.message).toContain("400");
            expect(body.message).toContain("not a valid RFC 7231 HTTP-date");
        });

        test("a thrown InvalidHttpDateError does NOT log at ERROR level (4xx suppression contract)", async () => {
            // 4xx errors are the peer's problem, not the server's.
            // ValidationException, HttpException subclasses with
            // status < 500, and now InvalidHttpDateError all share
            // the suppression contract — a noisy log on every
            // malformed inbound date header would flood production.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/parse-date", () => {
                Instant.fromHttpDate("not a date");
                throw new Error("unreachable");
            });
            router.compile(createTestServiceContainer());

            try
            {
                await httpKernel.handle(createJsonRequestContext("/parse-date"));
                await log().flush();

                const errorRecords = transport.records().filter((record) =>
                    record.level === LogLevel.ERROR && record.channel === "HTTP"
                );

                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("a peer-supplied malformed If-Modified-Since header lands as 400 when unwrapped in the handler", async () => {
            // The end-to-end peer scenario: the client sends a
            // garbage `If-Modified-Since`. The handler reads it via
            // tryDateHeader, finds Result.error, and calls .unwrap()
            // (the lazy path that some controllers will choose
            // before they learn about Result discipline). The
            // framework's default 400 mapping is what makes that
            // lazy path safe — it produces the correct status
            // without userland needing to register a handler.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/cached", (context) => {
                const result = context.request.tryDateHeader("If-Modified-Since");
                if (result.isError())
                {
                    throw result.error;  // shorthand for the lazy path
                }
                return context.response.text("ok");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/cached", {
                headers: { "If-Modified-Since": "definitely not a date" },
            }));

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
        });
    });

    describe("TooManyRequestsException", () => {
        test("TooManyRequestsException produces a JSON 429 response with Retry-After header", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/rate-limited", () => { throw new TooManyRequestsException(60); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/rate-limited"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
            expect(body.code).toBe("too_many_requests");
            expect(response.headers.get("Retry-After")).toBe("60");
        });

        test("TooManyRequestsException with null retryAfter does not set Retry-After header", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/rate-limited", () => { throw new TooManyRequestsException(null); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/rate-limited"));

            expect(response.headers.get("Retry-After")).toBeNull();
        });
    });

    describe("ServiceUnavailableException", () => {
        test("ServiceUnavailableException produces a JSON 503 response with Retry-After header", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/maintenance", () => { throw new ServiceUnavailableException(300); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/maintenance"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            expect(body.code).toBe("service_unavailable");
            expect(response.headers.get("Retry-After")).toBe("300");
        });
    });

    describe("unhandled plain Error fallback", () => {
        test("plain Error thrown from a handler produces a JSON 500 fallback response", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/crash", () => { throw new Error("Unexpected crash."); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/crash"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(body.code).toBe("internal_server_error");
            expect(body.message).toBe("500 Internal Server Error");
        });

        test("plain Error is logged to the HTTP channel at ERROR level with request context", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/logged-crash", () => { throw new Error("Logged failure."); });
            router.compile(createTestServiceContainer());

            try
            {
                await httpKernel.handle(createJsonRequestContext("/logged-crash"));
                await log().flush();

                const record = transport.records().find((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );

                expect(record).toBeDefined();
                expect(record?.message).toBe("Unhandled exception on GET /logged-crash");
                expect(record?.context.method).toBe("GET");
                expect(record?.context.url).toBe("/logged-crash");
                expect(record?.context.statusCode).toBe(500);
                expect((record?.context.error as Error | undefined)?.message).toBe("Logged failure.");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("what a crash tells the client", () => {
        test("a crash answers JSON and browser clients with no message, cause, class or stack trace of the error, which the server's log keeps", async () => {
            /**
             * Every part of this error describes the server: its class, its
             * message, its cause and its stack trace, whose frames name
             * this file. None of it may reach either kind of client.
             */
            class LedgerReconciliationCrash extends Error {}

            const crash = new LedgerReconciliationCrash("Ledger 7 row lock held by pid 4242 on db-primary.internal", {
                cause: new Error("connection to 10.0.0.5:5432 reset by peer"),
            });
            const stackFrames = (crash.stack ?? "")
                .split("\n")
                .map((line) => line.trim())
                .filter((line) => line.startsWith("at "));
            const serverDetails = [
                "LedgerReconciliationCrash",
                "Ledger 7",
                "db-primary.internal",
                "10.0.0.5",
                "ExceptionFlow.test.ts",
                ...stackFrames,
            ];
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/reconcile", () => { throw crash; });
            router.compile(createTestServiceContainer());

            try
            {
                const jsonResponse = await httpKernel.handle(createJsonRequestContext("/reconcile"));
                const htmlResponse = await httpKernel.handle(
                    createRequestContext("/reconcile", { headers: { Accept: "text/html" } })
                );
                const jsonBody = await jsonResponse.text();
                const htmlBody = await htmlResponse.text();
                await log().flush();

                expect(stackFrames.length).toBeGreaterThan(0);
                expect(jsonResponse.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(htmlResponse.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(JSON.parse(jsonBody)).toMatchObject({ code: "internal_server_error", message: "500 Internal Server Error" });

                for (const serverDetail of serverDetails)
                {
                    expect(jsonBody).not.toContain(serverDetail);
                    expect(htmlBody).not.toContain(serverDetail);
                }

                // The detail is not lost: the server's own record keeps it.
                const record = transport.records().find((candidate) =>
                    candidate.level === LogLevel.ERROR && candidate.channel === "HTTP"
                );

                expect((record?.context.error as Error | undefined)?.message).toBe("Ledger 7 row lock held by pid 4242 on db-primary.internal");
                expect(String((record?.context.error as Error | undefined)?.stack)).toContain("ExceptionFlow.test.ts");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("HttpException logging behaviour", () => {
        test("4xx HttpExceptions are not logged (client errors are not framework bugs)", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/not-found", () => { throw new NotFoundException(); });
            router.compile(createTestServiceContainer());

            try
            {
                await httpKernel.handle(createJsonRequestContext("/not-found"));
                await log().flush();

                const errorRecords = transport.records().filter((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );

                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("5xx HttpExceptions are logged to the HTTP channel", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/server-error", () => {
                throw new HttpException(HttpStatus.INTERNAL_SERVER_ERROR, "server_error", "Server failed.");
            });
            router.compile(createTestServiceContainer());

            try
            {
                await httpKernel.handle(createJsonRequestContext("/server-error"));
                await log().flush();

                const record = transport.records().find((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );

                expect(record).toBeDefined();
                expect(record?.message).toBe("Unhandled exception on GET /server-error");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("exceptions thrown from middleware", () => {
        test("HttpException thrown from before-middleware produces a JSON error response", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            class AuthMiddleware extends Middleware
            {
                public handle(_context: Context, _next: MiddlewareNext): Promise<HttpResponse>
                {
                    throw new UnauthorisedException("No token provided.");
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(AuthMiddleware);

            router.get("/protected", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/protected"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
            expect(body.code).toBe("unauthorised");
            expect(body.message).toBe("401 No token provided.");
        });

        test("plain Error thrown from middleware produces a JSON 500 response", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            class BrokenMiddleware extends Middleware
            {
                public handle(_context: Context, _next: MiddlewareNext): Promise<HttpResponse>
                {
                    throw new Error("Middleware exploded.");
                }
            }

            middlewareGlobalRegistry.registerBeforeMiddleware(BrokenMiddleware);

            router.get("/guarded", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/guarded"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(body.code).toBe("internal_server_error");
        });
    });

    describe("routing outcomes (non-matched routes)", () => {
        test("request to an unregistered path produces a JSON 404 response", async () => {
            const router = new Router();
            router.get("/exists", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createJsonRequestContext("/does-not-exist"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
            expect(body.message).toBe("404 Not Found");
        });

        test("request with wrong HTTP method produces a JSON 405 response with Allow header", async () => {
            const router = new Router();
            router.get("/resource", (context) => context.response.json({ ok: true }));
            router.post("/resource", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(
                createJsonRequestContext("/resource", { method: "DELETE" })
            );
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(body.code).toBe("method_not_allowed");
            expect(body.message).toBe("405 Method Not Allowed");
            expect(response.headers.get("Allow")).toBeDefined();
        });
    });

    describe("response reset on error", () => {
        test("a partial response written before the exception is reset — client sees only the error JSON", async () => {
            // If a handler calls context.response.setHeader(...) before throwing, those
            // headers must be discarded. The kernel resets context.response before
            // rendering the error so partial state does not leak into the error response.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/partial", (context) => {
                context.response.setHeader("X-Partial", "yes");
                throw new ForbiddenException();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/partial"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("X-Partial")).toBeNull();
        });
    });

    describe("AlreadyReportedError — double-logging prevention in HttpKernel", () => {
        // ControllerActionInvoker wraps re-thrown errors in AlreadyReportedError after
        // calling report() on the controller's exception handler. HttpKernel must unwrap
        // this and skip DefaultExceptionHandler.report() to prevent a duplicate log entry.

        test("HttpKernel renders the unwrapped exception and skips DefaultExceptionHandler.report() for AlreadyReportedError", async () => {
            // A 5xx exception wrapped in AlreadyReportedError simulates what the invoker
            // produces after the controller handler's report() runs. DefaultExceptionHandler
            // would normally log 5xx exceptions — wrapping prevents that second log entry.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/already-reported", () => {
                throw new AlreadyReportedError(
                    new InternalServerErrorException("Payment gateway timeout.")
                );
            });
            router.compile(createTestServiceContainer());

            try
            {
                const response = await httpKernel.handle(
                    createJsonRequestContext("/already-reported")
                );
                await log().flush();

                // The original exception is rendered correctly.
                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                const body = await readJson(response);
                expect(body.code).toBe("internal_server_error");

                // DefaultExceptionHandler.report() must NOT run for the 5xx — it was
                // already reported by the controller handler upstream.
                const errorRecords = transport.records().filter((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );
                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("unhandled 5xx errors that are not AlreadyReportedError are still logged by DefaultExceptionHandler", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const { transport, restore } = installCapturingLogger();

            router.get("/plain-5xx", () => {
                throw new InternalServerErrorException("Direct 5xx — not pre-reported.");
            });
            router.compile(createTestServiceContainer());

            try
            {
                await httpKernel.handle(createJsonRequestContext("/plain-5xx"));
                await log().flush();

                const errorRecords = transport.records().filter((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );

                expect(errorRecords).toHaveLength(1);
                expect(errorRecords[0]?.message).toBe("Unhandled exception on GET /plain-5xx");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("regression guard: no global handlers registered → existing behaviour unchanged", () => {
        test("HttpException flow with empty exceptionHandlers list matches the no-options behaviour", async () => {
            const router = new Router();
            // Explicitly pass an empty array — should be indistinguishable from
            // omitting the option entirely.
            const httpKernel = createTestHttpKernel(
                router,
                new MiddlewareGlobalRegistry(),
                null,
                { exceptionHandlers: [] }
            );

            router.get("/no-globals", () => { throw new BadRequestException("Plain old 400."); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/no-globals"));
            const body = await readJson(response);

            // Framework default still produces the standard envelope. No userland
            // layer interfered.
            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("bad_request");
            expect(body.message).toBe("400 Plain old 400.");
        });
    });
});
