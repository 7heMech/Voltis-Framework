import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import {
    appendTrail,
    createJsonRequestContext,
    createRequestContext,
    readTrail,
} from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Automatic OPTIONS responses through the real {@link HttpKernel}.
 *
 * The kernel answers a bare OPTIONS request — one not shaped like a CORS
 * preflight — to a path that has handlers for other methods with 204 No
 * Content plus an `Allow` header, instead of delegating to the negotiated
 * 405 render. The contract under test:
 *
 *   - The courtesy is kernel policy, not router policy: the router keeps
 *     reporting `method-not-allowed` facts (pinned in
 *     `Routing/Integration/RouterRouting.test.ts`), and the kernel decides
 *     how OPTIONS is answered.
 *   - Both kernel renders for an unhandled method — the 204 courtesy and the
 *     negotiated 405 — advertise OPTIONS in `Allow`, because every routed
 *     path now answers OPTIONS. Bucket allow headers stay registration-only
 *     (the CORS preflight responder derives `Access-Control-Allow-Methods`
 *     from them; pinned in `Middleware/Integration/CorsMiddlewareFlow.test.ts`).
 *   - Explicit `router.options(...)` routes, 404s, and preflight-shaped
 *     requests are never claimed by the courtesy.
 *
 * Branch discrimination: the negotiated 405 always sets `Vary: Accept`
 * (its body is content-negotiated); the courtesy sets no `Vary` at all
 * (method + path alone determine it). Tests assert on that difference so a
 * 204-vs-405 status check can never pass for the wrong reason.
 *
 * CORS-header decoration of the courtesy (simple response headers applied on
 * middleware unwind) is integration-tested alongside the other CORS flows in
 * `Middleware/Integration/CorsMiddlewareFlow.test.ts`.
 */

class RecordingGlobalMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "global-before");
        const response = await next();
        appendTrail(context, "global-after");
        return response;
    }
}

class BlockingGlobalMiddleware extends Middleware
{
    public handle(context: Context): HttpResponse
    {
        appendTrail(context, "blocked-by-global");
        return context.response.text("Blocked by global middleware.", HttpStatus.UNAUTHORIZED);
    }
}

