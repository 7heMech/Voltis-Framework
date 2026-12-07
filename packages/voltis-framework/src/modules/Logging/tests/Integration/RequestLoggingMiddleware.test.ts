import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { afterEach, describe, expect, test } from "bun:test";

import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RequestEnding } from "@voltis/modules/Http/Session/Types/RequestEnding";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { LoggerConfigurator } from "@voltis/modules/Logging/Config/LoggerConfigurator";
import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";
import { LoggerError } from "@voltis/modules/Logging/Errors/LoggerError";
import { Logger } from "@voltis/modules/Logging/Logger";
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
 * Run the middleware, then do what the HTTP kernel does once it has
 * finalised a response: call the listeners registered with
 * `context.onResponseFinalised()`, with the response and how the request
 * ended. The middleware writes its record from such a listener, so with
 * no kernel in the test this step is what makes the record appear. The
 * queue is flushed before returning, since the record is dispatched
 * through it.
 */
async function runMiddlewareAndFlush(
    middleware: RequestLoggingMiddleware,
    context: Context,
    next: MiddlewareNext,
    requestEnding: RequestEnding = "completed"
): Promise<HttpResponse>
{
    const response = await middleware.handle(context, next);

    for (const notifyResponseFinalised of context.closeResponseFinalisedListeners())
    {
        notifyResponseFinalised(response, requestEnding);
    }

    await flushTestLogger();

    return response;
}

/**
 * A kernel with the request-logging middleware as its one global
 * middleware and the given routes, for the cases only the kernel can
 * produce: a handler that throws has its exception turned into a response
 * after every middleware has unwound.
 */
