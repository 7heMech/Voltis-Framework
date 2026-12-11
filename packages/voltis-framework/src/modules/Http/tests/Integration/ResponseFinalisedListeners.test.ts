import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { ResponseAlreadyFinalisedError } from "#voltis/modules/Http/Errors/ResponseAlreadyFinalisedError";
import { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RequestEnding } from "#voltis/modules/Http/Session/Types/RequestEnding";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import {
    flushTestLogger,
    installCapturingLogger,
    type CapturingTransport,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `context.onResponseFinalised()` is how code that ran before a handler
 * learns what the request came to. A handler that throws unwinds through
 * every middleware before the kernel turns its exception into a response,
 * so nothing after an `await next()` ever sees that response. A listener
 * does: the kernel calls it with the response the client is sent. The
 * request log depends on this to name the right status.
 */

type Observation = {
    readonly status: number;
    readonly requestEnding: RequestEnding;
    readonly requestIdHeader: string | null;
};

function buildKernel(registerRoutes: (router: Router) => void): ReturnType<typeof createTestHttpKernel>
{
    const router = new Router();
    registerRoutes(router);

    const serviceContainer = createTestServiceContainer();

    return createTestHttpKernel(router.compile(serviceContainer), new MiddlewareGlobalRegistry(), null, {
        serviceContainer: serviceContainer,
    });
}

function requestContext(path: string, method: string = "GET"): Context
{
    return testContext(new Request(`https://voltis.test${path}`, { method: method, headers: { Accept: "application/json" } }), {
        requestId: "id-of-this-request",
    });
}

/** Registers a listener on `context` that records what it is called with. */
function observeFinalisation(context: Context): Observation[]
{
    const observations: Observation[] = [];

    context.onResponseFinalised((response, requestEnding) => {
        observations.push({
            status: response.status,
            requestEnding: requestEnding,
            requestIdHeader: response.headers.get("X-Request-Id"),
        });
    });

    return observations;
}

describe("context.onResponseFinalised() through the HTTP kernel (integration)", () => {
    let capturingTransport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() => {
        const capture = installCapturingLogger();

        capturingTransport = capture.transport;
        restoreLogger = capture.restore;
    });

    afterEach(() => {
        restoreLogger();
    });

    describe("what a listener is given", () => {
        test("a finished request: the response the handler built, ended as completed", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok", HttpStatus.CREATED));
            });
            const context = requestContext("/ok");
            const observations = observeFinalisation(context);

            await kernel.handle(context);

            expect(observations).toEqual([{ status: 201, requestEnding: "completed", requestIdHeader: "id-of-this-request" }]);
        });

        test("a handler that threw: the error response its exception became, ended as failed — the status no middleware could see as the exception passed", async () => {
            const kernel = buildKernel((router) => {
                router.get("/gone", () => { throw new NotFoundException(); });
                router.get("/explodes", () => { throw new Error("internal detail"); });
            });

            const goneContext = requestContext("/gone");
            const goneObservations = observeFinalisation(goneContext);
            await kernel.handle(goneContext);

            const explodesContext = requestContext("/explodes");
            const explodesObservations = observeFinalisation(explodesContext);
            await kernel.handle(explodesContext);

            expect(goneObservations.map((observation) => [observation.status, observation.requestEnding])).toEqual([[404, "failed"]]);
            expect(explodesObservations.map((observation) => [observation.status, observation.requestEnding])).toEqual([[500, "failed"]]);
        });

        test("a path with no route: the 404 the kernel answered, ended as completed", async () => {
            const kernel = buildKernel(() => {});
            const context = requestContext("/nowhere");
            const observations = observeFinalisation(context);

            await kernel.handle(context);

            expect(observations.map((observation) => [observation.status, observation.requestEnding])).toEqual([[404, "completed"]]);
        });

        test("a request whose client disconnected: ended as aborted, whatever the handler went on to return", async () => {
            const abortBroker = RequestAbortBroker.standalone();
            const kernel = buildKernel((router) => {
                router.get("/slow", (context) => {
                    abortBroker.abortForClientDisconnect();

                    return context.response.text("nobody is left to read this");
                });
            });
            const context = testContext(new Request("https://voltis.test/slow"), { abortBroker: abortBroker });
            const observations = observeFinalisation(context);

            await kernel.handle(context);

            expect(observations.map((observation) => observation.requestEnding)).toEqual(["aborted"]);
        });

        test("the finished headers: the listener runs after the kernel's own stamps, so it reads what the client is sent", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });
            const context = requestContext("/ok");
            const headersSeen: Record<string, string | null> = {};

            context.onResponseFinalised((response) => {
                headersSeen.date = response.headers.get("Date");
                headersSeen.contentTypeOptions = response.headers.get("X-Content-Type-Options");
                headersSeen.requestId = response.headers.get("X-Request-Id");
            });

            await kernel.handle(context);

            expect(headersSeen.date).not.toBeNull();
            expect(headersSeen.contentTypeOptions).toBe("nosniff");
            expect(headersSeen.requestId).toBe("id-of-this-request");
        });
    });

    describe("how listeners are called", () => {
        test("each once, in the order they were registered, wherever in the request they were registered", async () => {
            const callOrder: string[] = [];
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => {
                    context.onResponseFinalised(() => callOrder.push("registered by the handler"));

                    return context.response.text("ok");
                });
            });
            const context = requestContext("/ok");

            context.onResponseFinalised(() => callOrder.push("registered before the kernel ran, first"));
            context.onResponseFinalised(() => callOrder.push("registered before the kernel ran, second"));

            await kernel.handle(context);

            expect(callOrder).toEqual([
                "registered before the kernel ran, first",
                "registered before the kernel ran, second",
                "registered by the handler",
            ]);
        });

        test("a listener that throws is logged and costs neither the response nor the listeners after it", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });
            const context = requestContext("/ok");
            const calledAfterTheFailure: string[] = [];

            context.onResponseFinalised(() => { throw new Error("the listener failed"); });
            context.onResponseFinalised(() => calledAfterTheFailure.push("called"));

            const response = await kernel.handle(context);
            await flushTestLogger();

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.text()).toBe("ok");
            expect(calledAfterTheFailure).toEqual(["called"]);

            const failureRecords = capturingTransport.records()
                .filter((record) => record.message.includes("context.onResponseFinalised() threw"));

            expect(failureRecords.map((record) => record.level)).toEqual([LogLevel.ERROR]);
            expect(failureRecords[0]?.context.error).toBe("the listener failed");
        });

        test("an async listener that rejects is logged too — left unhandled, the rejection would end the server process", async () => {
            // The runtime exits on a rejection nothing handles, so a
            // listener written as an async function must not be able to
            // take the whole server down by failing after an await.
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });
            const context = requestContext("/ok");

            context.onResponseFinalised(async () => {
                await Promise.resolve();

                throw new Error("the async listener failed");
            });

            const response = await kernel.handle(context);

            // The rejection settles a turn after the kernel has returned.
            await new Promise<void>((resolve) => setTimeout(resolve, 10));
            await flushTestLogger();

            expect(response.status).toBe(HttpStatus.OK);

            const failureRecords = capturingTransport.records()
                .filter((record) => record.message.includes("context.onResponseFinalised() threw"));

            expect(failureRecords.map((record) => record.level)).toEqual([LogLevel.ERROR]);
            expect(failureRecords[0]?.context.error).toBe("the async listener failed");
        });

        test("an async listener does not hold the response back — the kernel returns while it is still running", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });
            const context = requestContext("/ok");
            let listenerFinished = false;
            let releaseListener: () => void = () => {};

            context.onResponseFinalised(async () => {
                await new Promise<void>((resolve) => {
                    releaseListener = resolve;
                });

                listenerFinished = true;
            });

            const response = await kernel.handle(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(listenerFinished).toBe(false);

            releaseListener();
        });

        test("a request with no listener is finalised as it always was", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });

            const response = await kernel.handle(requestContext("/ok"));

            expect(response.status).toBe(HttpStatus.OK);
        });
    });

    describe("registering too late", () => {
        test("is refused once the response has been finalised — a listener that could never be called is not dropped in silence", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });
            const context = requestContext("/ok");

            await kernel.handle(context);

            expect(() => context.onResponseFinalised(() => {})).toThrow(ResponseAlreadyFinalisedError);
        });

        test("the refusal carries its stable code", async () => {
            const kernel = buildKernel((router) => {
                router.get("/ok", (context) => context.response.text("ok"));
            });
            const context = requestContext("/ok");

            await kernel.handle(context);

            let refusal: unknown = null;

            try
            {
                context.onResponseFinalised(() => {});
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(ResponseAlreadyFinalisedError);
            expect((refusal as ResponseAlreadyFinalisedError).code).toBe("http-response-already-finalised");
        });
    });
});
