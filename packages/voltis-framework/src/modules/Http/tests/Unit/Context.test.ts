import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";

import type { RequestAuth } from "#voltis/modules/Auth/RequestAuth";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { RequestAuthBinding } from "#voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import { AuthUnavailableError } from "#voltis/modules/Http/Auth/Errors/AuthUnavailableError";
import { Context } from "#voltis/modules/Http/Context";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MediaType } from "#voltis/modules/Http/Enums/MediaType";
import { NotAcceptableException } from "#voltis/modules/Http/Exceptions/NotAcceptableException";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareIdentity } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { RespondToMap } from "#voltis/modules/Http/Context";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `Context`, the object every handler and middleware is given for one
 * request: its declarative responder, its state map, how it reaches the
 * signed-in user through the auth system the kernel was built with, and
 * the record of which middleware run for the route the request matched,
 * which a framework check reads. A context built with no auth system
 * must fail loud when asked for the user, never answer as a guest, and
 * the record of the matched route's middleware must be the kernel's
 * first one, which no code the request runs can replace.
 */

/**
 * Build a Context whose request carries the given `Accept` header.
 *
 * Unlike `MiddlewareTestHelpers.createRequestContext`, this helper does NOT
 * inject a default `Accept`: `respondTo` negotiation is the entire subject of
 * this suite, so the absence of an `Accept` header (the "indifferent client"
 * path) must be expressible exactly — not silently overwritten with
 * `application/json`. Pass `accept` to set the header; omit it (or pass `null`)
 * to model a client that sent no `Accept` at all.
 */
function contextAccepting(accept: string | null): Context
{
    const headers = new Headers();

    if (accept !== null)
    {
        headers.set("Accept", accept);
    }

    return testContext(new Request("https://voltis.test/resource", { headers: headers }));
}

/**
 * Records which representation callbacks ran, in order. The whole point of
 * `respondTo` is lazy dispatch — only the negotiated representation is built —
 * so every test that cares about a selection asserts both "the right one ran"
 * AND "none of the others ran" against an instance of this tracker.
 */
class RepresentationCallTracker
{
    public readonly invoked: string[] = [];

    public record(representationKey: string): void
    {
        this.invoked.push(representationKey);
    }

    public ranExactly(representationKeys: readonly string[]): boolean
    {
        if (this.invoked.length !== representationKeys.length)
        {
            return false;
        }

        return representationKeys.every((key, index) => this.invoked[index] === key);
    }
}

