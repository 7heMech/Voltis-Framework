import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, spyOn, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { DefaultExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/DefaultExceptionHandler";
import { ErrorPageRenderer } from "#voltis/modules/Http/ExceptionHandling/ErrorPageRenderer";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "#voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "#voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "#voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "#voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "#voltis/modules/Http/Exceptions/GoneException";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { TooManyRequestsException } from "#voltis/modules/Http/Exceptions/TooManyRequestsException";
import { InternalServerErrorException } from "#voltis/modules/Http/Exceptions/InternalServerErrorException";
import { ServiceUnavailableException } from "#voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { NotAcceptableException } from "#voltis/modules/Http/Exceptions/NotAcceptableException";
import { ConflictingForwardedHeadersException } from "#voltis/modules/Http/Exceptions/ConflictingForwardedHeadersException";
import { UntrustedHostException } from "#voltis/modules/Http/Exceptions/UntrustedHostException";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import { TransportCeilingRejection } from "#voltis/modules/Http/TransportCeilingRejection";
import { InvalidHttpDateError } from "#voltis/modules/DateTime/Errors/InvalidHttpDateError";
import { EntityNotFoundError } from "#voltis/modules/Database/Errors/EntityNotFoundError";
import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { StaleEntityError } from "#voltis/modules/Database/Errors/StaleEntityError";
import {
    installCapturingLogger,
    ensureTestLoggerBootstrapped,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";

function createContext(path: string, method: string = "GET"): Context
{
    // These tests assert the JSON error shape, so they act as a JSON/API
    // client — the framework negotiates error responses and would otherwise
    // return an HTML page for a request with no `Accept` header.
    return testContext(new Request(`https://voltis.test${path}`, {
        method: method,
        headers: { Accept: "application/json" },
    }));
}

async function readResponseBody(context: Context): Promise<Record<string, unknown>>
{
    const bunResponse = context.response.toBunResponse();
    return JSON.parse(await bunResponse.text());
}

function createBrowserContext(path: string, method: string = "GET"): Context
{
    // A browser sends `Accept: text/html`, which `wantsJson()` resolves to
    // `false` — so the handler renders the negotiated HTML error page rather
    // than the JSON envelope. This is the counterpart to `createContext`, which
    // acts as a JSON/API client.
    return testContext(new Request(`https://voltis.test${path}`, {
        method: method,
        headers: { Accept: "text/html" },
    }));
}

async function readResponseHtml(context: Context): Promise<string>
{
    return await context.response.toBunResponse().text();
}

function responseContentType(context: Context): string | null
{
    return context.response.toBunResponse().headers.get("Content-Type");
}

describe("DefaultExceptionHandler", () => {
    describe("render()", () => {
        describe("HttpException subclasses render a JSON body with code and prefixed message", () => {
            test("BadRequestException renders 400 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new BadRequestException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.BAD_REQUEST);
                expect(body.code).toBe("bad_request");
                expect(body.message).toBe("400 Bad Request");
            });

            test("UnauthorisedException renders 401 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new UnauthorisedException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.UNAUTHORIZED);
                expect(body.code).toBe("unauthorised");
                expect(body.message).toBe("401 Unauthorized");
            });

            test("ForbiddenException renders 403 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new ForbiddenException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.FORBIDDEN);
                expect(body.code).toBe("forbidden");
                expect(body.message).toBe("403 Forbidden");
            });

            test("NotFoundException renders 404 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new NotFoundException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.NOT_FOUND);
                expect(body.code).toBe("not_found");
                expect(body.message).toBe("404 Not Found");
            });

            test("NotFoundException with custom message renders the custom message prefixed", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new NotFoundException("Event #42 not found."), context);

                const body = await readResponseBody(context);
                expect(body.message).toBe("404 Event #42 not found.");
            });

            test("ConflictException renders 409 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new ConflictException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.CONFLICT);
                expect(body.code).toBe("conflict");
                expect(body.message).toBe("409 Conflict");
            });

            test("GoneException renders 410 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new GoneException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.GONE);
                expect(body.code).toBe("gone");
                expect(body.message).toBe("410 Gone");
            });

            test("InternalServerErrorException renders 500 with code and prefixed message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new InternalServerErrorException(), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
                expect(body.message).toBe("500 Internal Server Error");
            });

            test("plain HttpException with any status and code renders correctly", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new HttpException(HttpStatus.BAD_REQUEST, "custom_code", "Custom."), context);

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

                await handler.render(new ValidationException(errors), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
                expect(body.code).toBe("validation_failed");
                expect(body.message).toBe("422 The given data was invalid.");
                expect(body.errors).toEqual(errors);
            });

            test("ValidationException with custom message prefixes the custom message", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new ValidationException({ name: ["required"] }, "Please fix errors."), context);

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

                await handler.render(new ValidationException({}), context);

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
                await handler.render(exception, context);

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

                await handler.render(new ValidationException(errors), context);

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

                await handler.render(new ValidationException(errors), context);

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

                await handler.render(new TooManyRequestsException(60), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
                expect(body.code).toBe("too_many_requests");
                expect(body.message).toBe("429 Too Many Requests");
                expect(context.response.toBunResponse().headers.get("Retry-After")).toBe("60");
            });

            test("TooManyRequestsException with null retryAfter does not set Retry-After header", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new TooManyRequestsException(null), context);

                expect(context.response.toBunResponse().headers.get("Retry-After")).toBeNull();
            });
        });

        describe("ServiceUnavailableException sets Retry-After header", () => {
            test("ServiceUnavailableException renders 503 and sets Retry-After when retryAfter is provided", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new ServiceUnavailableException(300), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
                expect(body.code).toBe("service_unavailable");
                expect(body.message).toBe("503 Service Unavailable");
                expect(context.response.toBunResponse().headers.get("Retry-After")).toBe("300");
            });

            test("ServiceUnavailableException with null retryAfter does not set Retry-After header", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new ServiceUnavailableException(null), context);

                expect(context.response.toBunResponse().headers.get("Retry-After")).toBeNull();
            });
        });

        describe("unknown errors fall back to 500", () => {
            test("a plain Error renders a 500 fallback with 'internal_server_error' code", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(new Error("Something went wrong."), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
                expect(body.message).toBe("500 Internal Server Error");
            });

            test("a non-Error thrown value renders a 500 fallback", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render("string error", context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
            });

            test("null thrown renders a 500 fallback", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(null, context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
            });
        });

        describe("renderServerError — the kernel's crash-fallback 500 negotiates like every other error", () => {
            // The kernel routes its last-resort 500s (a userland handler that
            // threw, a cookie-flush failure) through this method instead of
            // forcing JSON, so a browser gets the HTML error page and the
            // response carries Vary: Accept — consistent with every other 5xx.

            test("a JSON client gets the { code, message } envelope, status 500, and Vary: Accept", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/boom");

                handler.renderServerError(context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(body.code).toBe("internal_server_error");
                expect(body.message).toBe("500 Internal Server Error");
                expect(context.response.toBunResponse().headers.get("Vary")).toContain("Accept");
            });

            test("a browser gets the negotiated HTML error page, not the JSON envelope", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/boom");

                handler.renderServerError(context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(responseContentType(context)).toContain("text/html");
                expect(context.response.toBunResponse().headers.get("Vary")).toContain("Accept");
                expect(html).toContain("<h1>500</h1>");
                expect(html).toContain("<p>Internal Server Error</p>");
                expect(html.trimStart().startsWith("{")).toBe(false);
            });

            test("if the negotiated render itself throws, the safety floor emits the minimal JSON 500 and logs the failure", async () => {
                // The floor is what guarantees this last-resort path can NEVER
                // itself throw — a throw here would escape the kernel as an
                // unhandled rejection. Fault-inject the documented worst case (the
                // HTML error-page renderer faulting) by forcing ErrorPageRenderer
                // to throw, then assert the floor catches it: the response is reset
                // to the minimal JSON 500 that cannot itself throw, and the render
                // failure is logged at ERROR rather than swallowed.
                ensureTestLoggerBootstrapped();
                const { transport, restore } = installCapturingLogger();
                const rendererSpy = spyOn(ErrorPageRenderer.prototype, "render").mockImplementation(() => {
                    throw new Error("error-page renderer faulted");
                });

                try
                {
                    const handler = new DefaultExceptionHandler();
                    // A browser context takes the HTML branch — the one path that
                    // calls ErrorPageRenderer.render — so the spy's throw is what
                    // trips the floor.
                    const context = createBrowserContext("/boom");

                    handler.renderServerError(context);
                    await log().flush();

                    // Floored to the minimal JSON envelope (not HTML — that path threw).
                    const body = await readResponseBody(context);
                    expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                    expect(responseContentType(context)).toContain("application/json");
                    expect(body.code).toBe("internal_server_error");
                    expect(body.message).toBe("500 Internal Server Error");

                    // The render failure is surfaced, not silently swallowed.
                    const floorRecords = transport.records().filter(
                        (r) => r.message === "The default 500 renderer failed — emitting the minimal JSON fallback."
                    );
                    expect(floorRecords).toHaveLength(1);
                    expect(floorRecords[0]?.level).toBe(LogLevel.ERROR);
                }
                finally
                {
                    rendererSpy.mockRestore();
                    restore();
                }
            });
        });

        describe("InvalidHttpDateError maps to a 400 JSON body on the API path", () => {
            test("Regression: InvalidHttpDateError is mapped to 400 via its dedicated branch, NOT the 500 fallback (code is 'invalid-http-date', not 'internal_server_error')", async () => {
                // A malformed peer-supplied date header (`If-Modified-Since:
                // not a date`) is a client error, so the handler has a
                // dedicated branch that maps `InvalidHttpDateError` to 400.
                // The status alone does not pin that branch — the 500 fallback
                // would also produce a non-200. The path-unique signal is the
                // `code`: the dedicated branch surfaces the error's own
                // `"invalid-http-date"` code, whereas the fallback this branch
                // would collapse into on regression emits
                // `"internal_server_error"`. Pinning the code here means a
                // change that deleted the dedicated branch (letting the error
                // fall through to the 500 path) fails this test on the JSON
                // side, not only the HTML side.
                const handler = new DefaultExceptionHandler();
                const context = createContext("/page");

                await handler.render(new InvalidHttpDateError("not a date"), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.BAD_REQUEST);
                expect(body.code).toBe("invalid-http-date");
                // The offending input is embedded via JSON.stringify, so the
                // message carries the surrounding double quotes around the
                // input — confirming the error's own message, prefixed with the
                // 400 status, reaches the envelope verbatim.
                expect(body.message).toBe(
                    "400 Input \"not a date\" is not a valid RFC 7231 HTTP-date (IMF-fixdate, RFC 850, or asctime)."
                );
            });

            test("Regression: the InvalidHttpDateError JSON envelope is exactly { code, message } — the error's `input` field is not echoed into the body", async () => {
                // `InvalidHttpDateError` carries an extra `input` property
                // beyond `code`/`message`. The envelope must stay the stable
                // `{ code, message }` shape — the error's internal `input`
                // field must not widen it for API clients.
                const handler = new DefaultExceptionHandler();
                const context = createContext("/page");

                await handler.render(new InvalidHttpDateError("not a date"), context);

                const body = await readResponseBody(context);
                expect(Object.keys(body).sort()).toEqual(["code", "message"]);
            });
        });

        // The database module's not-found and stale errors are channel-
        // agnostic, like `ValidationException`; the HTTP boundary owns
        // their statuses. Their messages name a table and carry the
        // statement text, so the bodies are generic — the path-unique
        // signal for each branch is its code, which the 500 fallback would
        // replace with `internal_server_error`.
        describe("the database module's not-found and stale errors map to 404 and 409 with generic bodies", () => {
            const statementText = 'select "users"."id" from "users" where "users"."id" = $1 limit 1';

            test("RecordNotFoundError renders the generic 404 an unmatched route gets — its statement text never reaches the body", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/users/7");

                await handler.render(new RecordNotFoundError(statementText), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.NOT_FOUND);
                expect(body).toEqual({ code: "not_found", message: "404 Not Found" });
                expect(JSON.stringify(body)).not.toContain("users");
            });

            test("EntityNotFoundError, a repository's findOrFail(), takes the same 404 through its base class", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/users/7");

                await handler.render(new EntityNotFoundError("findOrFail()", "users", statementText), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.NOT_FOUND);
                expect(body).toEqual({ code: "not_found", message: "404 Not Found" });
            });

            test("StaleEntityError renders a generic 409 Conflict — the table it names never reaches the body", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/users/7", "PUT");

                await handler.render(new StaleEntityError("update-affected-no-row", "users", null, true), context);

                const body = await readResponseBody(context);
                expect(context.response.status).toBe(HttpStatus.CONFLICT);
                expect(body).toEqual({ code: "conflict", message: "409 Conflict" });
                expect(JSON.stringify(body)).not.toContain("users");
            });

            test("StaleEntityError on an unversioned table (the row was deleted since it was loaded) is the same 409", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/users/7", "PUT");

                await handler.render(new StaleEntityError("update-affected-no-row", "users", null, false), context);

                expect(context.response.status).toBe(HttpStatus.CONFLICT);
            });

            test("a browser gets the 404 and 409 as negotiated HTML pages, with no statement text", async () => {
                const handler = new DefaultExceptionHandler();
                const notFoundContext = createBrowserContext("/users/7");
                const conflictContext = createBrowserContext("/users/7", "PUT");

                await handler.render(new RecordNotFoundError(statementText), notFoundContext);
                await handler.render(new StaleEntityError("expected-version-mismatch", "users", null, true), conflictContext);

                expect(notFoundContext.response.status).toBe(HttpStatus.NOT_FOUND);
                expect(responseContentType(notFoundContext)).toBe("text/html; charset=utf-8");
                expect(await readResponseHtml(notFoundContext)).not.toContain("select");
                expect(conflictContext.response.status).toBe(HttpStatus.CONFLICT);
                expect(await readResponseHtml(conflictContext)).not.toContain("users");
            });
        });
    });

    describe("report()", () => {
        test("logs a thrown value String() cannot convert as it is, and answers it with a 500, never throwing", async () => {
            // Regression: report() called String() on the thrown value, so the
            // framework's last-resort handler threw on a prototype-less object.
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                handler.report(Object.create(null), context);
                await handler.render(Object.create(null), context);
                await log().flush();

                const errorRecords = transport.records().filter((record) => record.level === LogLevel.ERROR);

                expect(errorRecords).toHaveLength(1);
                expect(errorRecords[0]?.context["error"]).toEqual({});
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            }
            finally
            {
                restore();
            }
        });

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

        test("does not log the database module's not-found and stale errors, the 404 and 409 render() answers with", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");
                const statementText = 'select "users"."id" from "users" limit 1';

                handler.report(new RecordNotFoundError(statementText), context);
                handler.report(new EntityNotFoundError("firstOrFail()", "users", statementText), context);
                handler.report(new StaleEntityError("expected-version-mismatch", "users", null, true), context);
                await log().flush();

                expect(transport.records().filter((r) => r.level === LogLevel.ERROR)).toHaveLength(0);

                // The sentinel: the same handler still logs a plain error,
                // so the silence above is the dedicated branch, not a
                // logger that captures nothing.
                handler.report(new Error("an unmapped failure"), context);
                await log().flush();

                expect(transport.records().filter((r) => r.level === LogLevel.ERROR)).toHaveLength(1);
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
                expect((record?.context.error as Error | undefined)?.message).toBe("Unexpected crash.");
                expect(typeof (record?.context.error as Error | undefined)?.stack).toBe("string");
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
                expect((record?.context.error as Error | undefined)?.message).toBe("Database failure.");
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

                expect((record?.context.error as Error | undefined)?.stack).toContain("has a stack");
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

                expect((record?.context.error as Error | undefined)?.cause).toBe(root);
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

        test("log context holds the thrown Error itself, so the log writes its stack, its own fields and its cause", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();

            try
            {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/crash");

                const thrown = Object.assign(new Error("failure string"), { orderId: 42 });

                handler.report(thrown, context);
                await log().flush();

                const record = transport.records().find((r) => r.level === LogLevel.ERROR);

                expect(record?.context.error).toBe(thrown);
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

    describe("the client is told an exception's clientMessage, never its message", () => {
        /**
         * Each of these exceptions carries a message that says how the
         * server is set up, as the framework throws it. Only its short
         * clientMessage may reach the body or the error page.
         */
        const serverSetupRefusals: readonly (readonly [string, HttpException, string, string])[] = [
            [
                "conflicting forwarded headers",
                new ConflictingForwardedHeadersException(
                    "The request carried both the RFC 7239 Forwarded header and one or more legacy X-Forwarded-* headers. "
                    + "With RFC 7239 mode enabled, the edge proxy must send only Forwarded and strip the legacy headers."
                ),
                "400 Conflicting forwarded headers.",
                "RFC 7239",
            ],
            [
                "an untrusted host",
                new UntrustedHostException('The request Host "evil.example" is not in the configured trusted-hosts allowlist.'),
                "400 Untrusted Host",
                "evil.example",
            ],
            [
                "a body past the transport ceiling",
                TransportCeilingRejection.toPayloadTooLarge(new Error("Request body is too large")),
                "413 The request body is larger than this server accepts.",
                "Bun",
            ],
        ];

        for (const [refusal, exception, clientEnvelopeMessage, serverDetail] of serverSetupRefusals)
        {
            test(`a JSON client refused for ${refusal} is told the short message, and nothing of the server's detail`, async () => {
                const handler = new DefaultExceptionHandler();
                const context = createContext("/test");

                await handler.render(exception, context);

                const body = await readResponseBody(context);

                expect(body.message).toBe(clientEnvelopeMessage);
                expect(JSON.stringify(body)).not.toContain(serverDetail);
                expect(exception.message).toContain(serverDetail);
            });

            test(`a browser refused for ${refusal} gets an error page without the server's detail`, async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(exception, context);

                expect(await readResponseHtml(context)).not.toContain(serverDetail);
            });
        }

        test("an exception the application throws with a clientMessage is answered with it", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/test");

            await handler.render(
                new HttpException(HttpStatus.BAD_REQUEST, "bad_request", "Ledger 7 is locked by the nightly job.", {
                    clientMessage: "Try again later.",
                }),
                context
            );

            expect((await readResponseBody(context)).message).toBe("400 Try again later.");
        });
    });

    describe("the forwarded-request firewall's refusals are recorded for the server", () => {
        test("a conflicting forwarded header is recorded at debug level, saying what the edge proxy must send", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();
            // The refusals are recorded at debug level, which the
            // capturing logger's default level leaves out.
            getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

            try
            {
                new DefaultExceptionHandler().report(new ConflictingForwardedHeadersException(), createContext("/test"));
                await log().flush();

                const records = transport.records().filter((record) => record.channel === "HTTP");

                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.DEBUG);
                expect(records[0]?.message).toContain("the edge proxy must send only Forwarded");
                expect(records[0]?.context["code"]).toBe("conflicting_forwarded_headers");
            }
            finally
            {
                restore();
            }
        });

        test("an untrusted host is recorded at debug level with the host, cut to 200 code points", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();
            // The refusals are recorded at debug level, which the
            // capturing logger's default level leaves out.
            getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);
            const longHost = `${"a".repeat(250)}.example`;

            try
            {
                const context = testContext(new Request(`https://${longHost}/test`, { headers: { Accept: "application/json" } }));

                new DefaultExceptionHandler().report(new UntrustedHostException(), context);
                await log().flush();

                const records = transport.records().filter((record) => record.channel === "HTTP");

                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.DEBUG);
                expect(records[0]?.message).toContain("'http.trustedHosts'");
                expect(records[0]?.context["host"]).toBe("a".repeat(200));
            }
            finally
            {
                restore();
            }
        });
    });

    describe("an input limit's refusals are recorded for the server", () => {
        test("a refusal by an input limit is recorded at debug level with the setting and its value, which the client is not told", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();
            // The refusals are recorded at debug level, which the
            // capturing logger's default level leaves out.
            getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);
            const refusal = new InputLimitExceededException(
                "The request body holds more than 100000 values, the 'http.jsonBody.maxValues' limit.",
                "http.jsonBody.maxValues",
                100_000,
                { clientMessage: "The request body holds more values than this server accepts." }
            );

            try
            {
                const context = createContext("/test");

                new DefaultExceptionHandler().report(refusal, context);
                await log().flush();
                await new DefaultExceptionHandler().render(refusal, context);

                const records = transport.records().filter((record) => record.channel === "HTTP");

                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.DEBUG);
                expect(records[0]?.message).toContain("past one of the input limits in config/http.ts");
                expect(records[0]?.context["code"]).toBe("malformed_input");
                expect(records[0]?.context["setting"]).toBe("http.jsonBody.maxValues");
                expect(records[0]?.context["limit"]).toBe(100_000);
                expect(JSON.stringify(await readResponseBody(context))).not.toContain("http.jsonBody");
            }
            finally
            {
                restore();
            }
        });

        // A MalformedInputException is public, so an application can throw it for input it
        // cannot accept. Recording it as an input limit's refusal would send an operator to
        // a setting that had nothing to do with it.
        test("a MalformedInputException an application throws is not recorded, since no input limit refused it", async () => {
            ensureTestLoggerBootstrapped();
            const { transport, restore } = installCapturingLogger();
            getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

            try
            {
                new DefaultExceptionHandler().report(new MalformedInputException("The import file names no columns."), createContext("/test"));
                await log().flush();

                expect(transport.records().filter((record) => record.channel === "HTTP")).toEqual([]);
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

    // The blocks below exercise the OTHER branch of `renderNegotiated`: a
    // browser client (`Accept: text/html`) receives the built-in HTML error
    // page instead of the JSON envelope. The same exception that is a JSON body
    // for an API caller must be an HTML page for a browser, with the same status
    // code and any `Retry-After` / `Allow` headers preserved across the branch.
    // `wantsJson()` is the single decision point; these tests confirm the HTML
    // side of every terminal branch in `render()`, `renderNotFound()`, and
    // `renderMethodNotAllowed()`.
    describe("negotiated HTML rendering for browser clients (Accept: text/html)", () => {
        describe("response carries a text/html Content-Type on the HTML branch", () => {
            test("a browser request yields a text/html (charset utf-8) Content-Type", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new NotFoundException(), context);

                expect(responseContentType(context)).toBe("text/html; charset=utf-8");
            });
        });

        describe("HttpException subclasses render an HTML page with the status in the heading", () => {
            test("BadRequestException renders a 400 HTML page", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new BadRequestException(), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.BAD_REQUEST);
                expect(html.startsWith("<!doctype html>")).toBe(true);
                expect(html).toContain("<h1>400</h1>");
                expect(html).toContain("<p>Bad Request</p>");
            });

            test("a generic HttpException renders its status in the heading and its message, without the status, in the paragraph", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new HttpException(HttpStatus.CONFLICT, "custom_code", "Custom."), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.CONFLICT);
                expect(html).toContain("<h1>409</h1>");
                expect(html).toContain("<p>Custom.</p>");
            });

            test("NotAcceptableException (406) is rendered negotiated through the generic HttpException path", async () => {
                // `NotAcceptableException` is a plain `HttpException` (406), so it
                // falls through to the generic branch and is rendered as HTML for
                // a browser — there is no dedicated 406 short-circuit.
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new NotAcceptableException(), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
                expect(html).toContain("<h1>406</h1>");
                expect(html).toContain("<p>Not Acceptable</p>");
            });
        });

        describe("ValidationException renders an HTML page listing the field names", () => {
            test("ValidationException renders a 422 HTML page that lists each invalid field name", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");
                const errors = { email: ["required", "invalid format"], name: ["too short"] };

                await handler.render(new ValidationException(errors), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
                expect(responseContentType(context)).toBe("text/html; charset=utf-8");
                expect(html).toContain("<h1>422</h1>");
                expect(html).toContain("<p>The given data was invalid.</p>");
                // The field names appear in the rendered list.
                expect(html).toContain("<strong>email</strong>: required, invalid format");
                expect(html).toContain("<strong>name</strong>: too short");
            });

            test("Regression: a hostile validation field name is HTML-escaped on the browser path (XSS guard end-to-end)", async () => {
                // The handler passes `error.errors` straight to the renderer, so
                // the renderer's escaping must hold through the full handler path.
                // A field name a hostile client controls must never reach the
                // page as live markup.
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(
                    new ValidationException({ "<script>alert(1)</script>": ["required"] }),
                    context
                );

                const html = await readResponseHtml(context);
                expect(html).not.toContain("<script>alert(1)</script>");
                expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
            });
        });

        describe("Retry-After survives into the HTML branch (header is set before negotiation)", () => {
            test("Regression: TooManyRequestsException sets Retry-After AND renders HTML — the header is present on the HTML path", async () => {
                // The branch sets `Retry-After` before calling `renderNegotiated`,
                // and the HTML content method only touches status/body/Content-Type.
                // Pin that the header is NOT lost when the client wants HTML.
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new TooManyRequestsException(60), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
                expect(responseContentType(context)).toBe("text/html; charset=utf-8");
                expect(context.response.toBunResponse().headers.get("Retry-After")).toBe("60");
                expect(html).toContain("<h1>429</h1>");
                expect(html).toContain("<p>Too Many Requests</p>");
            });

            test("Regression: ServiceUnavailableException sets Retry-After AND renders HTML — the header is present on the HTML path", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new ServiceUnavailableException(300), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
                expect(context.response.toBunResponse().headers.get("Retry-After")).toBe("300");
                expect(html).toContain("<h1>503</h1>");
                expect(html).toContain("<p>Service Unavailable</p>");
            });
        });

        describe("InvalidHttpDateError maps to a 400 HTML page on the browser path", () => {
            test("InvalidHttpDateError renders a 400 HTML page (malformed peer date header is a client error, not a 500)", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new InvalidHttpDateError("not a date"), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.BAD_REQUEST);
                expect(html).toContain("<h1>400</h1>");
                // The error message embeds the offending input via JSON.stringify,
                // whose surrounding quotes are HTML-escaped in the page.
                expect(html).toContain("<p>Input &quot;not a date&quot; is not a valid RFC 7231 HTTP-date");
            });
        });

        describe("the 500 fallback renders an HTML page for unknown errors", () => {
            test("a plain Error renders a 500 HTML page with the fixed message, never the error's own", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render(new Error("internal detail that must not leak"), context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(html).toContain("<h1>500</h1>");
                // The fallback message is the fixed string, NOT the Error's own
                // message — internal detail must never reach the page.
                expect(html).toContain("<p>Internal Server Error</p>");
                expect(html).not.toContain("internal detail that must not leak");
            });

            test("Regression: the 500 HTML page carries no stack trace even though the thrown Error has one", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");
                const error = new Error("boom");

                // The Error genuinely has a stack — the page still must not show it.
                expect(typeof error.stack).toBe("string");

                await handler.render(error, context);

                const html = await readResponseHtml(context);
                expect(html).not.toMatch(/\n\s*at \S+ \(/);
                expect(html).not.toContain("node_modules");
            });

            test("a non-Error thrown value renders a 500 HTML page", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/page");

                await handler.render("string error", context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(html).toContain("<h1>500</h1>");
            });
        });

        describe("renderNotFound() on the browser path", () => {
            test("renders a 404 HTML page with the status in the heading", async () => {
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/missing");

                handler.renderNotFound(context);

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.NOT_FOUND);
                expect(responseContentType(context)).toBe("text/html; charset=utf-8");
                expect(html).toContain("<h1>404</h1>");
                expect(html).toContain("<p>Not Found</p>");
            });
        });

        describe("renderMethodNotAllowed() on the browser path", () => {
            test("Regression: 405 sets the Allow header AND renders HTML — the header is present on the HTML path", async () => {
                // Mirror of the JSON-path assertion: the `Allow` header is set
                // before negotiation and must survive the HTML branch.
                const handler = new DefaultExceptionHandler();
                const context = createBrowserContext("/resource", "DELETE");

                handler.renderMethodNotAllowed(context, "GET, POST");

                const html = await readResponseHtml(context);
                expect(context.response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
                expect(context.response.toBunResponse().headers.get("Allow")).toBe("GET, POST");
                expect(html).toContain("<h1>405</h1>");
                expect(html).toContain("<p>Method Not Allowed</p>");
            });
        });
    });

    // The JSON envelope `{ code, message }` (plus `errors` for validation) is a
    // stable part of the framework's public API. These tests pin the exact key
    // set on each terminal branch so a future renderer change cannot silently
    // widen or rename the envelope for API clients.
    describe("Regression: the JSON error envelope shape is exactly { code, message } (plus errors for validation)", () => {
        test("a generic HttpException JSON body has exactly the keys code and message — no extras", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/test");

            await handler.render(new HttpException(HttpStatus.BAD_REQUEST, "bad_request", "Bad Request"), context);

            const body = await readResponseBody(context);
            expect(Object.keys(body).sort()).toEqual(["code", "message"]);
        });

        test("the 500 fallback JSON body has exactly the keys code and message — no stack or cause leaks", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/test");

            await handler.render(new Error("secret internal detail"), context);

            const body = await readResponseBody(context);
            expect(Object.keys(body).sort()).toEqual(["code", "message"]);
            // The internal Error message must not surface in the envelope.
            expect(body.message).toBe("500 Internal Server Error");
        });

        test("a Retry-After branch (429) still produces exactly the { code, message } envelope — the header is not echoed into the body", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/test");

            await handler.render(new TooManyRequestsException(60), context);

            const body = await readResponseBody(context);
            expect(Object.keys(body).sort()).toEqual(["code", "message"]);
        });

        test("renderNotFound() produces exactly the { code, message } envelope", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/missing");

            handler.renderNotFound(context);

            const body = await readResponseBody(context);
            expect(Object.keys(body).sort()).toEqual(["code", "message"]);
        });

        test("renderMethodNotAllowed() produces exactly the { code, message } envelope — the Allow header is not echoed into the body", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/resource", "DELETE");

            handler.renderMethodNotAllowed(context, "GET, POST");

            const body = await readResponseBody(context);
            expect(Object.keys(body).sort()).toEqual(["code", "message"]);
        });

        test("only ValidationException widens the envelope with an errors key (exactly code, errors, message)", async () => {
            const handler = new DefaultExceptionHandler();
            const context = createContext("/test");

            await handler.render(new ValidationException({ email: ["required"] }), context);

            const body = await readResponseBody(context);
            expect(Object.keys(body).sort()).toEqual(["code", "errors", "message"]);
        });
    });
});
