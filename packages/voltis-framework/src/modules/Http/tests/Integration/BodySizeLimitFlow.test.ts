import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import { v } from "@voltis/modules/Validation/Helpers/v";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * End-to-end request-body size enforcement through the real `HttpKernel`:
 * route resolution → the `Content-Length` pre-check → arming the lazy
 * body read → middleware/handler dispatch → the negotiated 413 from the
 * exception pipeline.
 *
 * The layered contract under test:
 *
 *   - Effective limit = the route's `.maxBodySize(...)` override when
 *     declared, otherwise the kernel's global `http.maxBodySize`.
 *   - An honestly-DECLARED oversized body (Content-Length) is rejected
 *     by the pre-check before middleware or handlers run — its message
 *     says "declared".
 *   - A body whose declared length is absent (chunked) or untruthful is
 *     rejected at the body READ, before any parse or schema validation —
 *     its message carries the actual byte count, not the declared one.
 *   - Both reject as the framework's negotiated 413 JSON
 *     `{ code: "payload_too_large", message: "413 …" }`.
 *
 * Unit-level rules live in `RequestBodyLimitGuard.test.ts` (pre-check),
 * `HttpRequestBody.test.ts` (body-read layer), and
 * `Routing/Unit/RouterBodyLimit.test.ts` (registration); this file
 * asserts only the kernel wiring that ties them together.
 *
 * Note on fixtures: `new Request(url, { body })` does NOT auto-set a
 * Content-Length header in Bun, so declared-size cases set the header
 * explicitly — exactly what arrives off the wire on real traffic.
 */
const GLOBAL_LIMIT = 1024;

type DispatchResult = {
    readonly response: Response;
    readonly handlerRan: boolean;
};

// One kernel shape for the suite: an uncapped route (inherits the global),
// a stricter override (512), and a larger override (4096) — dispatched
// against a 1024-byte global. The context's own path picks the route.
async function dispatch(context: Context): Promise<DispatchResult>
{
    const router = new Router();
    let handlerRan = false;

    const readingHandler: RoutePlainHandler = async (handlerContext) => {
        handlerRan = true;
        const bodyText = await handlerContext.request.text();
        return handlerContext.response.json({ receivedBytes: bodyText.length });
    };

    router.post("/items", readingHandler);
    router.post("/strict", readingHandler).maxBodySize(512);
    router.post("/large", readingHandler).maxBodySize(4096);
    router.compile(createTestServiceContainer());

    const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
        globalMaxBodySize: GLOBAL_LIMIT,
    });

    const response = await kernel.handle(context);

    return { response: response, handlerRan: handlerRan };
}

function postContext(path: string, body: string, extraHeaders: Record<string, string> = {}): Context
{
    return createJsonRequestContext(path, {
        method: "POST",
        body: body,
        headers: extraHeaders,
    });
}

async function expectPayloadTooLargeJson(response: Response): Promise<string>
{
    expect(response.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);

    const errorBody = await response.json() as { code: string; message: string };
    expect(errorBody.code).toBe("payload_too_large");
    expect(errorBody.message).toStartWith("413 ");

    return errorBody.message;
}