describe("Context.respondTo (declarative responder)", () =>
{
    describe("selection by Accept picks the matching representation for each offered format", () =>
    {
        test("an explicit Accept: application/json runs the json callback and returns its response", async () =>
        {
            const context = contextAccepting(MediaType.Json);

            const response = await context.respondTo({
                json: () => context.response.json({ format: "json" }),
                html: () => context.response.html("<p>html</p>"),
            });

            expect(response).toBeInstanceOf(HttpResponse);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
            expect(response.body).toBe(JSON.stringify({ format: "json" }));
        });

        test("an explicit Accept: text/html runs the html callback and returns its response", async () =>
        {
            const context = contextAccepting(MediaType.Html);

            const response = await context.respondTo({
                json: () => context.response.json({ format: "json" }),
                html: () => context.response.html("<p>chosen html</p>"),
            });

            expect(response.headers.get("Content-Type")).toBe(MediaType.Html + "; charset=utf-8");
            expect(response.body).toBe("<p>chosen html</p>");
        });

        test("an explicit Accept: text/plain runs the text callback and returns its response", async () =>
        {
            const context = contextAccepting(MediaType.Text);

            const response = await context.respondTo({
                json: () => context.response.json({ format: "json" }),
                text: () => context.response.text("plain body"),
            });

            expect(response.headers.get("Content-Type")).toBe(MediaType.Text + "; charset=utf-8");
            expect(response.body).toBe("plain body");
        });

        test("an explicit Accept: application/xml runs the xml callback and returns its response", async () =>
        {
            const context = contextAccepting(MediaType.Xml);

            const response = await context.respondTo({
                json: () => context.response.json({ format: "json" }),
                xml: () => context.response.xmlRaw("<root>xml</root>"),
            });

            expect(response.headers.get("Content-Type")).toBe(MediaType.Xml + "; charset=utf-8");
            expect(response.body).toBe("<root>xml</root>");
        });

        test("Regression: an Accept: text/xml client runs the xml callback — the xml branch unions application/xml and text/xml, matching acceptsXml()", async () =>
        {
            // acceptsXml() unions application/xml + text/xml, so the xml
            // representation must too — otherwise the common
            // `if (request.acceptsXml()) return respondTo({ xml })` shape would
            // 406 a text/xml client the predicate said it accepts. The
            // negotiated pick is text/xml; the callback still emits the
            // canonical application/xml.
            const context = contextAccepting(MediaType.XmlText);

            // The predicate and the responder must agree the client is served.
            expect(context.request.acceptsXml()).toBe(true);

            const response = await context.respondTo({
                json: () => context.response.json({ format: "json" }),
                xml: () => context.response.xmlRaw("<root>xml</root>"),
            });

            expect(response.body).toBe("<root>xml</root>");
            expect(response.headers.get("Content-Type")).toBe(MediaType.Xml + "; charset=utf-8");
        });
    });

    describe("lazy dispatch: only the negotiated representation's callback executes", () =>
    {
        // The contract documented on `RespondToCallback`: building a
        // representation the client did not ask for is avoided entirely. A
        // callback firing for a non-chosen format would mean wasted work
        // (serialising JSON for an HTML client) or — worse — a side effect the
        // caller assumed only happens for the chosen branch.
        test("choosing json leaves the html, text, and xml callbacks unexecuted", async () =>
        {
            const context = contextAccepting(MediaType.Json);
            const tracker = new RepresentationCallTracker();

            await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>nope</p>"); },
                text: () => { tracker.record("text"); return context.response.text("nope"); },
                xml: () => { tracker.record("xml"); return context.response.xmlRaw("<nope/>"); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
        });

        test("choosing xml leaves the json, html, and text callbacks unexecuted", async () =>
        {
            const context = contextAccepting(MediaType.Xml);
            const tracker = new RepresentationCallTracker();

            await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>nope</p>"); },
                text: () => { tracker.record("text"); return context.response.text("nope"); },
                xml: () => { tracker.record("xml"); return context.response.xmlRaw("<chosen/>"); },
            });

            expect(tracker.ranExactly(["xml"])).toBe(true);
        });

        test("exactly one callback runs in total — never zero, never two — for a matched request", async () =>
        {
            const context = contextAccepting(MediaType.Html);
            const tracker = new RepresentationCallTracker();

            await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>one</p>"); },
            });

            expect(tracker.invoked).toHaveLength(1);
            expect(tracker.invoked).toEqual(["html"]);
        });
    });

    describe("an indifferent client receives the first-listed representation (insertion order is the server's stated preference)", () =>
    {
        // RFC 9110 §12.5.1: an absent `Accept` means "accept anything", and the
        // server's own ordering becomes its preference. `respondTo` builds the
        // offered list in map insertion order, so the FIRST key wins for an
        // indifferent client regardless of which formats follow it.
        test("no Accept header at all runs the first-listed callback (json before html)", async () =>
        {
            const context = contextAccepting(null);
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ first: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>second</p>"); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
        });

        test("no Accept header runs the first-listed callback when html is listed first (html before json)", async () =>
        {
            // Reversing the key order proves the choice tracks the map's order,
            // not a hardcoded JSON-first bias.
            const context = contextAccepting(null);
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                html: () => { tracker.record("html"); return context.response.html("<p>first</p>"); },
                json: () => { tracker.record("json"); return context.response.json({ second: true }); },
            });

            expect(tracker.ranExactly(["html"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Html + "; charset=utf-8");
        });

        test("a bare wildcard Accept: */* is indifferent and runs the first-listed callback", async () =>
        {
            const context = contextAccepting(MediaType.Any);
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                text: () => { tracker.record("text"); return context.response.text("first"); },
                json: () => { tracker.record("json"); return context.response.json({ second: true }); },
            });

            expect(tracker.ranExactly(["text"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Text + "; charset=utf-8");
        });
    });

    describe("structured-suffix Accept (+json) routes to the json representation", () =>
    {
        // RFC 6839: `application/vnd.api+json` is a member of the JSON family.
        // The generic `application/json` the json key offers is compatible with
        // any same-type `+json` member, so a vendor-suffixed Accept must still
        // negotiate to the json callback.
        test("Accept: application/vnd.api+json selects the json callback", async () =>
        {
            const context = contextAccepting("application/vnd.api+json");
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ data: [] }); },
                html: () => { tracker.record("html"); return context.response.html("<p>nope</p>"); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
        });

        test("Accept: application/ld+json also selects the json callback", async () =>
        {
            const context = contextAccepting("application/ld+json");
            const tracker = new RepresentationCallTracker();

            await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ "@context": {} }); },
                xml: () => { tracker.record("xml"); return context.response.xmlRaw("<nope/>"); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
        });
    });

    describe("a client accepting none of the offered formats raises NotAcceptableException (406)", () =>
    {
        // This is the negotiation-failure path: the client expressed a concrete
        // preference the server cannot satisfy. It must be a 406, the same
        // status the route-level `.produces(...)` gate raises — NOT the
        // developer-error plain `Error` that an empty map produces (see the
        // empty-map describe block, which pins the opposite distinction).
        test("Accept: text/html against a json-only map throws NotAcceptableException", async () =>
        {
            const context = contextAccepting(MediaType.Html);
            const tracker = new RepresentationCallTracker();

            const respond = () => context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
            });

            await expect(respond()).rejects.toBeInstanceOf(NotAcceptableException);
            // No representation should have been built on the rejection path.
            expect(tracker.invoked).toHaveLength(0);
        });

        test("the raised NotAcceptableException carries HTTP 406 status, distinguishing it from a 500", async () =>
        {
            const context = contextAccepting(MediaType.Html);

            try
            {
                await context.respondTo({
                    json: () => context.response.json({ ok: true }),
                    xml: () => context.response.xmlRaw("<root/>"),
                });
                throw new Error("Expected respondTo to reject, but it resolved.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(NotAcceptableException);
                expect((error as NotAcceptableException).statusCode).toBe(HttpStatus.NOT_ACCEPTABLE);
                expect(HttpStatus.NOT_ACCEPTABLE).toBe(406);
            }
        });

        test("the 406 message names the formats the resource can produce so the client knows its options", async () =>
        {
            const context = contextAccepting(MediaType.Text);

            try
            {
                await context.respondTo({
                    json: () => context.response.json({ ok: true }),
                    html: () => context.response.html("<p>x</p>"),
                });
                throw new Error("Expected respondTo to reject, but it resolved.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(NotAcceptableException);
                const message = (error as NotAcceptableException).message;
                expect(message).toContain(MediaType.Json);
                expect(message).toContain(MediaType.Html);
            }
        });

        test("a quality-zero veto on the only offered format (Accept: application/json;q=0) is treated as not acceptable", async () =>
        {
            // `q=0` is the RFC mechanism for "explicitly NOT this type". With
            // json the sole representation and json vetoed, no format is
            // acceptable → 406, not a silent serve of the vetoed type.
            const context = contextAccepting("application/json;q=0");
            const tracker = new RepresentationCallTracker();

            const respond = () => context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
            });

            await expect(respond()).rejects.toBeInstanceOf(NotAcceptableException);
            expect(tracker.invoked).toHaveLength(0);
        });

        test("Regression: a veto-all Accept: */*;q=0 raises 406 rather than serving the first-listed representation", async () =>
        {
            // `*/*;q=0` is the RFC 9110 §12.5.1 way of saying "accept nothing".
            // It parses to a lone full wildcard, so the structural indifferent
            // shortcut would have flagged it indifferent and served offered[0] —
            // a representation the client explicitly refused. The quality guard
            // on isIndifferent keeps it out of that shortcut, so prefers()
            // returns null and respondTo raises a 406 here, with no callback run.
            const context = contextAccepting("*/*;q=0");
            const tracker = new RepresentationCallTracker();

            const respond = () => context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>x</p>"); },
            });

            await expect(respond()).rejects.toBeInstanceOf(NotAcceptableException);
            expect(tracker.invoked).toHaveLength(0);
        });
    });

    describe("async representation callbacks are awaited and their resolved response returned", () =>
    {
        test("an async json callback's resolved HttpResponse is returned, not a pending promise", async () =>
        {
            const context = contextAccepting(MediaType.Json);

            const response = await context.respondTo({
                json: async () =>
                {
                    await Promise.resolve();
                    return context.response.json({ async: true });
                },
            });

            expect(response).toBeInstanceOf(HttpResponse);
            expect(response.body).toBe(JSON.stringify({ async: true }));
        });

        test("a rejected async callback propagates its error to the respondTo caller", async () =>
        {
            // `await selected.callback()` means a throwing async representation
            // surfaces as a rejection of `respondTo` itself, rather than an
            // unhandled promise — the caller's try/catch (or the kernel's
            // exception pipeline) gets to handle it.
            const context = contextAccepting(MediaType.Json);

            const respond = () => context.respondTo({
                json: async () =>
                {
                    throw new Error("representation build failed");
                },
            });

            await expect(respond()).rejects.toThrow("representation build failed");
        });
    });

    describe("an empty map is a programming mistake, not a 406", () =>
    {
        // Critical distinction: an empty `respondTo({})` (or a map whose every
        // value is undefined) means the DEVELOPER forgot to offer any
        // representation. That is a bug in the handler, surfaced as a plain
        // `Error` — it must NOT masquerade as content-negotiation failure
        // (`NotAcceptableException`/406), which would wrongly blame the client.
        test("respondTo({}) rejects via the developer-error path, pinned by its 'no representations' message", async () =>
        {
            // `toThrow(Error)` alone would NOT distinguish this from the 406
            // path — `NotAcceptableException` is also an `Error`. Pinning the
            // empty-map error's own message substring proves the developer-error
            // branch fired (entries.length === 0), not content negotiation.
            const context = contextAccepting(MediaType.Json);

            await expect(context.respondTo({})).rejects.toThrow("no representations");
        });

        test("the empty-map error is NOT a NotAcceptableException (developer fault vs client 406)", async () =>
        {
            const context = contextAccepting(MediaType.Json);

            try
            {
                await context.respondTo({});
                throw new Error("Expected respondTo to reject on an empty map, but it resolved.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(Error);
                expect(error).not.toBeInstanceOf(NotAcceptableException);
                expect((error as Error).message).toContain("no representations");
            }
        });

        test("a map whose entries are all present-but-undefined is treated as empty (defensive runtime guard)", async () =>
        {
            // `collectRepresentations` filters callbacks with an explicit
            // `callback !== undefined` guard. Under `exactOptionalPropertyTypes`
            // the public `RespondToMap` type forbids present-but-`undefined`
            // values, so this state is unreachable through the typed API — the
            // guard is a defensive runtime floor. The cast deliberately supplies
            // type-illegal input to prove that floor still collapses to the
            // developer-error branch rather than misreporting a client-facing
            // 406. Without the guard, this map would have one entry per key and
            // would NOT take the empty-map path.
            const context = contextAccepting(MediaType.Json);
            const map = { json: undefined, html: undefined } as unknown as RespondToMap;

            try
            {
                await context.respondTo(map);
                throw new Error("Expected respondTo to reject on an all-undefined map, but it resolved.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(Error);
                expect(error).not.toBeInstanceOf(NotAcceptableException);
                expect((error as Error).message).toContain("no representations");
            }
        });
    });

    describe("edge cases that try to break selection", () =>
    {
        test("a single-key json map with an indifferent client runs the sole callback", async () =>
        {
            // The indifferent path picks `offered[0]`, which for a one-entry map
            // is the only entry. A client that asked for nothing still gets a
            // valid response rather than a 406.
            const context = contextAccepting(null);
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ only: true }); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
        });

        test("a single-key html map with a bare wildcard client runs the sole callback", async () =>
        {
            const context = contextAccepting(MediaType.Any);
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                html: () => { tracker.record("html"); return context.response.html("<p>only</p>"); },
            });

            expect(tracker.ranExactly(["html"])).toBe(true);
            expect(response.body).toBe("<p>only</p>");
        });

        test("Regression: higher quality selects a later-listed key over an earlier one (quality beats insertion order for a discerning client)", async () =>
        {
            // The map lists json FIRST, but the client weights html above json
            // (`text/html;q=0.9` vs `application/json;q=0.5`). Insertion order is
            // only the tie-breaker / indifferent-client default — a client that
            // expressed a real preference must have it honoured. If selection
            // ever regressed to "first matching key wins" this would serve json
            // and the test would fail.
            const context = contextAccepting("text/html;q=0.9, application/json;q=0.5");
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ lower: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>higher</p>"); },
            });

            expect(tracker.ranExactly(["html"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Html + "; charset=utf-8");
        });

        test("Regression: a higher-quality later key beats an earlier key across three offered formats", async () =>
        {
            // json listed first, text second, xml third — but the client ranks
            // xml top. The winner is the highest-quality acceptable format
            // wherever it sits in the map.
            const context = contextAccepting(
                "application/json;q=0.2, text/plain;q=0.3, application/xml;q=0.9"
            );
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ q: 0.2 }); },
                text: () => { tracker.record("text"); return context.response.text("q=0.3"); },
                xml: () => { tracker.record("xml"); return context.response.xmlRaw("<top/>"); },
            });

            expect(tracker.ranExactly(["xml"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Xml + "; charset=utf-8");
        });

        test("equal-quality formats resolve to the earlier-listed key (insertion order is the tie-breaker)", async () =>
        {
            // Both formats at q=0.5 → the tie breaks to whichever the map offers
            // first, which is the server's stated preference. json is listed
            // first here, so json wins the tie.
            const context = contextAccepting("text/html;q=0.5, application/json;q=0.5");
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ tie: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>tie</p>"); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
        });

        test("a subtype-wildcard Accept (application/*) selects the matching offered family, not a bare-wildcard first-entry", async () =>
        {
            // `application/*` is more specific than `*/*`: it accepts json and
            // xml but NOT text/html. With html listed first but unacceptable,
            // the json callback (an `application/` type) must win — proving the
            // wildcard is matched per-type rather than treated as fully
            // indifferent (which would wrongly run the first-listed html).
            const context = contextAccepting("application/*");
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                html: () => { tracker.record("html"); return context.response.html("<p>not application</p>"); },
                json: () => { tracker.record("json"); return context.response.json({ application: true }); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
        });

        test("a malformed Accept that parses to zero usable ranges serves the first-listed format and never raises 406", async () =>
        {
            // An Accept header whose every token is unparseable (e.g. ";;;")
            // parses to a full wildcard that is deliberately NOT indifferent:
            // the client tried to express something, so it forgoes the
            // indifferent-client default — yet the wildcard still accepts every
            // offered type. The contract under test: garbage input must degrade
            // to "serve the server's first-listed format", never to a
            // client-blaming 406. If a regression let a malformed header fall
            // through to the negotiation-failure branch this would reject.
            const context = contextAccepting(";;;");
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                html: () => { tracker.record("html"); return context.response.html("<p>first</p>"); },
                json: () => { tracker.record("json"); return context.response.json({ second: true }); },
            });

            expect(tracker.ranExactly(["html"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Html + "; charset=utf-8");
        });

        test("an uppercase Accept (APPLICATION/JSON) is matched case-insensitively and selects the json callback", async () =>
        {
            // Media types are case-insensitive (RFC 9110 §8.3.1). Negotiation
            // lowercases the header value before matching, so an upper-cased
            // concrete Accept must still pick the json representation rather than
            // failing to match and 406-ing. Probes the string-casing hazard of
            // the Accept value flowing through respondTo.
            const context = contextAccepting("APPLICATION/JSON");
            const tracker = new RepresentationCallTracker();

            const response = await context.respondTo({
                json: () => { tracker.record("json"); return context.response.json({ ok: true }); },
                html: () => { tracker.record("html"); return context.response.html("<p>nope</p>"); },
            });

            expect(tracker.ranExactly(["json"])).toBe(true);
            expect(response.headers.get("Content-Type")).toBe(MediaType.Json + "; charset=utf-8");
        });

        test("the response a callback returns is exactly the context's own response instance (mutate-and-return, not a fresh object)", async () =>
        {
            // `HttpResponse` methods mutate and return `this`; `respondTo`
            // returns whatever the callback returns. A handler that mutates
            // `context.response` and returns it must get that same instance back
            // — pinning that respondTo does not wrap or clone the response.
            const context = contextAccepting(MediaType.Json);

            const response = await context.respondTo({
                json: () => context.response.json({ same: true }).setStatus(HttpStatus.CREATED),
            });

            expect(response).toBe(context.response);
            expect(response.status).toBe(HttpStatus.CREATED);
        });
    });
});