function kernelWithRequestLog(registerRoutes: (router: Router) => void): ReturnType<typeof createTestHttpKernel>
{
    const router = new Router();
    registerRoutes(router);

    const serviceContainer = createTestServiceContainer();
    serviceContainer.registerFrameworkSingleton(
        RequestLoggingMiddleware,
        new RequestLoggingMiddleware(),
        "RequestLoggingMiddleware"
    );

    const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
    middlewareGlobalRegistry.registerBeforeMiddleware(RequestLoggingMiddleware);

    return createTestHttpKernel(router.compile(serviceContainer), middlewareGlobalRegistry, null, {
        serviceContainer: serviceContainer,
    });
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

    describe("the request's id", () => {
        test("names the request's id on the record, so the record can be matched to the response's X-Request-Id header", async () => {
            // The id is the request's own (`request.id`), which the HTTP
            // kernel sends as the header. The record must carry that same
            // id, or the two cannot be matched.
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = testContext(new Request("https://voltis.test/users"), { requestId: "request-id-of-this-test" });

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect((record?.context as { requestId?: string } | undefined)?.requestId).toBe("request-id-of-this-test");
        });

        test("writes a record with no requestId for a request that has no id (http.requestId.enabled off)", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/users");

            await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            const record = capturingTransport.records().find((r) => r.channel === "HTTP");
            expect(record).toBeDefined();
            expect(Object.keys(record?.context ?? {})).not.toContain("requestId");
        });

        test("leaves the X-Request-Id header to the HTTP kernel — the middleware sets no header itself", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = testContext(new Request("https://voltis.test/users"), { requestId: "request-id-of-this-test" });

            const response = await runMiddlewareAndFlush(middleware, context, emptyResponseFor(context, HttpStatus.OK));

            expect(response.headers.has("X-Request-Id")).toBe(false);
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

        test("matches a whole-path entry exactly — '/health' does not match '/health/42'", async () => {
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
    });

    describe("a request whose handler throws", () => {
        // A thrown exception unwinds through every middleware before the
        // kernel turns it into a response, so the middleware cannot know the
        // status as the exception passes. Regression: it once logged every
        // such request at ERROR as it passed, whatever it became, so a
        // visitor's mistake (a thrown 404, a failed validation) read as a
        // server error, and a real 500 was logged twice.

        function requestLogRecords(): readonly LogRecord[]
        {
            return capturingTransport.records().filter((record) => record.channel === "HTTP" && record.message.includes(" -> "));
        }

        test("a thrown 404 is one WARN record naming the status it became — never an ERROR", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.get("/posts/7", () => { throw new NotFoundException(); });
            });

            const response = await kernel.handle(makeContext("/posts/7"));
            await flushTestLogger();

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(requestLogRecords().map((record) => [record.level, record.message.replace(/ \(.*\)$/, "")]))
                .toEqual([[LogLevel.WARN, "GET /posts/7 -> 404"]]);
            expect(capturingTransport.records().filter((record) => record.level >= LogLevel.ERROR)).toEqual([]);
        });

        test("a failed validation is one WARN record at 422", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.post("/posts", () => { throw new ValidationException({ title: ["required"] }); });
            });

            const response = await kernel.handle(testContext(new Request("https://voltis.test/posts", {
                method: "POST",
                headers: { Accept: "application/json" },
            })));
            await flushTestLogger();

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
            expect(requestLogRecords().map((record) => [record.level, record.message.replace(/ \(.*\)$/, "")]))
                .toEqual([[LogLevel.WARN, "POST /posts -> 422"]]);
        });

        test("a thrown error is one ERROR record at 500, without the exception — the exception handler reports that, once", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.get("/explodes", () => { throw new Error("downstream blew up"); });
            });

            const response = await kernel.handle(makeContext("/explodes"));
            await flushTestLogger();

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);

            const [requestLogRecord, ...otherRequestLogRecords] = requestLogRecords();

            expect(otherRequestLogRecords).toEqual([]);
            expect(requestLogRecord?.level).toBe(LogLevel.ERROR);
            expect(requestLogRecord?.message).toContain("GET /explodes -> 500");
            expect((requestLogRecord?.context as Record<string, unknown>).status).toBe(500);
            expect(Object.keys(requestLogRecord?.context ?? {})).not.toContain("error");

            // The exception is still reported, by the default handler, as
            // its own record: one report of the failure, not two.
            const exceptionRecords = capturingTransport.records()
                .filter((record) => record.message.startsWith("Unhandled exception"));

            expect(exceptionRecords).toHaveLength(1);
        });

        test("the IP is on a thrown request's record too when includeIp is on", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.includeIp", true);
            installTestConfigRepository(repository);

            const kernel = kernelWithRequestLog((router) => {
                router.get("/explodes", () => { throw new Error("downstream blew up"); });
            });

            await kernel.handle(makeContext("/explodes", "203.0.113.42"));
            await flushTestLogger();

            expect((requestLogRecords()[0]?.context as Record<string, unknown>).ip).toBe("203.0.113.42");
        });

        test("the middleware writes nothing as the exception passes through it — the record waits for the response", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const middleware = new RequestLoggingMiddleware();
            const context = makeContext("/explodes");

            const throwingNext: MiddlewareNext = async () => {
                throw new Error("downstream blew up");
            };

            await expect(middleware.handle(context, throwingNext)).rejects.toThrow("downstream blew up");
            await flushTestLogger();

            expect(capturingTransport.records().filter((record) => record.channel === "HTTP")).toEqual([]);
        });
    });

    describe("a request that was aborted", () => {
        test("a client that disconnected is one INFO record with no status — nothing was sent to anyone", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const abortBroker = RequestAbortBroker.standalone();
            const middleware = new RequestLoggingMiddleware();
            const context = testContext(new Request("https://voltis.test/reports"), { abortBroker: abortBroker });

            const disconnectingNext: MiddlewareNext = async () => {
                abortBroker.abortForClientDisconnect();

                // The placeholder the kernel leaves for a request nobody
                // is left to read.
                return context.response.empty(HttpStatus.INTERNAL_SERVER_ERROR);
            };

            await runMiddlewareAndFlush(middleware, context, disconnectingNext, "aborted");

            const records = capturingTransport.records().filter((record) => record.channel === "HTTP");

            expect(records.map((record) => record.level)).toEqual([LogLevel.INFO]);
            expect(records[0]?.message).toContain("GET /reports -> client disconnected");

            const recordedContext = records[0]?.context as Record<string, unknown>;

            expect(recordedContext.clientDisconnected).toBe(true);
            expect("status" in recordedContext).toBe(false);
        });

        test("a request the shutdown drain ended is written with the 503 its waiting client was sent", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const abortBroker = RequestAbortBroker.standalone();
            const middleware = new RequestLoggingMiddleware();
            const context = testContext(new Request("https://voltis.test/reports"), { abortBroker: abortBroker });

            const drainedNext: MiddlewareNext = async () => {
                abortBroker.abortForServerShutdown();

                return context.response.empty(HttpStatus.SERVICE_UNAVAILABLE);
            };

            await runMiddlewareAndFlush(middleware, context, drainedNext, "aborted");

            const records = capturingTransport.records().filter((record) => record.channel === "HTTP");

            expect(records.map((record) => record.level)).toEqual([LogLevel.ERROR]);
            expect(records[0]?.message).toContain("GET /reports -> 503");
        });
    });

    describe("the method that was sent", () => {
        // A form's POST that the override handles as a PUT is logged as the
        // PUT it ran, and names the POST that arrived, so the record can
        // be matched to a proxy's log of the same request.

        function requestLogRecords(): readonly LogRecord[]
        {
            return capturingTransport.records().filter((record) => record.channel === "HTTP" && record.message.includes(" -> "));
        }

        function spoofedPost(path: string): Context
        {
            return testContext(new Request(`https://voltis.test${path}`, { method: "POST", headers: { Accept: "application/json" } }), { allowMethodSpoofing: true });
        }

        test("a finished request handled as another method carries sentMethod beside its method", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.put("/posts/7", (context) => context.response.json({ ok: true }));
            });

            await kernel.handle(spoofedPost("/posts/7?_method=PUT"));
            await flushTestLogger();

            expect(requestLogRecords().map((record) => [record.message.replace(/ \(.*\)$/, ""), record.context["sentMethod"]]))
                .toEqual([["PUT /posts/7 -> 200", "POST"]]);
        });

        test("the record of a handler that threw carries sentMethod too", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.delete("/posts/7", () => { throw new NotFoundException(); });
            });

            await kernel.handle(spoofedPost("/posts/7?_method=DELETE"));
            await flushTestLogger();

            expect(requestLogRecords().map((record) => record.context["sentMethod"])).toEqual(["POST"]);
        });

        test("a request handled as the method that was sent carries no sentMethod", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.post("/posts", (context) => context.response.json({ ok: true }));
            });

            await kernel.handle(spoofedPost("/posts?_method=TRACE"));
            await flushTestLogger();

            const records = requestLogRecords();

            // `_method` may name only PUT, PATCH or DELETE, so this POST is
            // handled as the POST it is.
            expect(records.map((record) => record.message.replace(/ \(.*\)$/, ""))).toEqual(["POST /posts -> 200"]);
            expect(Object.hasOwn(records[0]?.context ?? {}, "sentMethod")).toBe(false);
        });
    });

    describe("path exclusions through the kernel, the boot and finalisation", () => {
        function requestLogRecords(): readonly LogRecord[]
        {
            return capturingTransport.records().filter((record) => record.channel === "HTTP" && record.message.includes(" -> "));
        }

        function requestTo(path: string, requestId: string | null = null): Context
        {
            return testContext(new Request(`https://voltis.test${path}`, { headers: { Accept: "application/json" } }), { requestId: requestId });
        }

        test("a skipped path writes no record, and keeps its X-Request-Id header", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/health"]);
            installTestConfigRepository(repository);

            const kernel = kernelWithRequestLog((router) => {
                router.get("/health", (context) => context.response.text("ok"));
            });
            const response = await kernel.handle(requestTo("/health", "req-health"));
            await flushTestLogger();

            expect(requestLogRecords()).toEqual([]);
            expect(response.headers.get("X-Request-Id")).toBe("req-health");
        });

        test("a whole path is skipped with a query string beside it, since the path is matched without it", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/health"]);
            installTestConfigRepository(repository);

            const kernel = kernelWithRequestLog((router) => {
                router.get("/health", (context) => context.response.text("ok"));
            });
            await kernel.handle(requestTo("/health?probe=1"));
            await flushTestLogger();

            expect(requestLogRecords()).toEqual([]);
        });

        test("a list that changes is followed at the next request", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/a"]);
            installTestConfigRepository(repository);

            const kernel = kernelWithRequestLog((router) => {
                router.get("/a", (context) => context.response.text("a"));
                router.get("/b", (context) => context.response.text("b"));
            });

            await kernel.handle(requestTo("/a"));
            repository.set("logging.requests.exclude", ["/b"]);
            await kernel.handle(requestTo("/a"));
            await kernel.handle(requestTo("/b"));
            await flushTestLogger();

            expect(requestLogRecords().map((record) => record.message.replace(/ \(.*\)$/, ""))).toEqual(["GET /a -> 200"]);
        });

        test.each([
            ["an entry it cannot read", ["health"], "which is not a request path"],
            ["a value that is not a list", "/health", "must be a list of request paths"],
        ])("the boot fails through the logger's configuration for %s", (_label, exclude, phrase) => {
            const configurator = new LoggerConfigurator({ applicationBasePath: "/app" });
            const logger = new Logger({ minimumLevel: LogLevel.INFO, defaultChannel: "Voltis", transports: [], processors: [], queueMaxSize: 100 });
            const configShape = {
                level: "info",
                default: "app",
                channels: [{ name: "app" }],
                transports: [{ driver: "null" }],
                requests: { exclude: exclude },
            } as unknown as LoggingConfigShape;

            expect(() => configurator.apply(logger, configShape)).toThrow(LoggerError);
            expect(() => configurator.apply(logger, configShape)).toThrow(phrase);
        });

        test("a response replaced as it is finalised, because a cookie cannot be written, is logged at the 500 the client is sent", async () => {
            installLogger();
            installTestConfigRepository(new ConfigRepository());

            const kernel = kernelWithRequestLog((router) => {
                router.get("/theme", (context) => context.response.cookie(Cookie.create("__Host-theme", "dark").domain("example.test")).json({ ok: true }));
            });
            const response = await kernel.handle(requestTo("/theme"));
            await flushTestLogger();

            expect(response.status).toBe(500);
            expect(requestLogRecords().map((record) => [record.message.replace(/ \(.*\)$/, ""), record.level])).toEqual([["GET /theme -> 500", LogLevel.ERROR]]);
        });

        test("a skipped path that throws writes no request-log record, and its exception is still reported", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.exclude", ["/explodes"]);
            installTestConfigRepository(repository);

            const kernel = kernelWithRequestLog((router) => {
                router.get("/explodes", () => { throw new Error("the handler failed"); });
            });
            const response = await kernel.handle(requestTo("/explodes"));
            await flushTestLogger();

            expect(response.status).toBe(500);
            expect(requestLogRecords()).toEqual([]);
            expect(capturingTransport.records().some((record) => record.level === LogLevel.ERROR && LogValueNormaliser.toText(record.context).includes("the handler failed"))).toBe(true);
        });

        test("with logging.requests.enabled off, no listener is registered for the request", async () => {
            installLogger();
            const repository = new ConfigRepository();
            repository.set("logging.requests.enabled", false);
            installTestConfigRepository(repository);

            const context = makeContext("/anything");

            await new RequestLoggingMiddleware().handle(context, emptyResponseFor(context, HttpStatus.OK));

            expect(context.closeResponseFinalisedListeners()).toEqual([]);
        });
    });
});

