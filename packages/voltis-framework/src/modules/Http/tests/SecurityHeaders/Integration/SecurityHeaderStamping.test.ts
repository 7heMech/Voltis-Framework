import { describe, expect, test } from "bun:test";

import type { Context } from "@voltis/modules/Http/Context";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { GroupSecurityHeadersOptOutError } from "@voltis/modules/Http/SecurityHeaders/Errors/GroupSecurityHeadersOptOutError";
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
 * SSE bodies, the automatic OPTIONS courtesy, trailing-slash redirects, and
 * the aborted-request placeholders (the shutdown-drain 503 and the
 * client-disconnect 500) — must carry the framework's
 * secure defaults, stamped SET-IF-ABSENT so handler intent always wins, with
 * `Strict-Transport-Security` opt-in and, once enabled, gated on the request being secure, and
 * `.withoutSecurityHeaders()` the per-route full opt-out.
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

/**
 * A plaintext cookie manager whose oversize policy is "throw" with a tiny
 * byte budget — the cheapest deterministic way to make the finalisation
 * cookie flush fail, driving the kernel's second `response.reset()` site.
 * Built directly because `CookieManager.fromConfig` forces crypto on, which
 * would require a booted encryption module this suite never needs.
 */
function createThrowingCookieManager(): CookieManager
{
    return new CookieManager({
        encrypt: false,
        except: new Set<string>(),
        defaults: {
            httpOnly: true,
            secure: false,
            sameSite: CookieSameSite.Lax,
            path: "/",
            domain: undefined,
            partitioned: false,
        },
        maxBytes: 16,
        onOversize: "throw",
        cryptoEnabled: false,
    });
}

/**
 * A kernel-ready Context whose composite abort signal the test drives
 * directly through a standalone broker — the seam the abort-path cases use
 * to unwind a handler exactly the way the drain (or a vanishing client)
 * does on a real server.
 */
