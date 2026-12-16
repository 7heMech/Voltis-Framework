import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Instant } from "voltis/datetime";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { CacheControl } from "#voltis/modules/Http/Headers/CacheControl";
import { InvalidEntityTagError } from "#voltis/modules/Http/Headers/Errors/InvalidEntityTagError";
import { InvalidXmlNameError } from "#voltis/modules/Http/Errors/InvalidXmlNameError";

describe("HttpResponse", () => {
    describe("empty", () => {
        test("defaults to 204 No Content when called with no arguments", () => {
            // Locks in the 204 default — this is the idiomatic shape for DELETE
            // responses, fire-and-forget triggers, and webhook acknowledgements.
            const response = new HttpResponse();

            response.empty();

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.body).toBeNull();
        });

        test("accepts an explicit status code for other no-body responses", () => {
            // 200 empty body is a valid shape too (e.g. PUT idempotent responses).
            const response = new HttpResponse();

            response.empty(HttpStatus.OK);

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).toBeNull();
        });

        test("returns `this` so it can be used as the final return of a handler", () => {
            const response = new HttpResponse();

            const returnedInstance = response.empty();

            expect(returnedInstance).toBe(response);
        });

        test("clears any previously-set body so a late-stage empty() cannot silently ship stale data", () => {
            const response = new HttpResponse();

            response.json({ earlier: "payload" });

            expect(response.body).not.toBeNull();

            response.empty();

            expect(response.body).toBeNull();
            expect(response.status).toBe(HttpStatus.NO_CONTENT);
        });
    });

    describe("noContent", () => {
        test("is a semantic alias for empty() with a 204 status", () => {
            // Userland should be able to pick `noContent()` for readability without
            // worrying about any behavioural difference from `empty()`. This test
            // locks the two into equivalent behaviour.
            const viaEmpty = new HttpResponse().empty();
            const viaNoContent = new HttpResponse().noContent();

            expect(viaEmpty.status).toBe(viaNoContent.status);
            expect(viaEmpty.body).toBe(viaNoContent.body);
            expect(viaEmpty.status).toBe(HttpStatus.NO_CONTENT);
            expect(viaEmpty.body).toBeNull();
        });

        test("returns `this` so it can be used as the final return of a handler", () => {
            const response = new HttpResponse();

            const returnedInstance = response.noContent();

            expect(returnedInstance).toBe(response);
        });
    });

    describe("date-bearing header setters (RFC 7231 / 7232 / 7234)", () => {
        // The three typed setters (`lastModified`, `expires`, `date`)
        // exist so userland never has to remember the header name
        // string or to call `.toHttpDate()` at the call site. Each one
        // takes an Instant, emits the RFC 7231 IMF-fixdate form, and
        // returns `this` for fluent chaining. Coverage is symmetric
        // across the three — if one regresses, the test set names
        // exactly which header is broken.

        const SAMPLE_ISO = "1994-11-06T08:49:37Z";
        const SAMPLE_IMF = "Sun, 06 Nov 1994 08:49:37 GMT";

        describe("lastModified", () => {
            test("sets the Last-Modified header to the Instant rendered as IMF-fixdate", () => {
                const response = new HttpResponse();

                response.lastModified(Instant.fromIso(SAMPLE_ISO));

                expect(response.headers.get("Last-Modified")).toBe(SAMPLE_IMF);
            });

            test("returns `this` so it chains after json / html / text in a fluent call", () => {
                // The intended call site is:
                //   return response.json(post).lastModified(post.updatedAt)
                // — the fluent shape only works if the setter returns
                // the response instance.
                const response = new HttpResponse();

                expect(response.lastModified(Instant.fromIso(SAMPLE_ISO))).toBe(response);
            });

            test("overwrites a previous Last-Modified value rather than appending", () => {
                // Headers.set semantics (single-value). A handler that
                // calls .lastModified(...) twice (e.g. once in a base
                // handler and once after a refresh) lands the second
                // value, not both.
                const response = new HttpResponse();
                response.lastModified(Instant.fromIso("1990-01-01T00:00:00Z"));
                response.lastModified(Instant.fromIso(SAMPLE_ISO));

                expect(response.headers.get("Last-Modified")).toBe(SAMPLE_IMF);
            });
        });

        describe("expires", () => {
            test("sets the Expires header to the Instant rendered as IMF-fixdate", () => {
                const response = new HttpResponse();

                response.expires(Instant.fromIso(SAMPLE_ISO));

                expect(response.headers.get("Expires")).toBe(SAMPLE_IMF);
            });

            test("returns `this` so it chains alongside lastModified and the body setters", () => {
                const response = new HttpResponse();

                expect(response.expires(Instant.fromIso(SAMPLE_ISO))).toBe(response);
            });
        });

        describe("date", () => {
            test("sets the Date header to the Instant rendered as IMF-fixdate", () => {
                // The kernel auto-stamps Date on every response; this
                // method exists for explicit overrides (proxying,
                // echoing an upstream timestamp, pinning in a test
                // fixture). The auto-stamp respects an existing Date
                // header, so calling .date(...) before the kernel
                // finalises wins.
                const response = new HttpResponse();

                response.date(Instant.fromIso(SAMPLE_ISO));

                expect(response.headers.get("Date")).toBe(SAMPLE_IMF);
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.date(Instant.fromIso(SAMPLE_ISO))).toBe(response);
            });
        });

        test("the three setters compose cleanly with body setters in a single fluent call", () => {
            // The intended end-to-end shape — a controller setting
            // body + cache headers in one expression.
            const response = new HttpResponse()
                .json({ ok: true })
                .lastModified(Instant.fromIso("2024-06-15T12:00:00Z"))
                .expires(Instant.fromIso("2024-06-15T13:00:00Z"))
                .date(Instant.fromIso("2024-06-15T12:00:30Z"));

            expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
            expect(response.headers.get("Last-Modified")).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
            expect(response.headers.get("Expires")).toBe("Sat, 15 Jun 2024 13:00:00 GMT");
            expect(response.headers.get("Date")).toBe("Sat, 15 Jun 2024 12:00:30 GMT");
        });
    });

    describe("xml", () => {
        test("serialises a plain object to an XML body and sets the XML Content-Type with charset", () => {
            // xml(object) is the XML counterpart to json(object): the object is
            // run through XmlSerialiser (attributes via the @_ prefix) and the
            // Content-Type announces application/xml with an explicit UTF-8
            // charset, mirroring json()/html()/text().
            const response = new HttpResponse();

            response.xml({ user: { "@_id": 1, name: "Al" } });

            expect(response.body).toBe("<user id=\"1\"><name>Al</name></user>");
            expect(response.headers.get("Content-Type")).toBe("application/xml; charset=utf-8");
        });

        test("escapes XML special characters in object text so a value cannot break the document", () => {
            // The serialiser encodes <, &, " in text/attribute values. This is
            // both a correctness and an injection-safety property: a user-
            // supplied string containing markup is encoded, never emitted as raw
            // tags that would corrupt or inject structure into the document. This
            // automatic escaping is the reason xml(object) is the safe default
            // and the verbatim string path lives on the separate xmlRaw().
            const response = new HttpResponse();

            response.xml({ note: "a<b&c" });

            expect(response.body).toBe("<note>a&lt;b&amp;c</note>");
        });

        test("applies the explicit status argument to an object body", () => {
            const response = new HttpResponse();

            response.xml({ created: true }, HttpStatus.CREATED);

            expect(response.status).toBe(HttpStatus.CREATED);
            expect(response.headers.get("Content-Type")).toBe("application/xml; charset=utf-8");
        });

        test("defaults the status to 200 OK when none is supplied", () => {
            const response = new HttpResponse();

            response.xml({ ok: true });

            expect(response.status).toBe(HttpStatus.OK);
        });

        test("returns `this` so it chains alongside the date-bearing header setters", () => {
            const response = new HttpResponse();

            expect(response.xml({ ok: true })).toBe(response);
        });

        test("refuses a key that is not an XML name and leaves the response's status, body and Content-Type as they were", () => {
            // A key is written into the markup as an element name, so a key
            // built from a visitor's input could add markup of its own. The
            // object is serialised before anything changes, so a refused
            // response still holds what the handler set earlier.
            const response = new HttpResponse();

            response.text("earlier", HttpStatus.ACCEPTED);

            expect(() => response.xml({ ["x><script>alert(1)</script><b "]: "v" }, HttpStatus.CREATED)).toThrow(InvalidXmlNameError);
            expect(response.status).toBe(HttpStatus.ACCEPTED);
            expect(response.body).toBe("earlier");
            expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
        });
    });

    describe("xmlRaw", () => {
        // xmlRaw(string) is the verbatim escape hatch: a pre-built XML string is
        // written byte-for-byte, never re-serialised, validated, or escaped. The
        // caller owns well-formedness and the escaping of any interpolated data —
        // xml(object) is the escaping, safe-by-default path. These pin that the
        // string passes through untouched and still carries the XML Content-Type.

        test("passes a string body through verbatim without re-serialising it", () => {
            // What the caller hands in is exactly what goes on the wire — the
            // string is never fed through XmlSerialiser (which would wrap or
            // escape it). This locks the raw-XML escape hatch.
            const rawXml = "<user id=\"1\"><name>Al</name></user>";
            const response = new HttpResponse();

            response.xmlRaw(rawXml);

            expect(response.body).toBe(rawXml);
            expect(response.headers.get("Content-Type")).toBe("application/xml; charset=utf-8");
        });

        test("sends an arbitrary string verbatim even when it is not well-formed XML", () => {
            // xmlRaw never inspects or re-encodes its input: a string that is
            // plainly not XML still passes straight through. This is the
            // caller-owns-safety contract made explicit — the method does not
            // guard against malformed input, by design.
            const notXml = "just-a-string & <not> closed";
            const response = new HttpResponse();

            response.xmlRaw(notXml);

            expect(response.body).toBe(notXml);
        });

        test("an empty string is sent verbatim as an empty body, not coerced to null", () => {
            // An empty string must land as a "" body — NOT be treated as "no
            // body" (null). The XML Content-Type is still set because xmlRaw was
            // the chosen writer.
            const response = new HttpResponse();

            response.xmlRaw("");

            expect(response.body).toBe("");
            expect(response.headers.get("Content-Type")).toBe("application/xml; charset=utf-8");
        });

        test("applies the explicit status argument to a verbatim string body", () => {
            const response = new HttpResponse();

            response.xmlRaw("<error/>", HttpStatus.UNPROCESSABLE_ENTITY);

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
            expect(response.body).toBe("<error/>");
        });

        test("returns `this` so it chains like the other body setters", () => {
            const response = new HttpResponse();

            expect(response.xmlRaw("<ok/>")).toBe(response);
        });
    });

    describe("body-setter Content-Type wire format", () => {
        // Regression guard for the MediaType-enum / charset refactor. The
        // Content-Type strings json(), html(), text() and xml() emit are part
        // of the on-wire contract: clients and content negotiation key off the
        // exact value, including the "; charset=utf-8" suffix and the single
        // space after the semicolon. These assert the literal strings so the
        // refactor (MediaType.* + HttpResponse.CHARSET) cannot silently alter
        // what ships, e.g. drop the charset, change spacing, or pick the wrong
        // media type.

        test("Regression: json() emits exactly \"application/json; charset=utf-8\"", () => {
            const response = new HttpResponse();

            response.json({ ok: true });

            expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
        });

        test("Regression: html() emits exactly \"text/html; charset=utf-8\"", () => {
            const response = new HttpResponse();

            response.html("<p>hi</p>");

            expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
        });

        test("Regression: text() emits exactly \"text/plain; charset=utf-8\"", () => {
            const response = new HttpResponse();

            response.text("hi");

            expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
        });

        test("Regression: xml() emits exactly \"application/xml; charset=utf-8\"", () => {
            const response = new HttpResponse();

            response.xml({ ok: true });

            expect(response.headers.get("Content-Type")).toBe("application/xml; charset=utf-8");
        });
    });

    describe("etag", () => {
        test("sets a strong ETag wrapped in quotes from a bare opaque value", () => {
            // The caller passes the opaque value without quotes; the wire form
            // adds them. Strong is the default (no W/ prefix).
            const response = new HttpResponse();

            response.etag("abc123");

            expect(response.headers.get("ETag")).toBe("\"abc123\"");
        });

        test("emits a weak validator with the W/ prefix when { weak: true }", () => {
            const response = new HttpResponse();

            response.etag("abc123", { weak: true });

            expect(response.headers.get("ETag")).toBe("W/\"abc123\"");
        });

        test("returns `this` so it chains after a body setter", () => {
            const response = new HttpResponse();

            expect(response.json({ id: 1 }).etag("v1")).toBe(response);
        });

        test("throws InvalidEntityTagError when the value would break the wire syntax", () => {
            // A literal double quote in the opaque value would close the "..."
            // framing early, so it is rejected at the call site rather than
            // emitting a corrupt header.
            const response = new HttpResponse();

            expect(() => response.etag("a\"b")).toThrow(InvalidEntityTagError);
        });
    });

    describe("cacheControl and noStore", () => {
        test("cacheControl() serialises a CacheControl directive set onto the header", () => {
            const response = new HttpResponse();

            response.cacheControl(CacheControl.public().maxAge(3600));

            expect(response.headers.get("Cache-Control")).toBe("public, max-age=3600");
        });

        test("noStore() is a shortcut for Cache-Control: no-store", () => {
            const response = new HttpResponse();

            response.noStore();

            expect(response.headers.get("Cache-Control")).toBe("no-store");
        });

        test("both return `this` for fluent chaining", () => {
            const viaCacheControl = new HttpResponse();
            const viaNoStore = new HttpResponse();

            expect(viaCacheControl.json({ id: 1 }).cacheControl(CacheControl.noStore())).toBe(viaCacheControl);
            expect(viaNoStore.json({ id: 1 }).noStore()).toBe(viaNoStore);
        });
    });

    describe("notModified", () => {
        test("sets status 304 and clears the body", () => {
            // 304 is a null-body status — the body MUST be cleared or the
            // underlying Response would reject it. This is the load-bearing
            // behaviour behind the whole conditional-GET path.
            const response = new HttpResponse();
            response.json({ id: 1 }).etag("v1");

            response.notModified();

            expect(response.status).toBe(HttpStatus.NOT_MODIFIED);
            expect(response.body).toBeNull();
        });

        test("strips representation headers but preserves validator and caching headers", () => {
            // RFC 9110 §15.4.5: a 304 carries no representation, so Content-Type
            // goes, but ETag / Last-Modified / Cache-Control stay so the cache can
            // refresh its freshness metadata.
            const response = new HttpResponse();
            response
                .json({ id: 1 })
                .etag("v1")
                .lastModified(Instant.fromIso("2024-06-15T12:00:00Z"))
                .cacheControl(CacheControl.public().maxAge(60));

            response.notModified();

            expect(response.headers.get("Content-Type")).toBeNull();
            expect(response.headers.get("ETag")).toBe("\"v1\"");
            expect(response.headers.get("Last-Modified")).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
            expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
        });

        test("converts to a valid Bun Response with status 304 and an empty body", async () => {
            // End-to-end guard: a null-body 304 must construct a valid Bun
            // Response (304 is a null-body status, so a non-null body throws) and
            // yield an empty string body.
            const response = new HttpResponse();
            response.json({ id: 1 }).etag("v1").notModified();

            const bunResponse = response.toBunResponse();

            expect(bunResponse.status).toBe(304);
            expect(await bunResponse.text()).toBe("");
        });

        test("preserves a Vary header — 304s must keep it, and CORS depends on it", () => {
            // RFC 9110 §15.4.5 requires a 304 to carry Vary, and the CORS layer
            // sets Vary on responses. A regression that added Vary to
            // HEADERS_STRIPPED_ON_NOT_MODIFIED would silently break CORS on 304s,
            // so this pins Vary as a kept header rather than a stripped one.
            const response = new HttpResponse();
            response.json({ id: 1 }).etag("v1").setHeader("Vary", "Origin, Accept");

            response.notModified();

            expect(response.headers.get("Vary")).toBe("Origin, Accept");
        });
    });

    describe("vary() / getVary()", () => {
        test("sets the Vary header and reads it back via getVary()", () => {
            const response = new HttpResponse();

            response.vary("Accept");

            expect(response.headers.get("Vary")).toBe("Accept");
            expect(response.getVary()).toEqual(["Accept"]);
        });

        test("accumulates across calls instead of overwriting — the core invariant", () => {
            // The whole point of vary(): independent contributors (CORS, content
            // negotiation, future compression) must merge, never clobber.
            const response = new HttpResponse();

            response.vary("Origin").vary("Accept");

            expect(response.headers.get("Vary")).toBe("Origin, Accept");
            expect(response.getVary()).toEqual(["Origin", "Accept"]);
        });

        test("merges multiple names given in a single call", () => {
            const response = new HttpResponse();

            response.vary("Origin", "Accept");

            expect(response.headers.get("Vary")).toBe("Origin, Accept");
        });

        test("de-duplicates case-insensitively, keeping the first-seen casing", () => {
            const response = new HttpResponse();

            response.vary("Accept").vary("accept");

            expect(response.headers.get("Vary")).toBe("Accept");
            expect(response.getVary()).toEqual(["Accept"]);
        });

        test("a `*` overrides every named header", () => {
            const response = new HttpResponse();

            response.vary("Accept").vary("*");

            expect(response.headers.get("Vary")).toBe("*");
            expect(response.getVary()).toEqual(["*"]);
        });

        test("once `*` is set it is sticky — later names cannot clear it", () => {
            const response = new HttpResponse();

            response.vary("*").vary("Accept");

            expect(response.headers.get("Vary")).toBe("*");
        });

        test("omits the header entirely when nothing accumulates", () => {
            // An empty set must not emit a blank `Vary:` — caches treat that very
            // differently from an absent header.
            const response = new HttpResponse();

            response.vary();

            expect(response.headers.get("Vary")).toBeNull();
            expect(response.getVary()).toEqual([]);
        });

        test("getVary() is an empty array when no Vary header is present", () => {
            expect(new HttpResponse().getVary()).toEqual([]);
        });

        test("returns `this` for fluent chaining", () => {
            const response = new HttpResponse();

            expect(response.vary("Accept")).toBe(response);
        });

        test("a Vary set via vary() survives a 304 rewrite", () => {
            // Eager-merge keeps Vary a real header, so notModified()'s existing
            // preserve logic carries it onto the 304 unchanged.
            const response = new HttpResponse();
            response.json({ id: 1 }).etag("v1").vary("Origin", "Accept");

            response.notModified();

            expect(response.headers.get("Vary")).toBe("Origin, Accept");
        });
    });

    describe("isNotModified", () => {
        const matchingRequest = () =>
            testRequest(
                new Request("https://voltis.test/r", { method: "GET", headers: { "If-None-Match": "\"v1\"" } })
            );

        test("returns true when the request's If-None-Match matches the response ETag", () => {
            const response = new HttpResponse().json({ id: 1 }).etag("v1");

            expect(response.isNotModified(matchingRequest())).toBe(true);
        });

        test("is a pure predicate by default — it does NOT mutate the response", () => {
            // The default contract: ask the question, change nothing. A caller who
            // wants the 304 applies it via notModified(). If this regresses to
            // auto-converting, the status/body assertions below break.
            const response = new HttpResponse().json({ id: 1 }).etag("v1");

            const result = response.isNotModified(matchingRequest());

            expect(result).toBe(true);
            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).not.toBeNull();
        });

        test("with { convertToNotModified: true } it rewrites the response into a 304 when matched", () => {
            const response = new HttpResponse().json({ id: 1 }).etag("v1");

            const result = response.isNotModified(matchingRequest(), { convertToNotModified: true });

            expect(result).toBe(true);
            expect(response.status).toBe(HttpStatus.NOT_MODIFIED);
            expect(response.body).toBeNull();
        });

        test("with { convertToNotModified: true } it leaves a non-matching response untouched", () => {
            // Convert only fires on a match. A fresh ETag means the full response
            // must survive intact.
            const response = new HttpResponse().json({ id: 1 }).etag("different");

            const result = response.isNotModified(matchingRequest(), { convertToNotModified: true });

            expect(result).toBe(false);
            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).not.toBeNull();
        });
    });

    describe("redirect", () => {
        test("sets the Location header to the target URL and defaults to 302 Found", () => {
            // The bare redirect(url) call is the common case — a POST/Redirect/GET
            // flow after a form submission — and RFC 9110 §15.4.3 makes 302 Found
            // the historical default that browsers treat as a temporary redirect.
            const response = new HttpResponse();

            response.redirect("/dashboard");

            expect(response.headers.get("Location")).toBe("/dashboard");
            expect(response.status).toBe(HttpStatus.FOUND);
        });

        test("honours an explicit status code over the 302 default", () => {
            // A permanent move (301) is a deliberate, different contract from the
            // temporary 302 default, so the explicit argument must win. Pinning the
            // exact code guards against the default silently overriding the caller.
            const response = new HttpResponse();

            response.redirect("/new-home", HttpStatus.MOVED_PERMANENTLY);

            expect(response.headers.get("Location")).toBe("/new-home");
            expect(response.status).toBe(HttpStatus.MOVED_PERMANENTLY);
        });

        test("clears any previously-set body so a redirect never ships a stale payload", () => {
            // A redirect carries no representation; if a handler set a body before
            // deciding to redirect, that body must not leak onto the wire. This
            // mirrors empty()/notModified() body-clearing semantics.
            const response = new HttpResponse();
            response.json({ leftover: "payload" });

            expect(response.body).not.toBeNull();

            response.redirect("/elsewhere");

            expect(response.body).toBeNull();
        });

        test("returns `this` so it can be the final return of a handler", () => {
            const response = new HttpResponse();

            expect(response.redirect("/somewhere")).toBe(response);
        });
    });

    describe("reset", () => {
        test("clears the body, restores the 200 OK constructor default, and drops every header", () => {
            // reset() exists so the error path can scrub partial handler state
            // (status, headers, body) before rendering an error response. All three
            // facets must return to the constructor defaults together — a 200 OK
            // status, an empty header set, and a null body — or stale handler state
            // leaks into the error response.
            const response = new HttpResponse();
            response
                .json({ partial: "handler state" }, HttpStatus.CREATED)
                .setHeader("X-Custom", "leftover")
                .etag("v1");

            // Sanity-check the pre-reset state so the assertions below prove a
            // genuine transition, not a coincidentally-clean response.
            expect(response.status).toBe(HttpStatus.CREATED);
            expect(response.body).not.toBeNull();
            expect(response.headers.get("X-Custom")).toBe("leftover");
            expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");

            response.reset();

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).toBeNull();
            expect(response.headers.get("X-Custom")).toBeNull();
            expect(response.headers.get("Content-Type")).toBeNull();
            expect(response.headers.get("ETag")).toBeNull();
        });

        test("returns `this` for fluent chaining", () => {
            const response = new HttpResponse();

            expect(response.reset()).toBe(response);
        });

        test("is idempotent — calling it on an already-clean response leaves the defaults intact", () => {
            // Calling reset() twice (or on a fresh response) must be safe and
            // produce the identical clean baseline, so an error path that resets
            // defensively cannot corrupt state by resetting more than once.
            const response = new HttpResponse();
            response.json({ data: 1 }).setHeader("X-One", "a");

            response.reset();
            response.reset();

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).toBeNull();
            expect(response.headers.get("X-One")).toBeNull();
            expect([...response.headers.keys()]).toEqual([]);
        });
    });

    describe("toBunResponse — body-bearing response", () => {
        test("carries the status, a custom header, and round-trips the JSON body text", async () => {
            // The 304 null-body round-trip is covered under notModified(); this is
            // the complementary normal case where a real body must survive the
            // conversion. status, an explicitly-set header, and the serialised body
            // must all reach the Bun Response intact, since this is the single point
            // where Voltis hands a response to the runtime.
            const response = new HttpResponse();
            response
                .json({ id: 7, name: "Al" }, HttpStatus.CREATED)
                .setHeader("X-Trace-Id", "trace-123");

            const bunResponse = response.toBunResponse();

            expect(bunResponse.status).toBe(HttpStatus.CREATED);
            expect(bunResponse.headers.get("X-Trace-Id")).toBe("trace-123");
            expect(bunResponse.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
            expect(await bunResponse.text()).toBe(JSON.stringify({ id: 7, name: "Al" }));
        });
    });

    describe("header mutators", () => {
        describe("setHeader", () => {
            test("replaces an existing value rather than accumulating — the second set wins", () => {
                // setHeader maps to Headers.set (single-value semantics). A handler
                // that sets the same header twice — e.g. a base handler then an
                // override — must land the second value alone, never both joined.
                const response = new HttpResponse();

                response.setHeader("X-Role", "guest");
                response.setHeader("X-Role", "admin");

                expect(response.headers.get("X-Role")).toBe("admin");
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.setHeader("X-A", "1")).toBe(response);
            });
        });

        describe("appendHeader", () => {
            test("accumulates a multi-valued header instead of replacing the prior value", () => {
                // appendHeader maps to Headers.append, which joins repeated values
                // with ", " — the correct shape for genuinely list-valued headers
                // (e.g. multiple Set-Cookie-adjacent or Link values). If this
                // regressed to a replace, the first value would be lost.
                const response = new HttpResponse();

                response.appendHeader("X-Token", "first");
                response.appendHeader("X-Token", "second");

                expect(response.headers.get("X-Token")).toBe("first, second");
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.appendHeader("X-B", "1")).toBe(response);
            });
        });

        describe("removeHeader", () => {
            test("removes a header that was previously set", () => {
                const response = new HttpResponse();
                response.setHeader("X-Remove-Me", "value");

                expect(response.headers.get("X-Remove-Me")).toBe("value");

                response.removeHeader("X-Remove-Me");

                expect(response.headers.get("X-Remove-Me")).toBeNull();
            });

            test("is safe and a no-op when removing a header that was never set", () => {
                // Headers.delete on an absent key must not throw — defensive removal
                // (e.g. stripping a header that may or may not be present) is a
                // normal pattern and must not depend on the header existing first.
                const response = new HttpResponse();

                expect(() => response.removeHeader("X-Never-Set")).not.toThrow();
                expect(response.headers.get("X-Never-Set")).toBeNull();
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.removeHeader("X-C")).toBe(response);
            });
        });

        describe("setHeaders", () => {
            test("sets every header in the record in one call", () => {
                const response = new HttpResponse();

                response.setHeaders({
                    "X-Request-Id": "abc-123",
                    "Cache-Control": "no-store",
                    "X-Frame-Options": "DENY",
                });

                expect(response.headers.get("X-Request-Id")).toBe("abc-123");
                expect(response.headers.get("Cache-Control")).toBe("no-store");
                expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            });

            test("replaces an existing value rather than accumulating — bulk set is the setHeader chain, not append", () => {
                const response = new HttpResponse();
                response.setHeader("X-Role", "guest");

                response.setHeaders({ "X-Role": "admin" });

                expect(response.headers.get("X-Role")).toBe("admin");
            });

            test("keys differing only by case target the same header — the record's later entry wins", () => {
                // Header names are case-insensitive in the Headers API, so two
                // record keys that differ only by case are one header on the
                // wire. The record's iteration order decides the survivor,
                // mirroring the equivalent setHeader chain.
                const response = new HttpResponse();

                response.setHeaders({ "x-collide": "first", "X-Collide": "second" });

                expect(response.headers.get("X-COLLIDE")).toBe("second");
            });

            test("an empty record is a no-op that still returns `this`", () => {
                const response = new HttpResponse();
                response.setHeader("X-Untouched", "kept");

                expect(response.setHeaders({})).toBe(response);
                expect(response.headers.get("X-Untouched")).toBe("kept");
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.setHeaders({ "X-A": "1" })).toBe(response);
            });

            test("an invalid header name anywhere in the batch throws before any entry is applied — naming the offending header", () => {
                // The bulk form is atomic: the whole record is validated
                // against the platform's own rules first, so a bad entry can
                // never leave the response half-mutated the way an equivalent
                // setHeader chain would (entries before the bad one applied,
                // entries after it lost). The framework-owned message names
                // the rejected header — the one thing a caller of a bulk call
                // needs — and the platform's original error rides on `cause`.
                const response = new HttpResponse();

                let caughtError: unknown;
                try
                {
                    response.setHeaders({
                        "X-Applied-First": "1",
                        "bad name": "2",
                        "X-Applied-Last": "3",
                    });
                }
                catch (error)
                {
                    caughtError = error;
                }

                expect(caughtError).toBeInstanceOf(TypeError);
                expect((caughtError as TypeError).message).toBe('Header "bad name" was rejected by the batch validation.');
                expect((caughtError as TypeError).cause).toBeInstanceOf(TypeError);

                expect(response.headers.get("X-Applied-First")).toBeNull();
                expect(response.headers.get("X-Applied-Last")).toBeNull();
            });

            test("a CRLF-bearing value anywhere in the batch throws before any entry is applied — without echoing the payload value", () => {
                // Header-splitting payloads must never land partially: the
                // invalid value fails the batch validation, so the valid
                // sibling entry is not applied either. The error names the
                // header — `X-Evil` is a VALID name, so only its value can
                // have been rejected — but deliberately never echoes the
                // value itself: the value IS the injection payload, and the
                // message lands in logs.
                const response = new HttpResponse();

                let caughtError: unknown;
                try
                {
                    response.setHeaders({
                        "X-Valid": "ok",
                        "X-Evil": "value\r\nInjected-Header: attack",
                    });
                }
                catch (error)
                {
                    caughtError = error;
                }

                expect(caughtError).toBeInstanceOf(TypeError);
                expect((caughtError as TypeError).message).toBe('Header "X-Evil" was rejected by the batch validation.');
                expect((caughtError as TypeError).message).not.toContain("Injected-Header");
                expect((caughtError as TypeError).cause).toBeInstanceOf(TypeError);

                expect(response.headers.get("X-Valid")).toBeNull();
                expect(response.headers.get("X-Evil")).toBeNull();
            });

            test("a `__proto__` key is applied as a literal header, never a prototype write", () => {
                // Underscores are legal token characters, so `__proto__` is a
                // valid — if odd — header name. Object.entries walks own
                // enumerable keys only, so the entry lands in the Headers map
                // of this response and leaks to no other instance.
                const response = new HttpResponse();

                response.setHeaders({ ["__proto__"]: "proto-value" });

                expect(response.headers.get("__proto__")).toBe("proto-value");
                expect(new HttpResponse().headers.get("__proto__")).toBeNull();
            });
        });

        describe("appendHeaders", () => {
            test("appends every entry, joining with an existing value instead of replacing it", () => {
                const response = new HttpResponse();
                response.appendHeader("X-Token", "first");

                response.appendHeaders({ "X-Token": "second", "X-Other": "solo" });

                expect(response.headers.get("X-Token")).toBe("first, second");
                expect(response.headers.get("X-Other")).toBe("solo");
            });

            test("behaves as a plain set for headers that are not present yet", () => {
                const response = new HttpResponse();

                response.appendHeaders({ "X-Fresh": "value" });

                expect(response.headers.get("X-Fresh")).toBe("value");
            });

            test("keys differing only by case append to the same header — both values land joined", () => {
                // The append twin of the setHeaders case-collision contract:
                // two record keys that differ only by case target one header
                // on the wire, and append semantics keep both values in
                // iteration order instead of last-wins.
                const response = new HttpResponse();

                response.appendHeaders({ "x-collide": "first", "X-Collide": "second" });

                expect(response.headers.get("X-COLLIDE")).toBe("first, second");
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.appendHeaders({ "X-B": "1" })).toBe(response);
            });

            test("an invalid entry anywhere in the batch throws before anything is appended", () => {
                // Atomicity matters even more for append than for set: a
                // partial apply would not merely leave a header missing — it
                // would leave an existing header holding an appended value the
                // caller cannot distinguish from a completed call.
                const response = new HttpResponse();
                response.appendHeader("X-Keep", "original");

                expect(() => response.appendHeaders({
                    "X-Keep": "more",
                    "bad name": "x",
                })).toThrow('Header "bad name" was rejected by the batch validation.');

                expect(response.headers.get("X-Keep")).toBe("original");
            });

            test("an empty record is a no-op that still returns `this`", () => {
                const response = new HttpResponse();

                expect(response.appendHeaders({})).toBe(response);
            });
        });

        describe("removeHeaders", () => {
            test("removes every named header in one call, leaving unnamed headers in place", () => {
                const response = new HttpResponse();
                response.setHeader("X-One", "1").setHeader("X-Two", "2").setHeader("X-Three", "3");

                response.removeHeaders("X-One", "X-Three");

                expect(response.headers.get("X-One")).toBeNull();
                expect(response.headers.get("X-Two")).toBe("2");
                expect(response.headers.get("X-Three")).toBeNull();
            });

            test("is safe and a no-op for names that were never set", () => {
                const response = new HttpResponse();

                expect(() => response.removeHeaders("X-Never", "X-Also-Never")).not.toThrow();
            });

            test("removal is case-insensitive — a lowercase name removes a header set with different casing", () => {
                // Header names are case-insensitive throughout the Headers
                // API; removal must target the header regardless of the
                // casing used when it was set.
                const response = new HttpResponse();
                response.setHeader("X-Mixed-Case", "value");

                response.removeHeaders("x-mixed-case");

                expect(response.headers.get("X-Mixed-Case")).toBeNull();
            });

            test("calling with no names is a no-op that still returns `this`", () => {
                const response = new HttpResponse();
                response.setHeader("X-Kept", "value");

                expect(response.removeHeaders()).toBe(response);
                expect(response.headers.get("X-Kept")).toBe("value");
            });

            test("returns `this` for fluent chaining", () => {
                const response = new HttpResponse();

                expect(response.removeHeaders("X-D")).toBe(response);
            });

            test("an invalid name anywhere in the batch throws before any header is removed", () => {
                // Removal validates names exactly like the write paths — the
                // platform Headers API rejects malformed names on delete too —
                // so a bad name leaves the batch's valid targets in place.
                const response = new HttpResponse();
                response.setHeader("X-Target", "still-here");

                expect(() => response.removeHeaders("X-Target", "bad name")).toThrow('Header "bad name" was rejected by the batch validation.');

                expect(response.headers.get("X-Target")).toBe("still-here");
            });
        });

        describe("setStatus / setBody / setContentType return `this`", () => {
            test("setStatus applies the status and returns `this`", () => {
                const response = new HttpResponse();

                const returnedInstance = response.setStatus(HttpStatus.CREATED);

                expect(returnedInstance).toBe(response);
                expect(response.status).toBe(HttpStatus.CREATED);
            });

            test("setBody applies the body and returns `this`", () => {
                const response = new HttpResponse();

                const returnedInstance = response.setBody("raw body");

                expect(returnedInstance).toBe(response);
                expect(response.body).toBe("raw body");
            });

            test("setContentType applies the Content-Type header and returns `this`", () => {
                const response = new HttpResponse();

                const returnedInstance = response.setContentType("application/pdf");

                expect(returnedInstance).toBe(response);
                expect(response.headers.get("Content-Type")).toBe("application/pdf");
            });

            test("setContentType replaces a Content-Type a body setter previously set", () => {
                // setContentType maps to Headers.set, so explicitly overriding the
                // Content-Type a body setter chose (e.g. emitting JSON bytes under a
                // bespoke vendor media type) must land the override alone.
                const response = new HttpResponse();

                response.json({ ok: true });
                response.setContentType("application/vnd.api+json");

                expect(response.headers.get("Content-Type")).toBe("application/vnd.api+json");
            });
        });
    });
});
