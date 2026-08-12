import { describe, expect, test } from "bun:test";

import type { Context } from "@voltis/modules/Http/Context";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "@voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import {
    createJsonRequestContext,
    createRequestContext,
} from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The kernel-finalisation security-header stamp, driven end to end through
 * `HttpKernel.handle()`. Every response the kernel funnels through
 * `finaliseResponse` — success, 404/405, error renders, HEAD, streamed and
 * SSE bodies, the automatic OPTIONS courtesy — must carry the framework's
 * secure defaults, stamped SET-IF-ABSENT so handler intent always wins, with
 * `Strict-Transport-Security` opt-in and, once enabled, gated on the request being secure, and
 * `.withoutSecurityHeaders()` the per-route/per-group full opt-out.
 *
 * Normaliser and stamper mechanics (value validation, pair construction) are
 * unit-tier concerns and are not re-tested here — this file pins where the
 * stamp lands across the kernel's response paths.
 */

const NOSNIFF = "nosniff";
const SAME_ORIGIN = "SAMEORIGIN";
const STRICT_ORIGIN_WHEN_CROSS_ORIGIN = "strict-origin-when-cross-origin";
const XSS_AUDITOR_OFF = "0";
// The value `hsts: {}` builds — HSTS is opt-in, so this only reaches the wire
// through an explicitly enabled stamper, never the default policy.
const STANDARD_HSTS_VALUE = "max-age=31536000; includeSubDomains";

// The four unconditionally-stamped defaults, asserted individually so a
// missing header names itself in the failure output.
function expectDefaultSecurityHeaders(response: Response): void
{
    expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
    expect(response.headers.get("X-Frame-Options")).toBe(SAME_ORIGIN);
    expect(response.headers.get("Referrer-Policy")).toBe(STRICT_ORIGIN_WHEN_CROSS_ORIGIN);
    expect(response.headers.get("X-XSS-Protection")).toBe(XSS_AUDITOR_OFF);
}

// The opt-out contract: NONE of the defaults — HSTS included — reach the wire.
function expectNoSecurityHeaders(response: Response): void
{
    expect(response.headers.get("X-Content-Type-Options")).toBeNull();
    expect(response.headers.get("X-Frame-Options")).toBeNull();
    expect(response.headers.get("Referrer-Policy")).toBeNull();
    expect(response.headers.get("X-XSS-Protection")).toBeNull();
    expect(response.headers.get("Strict-Transport-Security")).toBeNull();
}

// `createRequestContext` builds https:// URLs, so `request.secure()` is true
// there. This helper is the plain-HTTP counterpart for the HSTS gate's
// insecure branch.
function createInsecureRequestContext(path: string, init: RequestInit = {}): Context
{
    return testContext(new Request(`http://voltis.test${path}`, init));
}

async function readJson(response: Response): Promise<Record<string, unknown>>
{
    return JSON.parse(await response.text());
}