describe("Context state map (set / get / has / delete and the state getter)", () =>
{
    // The state map is the per-request scratchpad middleware uses to pass
    // values down the chain (an authenticated user, a resolved tenant, a
    // correlation id). The convenience methods (set/get/has/delete) and the
    // raw `state` getter are two views onto ONE underlying Map, so the suite
    // pins both the per-key behaviour and the shared-identity contract.
    function emptyContext(): Context
    {
        return testContext(new Request("https://voltis.test/resource"));
    }

    describe("set then get round-trips the stored value", () =>
    {
        test("a value set under a key is returned verbatim by get on the same key", () =>
        {
            const context = emptyContext();

            context.set("tenantId", "acme-corp");

            expect(context.get<string>("tenantId")).toBe("acme-corp");
        });

        test("an object value is returned by reference identity, not a copy", () =>
        {
            // Middleware stashes live objects (a resolved User aggregate, a DB
            // handle) and downstream middleware mutates them in place — so the
            // map must hand back the SAME reference, never a structural clone.
            type AuthenticatedUser = { id: number; roles: string[] };
            const context = emptyContext();
            const authenticatedUser: AuthenticatedUser = { id: 7, roles: ["admin"] };

            context.set("user", authenticatedUser);

            expect(context.get<AuthenticatedUser>("user")).toBe(authenticatedUser);
        });

        test("setting the same key twice overwrites with the most recent value", () =>
        {
            const context = emptyContext();

            context.set("stage", "first");
            context.set("stage", "second");

            expect(context.get<string>("stage")).toBe("second");
        });
    });

    describe("get on an absent key", () =>
    {
        test("returns undefined for a key that was never set", () =>
        {
            // `undefined` is the single 'no value' signal — a caller can branch
            // on it without a separate has() round-trip for the common path.
            const context = emptyContext();

            expect(context.get("never-set")).toBeUndefined();
        });

        test("returns undefined again after the key is deleted", () =>
        {
            const context = emptyContext();
            context.set("transient", "present");
            context.delete("transient");

            expect(context.get("transient")).toBeUndefined();
        });
    });

    describe("has reflects presence across the set / delete lifecycle", () =>
    {
        test("is false before set, true after set, and false again after delete", () =>
        {
            const context = emptyContext();

            expect(context.has("flag")).toBe(false);

            context.set("flag", true);
            expect(context.has("flag")).toBe(true);

            context.delete("flag");
            expect(context.has("flag")).toBe(false);
        });

        test("is true for a key explicitly set to undefined — presence is not the same as a defined value", () =>
        {
            // Map membership is by key, independent of the stored value. A key
            // whose value is `undefined` is still PRESENT — so has() must report
            // true even though get() returns undefined for it, letting a caller
            // distinguish 'set to nothing' from 'never set'.
            const context = emptyContext();

            context.set("explicitlyUndefined", undefined);

            expect(context.has("explicitlyUndefined")).toBe(true);
            expect(context.get("explicitlyUndefined")).toBeUndefined();
        });
    });

    describe("delete reports whether the key existed (Map.delete semantics)", () =>
    {
        test("returns true when deleting a key that was present", () =>
        {
            const context = emptyContext();
            context.set("present", 1);

            expect(context.delete("present")).toBe(true);
        });

        test("returns false when deleting a key that was never set", () =>
        {
            // The boolean is the caller's signal that the delete was a no-op —
            // useful for idempotent cleanup that must know whether it removed
            // anything. A blanket `true` return would erase that signal.
            const context = emptyContext();

            expect(context.delete("absent")).toBe(false);
        });

        test("returns false on a second delete of the same key (the first delete already removed it)", () =>
        {
            const context = emptyContext();
            context.set("once", "x");

            expect(context.delete("once")).toBe(true);
            expect(context.delete("once")).toBe(false);
        });
    });

    describe("the typed generic get<StateType> returns the stored value at the requested type", () =>
    {
        test("get<number> returns the stored number unchanged", () =>
        {
            // The generic is a compile-time convenience that casts the stored
            // `unknown` to the caller's expected type; at runtime it returns the
            // exact value that was set, with no coercion.
            const context = emptyContext();
            context.set<number>("retryCount", 3);

            const retryCount = context.get<number>("retryCount");

            expect(retryCount).toBe(3);
        });

        test("get<T> on an object value returns the same reference typed as T", () =>
        {
            type Session = { token: string };
            const context = emptyContext();
            const session: Session = { token: "abc123" };
            context.set<Session>("session", session);

            const stored = context.get<Session>("session");

            expect(stored).toBe(session);
            expect(stored?.token).toBe("abc123");
        });
    });

    describe("the state getter exposes the SAME underlying Map as the convenience methods", () =>
    {
        // Contract from the source: `state` returns `this.stateMap`, the very
        // map set/get/has/delete operate on — not a copy or a defensive
        // snapshot. Both views must therefore observe each other's mutations.
        test("a value written via set() is visible through the state getter", () =>
        {
            const context = emptyContext();

            context.set("viaMethod", "written");

            expect(context.state.get("viaMethod")).toBe("written");
        });

        test("a value written directly through the state getter is visible via get()", () =>
        {
            const context = emptyContext();

            context.state.set("viaGetter", "written");

            expect(context.get<string>("viaGetter")).toBe("written");
        });

        test("a delete through the state getter is reflected by has()", () =>
        {
            const context = emptyContext();
            context.set("toRemove", "x");

            context.state.delete("toRemove");

            expect(context.has("toRemove")).toBe(false);
        });

        test("the map starts empty for a freshly created context", () =>
        {
            const context = emptyContext();

            expect(context.state.size).toBe(0);
        });
    });
});