describe("Automatic OPTIONS responses through the HttpKernel (integration)", () =>
{
    describe("bare OPTIONS requests receive the 204 courtesy", () =>
    {
        test("bare OPTIONS to a static path answers 204 with the composed Allow header and an empty body", async () =>
        {
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.post("/articles", (context) => {
                return context.response.json({ created: true }, HttpStatus.CREATED);
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createRequestContext("/articles", { method: "OPTIONS" }));

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            // Registered methods (with the GET→HEAD implication) plus the
            // automatically answered OPTIONS, in canonical order.
            expect(response.headers.get("Allow")).toBe("GET, HEAD, POST, OPTIONS");
            expect(await response.text()).toBe("");
            // The negotiated 405 render always varies on Accept; the courtesy
            // negotiates nothing. A null Vary pins that the courtesy branch
            // rendered this response, not the error path.
            expect(response.headers.get("Vary")).toBeNull();
            // The courtesy flows through the same response finalisation as
            // every other kernel render, so it carries the Date stamp.
            expect(response.headers.get("Date")).not.toBeNull();
        });

        test("bare OPTIONS to a dynamic path answers 204 with the matched bucket's Allow header", async () =>
        {
            const router = new Router();
            router.get("/users/:id", (context) => {
                return context.response.json({ id: context.request.params.id });
            });
            router.delete("/users/:id", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createRequestContext("/users/42", { method: "OPTIONS" }));

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, DELETE, OPTIONS");
            expect(await response.text()).toBe("");
            expect(response.headers.get("Vary")).toBeNull();
        });

        test("bare OPTIONS to a GET-only path advertises the implied HEAD alongside the automatic OPTIONS", async () =>
        {
            // Two implications compose here: registering GET implies HEAD at
            // the bucket level, and the kernel appends OPTIONS at render time.
            const router = new Router();
            router.get("/health", (context) => {
                return context.response.json({ status: "ok" });
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createRequestContext("/health", { method: "OPTIONS" }));

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
        });
    });

    describe("requests the courtesy must not claim", () =>
    {
        test("an explicit OPTIONS route wins over the automatic courtesy and its handler genuinely runs", async () =>
        {
            const router = new Router();
            router.get("/probe", (context) => {
                return context.response.json({ probed: true });
            });
            router.options("/probe", (context) => {
                appendTrail(context, "explicit-options-handler");
                return context.response.text("explicit-options");
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const context = createRequestContext("/probe", { method: "OPTIONS" });
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.text()).toBe("explicit-options");
            // The trail proves the registered handler executed — a bare status
            // assertion could not distinguish a handler response from a
            // courtesy that happened to share the status.
            expect(readTrail(context)).toEqual(["explicit-options-handler"]);
            // A matched dispatch is never decorated with the courtesy's header.
            expect(response.headers.get("Allow")).toBeNull();
        });

        test("OPTIONS to an unregistered path stays a 404 and the rejection comes from the not-found render", async () =>
        {
            const router = new Router();
            router.get("/exists", (context) => {
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createJsonRequestContext("/missing", { method: "OPTIONS" }));
            const body = await response.json() as { code: string; message: string };

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
            // No path bucket exists, so no Allow header can be composed —
            // its absence pins that the courtesy branch never ran.
            expect(response.headers.get("Allow")).toBeNull();
        });

        test("OPTIONS to a trailing-slash path receives the 308 canonicalisation redirect, not the courtesy", async () =>
        {
            // Trailing-slash canonicalisation runs before method resolution,
            // so the redirect outranks the courtesy regardless of method —
            // the client retries OPTIONS against the canonical path and gets
            // its 204 there.
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createRequestContext("/articles/", { method: "OPTIONS" }));

            expect(response.status).toBe(HttpStatus.PERMANENT_REDIRECT);
            expect(response.headers.get("Location")).toBe("/articles");
            expect(response.headers.get("Allow")).toBeNull();
        });
    });

    describe("the courtesy and the global middleware stack", () =>
    {
        test("global middleware wraps the automatic courtesy exactly as it wraps the other non-matched renders", async () =>
        {
            // The routing docs promise that the courtesy passes through the
            // global middleware stack like the 404 and 405 paths do. The
            // trail pins both sides of the wrap around the 204.
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.compile(createTestServiceContainer());

            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            middlewareGlobalRegistry.registerBeforeMiddleware(RecordingGlobalMiddleware);

            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            const context = createRequestContext("/articles", { method: "OPTIONS" });
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
            expect(readTrail(context)).toEqual(["global-before", "global-after"]);
        });

        test("a short-circuiting global middleware outranks the courtesy — an auth wall can refuse OPTIONS before Allow is disclosed", async () =>
        {
            // The Allow header enumerates a path's supported methods, which an
            // application may treat as probing surface. A global middleware
            // that ends the request (auth, IP filtering) must win over the
            // courtesy, exactly as it wins over route dispatch.
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.compile(createTestServiceContainer());

            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            middlewareGlobalRegistry.registerBeforeMiddleware(BlockingGlobalMiddleware);

            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);
            const context = createRequestContext("/articles", { method: "OPTIONS" });
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
            expect(await response.text()).toBe("Blocked by global middleware.");
            expect(response.headers.get("Allow")).toBeNull();
            expect(readTrail(context)).toEqual(["blocked-by-global"]);
        });
    });

    describe("the preflight-shape boundary", () =>
    {
        test("a preflight-shaped OPTIONS request falls through to the negotiated 405 even when no CORS layer is active", async () =>
        {
            // With the CORS layer active a true preflight is short-circuited
            // before kernel dispatch; this pins the kernel's own exclusion on
            // headless kernels, where a preflight-shaped request must keep
            // receiving the 405 rather than the courtesy.
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.post("/articles", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createJsonRequestContext("/articles", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                },
            }));
            const body = await response.json() as { code: string; message: string };

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(body.code).toBe("method_not_allowed");
            expect(response.headers.get("Allow")).toBe("GET, HEAD, POST, OPTIONS");
            // The negotiated render fired, not the courtesy.
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("OPTIONS carrying Access-Control-Request-Method without an Origin is treated as bare and receives the courtesy", async () =>
        {
            // The preflight shape is OPTIONS + Origin + Access-Control-Request-Method
            // — the single predicate owned by CorsRequestProcessor.isPreflightShaped,
            // which the kernel consumes directly rather than keeping its own
            // copy, so a lone ACRM header does not suppress the courtesy.
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createRequestContext("/articles", {
                method: "OPTIONS",
                headers: {
                    "Access-Control-Request-Method": "POST",
                },
            }));

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
        });
    });

    describe("the negotiated 405 path advertises OPTIONS", () =>
    {
        test("a wrong-method request still renders the negotiated 405 and now advertises OPTIONS in Allow", async () =>
        {
            const router = new Router();
            router.get("/articles", (context) => {
                return context.response.json({ articles: [] });
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createJsonRequestContext("/articles", { method: "DELETE" }));
            const body = await response.json() as { code: string; message: string };

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(body.code).toBe("method_not_allowed");
            expect(body.message).toBe("405 Method Not Allowed");
            // The 405 advertises the automatically answered OPTIONS alongside
            // the registered methods — RFC 9110 §10.2.1 requires Allow to list
            // the methods currently supported by the target resource.
            expect(response.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a wrong-method request to a path with an explicit OPTIONS route does not duplicate OPTIONS in Allow", async () =>
        {
            // The bucket header already contains OPTIONS when a route is
            // registered for it, so the kernel's append must be idempotent.
            const router = new Router();
            router.get("/probe", (context) => {
                return context.response.json({ probed: true });
            });
            router.options("/probe", (context) => {
                return context.response.text("explicit-options");
            });
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createJsonRequestContext("/probe", { method: "DELETE" }));

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
        });
    });
});
