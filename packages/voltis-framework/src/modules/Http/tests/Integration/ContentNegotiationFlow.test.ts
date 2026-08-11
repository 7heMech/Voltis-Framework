import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import {
    appendTrail,
    readTrail,
} from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * End-to-end content-negotiation integration through the real {@link HttpKernel}.
 *
 * Three features are tied together here and exercised through a full request
 * dispatch (global middleware → produces gate → route handler → response
 * finalisation → exception pipeline):
 *
 *   1. The route-level `produces(...)` gate — opt-in 406 enforcement that runs
 *      after global middleware but before the handler.
 *   2. `context.respondTo({...})` — the declarative responder, negotiated by
 *      the request's `Accept` header through the kernel.
 *   3. Negotiated error rendering — the same thrown exception rendered as JSON
 *      for an API client and as an HTML page for a browser.
 *
 * The unit-level selection rules for `respondTo` and the parsing rules for
 * `Accept` live in `Http/tests/Unit/Context.test.ts` and the Headers unit
 * tests respectively; this file deliberately asserts only the integration
 * wiring — that the kernel routes a real request through those pieces and
 * produces the right status, body, Content-Type, and side effects.
 *
 * Note on `Accept`: every test here sets the `Accept` header explicitly via
 * `createContextWithAccept`, because content negotiation is the whole subject of
 * this suite — the header is never incidental. The genuinely-absent-`Accept`
 * case is built by passing `null`, so the header truly never appears on the wire
 * (distinct from sending `*` / `*`, which is present-but-indifferent).
 */

const JSON_CONTENT_TYPE = `${MediaType.Json}; charset=utf-8`;
const HTML_CONTENT_TYPE = `${MediaType.Html}; charset=utf-8`;
const XML_CONTENT_TYPE = `${MediaType.Xml}; charset=utf-8`;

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

class ShortCircuitGlobalMiddleware extends Middleware
{
    public handle(context: Context): HttpResponse
    {
        return context.response.text("stopped by global middleware", HttpStatus.UNAUTHORIZED);
    }
}

/**
 * Build a `Context` with a precise `Accept` header — including the ability to
 * omit the header entirely, which `createRequestContext` cannot express
 * because it back-fills `application/json` on absence. `null` means "send no
 * Accept header at all"; a string sets it verbatim.
 */
function createContextWithAccept(path: string, accept: string | null, method: string = "GET"): Context
{
    const headers = new Headers();

    if (accept !== null)
    {
        headers.set("Accept", accept);
    }

    return testContext(new Request(`https://voltis.test${path}`, { method: method, headers: headers }));
}