describe("Context.auth and Context.user", () =>
{
    /**
     * An auth binding that answers with values a case can recognise, and
     * records the context each call was made for.
     */
    class RecordingAuthBinding implements RequestAuthBinding
    {
        public static readonly displayName: string = "RecordingAuthBinding";

        public readonly requestAuth: RequestAuth = Object.freeze({ isAuthenticated: true }) as unknown as RequestAuth;

        public readonly user: AuthUser = Object.freeze({ id: 42 }) as unknown as AuthUser;

        public readonly contextsAsked: Context[] = [];

        public constructor(private readonly loadedForTheRequest: boolean) {}

        public authFor(context: Context): RequestAuth
        {
            this.contextsAsked.push(context);

            return this.requestAuth;
        }

        public userFor(context: Context): AuthUser | null
        {
            this.contextsAsked.push(context);

            return this.user;
        }

        public hasAuth(context: Context): boolean
        {
            this.contextsAsked.push(context);

            return this.loadedForTheRequest;
        }

        public checkBeforeServing(): void
        {
            throw new Error("A context never runs the server's start-up check.");
        }
    }

    test.each([
        ["context.auth", (context: Context) => context.auth],
        ["context.user", (context: Context) => context.user],
    ])("%s on a context built with no auth system throws AuthUnavailableError naming the member, never answering as a guest", (memberName, readMember) =>
    {
        const context = testContext(new Request("https://voltis.test/account"));
        const refusal = FailureCapture.thrown(() => readMember(context), AuthUnavailableError);

        expect(refusal.code).toBe("http-auth-unavailable");
        expect(refusal.message.startsWith(`${memberName} is unavailable because this Context was built with no auth system`)).toBe(true);
    });

    test("hasAuth() on a context built with no auth system is false, and throws nothing", () =>
    {
        expect(testContext(new Request("https://voltis.test/account")).hasAuth()).toBe(false);
    });

    test("with an auth binding, auth and user are what the binding answers for this very context", () =>
    {
        const binding = new RecordingAuthBinding(true);
        const context = testContext(new Request("https://voltis.test/account"), { authBinding: binding });

        expect(context.auth).toBe(binding.requestAuth);
        expect(context.user).toBe(binding.user);
        expect(binding.contextsAsked).toEqual([context, context]);
    });

    test.each([
        ["has loaded the request's sign-in state", true],
        ["has not loaded it, as on a route outside the web group", false],
    ])("hasAuth() answers whether the binding %s", (_label, loadedForTheRequest) =>
    {
        const binding = new RecordingAuthBinding(loadedForTheRequest);
        const context = testContext(new Request("https://voltis.test/account"), { authBinding: binding });

        expect(context.hasAuth()).toBe(loadedForTheRequest);
        expect(binding.contextsAsked).toEqual([context]);
    });
});