function createBrokeredContext(path: string, broker: RequestAbortBroker): Context
{
    return testContext(new Request(`https://voltis.test${path}`), { abortBroker: broker });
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

        test("a handler that sets X-Frame-Options: DENY and then throws keeps DENY on its error response — pre-reset values are preserved and restored by the stamp", async () => {
            // The preservation contract. The kernel captures security-family
            // header values immediately BEFORE its catch block's
            // `response.reset()`, and finalisation restores them
            // set-if-absent — so a handler that TIGHTENED a header never
            // downgrades to the configured policy on its own error render.
            // The sibling defaults still stamp around the preserved value.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/partial", (context) => {
                context.response.setHeader("X-Frame-Options", "DENY");
                throw new ForbiddenException();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/partial"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
            expect(response.headers.get("Referrer-Policy")).toBe(STRICT_ORIGIN_WHEN_CROSS_ORIGIN);
            expect(response.headers.get("X-XSS-Protection")).toBe(XSS_AUDITOR_OFF);
        });

        test("a handler-set Content-Security-Policy survives onto the error response even though the default policy never emits one — preservation covers the whole family", async () => {
            // The default policy has no CSP pair, so a restored CSP can only
            // have come from the preservation capture — pinning that the
            // sweep covers every family name, not just the ones the active
            // policy would stamp anyway.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/csp-then-throw", (context) => {
                context.response.setHeader("Content-Security-Policy", "default-src 'none'");
                throw new ForbiddenException();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/csp-then-throw"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
            expectDefaultSecurityHeaders(response);
        });

        test("a non-family handler header is still discarded by the reset — preservation restores security headers only, never arbitrary response state", async () => {
            // The counterweight to the preservation cases above: the reset's
            // job of dropping partial response state stands. Only the names
            // in the security family ride through; anything else the handler
            // wrote stays gone.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/marker-then-throw", (context) => {
                context.response.setHeader("X-Frame-Options", "DENY");
                context.response.setHeader("X-Request-Marker", "abc123");
                throw new ForbiddenException();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/marker-then-throw"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(response.headers.get("X-Request-Marker")).toBeNull();
        });
    });

    describe("cookie-flush failure at finalisation — the second reset site", () => {
        test("a flush failure's clean 500 keeps a handler-set family header while the half-written cookie never leaks", async () => {
            // `flushCookies` resets the response when the manager throws (an
            // oversized cookie under the "throw" policy here). The kernel
            // captures the security family before THAT reset too, so the
            // preservation contract holds on both reset sites — while the
            // reset's own guarantee (no partial Set-Cookie state) stands.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
                cookieManager: createThrowingCookieManager(),
            });

            router.get("/flush-fail", (context) => {
                context.response.setHeader("X-Frame-Options", "DENY");
                return context.response.cookie("session", "x".repeat(64)).json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/flush-fail"));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(response.headers.getSetCookie()).toHaveLength(0);
            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
        });
    });

    describe("finalisation exits — trailing-slash redirects and aborted requests", () => {
        test("the trailing-slash 308 redirect carries the defaults and keeps its canonical Location intact", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/posts/:id", (context) => context.response.empty());
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/posts/123/?draft=1"));

            expect(response.status).toBe(HttpStatus.PERMANENT_REDIRECT);
            expect(response.headers.get("Location")).toBe("/posts/123?draft=1");
            expectDefaultSecurityHeaders(response);
        });

        test("a request already aborted at dispatch still stamps the defaults on its empty 500 placeholder", async () => {
            // The kernel answers a known-dead request without routing or
            // handler work, but the placeholder still funnels through
            // finaliseResponse — hardening is unconditional even when
            // nobody is left to read it.
            const broker = RequestAbortBroker.standalone();
            broker.abortForClientDisconnect();

            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/gone", broker));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(await response.text()).toBe("");
            expectDefaultSecurityHeaders(response);
        });

        test("the shutdown-drain 503 carries the defaults alongside its Retry-After hint", async () => {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/draining", (context) => {
                // Exactly what the drain does to an in-flight request: the
                // signal fires with the shared sentinel and the handler
                // unwinds with it.
                broker.abortForServerShutdown();
                throw context.request.signal.reason;
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/draining", broker));

            expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            expect(response.headers.get("Retry-After")).toBe("1");
            expectDefaultSecurityHeaders(response);
        });

        test("the client-disconnect 500 placeholder carries the defaults", async () => {
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/vanished", (context) => {
                broker.abortForClientDisconnect();
                throw context.request.signal.reason;
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/vanished", broker));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(await response.text()).toBe("");
            expectDefaultSecurityHeaders(response);
        });

        test("the shutdown-drain 503 for an opted-out route skips the stamp — the 503 answers a LIVE socket, so the route's opt-out must hold there too", async () => {
            // The route matched before the drain unwound it, so its
            // DISABLED state is already in context state — and the drain
            // 503, unlike the disconnect placeholder, is actually read by
            // the caller.
            const broker = RequestAbortBroker.standalone();
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/draining-bare", (context) => {
                broker.abortForServerShutdown();
                throw context.request.signal.reason;
            }).withoutSecurityHeaders();
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createBrokeredContext("/draining-bare", broker));

            expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            expect(response.headers.get("Retry-After")).toBe("1");
            expectNoSecurityHeaders(response);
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
            expect(response.headers.get("Cache-Control")).toBe("private, no-cache, no-transform");
            expectDefaultSecurityHeaders(response);

            expect(await response.text()).toContain("data: connected");
        });
    });

    describe("route opt-out via .withoutSecurityHeaders()", () => {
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

        test("a route-level opt-out declared inside a group covers that route only — a sibling route in the same group still stamps", async () => {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.group("/embed", (embedGroup) => {
                embedGroup.get("/widget", (context) => context.response.text("widget")).withoutSecurityHeaders();
                embedGroup.get("/panel", (context) => context.response.text("panel"));
            });
            router.compile(createTestServiceContainer());

            const optedOutResponse = await httpKernel.handle(createRequestContext("/embed/widget"));
            const stampedResponse = await httpKernel.handle(createRequestContext("/embed/panel"));

            expectNoSecurityHeaders(optedOutResponse);
            expectDefaultSecurityHeaders(stampedResponse);
        });

        test("a group-level .withoutSecurityHeaders() fails route registration loudly — the opt-out is per-route only", async () => {
            // The registrar's guard, observed at the userland surface: the
            // error propagates straight out of `router.group(...)` during
            // registration, so the misuse can never reach compile or serve.
            const router = new Router();

            expect(() => {
                router.group("/embed", (embedGroup) => {
                    embedGroup.withoutSecurityHeaders();
                });
            }).toThrow(GroupSecurityHeadersOptOutError);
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

        test("an opted-out route that throws keeps its handler-set family header on the error response while the policy stamp stays off", async () => {
            // Preservation restores the app's OWN writes, and the opt-out
            // suppresses only the framework's policy stamp — so an opted-out
            // route that hand-rolled a header keeps exactly that header on
            // its error render, with nothing framework-stamped around it.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/bare-hardened", (context) => {
                context.response.setHeader("X-Frame-Options", "DENY");
                throw new ForbiddenException();
            }).withoutSecurityHeaders();
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/bare-hardened"));

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(response.headers.get("X-Content-Type-Options")).toBeNull();
            expect(response.headers.get("Referrer-Policy")).toBeNull();
            expect(response.headers.get("X-XSS-Protection")).toBeNull();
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
