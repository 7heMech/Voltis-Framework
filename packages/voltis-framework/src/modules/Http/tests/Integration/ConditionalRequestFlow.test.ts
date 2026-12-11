import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Clock, FrozenClock, Instant } from "voltis/datetime";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * End-to-end conditional-request flow (RFC 9110 §13) through the HTTP kernel.
 * A handler sets validators (ETag and Last-Modified) and asks isNotModified()
 * to convert to a 304 when the client's cached copy is still fresh. These pin
 * the primitives working together across the real dispatch + finalisation path
 * — the manual building blocks the deferred auto-ETag middleware will later
 * call centrally.
 */

const FROZEN_INSTANT_ISO = "2024-06-15T12:00:00Z";
const RESOURCE_HTTP_DATE = Instant.fromIso(FROZEN_INSTANT_ISO).toHttpDate();

beforeEach(() =>
{
    Clock.bind(new FrozenClock(Instant.fromIso(FROZEN_INSTANT_ISO)));
});

afterEach(() =>
{
    Clock.restore();
});

function buildKernel()
{
    const router = new Router();
    const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
    const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

    router.get("/resource", (context) =>
    {
        context.response
            .json({ id: 1 })
            .etag("v1")
            .lastModified(Instant.fromIso(FROZEN_INSTANT_ISO));

        context.response.isNotModified(context.request, { convertToNotModified: true });

        return context.response;
    });
    router.compile(createTestServiceContainer());

    return httpKernel;
}

describe("Conditional request flow (RFC 9110 §13)", () =>
{
    test("a matching If-None-Match short-circuits to a 304 with an empty body", async () =>
    {
        const httpKernel = buildKernel();

        const response = await httpKernel.handle(createRequestContext("/resource", {
            method: "GET",
            headers: { "If-None-Match": "\"v1\"" },
        }));

        expect(response.status).toBe(HttpStatus.NOT_MODIFIED);
        expect(await response.text()).toBe("");
        // The validator stays so the client can refresh its freshness metadata;
        // the representation metadata (Content-Type) is stripped.
        expect(response.headers.get("ETag")).toBe("\"v1\"");
        expect(response.headers.get("Content-Type")).toBeNull();
    });

    test("a non-matching If-None-Match returns the full 200 response untouched", async () =>
    {
        const httpKernel = buildKernel();

        const response = await httpKernel.handle(createRequestContext("/resource", {
            method: "GET",
            headers: { "If-None-Match": "\"stale\"" },
        }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ id: 1 });
        expect(response.headers.get("ETag")).toBe("\"v1\"");
    });

    test("a request with no conditional headers returns the full 200 response", async () =>
    {
        const httpKernel = buildKernel();

        const response = await httpKernel.handle(createRequestContext("/resource", { method: "GET" }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ id: 1 });
    });

    test("a satisfied If-Modified-Since also yields a 304", async () =>
    {
        // No If-None-Match, so the date branch decides: the client's copy is as
        // new as the resource, so 304.
        const httpKernel = buildKernel();

        const response = await httpKernel.handle(createRequestContext("/resource", {
            method: "GET",
            headers: { "If-Modified-Since": RESOURCE_HTTP_DATE },
        }));

        expect(response.status).toBe(HttpStatus.NOT_MODIFIED);
        expect(await response.text()).toBe("");
    });

    test("a matching If-None-Match on a HEAD request is a 304 (HEAD routes to the GET handler)", async () =>
    {
        const httpKernel = buildKernel();

        const response = await httpKernel.handle(createRequestContext("/resource", {
            method: "HEAD",
            headers: { "If-None-Match": "\"v1\"" },
        }));

        expect(response.status).toBe(HttpStatus.NOT_MODIFIED);
        expect(await response.text()).toBe("");
    });
});
