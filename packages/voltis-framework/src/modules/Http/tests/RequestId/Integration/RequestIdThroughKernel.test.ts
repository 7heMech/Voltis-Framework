import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestIdPolicy } from "@voltis/modules/Http/RequestId/RequestIdPolicy";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import {
    enableRequestIdsOnTestLogger,
    flushTestLogger,
    installCapturingLogger,
    type CapturingTransport,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import { PublicFolderBuilder } from "@voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";

/**
 * A request's id, followed through the HTTP kernel: where it is shown to
 * the client and which log records carry it.
 *
 * The id exists so that a response a visitor reports can be matched to
 * what the server logged. That only works if the response that most needs
 * it, an error, still has it. Regression: the id once belonged to the
 * request-logging middleware, which set the header before the handler ran
 * and scoped the logger around the handler alone. A handler that threw
 * lost both: the kernel reset the response, dropping the header, and
 * reported the exception outside the scope, so the record with the stack
 * trace carried no id. The kernel now owns both, so these cases run with
 * no request-logging middleware at all.
 */

const REQUEST_ID = "5466fd4a-b6ff-4693-9c9d-d9c199eaecbb";

type ObservedResponse = {
    readonly status: number;
    readonly requestIdHeader: string | null;
    readonly body: string;
};

function buildKernel(requestIdPolicy?: RequestIdPolicy): ReturnType<typeof createTestHttpKernel>
{
    const router = new Router();

    router.get("/ok", (context) => context.response.text("ok"));
    router.get("/ids", (context) => context.response.json({ onRequest: context.request.id, onContext: context.requestId }));
    router.get("/logs", (context) => {
        log().channel("Orders").info("from the handler");

        return context.response.text("logged");
    });
    router.get("/explodes", () => { throw new Error("internal detail"); });
    router.get("/gone", () => { throw new NotFoundException(); });
    router.post("/invalid", () => { throw new ValidationException({ title: ["required"] }); });
    router.get("/own-header", (context) => context.response.setHeader("X-Request-Id", "the-applications-own").text("ok"));

    const serviceContainer = createTestServiceContainer();

    return createTestHttpKernel(router.compile(serviceContainer), new MiddlewareGlobalRegistry(), null, {
        serviceContainer: serviceContainer,
        ...(requestIdPolicy !== undefined ? { requestIdPolicy: requestIdPolicy } : {}),
    });
}

function requestContext(path: string, requestId: string | null, accept: string = "application/json", method: string = "GET"): Context
{
    return testContext(new Request(`https://voltis.test${path}`, { method: method, headers: { Accept: accept } }), {
        requestId: requestId,
    });
}

async function send(kernel: ReturnType<typeof createTestHttpKernel>, context: Context): Promise<ObservedResponse>
{
    const response = await kernel.handle(context);

    return {
        status: response.status,
        requestIdHeader: response.headers.get("X-Request-Id"),
        body: await response.text(),
    };
}

describe("a request's id through the HTTP kernel (integration)", () => {
    let capturingTransport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() => {
        const capture = installCapturingLogger();

        capturingTransport = capture.transport;
        restoreLogger = capture.restore;
        enableRequestIdsOnTestLogger();
    });

    afterEach(() => {
        restoreLogger();
    });

    describe("request.id and context.requestId", () => {
        test("are the same id, the one the server gave the request", async () => {
            const observed = await send(buildKernel(), requestContext("/ids", REQUEST_ID));

            expect(JSON.parse(observed.body)).toEqual({ onRequest: REQUEST_ID, onContext: REQUEST_ID });
        });

        test("are both null for a request that was given no id", async () => {
            const observed = await send(buildKernel(), requestContext("/ids", null));

            expect(JSON.parse(observed.body)).toEqual({ onRequest: null, onContext: null });
        });
    });

    describe("the X-Request-Id response header", () => {
        test.each([
            ["a finished request", "/ok", "GET", HttpStatus.OK],
            ["a handler that threw", "/explodes", "GET", HttpStatus.INTERNAL_SERVER_ERROR],
            ["a thrown 404", "/gone", "GET", HttpStatus.NOT_FOUND],
            ["a path with no route", "/nowhere", "GET", HttpStatus.NOT_FOUND],
            ["a method the route does not answer", "/ok", "POST", HttpStatus.METHOD_NOT_ALLOWED],
            ["a failed validation", "/invalid", "POST", HttpStatus.UNPROCESSABLE_ENTITY],
            ["a HEAD request", "/ok", "HEAD", HttpStatus.OK],
        ])("is on the response to %s — an error response keeps the id an error path rebuilt it without", async (_, path, method, expectedStatus) => {
            const observed = await send(buildKernel(), requestContext(path, REQUEST_ID, "application/json", method));

            expect(observed.status).toBe(expectedStatus);
            expect(observed.requestIdHeader).toBe(REQUEST_ID);
        });

        test("is absent for a request that has no id — no header is invented", async () => {
            const observed = await send(buildKernel(), requestContext("/explodes", null));

            expect(observed.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(observed.requestIdHeader).toBeNull();
        });

        test("is absent when http.requestId.responseHeader is off, though the request still has its id", async () => {
            const kernel = buildKernel(RequestIdPolicy.fromConfig({ responseHeader: false }));
            const observed = await send(kernel, requestContext("/ids", REQUEST_ID));

            expect(observed.requestIdHeader).toBeNull();
            expect(JSON.parse(observed.body)).toEqual({ onRequest: REQUEST_ID, onContext: REQUEST_ID });
        });

        test("leaves a value the application set on the response — it has said which id its clients should see", async () => {
            const observed = await send(buildKernel(), requestContext("/own-header", REQUEST_ID));

            expect(observed.requestIdHeader).toBe("the-applications-own");
        });
    });

    describe("the X-Request-Id header on the responses the other cases leave out", () => {
        afterEach(() => {
            PublicFolderBuilder.removeAll();
        });

        function kernelWithEveryResponseShape(): ReturnType<typeof createTestHttpKernel>
        {
            const router = new Router();

            router.get("/cached", (context) => {
                context.response.etag("v1");

                return context.response.isNotModified(context.request, { convertToNotModified: true })
                    ? context.response
                    : context.response.text("cached");
            });
            router.get("/moved", (context) => context.response.redirect("/elsewhere"));
            router.get("/streamed", (context) => context.response.stream(async (stream) => {
                await stream.write("chunk");
            }));

            const folder = PublicFolderBuilder.create().file("robots.txt", "User-agent: *");
            const index = new PublicFileIndex({ publicFolderPath: folder.publicFolder, refreshesOnMiss: false });

            index.build();

            const serviceContainer = createTestServiceContainer();

            return createTestHttpKernel(router.compile(serviceContainer), new MiddlewareGlobalRegistry(), null, {
                serviceContainer: serviceContainer,
                publicFileIndex: index,
            });
        }

        test.each([
            ["a 304 to a client that holds the response", "/cached", { "If-None-Match": "\"v1\"" }, HttpStatus.NOT_MODIFIED],
            ["a public file", "/robots.txt", {}, HttpStatus.OK],
            ["a redirect", "/moved", {}, HttpStatus.FOUND],
            ["a streamed response", "/streamed", {}, HttpStatus.OK],
        ])("is on %s", async (_label, path, headers, expectedStatus) => {
            const context = testContext(new Request(`https://voltis.test${path}`, { headers: headers as Record<string, string> }), {
                requestId: REQUEST_ID,
            });
            const response = await kernelWithEveryResponseShape().handle(context);

            expect(response.status).toBe(expectedStatus);
            expect(response.headers.get("X-Request-Id")).toBe(REQUEST_ID);
            await response.text();
        });
    });

    describe("the JSON error body", () => {
        test.each([
            ["a handler that threw", "/explodes", "GET", { code: "internal_server_error", message: "500 Internal Server Error", requestId: REQUEST_ID }],
            ["a path with no route", "/nowhere", "GET", { code: "not_found", message: "404 Not Found", requestId: REQUEST_ID }],
            ["a thrown 404", "/gone", "GET", { code: "not_found", message: "404 Not Found.", requestId: REQUEST_ID }],
        ])("carries the id as requestId for %s, beside the code and message it always had", async (_, path, method, expectedBody) => {
            const observed = await send(buildKernel(), requestContext(path, REQUEST_ID, "application/json", method));

            expect(JSON.parse(observed.body)).toEqual(expectedBody);
        });

        test("carries it beside a failed validation's field errors", async () => {
            const observed = await send(buildKernel(), requestContext("/invalid", REQUEST_ID, "application/json", "POST"));
            const body = JSON.parse(observed.body) as Record<string, unknown>;

            expect(body.requestId).toBe(REQUEST_ID);
            expect(body.errors).toEqual({ title: ["required"] });
        });

        test("has no requestId key at all for a request with no id — never an empty one", async () => {
            const observed = await send(buildKernel(), requestContext("/nowhere", null));

            expect(JSON.parse(observed.body)).toEqual({ code: "not_found", message: "404 Not Found" });
        });

        test("has no requestId when http.requestId.errorResponses is off, while the header still carries the id", async () => {
            const kernel = buildKernel(RequestIdPolicy.fromConfig({ errorResponses: false }));
            const observed = await send(kernel, requestContext("/explodes", REQUEST_ID));

            expect(JSON.parse(observed.body)).toEqual({ code: "internal_server_error", message: "500 Internal Server Error" });
            expect(observed.requestIdHeader).toBe(REQUEST_ID);
        });
    });

    describe("the HTML error page", () => {
        test("shows the id for a handler that threw, and for a path with no route", async () => {
            const kernel = buildKernel();

            for (const path of ["/explodes", "/nowhere"])
            {
                const observed = await send(kernel, requestContext(path, REQUEST_ID, "text/html"));

                expect(observed.body).toContain(`<footer>Request ID: <code>${REQUEST_ID}</code></footer>`);
            }
        });

        test("shows none for a request with no id", async () => {
            const observed = await send(buildKernel(), requestContext("/explodes", null, "text/html"));

            expect(observed.body).toContain("<h1>500</h1>");
            expect(observed.body).not.toContain("<footer");
        });

        test("shows none when http.requestId.errorResponses is off", async () => {
            const kernel = buildKernel(RequestIdPolicy.fromConfig({ errorResponses: false }));
            const observed = await send(kernel, requestContext("/explodes", REQUEST_ID, "text/html"));

            expect(observed.body).toContain("<h1>500</h1>");
            expect(observed.body).not.toContain(REQUEST_ID);
        });
    });

    describe("the log records of a request", () => {
        test("a record the handler logs carries the request's id, with no middleware scoping the logger", async () => {
            await send(buildKernel(), requestContext("/logs", REQUEST_ID));
            await flushTestLogger();

            const handlerRecord = capturingTransport.records().find((record) => record.message === "from the handler");

            expect(handlerRecord?.extra.requestId).toBe(REQUEST_ID);
        });

        test("the record of an unhandled exception carries it — the record a quoted id most needs to find", async () => {
            await send(buildKernel(), requestContext("/explodes", REQUEST_ID));
            await flushTestLogger();

            const exceptionRecord = capturingTransport.records()
                .find((record) => record.message.startsWith("Unhandled exception"));

            expect(exceptionRecord).toBeDefined();
            expect(exceptionRecord?.extra.requestId).toBe(REQUEST_ID);
        });

        test("carry no id for a request that has none", async () => {
            await send(buildKernel(), requestContext("/explodes", null));
            await flushTestLogger();

            const exceptionRecord = capturingTransport.records()
                .find((record) => record.message.startsWith("Unhandled exception"));

            expect(exceptionRecord).toBeDefined();
            expect(Object.keys(exceptionRecord?.extra ?? {})).not.toContain("requestId");
        });

        test("stay with their own request when two are handled at once", async () => {
            const kernel = buildKernel();

            const [first, second] = await Promise.all([
                send(kernel, requestContext("/explodes", "first-request")),
                send(kernel, requestContext("/explodes", "second-request")),
            ]);
            await flushTestLogger();

            expect([first.requestIdHeader, second.requestIdHeader]).toEqual(["first-request", "second-request"]);
            expect(JSON.parse(first.body).requestId).toBe("first-request");
            expect(JSON.parse(second.body).requestId).toBe("second-request");

            const exceptionRecordIds = capturingTransport.records()
                .filter((record) => record.message.startsWith("Unhandled exception"))
                .map((record) => record.extra.requestId);

            expect(exceptionRecordIds.toSorted()).toEqual(["first-request", "second-request"]);
        });

        test("still carry the id when neither the header nor error responses show it", async () => {
            const kernel = buildKernel(RequestIdPolicy.fromConfig({ responseHeader: false, errorResponses: false }));
            const observed = await send(kernel, requestContext("/explodes", REQUEST_ID));
            await flushTestLogger();

            const exceptionRecord = capturingTransport.records()
                .find((record) => record.message.startsWith("Unhandled exception"));

            expect(observed.requestIdHeader).toBeNull();
            expect(exceptionRecord?.extra.requestId).toBe(REQUEST_ID);
        });
    });
});
