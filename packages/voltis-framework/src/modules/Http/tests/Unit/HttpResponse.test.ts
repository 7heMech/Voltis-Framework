import { describe, expect, test } from "bun:test";
import { Instant } from "voltis/datetime";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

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
});