describe("Body size limit enforcement through the kernel", () => {
    describe("the global default (no route override)", () => {
        test("a body under the global limit dispatches normally", async () => {
            const { response, handlerRan } = await dispatch(postContext("/items", "a".repeat(200)));

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
            expect(await response.json()).toEqual({ receivedBytes: 200 });
        });

        test("a declared size over the global limit is rejected with the framework's negotiated 413 JSON, and the handler never runs", async () => {
            const context = postContext("/items", "a".repeat(2000), { "Content-Length": "2000" });
            const { response, handlerRan } = await dispatch(context);

            const message = await expectPayloadTooLargeJson(response);
            expect(message).toContain("declared request body size of 2000 bytes");
            expect(message).toContain(`${GLOBAL_LIMIT}-byte limit`);
            expect(handlerRan).toBe(false);
        });

        test("a declared size exactly at the global limit is allowed — the limit is inclusive", async () => {
            const context = postContext("/items", "a".repeat(GLOBAL_LIMIT), { "Content-Length": String(GLOBAL_LIMIT) });
            const { response } = await dispatch(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({ receivedBytes: GLOBAL_LIMIT });
        });
    });

    describe("a route override stricter than the global", () => {
        test("rejects between the route limit and the global limit — proof the ROUTE limit governs, not the global", async () => {
            // 600 bytes is comfortably under the 1024 global; only the
            // route's 512 override can produce this rejection.
            const context = postContext("/strict", "a".repeat(600), { "Content-Length": "600" });
            const { response, handlerRan } = await dispatch(context);

            const message = await expectPayloadTooLargeJson(response);
            expect(message).toContain("512-byte limit");
            expect(handlerRan).toBe(false);
        });

        test("still dispatches bodies under the stricter limit", async () => {
            const context = postContext("/strict", "a".repeat(400), { "Content-Length": "400" });
            const { response } = await dispatch(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({ receivedBytes: 400 });
        });
    });

    describe("a route override larger than the global", () => {
        test("accepts a body bigger than the global limit — the override loosens as well as tightens", async () => {
            const context = postContext("/large", "a".repeat(2000), { "Content-Length": "2000" });
            const { response, handlerRan } = await dispatch(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
            expect(await response.json()).toEqual({ receivedBytes: 2000 });
        });

        test("still rejects beyond its own larger limit", async () => {
            const context = postContext("/large", "a".repeat(5000), { "Content-Length": "5000" });
            const { response } = await dispatch(context);

            const message = await expectPayloadTooLargeJson(response);
            expect(message).toContain("4096-byte limit");
        });
    });

    describe("bodies the declared pre-check cannot judge", () => {
        test("an ABSENT Content-Length with an oversized body is rejected at the body read — the message carries the actual byte count", async () => {
            // No Content-Length header at all (the chunked-transfer shape):
            // the pre-check is blind, so the rejection must come from the
            // body-read layer, whose message says "request body of", never
            // "declared".
            const context = postContext("/strict", "a".repeat(600));
            const { response, handlerRan } = await dispatch(context);

            const message = await expectPayloadTooLargeJson(response);
            expect(message).toContain("request body of 600 bytes");
            expect(message).not.toContain("declared");
            // The handler STARTED (the kernel cannot reject what it cannot
            // measure up front) but its body read threw before any byte was
            // parsed — that unwind is what produced the 413.
            expect(handlerRan).toBe(true);
        });

        test("a LYING Content-Length (small declared, large actual) is caught at the body read, not waved through", async () => {
            const context = postContext("/strict", "a".repeat(600), { "Content-Length": "3" });
            const { response } = await dispatch(context);

            const message = await expectPayloadTooLargeJson(response);
            expect(message).toContain("request body of 600 bytes");
        });

        test("an actual size exactly at the limit passes the body read", async () => {
            const context = postContext("/strict", "a".repeat(512));
            const { response } = await dispatch(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({ receivedBytes: 512 });
        });
    });

    describe("the oversized body never reaches schema validation", () => {
        class CreateItemRequest extends RequestValidation
        {
            public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
            {
                return v.schema({
                    title: v.string().required().min(2),
                });
            }
        }

        test("request.validate() on an oversized body yields the framework 413, not a 422 validation failure", async () => {
            const router = new Router();
            router.post("/validated", async (context) => {
                const data = await context.request.validate(CreateItemRequest);
                return context.response.json({ title: data.title });
            }).maxBodySize(512);
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: GLOBAL_LIMIT,
            });

            // 600 bytes of valid JSON whose `title` would FAIL the schema
            // (it is missing) — if the schema ran first this would be a 422
            // with code "validation_failed"; the 413 proves the size cap
            // fired before a single rule.
            const oversizedJson = `{"padding":"${"a".repeat(580)}"}`;
            const response = await kernel.handle(postContext("/validated", oversizedJson));

            await expectPayloadTooLargeJson(response);
        });

        test("the same route validates normally under the limit — 422 for a schema failure, proving the gate only intervenes on size", async () => {
            const router = new Router();
            router.post("/validated", async (context) => {
                const data = await context.request.validate(CreateItemRequest);
                return context.response.json({ title: data.title });
            }).maxBodySize(512);
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: GLOBAL_LIMIT,
            });

            const response = await kernel.handle(postContext("/validated", `{"padding":"small"}`));

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
        });
    });

    describe("the oversized body never reaches the XML parser", () => {
        function buildXmlKernel(): { kernel: ReturnType<typeof createTestHttpKernel>; router: Router }
        {
            const router = new Router();
            router.post("/xml-capped", async (context) => {
                const parsed = await context.request.xml();
                return context.response.json({ parsed: parsed !== null });
            }).maxBodySize(512);
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: GLOBAL_LIMIT,
            });

            return { kernel: kernel, router: router };
        }

        test("request.xml() on an oversized body yields the framework 413 — not a 400 malformed-XML wrap", async () => {
            // 600 bytes of NOT-XML: if the size cap did not fire first, the
            // hardened parser would reject the content and request.xml()'s
            // catch would wrap it as 400 malformed_body. The 413 pins that
            // PayloadTooLargeException propagates through that catch
            // unwrapped — the same downgrade guard parseJsonBody carries.
            const { kernel } = buildXmlKernel();

            const response = await kernel.handle(
                postContext("/xml-capped", "a".repeat(600), { "Content-Type": "application/xml" })
            );

            const message = await expectPayloadTooLargeJson(response);
            expect(message).toContain("512-byte limit");
        });

        test("an under-limit malformed XML body still wraps to 400 malformed_body — the guard exempts only typed HTTP exceptions", async () => {
            const { kernel } = buildXmlKernel();

            const response = await kernel.handle(
                postContext("/xml-capped", "definitely not xml", { "Content-Type": "application/xml" })
            );

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            const errorBody = await response.json() as { code: string };
            expect(errorBody.code).toBe("malformed_body");
        });
    });

    describe("requests outside the gate's interest", () => {
        test("an oversized chunked body that no code reads is served, not rejected — enforcement needs a declared size or an actual read", async () => {
            // The pre-check is blind without a Content-Length, and the
            // body-read layer is lazy by design — armed, but only firing
            // when a read materialises the bytes. A handler that never
            // touches the body therefore gives the framework nothing to
            // measure; the wire bytes are bounded by Bun's transport
            // ceiling, not the route's limit. This pins the documented
            // contract ("the limit is method-blind, but enforcement
            // needs something to measure") so the docs cannot drift
            // into over-promising rejection here.
            const router = new Router();
            router.post("/never-reads", (context) => context.response.json({ ok: true })).maxBodySize(512);
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: GLOBAL_LIMIT,
            });

            const oversizedUnreadBody = new ReadableStream({
                start: function(controller)
                {
                    controller.enqueue(new TextEncoder().encode("a".repeat(5000)));
                    controller.close();
                },
            });

            const response = await kernel.handle(createJsonRequestContext("/never-reads", {
                method: "POST",
                body: oversizedUnreadBody,
            }));

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({ ok: true });
        });

        test("a GET with no body to a capped route dispatches normally", async () => {
            const router = new Router();
            router.get("/capped", (context) => context.response.json({ ok: true })).maxBodySize(512);
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: GLOBAL_LIMIT,
            });

            const response = await kernel.handle(createJsonRequestContext("/capped", { method: "GET" }));

            expect(response.status).toBe(HttpStatus.OK);
        });

        test("with no global configured and no route override, even a large body dispatches — the headless-kernel contract", async () => {
            const router = new Router();
            router.post("/items", async (context) => {
                const bodyText = await context.request.text();
                return context.response.json({ receivedBytes: bodyText.length });
            });
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: null,
            });

            const response = await kernel.handle(postContext("/items", "a".repeat(100000)));

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({ receivedBytes: 100000 });
        });

        test("a route override is enforced even when no global is configured", async () => {
            const router = new Router();
            router.post("/strict", async (context) => {
                await context.request.text();
                return context.response.json({ ok: true });
            }).maxBodySize(512);
            router.compile(createTestServiceContainer());

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                globalMaxBodySize: null,
            });

            const response = await kernel.handle(
                postContext("/strict", "a".repeat(600), { "Content-Length": "600" })
            );

            await expectPayloadTooLargeJson(response);
        });
    });
});