describe("Content negotiation through the HttpKernel (integration)", () =>
{
    describe("the route-level produces gate enforces 406 before the handler runs", () =>
    {
        test("a json-only route hit with Accept: text/html returns 406 and the handler never executes", async () =>
        {
            // The gate is the security/correctness contract: an unacceptable
            // representation must be rejected *before* the handler does any
            // work. We prove the handler body never ran via a side-effect flag
            // that stays false — a bare status assertion would not catch a
            // handler that ran and then had its response discarded.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/users", (context) => {
                handlerRan = true;
                return context.response.json({ users: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/users", MediaType.Html)
            );

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(handlerRan).toBe(false);
            // The gate 406 is rendered through the same negotiated error
            // pipeline as a thrown exception, so a browser must receive the HTML
            // error page — not the JSON envelope. A regression that hard-coded
            // the gate 406 to JSON would still satisfy the status assertion, so
            // pin the Content-Type explicitly.
            expect(response.headers.get("Content-Type")).toBe(HTML_CONTENT_TYPE);
        });

        test("Regression: a json-only route hit with a veto-all Accept: */*;q=0 returns 406 and the handler never executes", async () =>
        {
            // `*/*;q=0` ("accept nothing", RFC 9110 §12.5.1) parses to a lone
            // full wildcard. Before the isIndifferent quality guard, that lone
            // wildcard counted as indifferent, so prefers() returned the first
            // produced type and the gate let this veto-all client straight
            // through — running the handler for a client that accepts no
            // representation at all. The gate must reject it with a 406, unrun.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/exports", (context) => {
                handlerRan = true;
                return context.response.json({ exports: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/exports", "*/*;q=0")
            );

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(handlerRan).toBe(false);
        });

        test("Regression: the gated 406 reports the available media types, distinguishing it from a generic 406", async () =>
        {
            // Pins the failure path: the kernel's enforceProducesGate raises a
            // NotAcceptableException whose message enumerates the produced
            // types ("Available: application/json."). If a regression made the
            // gate throw some other 406 (or a plain Error coerced to 500), the
            // status alone could still look right while the cause was wrong —
            // so we assert on the gate-unique message fragment. The browser
            // Accept makes the negotiated error render as HTML, which carries
            // the message in the page body.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            router.get("/reports", (context) => {
                return context.response.json({ reports: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/reports", MediaType.Html)
            );

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);

            const body = await response.text();
            expect(body).toContain("cannot produce a representation acceptable");
            expect(body).toContain(MediaType.Json);
            // Distinguish the gate's message from respondTo's 406 message —
            // both are NotAcceptableExceptions, but only the gate phrases it
            // this way. A regression that routed the gate through respondTo's
            // wording (or vice versa) must fail here.
            expect(body).not.toContain("This resource can only produce");
        });

        test("the gate runs after global middleware but before the handler — only global-before is on the trail when the 406 fires", async () =>
        {
            // Pins the *position* of the gate in the pipeline. The gate lives
            // inside the global-middleware next() callback, so global-before
            // must already be on the trail when the 406 fires. The gate's
            // NotAcceptableException then propagates out of next() — past the
            // recording middleware's after-code (so global-after is NOT
            // recorded) and before the handler (so handler is NOT recorded).
            // The exact trail ["global-before"] is therefore the signature of
            // "global middleware ran, then the gate short-circuited before the
            // handler". If the gate moved before global middleware the trail
            // would be empty; if it moved after the handler, handler would
            // appear. Asserting the exact array locks the position.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(RecordingGlobalMiddleware);

            let handlerRan = false;

            router.get("/inventory", (context) => {
                handlerRan = true;
                appendTrail(context, "handler");
                return context.response.json({ items: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const context = createContextWithAccept("/inventory", MediaType.Html);
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(handlerRan).toBe(false);
            expect(readTrail(context)).toEqual(["global-before"]);
        });

        test("Regression: a global middleware that short-circuits preempts the gate — the 406 never fires (gate is strictly downstream of global middleware)", async () =>
        {
            // The mirror image of the position test. If a global middleware
            // returns early (here, a 401) without calling next(), the gate must
            // never run — because the gate lives inside the next() callback the
            // short-circuiting middleware chose not to invoke. The client sees
            // the middleware's 401, not the gate's 406, and the handler never
            // runs. This pins that the gate cannot somehow run ahead of, or
            // independently of, the global middleware chain.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(ShortCircuitGlobalMiddleware);

            let handlerRan = false;

            router.get("/guarded", (context) => {
                handlerRan = true;
                return context.response.json({ ok: true });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            // Accept: text/html would trip the gate's 406 if the gate ran — but
            // the short-circuit fires first, so we get the 401 instead.
            const response = await httpKernel.handle(
                createContextWithAccept("/guarded", MediaType.Html)
            );

            expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
            expect(response.status).not.toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(handlerRan).toBe(false);
            expect(await response.text()).toBe("stopped by global middleware");
        });

        test("a json-only route hit with Accept: application/json returns 200 and the handler runs", async () =>
        {
            // The acceptable-representation happy path: the same gated route,
            // now hit with a matching Accept, must let the handler through.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/users", (context) => {
                handlerRan = true;
                return context.response.json({ users: ["ada"] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/users", MediaType.Json)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);
            expect(JSON.parse(await response.text())).toEqual({ users: ["ada"] });
        });

        test("an indifferent wildcard client (Accept: */*) passes the gate and the handler runs (200)", async () =>
        {
            // A `*/*` client expresses no preference; the gate treats it as
            // satisfiable (prefers() returns the first produced type for an
            // indifferent client), so a gated route must answer 200, not 406.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/users", (context) => {
                handlerRan = true;
                return context.response.json({ users: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/users", MediaType.Any)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
        });

        test("an indifferent client with NO Accept header at all passes the gate and the handler runs (200)", async () =>
        {
            // The truly-absent-Accept case, built without the test helper's
            // application/json back-fill. An absent Accept is indifferent per
            // RFC 9110 §12.5.1, so the gate must pass exactly as the */* case
            // does. This guards against a regression where "no header" was
            // mishandled as "accepts nothing".
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/users", (context) => {
                handlerRan = true;
                return context.response.json({ users: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const context = createContextWithAccept("/users", null);
            expect(context.request.hasHeader("Accept")).toBe(false);

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
        });

        test("Regression: a route that declares NO produces is never gated — any Accept reaches the handler (the gate is opt-in)", async () =>
        {
            // The opt-in contract. A route without .produces(...) must NOT 406
            // for any Accept, including an Accept that matches nothing the
            // handler actually returns. We hit the same un-gated route with
            // several deliberately mismatched/odd Accept values; every one must
            // run the handler and yield 200. If the gate ever became opt-out
            // (gating on empty produces), one of these would flip to 406 and
            // this test would fail — which is exactly the regression it locks.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerInvocationCount = 0;

            router.get("/open", (context) => {
                handlerInvocationCount += 1;
                return context.response.text("open");
            });
            router.compile(createTestServiceContainer());

            const acceptValuesThatMatchNothingProduced = [
                MediaType.Html,
                MediaType.Xml,
                "image/png",
                "application/pdf",
                "application/json;q=0",
            ] as const;

            for (const acceptValue of acceptValuesThatMatchNothingProduced)
            {
                const response = await httpKernel.handle(
                    createContextWithAccept("/open", acceptValue)
                );

                expect(response.status).toBe(HttpStatus.OK);
                expect(await response.text()).toBe("open");
            }

            expect(handlerInvocationCount).toBe(acceptValuesThatMatchNothingProduced.length);
        });

        test("a multi-format produces gate (json + xml) passes when the client accepts either offered type", async () =>
        {
            // Boundary case: the gate offers more than one type. A client that
            // accepts the second-listed offered type (xml) must still pass —
            // the gate checks membership across the whole produced set, not
            // just the first entry.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/feed", (context) => {
                handlerRan = true;
                return context.response.xmlRaw("<feed/>");
            }).produces(MediaType.Json, MediaType.Xml);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/feed", MediaType.Xml)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
        });

        test("a json-only route hit with Accept: application/json;q=0 is gated (the q=0 veto refuses the only offered type) — 406 from the gate, handler never runs", async () =>
        {
            // The explicit-veto edge of the gate. A client that names the one
            // produced type at q=0 is saying "I will NOT accept this" (RFC 9110
            // §12.5.1 — q=0 means not acceptable), so the gate must 406 even
            // though the type is syntactically present in the Accept header.
            // This pins the quality()===0 veto path, distinct from the
            // wildcard/absent indifferent paths the sibling tests cover: the
            // most-specific matching range carries q=0, so prefers() returns
            // null and the gate fires. A regression that treated "type is
            // mentioned" as "type is acceptable" would let the handler run and
            // flip this to 200.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/users", (context) => {
                handlerRan = true;
                return context.response.json({ users: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/users", "application/json;q=0")
            );

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(handlerRan).toBe(false);

            // Pin that the 406 came from the gate (not respondTo) — the route
            // does not call respondTo at all, but asserting the gate-unique
            // phrase locks the source against a future refactor.
            const body = await response.text();
            expect(body).toContain("cannot produce a representation acceptable");
            expect(body).toContain(MediaType.Json);
        });

        test("produces(MediaType.Xml) gates a text/xml client with 406 while an application/xml client passes — the gate matches the exact declared spelling, unlike acceptsXml()", async () =>
        {
            // request.acceptsXml() unions both XML spellings (application/xml and
            // text/xml), but .produces(...) is a *literal* declaration of exactly
            // what the route emits. A route declaring only MediaType.Xml
            // (application/xml) therefore gates a text/xml-only client with a 406
            // — even though acceptsXml() would report true for that same client —
            // while the canonical application/xml spelling passes. This asymmetry
            // is intentional and documented: to serve both spellings, declare
            // both (the sibling test below). The gate never bridges
            // text/* ↔ application/* on its own.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/feed", (context) => {
                handlerRan = true;
                return context.response.xmlRaw("<feed/>");
            }).produces(MediaType.Xml);
            router.compile(createTestServiceContainer());

            const textXmlResponse = await httpKernel.handle(
                createContextWithAccept("/feed", MediaType.XmlText)
            );

            expect(textXmlResponse.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(handlerRan).toBe(false);

            const applicationXmlResponse = await httpKernel.handle(
                createContextWithAccept("/feed", MediaType.Xml)
            );

            expect(applicationXmlResponse.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
        });

        test("declaring both XML spellings — produces(MediaType.Xml, MediaType.XmlText) — lets a text/xml client through with 200", async () =>
        {
            // The documented remedy for the asymmetry above: a route that emits
            // XML and wants to serve both spellings declares both. A text/xml
            // client now passes the gate and reaches the handler, and the
            // response still carries the canonical application/xml Content-Type
            // (response.xml() always emits application/xml regardless of which
            // spelling the client negotiated).
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let handlerRan = false;

            router.get("/feed", (context) => {
                handlerRan = true;
                return context.response.xmlRaw("<feed/>");
            }).produces(MediaType.Xml, MediaType.XmlText);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/feed", MediaType.XmlText)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerRan).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(XML_CONTENT_TYPE);
        });

        test("an API client's gate 406 renders as the JSON error shape (Content-Type application/json), mirroring the browser's HTML 406", async () =>
        {
            // The mirror of the browser gate-406-renders-as-HTML case above. A
            // JSON client the gate rejects — here a json client against an
            // xml-only route — must receive the { code, message } JSON envelope
            // with the JSON Content-Type. Together the two directions pin that
            // the gate 406 is genuinely negotiated, not hard-coded to one format.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            router.get("/feed", (context) => {
                return context.response.xmlRaw("<feed/>");
            }).produces(MediaType.Xml);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/feed", MediaType.Json)
            );

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);

            const body = JSON.parse(await response.text());
            expect(body.code).toBe("not_acceptable");
            // Gate-unique message fragment — pins that the 406 came from the
            // produces gate (which enumerates the available types) and names the
            // declared type, not from a respondTo call or another 406 source.
            expect(body.message).toContain("cannot produce a representation acceptable");
            expect(body.message).toContain(MediaType.Xml);
        });
    });

    describe("context.respondTo selects the representation per Accept through the full kernel", () =>
    {
        function registerNegotiatingRoute(router: Router): void
        {
            router.get("/article", async (context) => {
                return await context.respondTo({
                    json: () => context.response.json({ title: "Negotiation" }),
                    html: () => context.response.html("<h1>Negotiation</h1>"),
                });
            });
        }

        test("an API client (Accept: application/json) receives the JSON representation with a 200 and JSON Content-Type", async () =>
        {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerNegotiatingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/article", MediaType.Json)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);
            expect(JSON.parse(await response.text())).toEqual({ title: "Negotiation" });
        });

        test("a browser (Accept: text/html) receives the HTML representation with a 200 and HTML Content-Type", async () =>
        {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerNegotiatingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/article", MediaType.Html)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe(HTML_CONTENT_TYPE);
            expect(await response.text()).toBe("<h1>Negotiation</h1>");
        });

        test("an indifferent client (Accept: */*) receives the first-listed representation (server preference order wins)", async () =>
        {
            // respondTo's map insertion order is the server's preference. json
            // is listed first, so an indifferent client gets json end-to-end.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerNegotiatingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/article", MediaType.Any)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);
            expect(JSON.parse(await response.text())).toEqual({ title: "Negotiation" });
        });

        test("a client that quality-weights JSON above HTML (Accept: text/html;q=0.8, application/json;q=0.9) receives JSON", async () =>
        {
            // The q-value tie-break, end-to-end. Both offered types are
            // acceptable, so the choice is decided purely by relative quality —
            // not by map insertion order (json happens to be first here, so this
            // case alone cannot distinguish "q won" from "order won"; its
            // mirror below sends the higher q to the second-listed type to prove
            // quality, not position, is what selects).
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerNegotiatingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/article", "text/html;q=0.8, application/json;q=0.9")
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);
            expect(JSON.parse(await response.text())).toEqual({ title: "Negotiation" });
        });

        test("a client that quality-weights HTML above JSON (Accept: application/json;q=0.8, text/html;q=0.9) receives HTML — quality beats the server's preference order", async () =>
        {
            // The mirror of the case above, and the one that proves the q-value
            // is decisive: json is listed FIRST in the respondTo map (the
            // server's preference), yet the client ranks html higher, so html
            // must win. If selection ignored quality and fell back to insertion
            // order, this would wrongly return JSON — which is exactly the
            // regression this case guards against.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerNegotiatingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/article", "application/json;q=0.8, text/html;q=0.9")
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe(HTML_CONTENT_TYPE);
            expect(await response.text()).toBe("<h1>Negotiation</h1>");
        });

        test("Regression: an unsatisfiable Accept against a respondTo handler yields a negotiated 406 (NotAcceptableException unwinds to the kernel)", async () =>
        {
            // respondTo raises NotAcceptableException when the client accepts
            // none of the offered representations. That exception must unwind
            // through the kernel and render as a 406 — not leak as a 500. The
            // route offers only json/html; an XML-only client matches neither.
            // We assert the 406 status AND a respondTo-unique message fragment
            // so the test fails if the rejection ever comes from a different
            // path (e.g. a 500 swallowing the real cause).
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerNegotiatingRoute(router);
            router.compile(createTestServiceContainer());

            // Accept: application/xml — wantsJson() is false here, so the
            // negotiated 406 renders as HTML and carries the message in-body.
            const response = await httpKernel.handle(
                createContextWithAccept("/article", MediaType.Xml)
            );

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);

            const body = await response.text();
            expect(body).toContain("This resource can only produce");
            expect(body).toContain(MediaType.Json);
            expect(body).toContain(MediaType.Html);
        });

        test("only the negotiated representation's callback executes — the unchosen callback is never invoked through the kernel", async () =>
        {
            // Lazy dispatch is a correctness *and* cost guarantee: building a
            // representation the client did not ask for is wasted work (and can
            // have side effects). We prove the html callback never ran when
            // json was negotiated, end-to-end.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            let jsonCallbackRan = false;
            let htmlCallbackRan = false;

            router.get("/lazy", async (context) => {
                return await context.respondTo({
                    json: () => {
                        jsonCallbackRan = true;
                        return context.response.json({ ok: true });
                    },
                    html: () => {
                        htmlCallbackRan = true;
                        return context.response.html("<p>ok</p>");
                    },
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/lazy", MediaType.Json)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(jsonCallbackRan).toBe(true);
            expect(htmlCallbackRan).toBe(false);
        });
    });

    describe("response.xml(object) serialises and escapes through the full kernel", () =>
    {
        test("an object handed to response.xml is serialised to escaped XML with the application/xml Content-Type, end-to-end", async () =>
        {
            // The xml(object) safe path exercised through a real dispatch, not
            // only at the unit level: the kernel must finalise the body the
            // serialiser produced — attributes via the @_ prefix, child elements,
            // and special characters escaped — and ship it with the canonical XML
            // Content-Type. The ampersand in the title is the load-bearing part:
            // it proves escaping survives the full round-trip, which is exactly
            // what separates xml(object) from the verbatim xmlRaw(string) path.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            router.get("/article", (context) => {
                return context.response.xml({
                    article: { "@_id": 7, title: "Tom & Jerry" },
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/article", MediaType.Xml)
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe(XML_CONTENT_TYPE);
            expect(await response.text()).toBe(
                "<article id=\"7\"><title>Tom &amp; Jerry</title></article>"
            );
        });
    });

    describe("thrown exceptions render in the format the client prefers (negotiated errors end-to-end)", () =>
    {
        function registerThrowingRoute(router: Router): void
        {
            router.get("/missing", () => {
                throw new NotFoundException("No such widget.");
            });
        }

        test("an API client (Accept: application/json) receives the stable JSON error shape with the exception's status and code", async () =>
        {
            // The same NotFoundException thrown inside a handler must surface as
            // the framework's { code, message } JSON body for an API caller,
            // with the exception's own 404 status and code preserved through
            // the kernel's catch → DefaultExceptionHandler.render path.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerThrowingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/missing", MediaType.Json)
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);

            const body = JSON.parse(await response.text());
            expect(body.code).toBe("not_found");
            expect(body.message).toContain("No such widget.");
        });

        test("a browser (Accept: text/html) receives the framework HTML error page for the same thrown exception", async () =>
        {
            // The negotiation hinge: identical thrown exception, different
            // Accept, different representation. A browser must get the HTML
            // error page (not the JSON body) with the same 404 status.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            registerThrowingRoute(router);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/missing", MediaType.Html)
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Content-Type")).toBe(HTML_CONTENT_TYPE);

            const body = await response.text();
            expect(body).toContain("<!doctype html>");
            expect(body).toContain("No such widget.");
            // The page interpolates the status into the <title> and <h1>.
            expect(body).toContain("404");
        });

        test("Regression: the HTML error page HTML-escapes the exception message so a message cannot inject markup (XSS guard)", async () =>
        {
            // Security contract: exception messages can be user-influenced. The
            // HTML branch must escape them — a message containing markup must
            // appear escaped in the page, never as live tags. If escaping
            // regressed, the raw "<script>" would appear and this test fails.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            router.get("/xss", () => {
                throw new NotFoundException("<script>alert(1)</script>");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/xss", MediaType.Html)
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);

            const body = await response.text();
            expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
            expect(body).not.toContain("<script>alert(1)</script>");
        });

        test("a JSON error body carries the message verbatim — no HTML escaping is applied to the JSON branch", async () =>
        {
            // Counterpart to the XSS guard: the JSON branch must NOT escape
            // markup (JSON is not an injection sink the way HTML is, and a JSON
            // consumer expects the literal string). This pins that the two
            // branches treat the message differently and correctly.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            router.get("/xss", () => {
                throw new NotFoundException("<script>alert(1)</script>");
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/xss", MediaType.Json)
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);

            const body = JSON.parse(await response.text());
            expect(body.message).toContain("<script>alert(1)</script>");
        });

        test("a thrown ValidationException renders the { code, message, errors } JSON shape end-to-end for an API client, with the field payload intact", async () =>
        {
            // ValidationException is the one error envelope that carries a third
            // field — `errors` — and userland form handling depends on the
            // per-field map surviving the negotiated render unchanged. The other
            // negotiated-error tests use NotFoundException, whose body is only
            // { code, message }; this pins the fuller validation shape end-to-end
            // through the kernel's catch → negotiated JSON render path: the 422
            // status, the prefixed message, and the exact field-errors map.
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

            const fieldErrors = { email: ["required", "invalid format"], name: ["too short"] };

            router.post("/users", () => {
                throw new ValidationException(fieldErrors);
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(
                createContextWithAccept("/users", MediaType.Json, "POST")
            );

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
            expect(response.headers.get("Content-Type")).toBe(JSON_CONTENT_TYPE);

            const body = JSON.parse(await response.text());
            expect(body.code).toBe("validation_failed");
            expect(body.message).toBe("422 The given data was invalid.");
            expect(body.errors).toEqual(fieldErrors);
        });
    });

    describe("negotiated responses carry Vary: Accept so shared caches key on the representation", () =>
    {
        test("a respondTo() JSON success response sets Vary: Accept", async () =>
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/article", async (context) => {
                return await context.respondTo({
                    json: () => context.response.json({ title: "Hi" }),
                    html: () => context.response.html("<h1>Hi</h1>"),
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/article", MediaType.Json));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a respondTo() HTML success response also sets Vary: Accept", async () =>
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/article", async (context) => {
                return await context.respondTo({
                    json: () => context.response.json({ title: "Hi" }),
                    html: () => context.response.html("<h1>Hi</h1>"),
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/article", MediaType.Html));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a produces-gated route that passes sets Vary: Accept on the success response", async () =>
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/users", (context) => {
                return context.response.json({ users: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/users", MediaType.Json));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a produces-gate 406 carries Vary: Accept — the rejection itself depends on Accept", async () =>
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/users", (context) => {
                return context.response.json({ users: [] });
            }).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/users", MediaType.Html));

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a respondTo() 406 carries Vary: Accept", async () =>
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            // Offers only JSON; the client accepts only XML → 406.
            router.get("/article", async (context) => {
                return await context.respondTo({
                    json: () => context.response.json({ title: "Hi" }),
                });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/article", MediaType.Xml));

            expect(response.status).toBe(HttpStatus.NOT_ACCEPTABLE);
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a negotiated 404 carries Vary: Accept", async () =>
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/exists", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/missing", MediaType.Json));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.get("Vary")).toBe("Accept");
        });

        test("a plain, non-negotiated response carries no Vary header — the framework does not over-vary", async () =>
        {
            // Guards against blanket-stamping Vary: a route that neither uses
            // respondTo / produces nor errors does not vary on Accept, so emitting
            // Vary would needlessly fragment shared-cache keyspace.
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.get("/static", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createContextWithAccept("/static", MediaType.Json));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Vary")).toBeNull();
        });
    });
});
