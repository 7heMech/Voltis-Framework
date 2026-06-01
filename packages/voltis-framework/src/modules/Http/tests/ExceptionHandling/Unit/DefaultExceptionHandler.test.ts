import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { DefaultExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/DefaultExceptionHandler";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { InternalServerErrorException } from "@voltis/modules/Http/Exceptions/InternalServerErrorException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import {
    installCapturingLogger,
    ensureTestLoggerBootstrapped,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { log } from "@voltis/modules/Logging/Helpers/log";

function createContext(path: string, method: string = "GET"): Context
{
    // These tests assert the JSON error shape, so they act as a JSON/API
    // client — the framework negotiates error responses and would otherwise
    // return an HTML page for a request with no `Accept` header.
    return Context.create(new Request(`https://voltis.test${path}`, {
        method: method,
        headers: { Accept: "application/json" },
    }));
}

async function readResponseBody(context: Context): Promise<Record<string, unknown>>
{
    const bunResponse = context.response.toBunResponse();
    return JSON.parse(await bunResponse.text());
}

describe("DefaultExceptionHandler", () => {
    describe("render()", () => {
        describe("HttpException subclasses render a JSON body with code and prefixed message", () => {
            test("BadRequestException renders 400 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new BadRequestException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.BAD_REQUEST);
                expect(body.code).toBe("bad_request");
                expect(body.message).toBe("400 Bad Request.");
            });

            test("UnauthorisedException renders 401 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new UnauthorisedException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.UNAUTHORIZED);
                expect(body.code).toBe("unauthorised");
                expect(body.message).toBe("401 Unauthorized.");
            });

            test("ForbiddenException renders 403 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new ForbiddenException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.FORBIDDEN);
                expect(body.code).toBe("forbidden");
                expect(body.message).toBe("403 Forbidden.");
            });

            test("NotFoundException renders 404 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new NotFoundException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.NOT_FOUND);
                expect(body.code).toBe("not_found");
                expect(body.message).toBe("404 Not Found.");
            });

            test("NotFoundException with custom message renders the custom message prefixed", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new NotFoundException("Event #42 not found."), context);

                const body = await readResponseBody(context);
                expect(body.message).toBe("404 Event #42 not found.");
            });

            test("ConflictException renders 409 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new ConflictException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.CONFLICT);
                expect(body.code).toBe("conflict");
                expect(body.message).toBe("409 Conflict.");
            });

            test("GoneException renders 410 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new GoneException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.GONE);
                expect(body.code).toBe("gone");
                expect(body.message).toBe("410 Gone.");
            });

            test("InternalServerErrorException renders 500 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new InternalServerErrorException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
                expect(body.message).toBe("500 Internal Server Error.");
            });

            test("plain HttpException with any status and code renders correctly", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new HttpException(HttpStatus.BAD_REQUEST, "custom_code", "Custom."), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.BAD_REQUEST);
                expect(body.code).toBe("custom_code");
                expect(body.message).toBe("400 Custom.");
            });
        });

        describe("ValidationException renders errors payload", () => {
            test("ValidationException renders 422 with code, prefixed message, and errors", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");
                const errors = { email: ["required", "invalid format"], name: ["too short"] };

                handler.render(new ValidationException(errors), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
                expect(body.code).toBe("validation_failed");
                expect(body.message).toBe("422 The given data was invalid.");
                expect(body.errors).toEqual(errors);
            });

            test("ValidationException with custom message prefixes the custom message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new ValidationException({ name: ["required"] }, "Please fix errors."), context);

                const body = await readResponseBody(context);
                expect(body.message).toBe("422 Please fix errors.");
            });

            // The block below pins the contract introduced by the
            // Validation→Http decoupling refactor. `ValidationException`
            // no longer extends `HttpException` and no longer carries a
            // `statusCode` of its own — the 422 mapping is now this
            // handler's responsibility, set at the boundary. Without a
            // focused test, a future maintainer could regress the
            // hardcoded `HttpStatus.UNPROCESSABLE_ENTITY` without
            // breaking any existing assertion.

            test("ValidationException with an empty errors object still renders a 422 with an empty `errors` field", async () => {
                // Edge case: the exception is theoretically constructible
                // with no per-field entries (e.g. a schema-root refinement
                // failure surfaced via empty bag). The handler must still
                // produce a structurally-correct response shape rather
                // than omitting the `errors` key.
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new ValidationException({}), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
                expect(body.code).toBe("validation_failed");
                expect(body.errors).toEqual({});
            });

            test("the 422 status is decided at the handler, NOT read off the exception (channel-agnostic contract pin)", async () => {
                // Regression guard for the Validation→Http decoupling.
                // The exception itself MUST NOT advertise a status code
                // (that would re-couple it to HTTP). The handler MUST
                // hardcode 422 at the boundary. If a future change
                // re-attached `statusCode` to the exception and the
                // handler started reading from `error.statusCode`
                // instead of `HttpStatus.UNPROCESSABLE_ENTITY`, this
                // test surfaces the regression by inspecting both
                // sides explicitly.
                const exception = new ValidationException({ email: ["required"] });

                // Sanity floor: the exception is channel-agnostic and
                // carries no status code itself.
                expect((exception as unknown as { statusCode?: unknown }).statusCode).toBeUndefined();

                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");
                handler.render(exception, context);

                // The handler still produced 422 — the mapping lives at
                // the boundary, not on the exception.
                expect(context.response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
            });

            test("the rendered response body is the exact shape `{ code, message, errors }` — no extra keys leak through", async () => {
                // The response contract is part of the framework's
                // public API for 422s. Extra keys (e.g. a stray
                // `statusCode`, `cause`, `name`) would change client
                // parsing assumptions in production. Pin the exact
                // shape so a future renderer change can't silently
                // widen the envelope.
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");
                const errors = { email: ["required"] };

                handler.render(new ValidationException(errors), context);

                const body = await readResponseBody(context);
                expect(Object.keys(body).sort()).toEqual(["code", "errors", "message"]);
            });

            test("the rendered response body round-trips through JSON.parse(JSON.stringify(...)) unchanged", async () => {
                // Defence-in-depth pin against the prototype-safety
                // hardening in `ErrorBag.nested/first/all`. The
                // errors map handed to `ValidationException` already
                // uses null-prototype dictionaries under the new
                // hardening, but the handler's response body is
                // built fresh — this round-trip confirms the on-wire
                // shape is plain-JSON-clean regardless of what the
                // input errors object's prototype looks like.
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                // Build an errors object with hazardous field names
                // to confirm they survive serialisation as plain keys.
                const errors: Record<string, string[]> = Object.create(null);
                errors["__proto__"] = ["should-not-pollute"];
                errors["constructor"] = ["should-not-mutate"];
                errors["email"] = ["required"];

                handler.render(new ValidationException(errors), context);

                const body = await readResponseBody(context);
                const responseErrors = body.errors as Record<string, string[]>;

                expect(responseErrors["email"]).toEqual(["required"]);
                expect(responseErrors["constructor"]).toEqual(["should-not-mutate"]);
                expect(responseErrors["__proto__"]).toEqual(["should-not-pollute"]);
                // Globals are untouched — round-tripping the response
                // can't have polluted `Object.prototype`.
                expect(({} as Record<string, unknown>)["should-not-pollute"]).toBeUndefined();
            });
        });

        describe("TooManyRequestsException sets Retry-After header", () => {
            test("TooManyRequestsException renders 429 and sets Retry-After when retryAfter is provided", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new TooManyRequestsException(60), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
                expect(body.code).toBe("too_many_requests");
                expect(body.message).toBe("429 Too Many Requests.");
                expect(context.response.toBunResponse().headers.get("Retry-After")).toBe("60");
            });

            test("TooManyRequestsException with null retryAfter does not set Retry-After header", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new TooManyRequestsException(null), context);

                expect(context.response.toBunResponse().headers.get("Retry-After")).toBeNull();
            });
        });

        describe("ServiceUnavailableException sets Retry-After header", () => {
            test("ServiceUnavailableException renders 503 and sets Retry-After when retryAfter is provided", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new ServiceUnavailableException(300), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
                expect(body.code).toBe("service_unavailable");
                expect(body.message).toBe("503 Service Unavailable.");
                expect(context.response.toBunResponse().headers.get("Retry-After")).toBe("300");
            });

            test("ServiceUnavailableException with null retryAfter does not set Retry-After header", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new ServiceUnavailableException(null), context);

                expect(context.response.toBunResponse().headers.get("Retry-After")).toBeNull();
            });
        });

        describe("unknown errors fall back to 500", () => {
            test("a plain Error renders a 500 fallback with 'internal_server_error' code", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(new Error("Something went wrong."), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
                expect(body.message).toBe("500 Internal Server Error");
            });

            test("a non-Error thrown value renders a 500 fallback", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render("string error", context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
            });

            test("null thrown renders a 500 fallback", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.render(null, context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
            });
        });
    });

    describe("report()", () => {
        test("does not log for 4xx HttpExceptions (client errors are not framework bugs)", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.report(new NotFoundException(), context);
                await log().flush();

                const errorRecords = transport.records().filter((r) => r.level === LogLevel.ERROR);
                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("does not log for ValidationException (channel-agnostic, but 4xx-equivalent in HTTP terms)", async () => {
            // Dedicated regression pin for the new `report()`
            // branch added when `ValidationException` was moved
            // out of `Http/Exceptions/`. Pre-refactor the
            // exception extended `HttpException` with statusCode
            // 422, so the existing `instanceof HttpException &&
            // statusCode < 500` check suppressed it automatically.
            // Post-refactor the exception is channel-agnostic and
            // doesn't match that branch — so the handler picked up
            // a dedicated `instanceof ValidationException` short-
            // circuit to keep validation failures out of the error
            // log. Without this dedicated test, the bulk-array
            // test below covers it implicitly via one element,
            // but a future reorganisation that splits the array
            // would risk silently losing the ValidationException
            // case. Pinning it directly makes the contract grep-able.
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.report(new ValidationException({ email: ["required"] }), context);
                await log().flush();

                const errorRecords = transport.records().filter((r) => r.level === LogLevel.ERROR);
                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("does not log for any 4xx HttpException status code", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                const clientErrors = [
                    new BadRequestException(),
                    new UnauthorisedException(),
                    new ForbiddenException(),
                    new NotFoundException(),
                    new ConflictException(),
                    new GoneException(),
                    new ValidationException({}),
                    new TooManyRequestsException(),
                ];

                for (const error of clientErrors)
                {
                    handler.report(error, context);
                }

                await log().flush();

                const errorRecords = transport.records().filter((r) => r.level === LogLevel.ERROR);
                expect(errorRecords).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("logs an ERROR for a plain Error on the HTTP channel with request context", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/api/events");

                handler.report(new Error("Unexpected crash."), context);
                await log().flush();

                const record = transport.records().find((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );

                expect(record).toBeDefined();
                expect(record?.message).toBe("Unhandled exception on GET /api/events");
                expect(record?.context.method).toBe("GET");
                expect(record?.context.url).toBe("/api/events");
                expect(record?.context.statusCode).toBe(500);
                expect(record?.context.error).toBe("Unexpected crash.");
                expect(typeof record?.context.stack).toBe("string");
            }
            finally
            {
                restore();
            }
        });

        test("logs an ERROR for a 5xx HttpException with correct statusCode in context", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/api/process", "POST");

                handler.report(new InternalServerErrorException("Database failure."), context);
                await log().flush();

                const record = transport.records().find((r) =>
                    r.level === LogLevel.ERROR && r.channel === "HTTP"
                );

                expect(record).toBeDefined();
                expect(record?.message).toBe("Unhandled exception on POST /api/process");
                expect(record?.context.method).toBe("POST");
                expect(record?.context.url).toBe("/api/process");
                expect(record?.context.statusCode).toBe(500);
                expect(record?.context.error).toBe("Database failure.");
            }
            finally
            {
                restore();
            }
        });

        test("log context includes the error stack when the thrown value is an Error", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/crash");
                const error = new Error("has a stack");

                handler.report(error, context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(record?.context.stack).toContain("has a stack");
            }
            finally
            {
                restore();
            }
        });

        test("log context includes a cause when the error has one", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/crash");
                const root = new Error("root cause");
                const error = new Error("wrapping error", { cause: root });

                handler.report(error, context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(record?.context.cause).toBe(root);
            }
            finally
            {
                restore();
            }
        });

        test("log message includes the HTTP method and path from the request context", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/users/42/profile", "DELETE");

                handler.report(new Error("boom"), context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(record?.message).toBe("Unhandled exception on DELETE /users/42/profile");
            }
            finally
            {
                restore();
            }
        });

        test("log context includes query string in the url field when the request has one", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/search?q=voltis&page=2");

                handler.report(new Error("boom"), context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(record?.context.url).toBe("/search?q=voltis&page=2");
                expect(record?.message).toBe("Unhandled exception on GET /search?q=voltis&page=2");
            }
            finally
            {
                restore();
            }
        });

        test("log context error field is a string (the error message) when the thrown value is an Error", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/crash");

                handler.report(new Error("failure string"), context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(typeof record?.context.error).toBe("string");
                expect(record?.context.error).toBe("failure string");
            }
            finally
            {
                restore();
            }
        });

        test("log context error field is a string representation when a non-Error is thrown", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/crash");

                handler.report("raw string thrown", context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(record?.context.error).toBe("raw string thrown");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("renderNotFound()", () => {
        test("renders a JSON 404 response with not_found code", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/missing");

            handler.renderNotFound(context);

            const body = await readResponseBody(context);
            expect(context.response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
            expect(body.message).toBe("404 Not Found");
        });
    });

    describe("renderMethodNotAllowed()", () => {
        test("renders a JSON 405 response with method_not_allowed code and sets Allow header", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/resource", "DELETE");

            handler.renderMethodNotAllowed(context, "GET, POST");

            const body = await readResponseBody(context);
            expect(context.response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(body.code).toBe("method_not_allowed");
            expect(body.message).toBe("405 Method Not Allowed");
            expect(context.response.toBunResponse().headers.get("Allow")).toBe("GET, POST");
        });

        test("Allow header reflects the provided allowHeader string exactly", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/resource");

            handler.renderMethodNotAllowed(context, "GET");

            expect(context.response.toBunResponse().headers.get("Allow")).toBe("GET");
        });
    });
});
