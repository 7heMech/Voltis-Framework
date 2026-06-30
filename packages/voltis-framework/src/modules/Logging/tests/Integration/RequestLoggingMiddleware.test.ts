import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { afterEach, describe, expect, test } from "bun:test";

import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { RequestLoggingMiddleware } from "@voltis/modules/Logging/Middleware/RequestLoggingMiddleware";
import { resetGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import {
    flushTestLogger,
    installCapturingLogger,
    type CapturingTransport,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

function makeContext(path: string, remoteIp: string | null = null): Context
{
    return testContext(new Request(`https://voltis.test${path}`), { remoteIp: remoteIp });
}

function emptyResponseFor(context: Context, status: HttpStatus): MiddlewareNext
{
    return async function() {
        context.response.setStatus(status);
        return context.response;
    };
}

/**
 * Run the middleware and flush the queue before returning. The middleware
 * uses `.info`/`.warn`/`.error` which dispatch through the async queue, so
 * tests must wait for the drain before they can observe records.
 */
async function runMiddlewareAndFlush(
    middleware: RequestLoggingMiddleware,
    context: Context,
    next: MiddlewareNext
): Promise<HttpResponse>
{
    try
    {
        const response = await middleware.handle(context, next);
        await flushTestLogger();
        return response;
    }
    catch (error)
    {
        await flushTestLogger();
        throw error;
    }
}

describe("RequestLoggingMiddleware (integration)", () => {
    let restoreLogger: () => void;
    let capturingTransport: CapturingTransport;

    function installLogger(): void
    {
        const installed = installCapturingLogger();
        restoreLogger = installed.restore;
        capturingTransport = installed.transport;
    }

    afterEach(() => {
        clearGlobalConfigState();
        if (restoreLogger !== undefined)
        {
            restoreLogger();
        }
        resetGlobalLogger();
    });

    describe("status → level mapping", () => {
        test("logs an INFO record for any status below 400", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/orders/42");

            const response = await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));
            expect(response.status).toBe(HttpStatus.OK);

            const accessRecord = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect(accessRecord).toBeDefined();
            expect(accessRecord!.level).toBe(LogLevel.INFO);
            expect(accessRecord!.message).toContain("GET /orders/42 -> 200");
            expect((accessRecord!.context as { status: number }).status).toBe(200);
        });

        test("logs a WARN record for 4xx responses", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/missing");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.NOT_FOUND));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect(record?.level).toBe(LogLevel.WARN);
            expect(record?.message).toContain("-> 404");
        });

        test("logs an ERROR record for 5xx responses", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/explode");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.INTERNAL_SERVER_ERROR));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect(record?.level).toBe(LogLevel.ERROR);
            expect(record?.message).toContain("-> 500");
        });
    });

    describe("X-Request-Id header", () => {
        test("stamps every response with an X-Request-Id matching the log record's requestId", async () => {
            // The header is what makes server-side logs correlatable with
            // client-side errors (curl -i, browser devtools, etc.).
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/users");

            const response = await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const headerValue = response.headers.get("X-Request-Id");
            expect(headerValue).not.toBeNull();

            if (headerValue === null)
            {
                throw new Error("X-Request-Id header was not set on the response");
            }

            expect(headerValue.length).toBeGreaterThan(0);

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            const recordRequestId = (record?.context as { requestId: string } | undefined)?.requestId;
            expect(recordRequestId).toBe(headerValue);
        });
    });

    describe("path exclusions", () => {
        test("does not log a record when request.path matches an entry in logging.requests.exclude", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/health", "/ping"]);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/health");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            // No HTTP record produced — the middleware should pass straight through.
            expect(capturingTransport.records().filter((r) => r.channel === "HTTP")).toHaveLength(0);
        });

        test("excluded paths still allow the response through unchanged (transparent pass-through)", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/health"]);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/health");

            const response = await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            expect(response.status).toBe(HttpStatus.OK);
        });

        test("uses strict equality — '/health' does not match '/health/42' (no prefix matching in v1)", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/health"]);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/health/42");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const httpRecords = capturingTransport.records().filter((r) => r.channel === "HTTP");
            expect(httpRecords).toHaveLength(1);
        });
    });

    describe("requests.enabled flag", () => {
        test("when enabled is false the middleware is a transparent pass-through — no record is produced", async () => {
            // The flag is the kill switch: setting it to false in config must
            // disable request logging entirely without removing the middleware.
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.enabled", false);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/anything");

            const response = await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            expect(response.status).toBe(HttpStatus.OK);
            expect(capturingTransport.records().filter((r) => r.channel === "HTTP")).toHaveLength(0);
        });

        test("defaults to enabled (true) when the flag is omitted — current default behaviour", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/some/path");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            expect(capturingTransport.records().filter((r) => r.channel === "HTTP")).toHaveLength(1);
        });
    });

    describe("includeIp opt-in", () => {
        test("does NOT include request IP in the log record by default — privacy/PII default", async () => {
            // Default behaviour is opt-out for IP logging. Operators must
            // explicitly opt in via logging.requests.includeIp = true.
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/users", "203.0.113.42");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect(record).toBeDefined();
            expect((record!.context as Record<string, unknown>).ip).toBeUndefined();
        });

        test("includes the remote IP in the log record when logging.requests.includeIp is true", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.includeIp", true);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/users", "203.0.113.42");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect((record!.context as Record<string, unknown>).ip).toBe("203.0.113.42");
        });

        test("omits the ip key when includeIp is true but the client IP is null (e.g. test contexts)", async () => {
            // We want the field absent rather than null — log aggregator
            // schemas should not see a mix of "string" and "null" types.
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.includeIp", true);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/users", null);

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            const recordedContext = record!.context as Record<string, unknown>;
            expect("ip" in recordedContext).toBe(false);
        });

        test("the error path also includes the IP when includeIp is true and the inner chain throws", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.includeIp", true);
            installTestConfigRepository(repository);

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/explodes", "203.0.113.42");

            const throwingNext: MiddlewareNext = async () => {
                throw new Error("downstream blew up");
            };

            await expect(runMiddlewareAndFlush(middleware, context, throwingNext))
                .rejects.toThrow("downstream blew up");

            const errorRecord = capturingTransport.records().find((r) => r.channel === "HTTP" && r.level === LogLevel.ERROR);
            expect(errorRecord).toBeDefined();
            expect((errorRecord!.context as Record<string, unknown>).ip).toBe("203.0.113.42");
        });
    });

    describe("error path", () => {
        test("logs an ERROR record on the HTTP channel and re-throws so the kernel still produces a 500", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/explodes");

            const throwingNext: MiddlewareNext = async () => {
                throw new Error("downstream blew up");
            };

            await expect(runMiddlewareAndFlush(middleware, context, throwingNext))
                .rejects.toThrow("downstream blew up");

            const errorRecord = capturingTransport.records().find((r) => r.channel === "HTTP" && r.level === LogLevel.ERROR);
            expect(errorRecord).toBeDefined();
            expect(errorRecord!.message).toContain("Request handling threw");
            expect((errorRecord!.context as Record<string, unknown>).error).toBeInstanceOf(Error);
        });
    });
});