describe("Security header stamping at kernel finalisation (integration)", () => {
    describe("successful handler responses", () => {
        test("a 200 from a plain route carries the four defaults and no Strict-Transport-Security, even on a secure request — HSTS is opt-in", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/resource", (context) => context.response.text("ok"));
            router.compile(createTestServiceContainer());

            // createRequestContext targets https://voltis.test, so the request
            // IS secure — the absent header pins the opt-in posture, not the
            // secure gate.
            const response = await httpKernel.handle(createRequestContext("/resource"));

            expect(response.status).toBe(HttpStatus.OK);
            expectDefaultSecurityHeaders(response);
            expect(response.headers.get("Strict-Transport-Security")).toBeNull();
        });

        test("the same route over plain HTTP carries the four defaults — the browser-behaviour set never depends on the scheme", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/resource", (context) => context.response.text("ok"));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createInsecureRequestContext("/resource"));

            expect(response.status).toBe(HttpStatus.OK);
            expectDefaultSecurityHeaders(response);
            expect(response.headers.get("Strict-Transport-Security")).toBeNull();
        });
    });

    describe("set-if-absent — handler-written headers always win", () => {
        test("a handler that sets X-Frame-Options: DENY keeps its value while the other three defaults still stamp", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/deny-framing", (context) => {
                context.response.setHeader("X-Frame-Options", "DENY");
                return context.response.text("locked down");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/deny-framing"));

            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
            expect(response.headers.get("Referrer-Policy")).toBe(STRICT_ORIGIN_WHEN_CROSS_ORIGIN);
            expect(response.headers.get("X-XSS-Protection")).toBe(XSS_AUDITOR_OFF);
        });

        test("a handler writing the header name in lowercase is still respected — Headers name matching is case-insensitive, so the stamp must not double up", async () => {
            // Adversarial probe on the set-if-absent check itself: HTTP header
            // names are case-insensitive (RFC 9110 §5.1), and the Fetch
            // Headers class honours that. If the stamper compared names
            // case-sensitively it would overwrite (or duplicate) the
            // handler's lowercase write.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/lowercase", (context) => {
                context.response.setHeader("x-frame-options", "DENY");
                return context.response.text("cased");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/lowercase"));

            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
        });
    });

    describe("unmatched request paths — no route state means defaults always stamp", () => {
        test("a 404 Not Found response carries the defaults", async () => {
            const router = new Router();
            router.get("/exists", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(createJsonRequestContext("/missing"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expectDefaultSecurityHeaders(response);
        });

        test("a 405 Method Not Allowed response carries the defaults and keeps its Allow header intact", async () => {
            const router = new Router();
            router.get("/resource", (context) => context.response.json({ ok: true }));
            router.post("/resource", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(
                createJsonRequestContext("/resource", { method: "DELETE" })
            );

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, POST, OPTIONS");
            expectDefaultSecurityHeaders(response);
        });

        test("the automatic 204 courtesy for a bare OPTIONS request carries the defaults", async () => {
            const router = new Router();
            router.get("/articles", (context) => context.response.json({ articles: [] }));
            router.compile(createTestServiceContainer());

            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            const response = await httpKernel.handle(
                createRequestContext("/articles", { method: "OPTIONS" })
            );

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
            expectDefaultSecurityHeaders(response);
        });
    });

    describe("error renders — the stamp lands after the error path's response reset", () => {
        test("a JSON error envelope from a throwing handler carries the defaults", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/broken", () => { throw new ForbiddenException(); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/broken"));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(body.code).toBe("forbidden");
            expectDefaultSecurityHeaders(response);
        });

        test("the negotiated HTML error page carries the defaults and still declares text/html", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/broken-page", () => { throw new ForbiddenException(); });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createRequestContext("/broken-page", { headers: { accept: "text/html" } })
            );

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("Content-Type")).toContain("text/html");
            expectDefaultSecurityHeaders(response);
        });

        test("regression: a handler that sets X-Frame-Options and then throws loses its value to the reset, and the framework default is stamped on the error response", async () => {
            // The reset-then-stamp ordering contract. The kernel's catch block
            // calls `response.reset()` — discarding every partial header the
            // handler wrote — and only then does finalisation stamp the
            // defaults. A handler-written DENY must therefore NOT survive onto
            // the error render; if it did, partial response state would be
            // leaking through the reset, and if instead the header were
            // missing entirely, the stamp would be running before the reset
            // wiped it.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/partial", (context) => {
                context.response.setHeader("X-Frame-Options", "DENY");
                throw new ForbiddenException();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/partial"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("X-Frame-Options")).toBe(SAME_ORIGIN);
        });
    });

    describe("HEAD requests", () => {
        test("a HEAD response carries the defaults with an empty body", async () => {
            // HEAD routes to the GET handler; the kernel's HEAD branch swaps
            // in a bodiless native Response built from the finalised headers,
            // which run AFTER the security stamp — so the headers must ride.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/document", (context) => context.response.text("full body"));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createRequestContext("/document", { method: "HEAD" })
            );

            expect(response.status).toBe(HttpStatus.OK);
            expectDefaultSecurityHeaders(response);
            expect(await response.text()).toBe("");
        });
    });

    describe("streamed responses", () => {
        test("a response.stream() route carries the defaults — headers settle at finalisation before the lazy producer runs", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/export", (context) => {
                return context.response.stream(async (stream) => {
                    await stream.write("chunk-one;");
                    await stream.write("chunk-two;");
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/export"));

            expect(response.status).toBe(HttpStatus.OK);
            expectDefaultSecurityHeaders(response);
            // HSTS stays absent — it is opt-in, and this kernel runs the
            // default policy.
            expect(response.headers.get("Strict-Transport-Security")).toBeNull();

            // Drain the finite body so the producer completes inside the test.
            expect(await response.text()).toBe("chunk-one;chunk-two;");
        });

        test("an SSE route carries the defaults while the event-stream preset headers remain intact", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/ticker", (context) => {
                return context.response.eventStream(async (stream) => {
                    await stream.send("connected");
                }, { heartbeatIntervalMs: 0 });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/ticker"));

            expect(response.status).toBe(HttpStatus.OK);
            // The SSE preset survives the stamp untouched — disjoint header
            // sets, nothing clobbered in either direction.
            expect(response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
            expect(response.headers.get("Cache-Control")).toBe("no-cache, no-transform");
            expectDefaultSecurityHeaders(response);

            expect(await response.text()).toContain("data: connected");
        });
    });

    describe("route and group opt-out via .withoutSecurityHeaders()", () => {
        test("an opted-out route emits none of the security headers while the Date stamp still lands — the opt-out is scoped to security headers only", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/embed", (context) => context.response.text("embeddable")).withoutSecurityHeaders();
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/embed"));

            expect(response.status).toBe(HttpStatus.OK);
            expectNoSecurityHeaders(response);
            expect(response.headers.get("Date")).not.toBeNull();
        });

        test("a group-level opt-out covers routes inside the group while a sibling route outside still stamps", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.group("/embed", (embedGroup) => {
                // Routes clone the group's security-header state at
                // registration, so the group opt-out precedes them.
                embedGroup.withoutSecurityHeaders();
                embedGroup.get("/widget", (context) => context.response.text("widget"));
            });
            router.get("/plain", (context) => context.response.text("plain"));
            router.compile(createTestServiceContainer());

            const optedOutResponse = await httpKernel.handle(createRequestContext("/embed/widget"));
            const stampedResponse = await httpKernel.handle(createRequestContext("/plain"));

            expectNoSecurityHeaders(optedOutResponse);
            expectDefaultSecurityHeaders(stampedResponse);
        });

        test("a nested child group inherits its parent group's opt-out", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.group("/embed", (embedGroup) => {
                embedGroup.withoutSecurityHeaders();
                embedGroup.group("/legacy", (legacyGroup) => {
                    legacyGroup.get("/frame", (context) => context.response.text("legacy frame"));
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/embed/legacy/frame"));

            expect(response.status).toBe(HttpStatus.OK);
            expectNoSecurityHeaders(response);
        });

        test("Regression: a 413 from the Content-Length pre-check on an opted-out route carries no security headers — route state is recorded before the body-size gate can throw", async () => {
            // The declared-size gate throws synchronously out of the matched
            // block, before middleware or the handler run. Recording the
            // route's opt-out AFTER that gate would stamp the full default
            // set onto this 413 — the exact ordering bug this case pins.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.post("/bare-upload", (context) => context.response.text("stored"))
                .withoutSecurityHeaders()
                .maxBodySize(1_024);
            router.compile(createTestServiceContainer());

            // `new Request(url, { body })` does not auto-set Content-Length in
            // Bun, so the declared size is set explicitly — exactly what
            // arrives off the wire on real traffic (the BodySizeLimitFlow
            // convention).
            const response = await httpKernel.handle(createJsonRequestContext("/bare-upload", {
                method: "POST",
                body: "x".repeat(2_048),
                headers: { "Content-Length": "2048" },
            }));

            expect(response.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
            expectNoSecurityHeaders(response);
            expect(response.headers.get("Date")).not.toBeNull();
        });

        test("an opted-out route that throws skips the stamp on its error response too — the route state survives the error path's response reset", async () => {
            // The context state map — not the response — carries the route's
            // opt-out, so `response.reset()` in the kernel's catch block
            // cannot erase it. A DISABLED route's error renders therefore
            // skip the stamp exactly like its success renders.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/legacy-embed", () => { throw new ForbiddenException(); }).withoutSecurityHeaders();
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/legacy-embed"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expectNoSecurityHeaders(response);
        });
    });

    describe("a configured stamper supplied to the kernel", () => {
        test("an HSTS-enabled stamper emits Strict-Transport-Security on a secure request — the opt-in reaches the wire through kernel finalisation", async () => {
            const router = new Router();
            const hstsEnabledStamper = new SecurityHeaderStamper(
                new SecurityHeadersConfigurationNormaliser().normalise({ hsts: {} })
            );
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                securityHeaderStamper: hstsEnabledStamper,
            });

            router.get("/pinned", (context) => context.response.text("pinned"));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/pinned"));

            expect(response.headers.get("Strict-Transport-Security")).toBe(STANDARD_HSTS_VALUE);
            expectDefaultSecurityHeaders(response);
        });

        test("an HSTS-enabled stamper still emits no Strict-Transport-Security over plain HTTP — the secure gate holds even once opted in", async () => {
            const router = new Router();
            const hstsEnabledStamper = new SecurityHeaderStamper(
                new SecurityHeadersConfigurationNormaliser().normalise({ hsts: {} })
            );
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                securityHeaderStamper: hstsEnabledStamper,
            });

            router.get("/pinned", (context) => context.response.text("pinned"));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createInsecureRequestContext("/pinned"));

            expect(response.headers.get("Strict-Transport-Security")).toBeNull();
            expectDefaultSecurityHeaders(response);
        });

        test("a stamper normalised with a Content-Security-Policy emits the CSP alongside the four defaults", async () => {
            const router = new Router();
            const configuredStamper = new SecurityHeaderStamper(
                new SecurityHeadersConfigurationNormaliser().normalise({
                    contentSecurityPolicy: { policy: "default-src 'self'" },
                })
            );
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                securityHeaderStamper: configuredStamper,
            });

            router.get("/hardened", (context) => context.response.text("hardened"));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/hardened"));

            expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'self'");
            expectDefaultSecurityHeaders(response);
        });
    });

    describe("coexistence with CORS", () => {
        test("an actual cross-origin request carries Access-Control-Allow-Origin and the four security defaults — disjoint header sets, nothing clobbered", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const corsRequestProcessor = new CorsRequestProcessor();

            middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(corsRequestProcessor));
            corsRequestProcessor.configureGlobalPolicy({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor);

            router.get("/data", (context) => context.response.json({ items: [] }));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/data", {
                headers: { Origin: "http://frontend.voltis.test" },
            }));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
            expectDefaultSecurityHeaders(response);
        });

        test("a CORS preflight targeting an opted-out route still carries the security defaults alongside its Access-Control-* headers — preflights are kernel-owned, so the route opt-out does not apply", async () => {
            // The preflight short-circuits in the CORS middleware before
            // route dispatch, so no route security-header state is ever
            // prepared for it — the response is the kernel's, not the
            // route's, and it hardens like every other route-less response.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const corsRequestProcessor = new CorsRequestProcessor();

            middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(corsRequestProcessor));
            corsRequestProcessor.configureGlobalPolicy({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor);

            router.post("/secure", (context) => context.response.empty()).withoutSecurityHeaders();
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                },
            }));

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
            expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST");
            expectDefaultSecurityHeaders(response);
        });
    });
});