describe("Context.recordMatchedRouteMiddleware and matchedRouteMiddleware", () =>
{
    /** A middleware the matched route runs. */
    class LoadsVisitor extends Middleware
    {
        public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
        {
            return next();
        }
    }

    /** A middleware some later code would like the framework's checks to believe runs. */
    class AllowsEverything extends Middleware
    {
        public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
        {
            return next();
        }
    }

    test("a context the kernel recorded nothing for answers that no middleware runs", () =>
    {
        expect(testContext(new Request("https://voltis.test/unmatched")).matchedRouteMiddleware()).toEqual([]);
    });

    test("the list is built only when it is asked for, and from the source the kernel recorded", () =>
    {
        const context = testContext(new Request("https://voltis.test/profile"));
        let listsBuilt = 0;

        context.recordMatchedRouteMiddleware(() =>
        {
            listsBuilt += 1;

            return [LoadsVisitor as unknown as MiddlewareIdentity];
        });

        expect(listsBuilt).toBe(0);
        expect(context.matchedRouteMiddleware()).toEqual([LoadsVisitor as unknown as MiddlewareIdentity]);
        expect(listsBuilt).toBe(1);
    });

    test("the first record stands: a later one changes nothing a framework check reads, and its list is never built", () =>
    {
        const context = testContext(new Request("https://voltis.test/profile"));
        let laterListsBuilt = 0;

        context.recordMatchedRouteMiddleware(() => [LoadsVisitor as unknown as MiddlewareIdentity]);
        context.recordMatchedRouteMiddleware(() =>
        {
            laterListsBuilt += 1;

            return [AllowsEverything as unknown as MiddlewareIdentity];
        });

        expect(context.matchedRouteMiddleware()).toEqual([LoadsVisitor as unknown as MiddlewareIdentity]);
        expect(laterListsBuilt).toBe(0);
    });
});
