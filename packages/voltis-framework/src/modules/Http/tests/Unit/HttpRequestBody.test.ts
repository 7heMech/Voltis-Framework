import { describe, expect, test } from "bun:test";
import { HttpRequestBody } from "@voltis/modules/Http/HttpRequestBody";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { UnsupportedMediaTypeException } from "@voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";

/**
 * A Request-like wrapper that counts how many times the underlying body
 * stream is consumed. `HttpRequestBody.loadBytes()` prefers `request.bytes()`
 * (Bun's native Request exposes it) and falls back to `request.arrayBuffer()`,
 * so both are instrumented. The counts let a test assert *exactly once* rather
 * than relying on the indirect "Body already used" signal alone.
 */
interface ConsumptionCounts
{
    bytesCalls: number;
    arrayBufferCalls: number;
}

function createConsumptionCountingRequest(body: string): { request: Request; counts: ConsumptionCounts }
{
    const realRequest = new Request("https://voltis.test/items", {
        method:  "POST",
        body:    body,
        headers: { "Content-Type": "application/xml" },
    });

    const counts: ConsumptionCounts = { bytesCalls: 0, arrayBufferCalls: 0 };

    const countingRequest = {
        get body(): ReadableStream<Uint8Array> | null
        {
            return realRequest.body;
        },
        headers: realRequest.headers,
        bytes: async function(): Promise<Uint8Array>
        {
            counts.bytesCalls = counts.bytesCalls + 1;
            return await (realRequest as Request & { bytes(): Promise<Uint8Array> }).bytes();
        },
        arrayBuffer: async function(): Promise<ArrayBuffer>
        {
            counts.arrayBufferCalls = counts.arrayBufferCalls + 1;
            return await realRequest.arrayBuffer();
        },
    };

    return { request: countingRequest as unknown as Request, counts: counts };
}

function createXmlRequest(body: string): Request
{
    return new Request("https://voltis.test/items", {
        method:  "POST",
        body:    body,
        headers: { "Content-Type": "application/xml" },
    });
}

function createJsonRequest(body: string): Request
{
    return new Request("https://voltis.test/items", {
        method:  "POST",
        body:    body,
        headers: { "Content-Type": "application/json" },
    });
}

/**
 * Await a promise that is expected to reject and hand back the thrown
 * value, so a test can assert on the error's class, message, AND
 * `cause` together — `rejects.toThrow` can only see one of those at a
 * time. Resolving instead of rejecting fails the test loudly.
 */
async function captureRejection(promise: Promise<unknown>): Promise<unknown>
{
    try
    {
        await promise;
    }
    catch (error)
    {
        return error;
    }

    throw new Error("Expected the promise to reject, but it resolved.");
}

describe("HttpRequestBody", () =>
{
    describe("xml() memoisation", () =>
    {
        test("parses once and returns the very same object reference on a second call", async () =>
        {
            // Memoisation is observable two ways: the parsed value is reference-
            // identical across calls (one parse, one cached promise), and the
            // body stream below is read a single time. This asserts the first.
            const body = new HttpRequestBody(createXmlRequest("<root><x>1</x></root>"));

            const firstRead = await body.xml();
            const secondRead = await body.xml();

            expect(secondRead).toBe(firstRead);
            expect(firstRead).toEqual({ root: { x: "1" } });
        });

        test("reads the underlying body stream exactly once across two xml() calls", async () =>
        {
            // The point of the memoised promise: a Request body is a one-shot
            // stream. If xml() re-read it, the second consume would either throw
            // "Body already used" or (in this counting harness) bump the call
            // count to 2. Pinning the count to exactly 1 is the regression guard
            // for "xml() must not re-consume the body".
            const { request, counts } = createConsumptionCountingRequest("<root><x>1</x></root>");
            const body = new HttpRequestBody(request);

            await body.xml();
            await body.xml();

            expect(counts.bytesCalls).toBe(1);
            expect(counts.arrayBufferCalls).toBe(0);
        });

        test("Regression: a real one-shot Request is consumed once — a second xml() does not throw \"Body already used\"", async () =>
        {
            // Constructed against a genuine native Request (not the counting
            // harness) so the test exercises real stream-consumption semantics.
            // A native Request body can be read only once; reading it twice
            // throws TypeError("Body already used"). The memo means the second
            // xml() reuses the cached parse instead of touching the spent
            // stream, so bodyUsed flips exactly once and neither call throws.
            const request = createXmlRequest("<root><x>1</x></root>");
            const body = new HttpRequestBody(request);

            expect(request.bodyUsed).toBe(false);

            const firstRead = await body.xml();
            expect(request.bodyUsed).toBe(true);

            const secondRead = await body.xml();
            expect(request.bodyUsed).toBe(true);
            expect(secondRead).toBe(firstRead);
        });

        test("shares the buffered bytes with text() so xml() then text() still reads the stream once", async () =>
        {
            // xml() and text() both route through the single readBytes() cache.
            // Mixing the two helpers on one body must not double-consume the
            // stream — this guards the shared-buffer contract, not just xml()'s
            // own memo.
            const { request, counts } = createConsumptionCountingRequest("<root><note>hi</note></root>");
            const body = new HttpRequestBody(request);

            const parsed = await body.xml();
            const text = await body.text();

            expect(counts.bytesCalls).toBe(1);
            expect(parsed).toEqual({ root: { note: "hi" } });
            expect(text).toBe("<root><note>hi</note></root>");
        });
    });

    describe("xml() empty-body handling", () =>
    {
        test("throws MalformedBodyException whose message states the body is empty when the request has no body", async () =>
        {
            // A POST with no body has request.body === null, so readBytes()
            // yields the zero-length buffer and parseXml() rejects before ever
            // reaching the parser. The rejection is the typed 400 directly —
            // never an untyped throw that would escape as a 500 — and the
            // message names the empty-body reason so a caller can distinguish
            // it from a genuine parse failure.
            const caught = await captureRejection(
                new HttpRequestBody(new Request("https://voltis.test/items", { method: "POST" })).xml()
            );

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toBe("Cannot parse request body as XML because the body is empty.");
        });

        test("throws the empty-body MalformedBodyException for a present-but-zero-length body, not a parser error", async () =>
        {
            // Edge case distinct from the no-body case above: the body stream
            // exists but decodes to "". The length===0 guard must still fire and
            // surface the empty-body message rather than handing "" to the XML
            // parser (which would otherwise return {} silently).
            const caught = await captureRejection(new HttpRequestBody(createXmlRequest("")).xml());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toContain("the body is empty");
        });
    });

    describe("xml() wraps XmlBodyParser rejections as MalformedBodyException", () =>
    {
        test("Regression: a DOCTYPE body is rejected by the security guard — typed 400 with the guard's wording preserved on cause", async () =>
        {
            // The DOCTYPE pre-scan in XmlBodyParser is the XXE / entity-expansion
            // defence for untrusted bodies. This pins that the rejection is not
            // swallowed: it surfaces as the typed malformed-body 400, and the
            // guard's specific wording is preserved on `cause` (for logs and
            // diagnostics, never the response body). Asserting that wording (not
            // a bare "rejects") proves the DOCTYPE path fired and not some other
            // parse failure.
            const caught = await captureRejection(new HttpRequestBody(createXmlRequest("<!DOCTYPE foo><root/>")).xml());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toBe("The request body is not valid XML.");
            expect(((caught as MalformedBodyException).cause as Error).message)
                .toBe("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("a non-well-formed body surfaces the well-formedness rejection on cause — a different path from the DOCTYPE guard and the empty-body check", async () =>
        {
            // A lone "<" is not a DOCTYPE and is not empty, but it is not
            // well-formed XML — it trips the SyntaxValidator pre-pass. Pinning
            // the "Malformed XML:" prefix on `cause` means this case cannot pass
            // by accidentally hitting the DOCTYPE guard or the empty-body guard
            // instead — it must be the well-formedness path that rejects.
            const caught = await captureRejection(new HttpRequestBody(createXmlRequest("<")).xml());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect(((caught as MalformedBodyException).cause as Error).message).toContain("Malformed XML:");
        });

        test("Regression: a rejection is not memoised as a success — a second xml() rejects with the same typed error", async () =>
        {
            // The memo caches the promise unconditionally, so when the first
            // xml() rejects the cached promise stays rejected: a second xml()
            // re-awaits it and throws the same error rather than resolving to a
            // stale/blank value. Capturing both rejections and asserting
            // reference identity proves the rejection is sticky, not silently
            // swallowed or re-wrapped per call.
            const body = new HttpRequestBody(createXmlRequest("<"));

            const firstCaught = await captureRejection(body.xml());
            const secondCaught = await captureRejection(body.xml());

            expect(firstCaught).toBeInstanceOf(MalformedBodyException);
            expect(secondCaught).toBe(firstCaught);
        });
    });

    describe("xml() wraps well-formedness rejections for structurally-broken XML", () =>
    {
        // XmlBodyParser runs a SyntaxValidator pre-pass, so structurally-broken
        // bodies that fast-xml-parser would once have best-effort-parsed are
        // rejected. These pin that the body layer surfaces that rejection as the
        // typed malformed-body 400 (it does not swallow it or fall back to a
        // partial object), with the well-formedness reason on `cause`, and that
        // the malformed-XML path stays distinct from the empty-body guard.
        // Exhaustive well-formedness cases live in XmlBodyParser's own suite;
        // here we confirm propagation through the body layer.

        async function captureXmlRejection(bodyText: string): Promise<MalformedBodyException>
        {
            const caught = await captureRejection(new HttpRequestBody(createXmlRequest(bodyText)).xml());

            expect(caught).toBeInstanceOf(MalformedBodyException);

            return caught as MalformedBodyException;
        }

        test("Regression: an unclosed root tag is rejected rather than resolved to a best-effort object", async () =>
        {
            const caught = await captureXmlRejection("<root>");

            expect((caught.cause as Error).message).toContain("Malformed XML:");
        });

        test("Regression: a mismatched closing tag is rejected rather than resolved to a nested best-effort shape", async () =>
        {
            // <a><b></a> — the </a> closes against an open <b>. The lenient
            // parse would yield { a: { b: "" } }; strict parsing rejects it.
            const caught = await captureXmlRejection("<a><b></a>");

            expect((caught.cause as Error).message).toContain("Malformed XML:");
        });

        test("Regression: bare text with no markup is rejected via the malformed-XML path, not the empty-body guard", async () =>
        {
            // "hello" has length > 0, so it passes the empty-body check and
            // reaches the parser layer, where the well-formedness pre-pass
            // rejects it. The cause proves the rejection is the malformed-XML
            // path ("Malformed XML:") and NOT the empty-body path (whose
            // message names an empty body) — the two must stay distinct.
            const caught = await captureXmlRejection("hello");

            expect((caught.cause as Error).message).toContain("Malformed XML:");
            expect(caught.message).not.toContain("the body is empty");
        });
    });

    describe("json() malformed-body handling", () =>
    {
        test("a well-formed JSON body parses and is memoised across calls", async () =>
        {
            const body = new HttpRequestBody(createJsonRequest("{\"title\":\"Voltis\"}"));

            const firstRead = await body.json();
            const secondRead = await body.json();

            expect(firstRead).toEqual({ title: "Voltis" });
            expect(secondRead).toBe(firstRead);
        });

        test("Regression: malformed JSON throws MalformedBodyException (400) with the SyntaxError preserved on cause — not an untyped SyntaxError", async () =>
        {
            // The bug class this guards: an untyped JSON.parse SyntaxError
            // escaping the body layer surfaces as an unhandled 500, when an
            // unparseable body is a client error. The typed 400 must carry
            // the invalid-body message, and the original SyntaxError stays
            // on `cause` for diagnostics without leaking into the response.
            const caught = await captureRejection(new HttpRequestBody(createJsonRequest("{ this is not json")).json());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).statusCode).toBe(400);
            expect((caught as MalformedBodyException).code).toBe("malformed_body");
            expect((caught as MalformedBodyException).message).toBe("The request body is not valid JSON.");
            expect((caught as MalformedBodyException).cause).toBeInstanceOf(SyntaxError);
        });

        test("a request with no body throws the empty-body MalformedBodyException, not the invalid-JSON wrap", async () =>
        {
            // The empty-body guard and the JSON.parse wrap are different
            // rejection reasons sharing one exception class — the messages
            // must stay tellable apart. No body at all is "empty", not
            // "invalid": the client sent nothing, and the message should say
            // exactly that.
            const caught = await captureRejection(
                new HttpRequestBody(new Request("https://voltis.test/items", { method: "POST" })).json()
            );

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toBe("Cannot parse request body as JSON because the body is empty.");
            expect((caught as MalformedBodyException).message).not.toContain("not valid JSON");
        });

        test("a present-but-zero-length body throws the empty-body MalformedBodyException too", async () =>
        {
            // Mirrors the XML edge case: the body stream exists but decodes
            // to "". The length===0 guard fires before JSON.parse ever runs
            // (JSON.parse("") would throw its own SyntaxError, which is the
            // invalid-body path — a different reason).
            const caught = await captureRejection(new HttpRequestBody(createJsonRequest("")).json());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toContain("the body is empty");
        });

        test("Regression: a rejection is not memoised as a success — a second json() rejects with the same typed error", async () =>
        {
            // The memoised promise caches rejections as well as values, so
            // every later read of the same malformed body rethrows the SAME
            // MalformedBodyException instance rather than resolving to a
            // stale/blank value or re-parsing the spent stream.
            const body = new HttpRequestBody(createJsonRequest("{ this is not json"));

            const firstCaught = await captureRejection(body.json());
            const secondCaught = await captureRejection(body.json());

            expect(firstCaught).toBeInstanceOf(MalformedBodyException);
            expect(secondCaught).toBe(firstCaught);
        });

        test("JSON scalars and arrays remain valid parses — the wrap fires only for genuinely unparseable input", async () =>
        {
            // JSON.parse accepts any JSON value, not just objects. The
            // malformed wrap must not creep into rejecting non-object
            // documents — that shape policy belongs to higher layers
            // (BodyInputs collapses non-objects to an empty view; validate()
            // schemas reject them) — so the raw accessor stays a faithful
            // whole-document parser.
            const arrayBody = new HttpRequestBody(createJsonRequest("[1, 2, 3]"));
            const scalarBody = new HttpRequestBody(createJsonRequest("\"hello\""));

            expect(await arrayBody.json<number[]>()).toEqual([1, 2, 3]);
            expect(await scalarBody.json<string>()).toBe("hello");
        });
    });

    describe("formData() malformed-body handling", () =>
    {
        function createFormRequest(body: string, contentType: string | null): Request
        {
            const headers: Record<string, string> = {};

            if (contentType !== null)
            {
                headers["Content-Type"] = contentType;
            }

            return new Request("https://voltis.test/items", {
                method:  "POST",
                body:    body,
                headers: headers,
            });
        }

        test("a well-formed urlencoded body still parses to FormData", async () =>
        {
            const body = new HttpRequestBody(createFormRequest("title=Voltis&year=2026", "application/x-www-form-urlencoded"));

            const formData = await body.formData();

            expect(formData.get("title")).toBe("Voltis");
            expect(formData.get("year")).toBe("2026");
        });

        test("a missing Content-Type throws UnsupportedMediaTypeException (415) naming the missing header — not an untyped Error", async () =>
        {
            // Form parsing cannot pick a decoder without the declared type —
            // multipart needs the boundary parameter and urlencoded cannot be
            // sniffed safely — so unlike the lenient JSON/XML paths, a missing
            // Content-Type here is a media-type refusal (415). `mediaType` is
            // null because the client declared nothing at all. Note: Bun's
            // Request constructor adds a text/plain Content-Type when given a
            // string body, so the header is stripped to simulate a client
            // that genuinely sent none.
            const request = createFormRequest("title=Voltis", null);
            request.headers.delete("Content-Type");

            const caught = await captureRejection(new HttpRequestBody(request).formData());

            expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
            expect((caught as UnsupportedMediaTypeException).statusCode).toBe(415);
            expect((caught as UnsupportedMediaTypeException).code).toBe("unsupported_media_type");
            expect((caught as UnsupportedMediaTypeException).mediaType).toBeNull();
            expect((caught as UnsupportedMediaTypeException).message).toContain("Content-Type header is missing");
        });

        test("an unsupported Content-Type throws UnsupportedMediaTypeException (415) naming the offending type — distinct from the missing-header reason", async () =>
        {
            const caught = await captureRejection(
                new HttpRequestBody(createFormRequest("title=Voltis", "text/plain")).formData()
            );

            expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
            expect((caught as UnsupportedMediaTypeException).statusCode).toBe(415);
            expect((caught as UnsupportedMediaTypeException).mediaType).toBe("text/plain");
            expect((caught as UnsupportedMediaTypeException).message).toContain("\"text/plain\" is unsupported");
            expect((caught as UnsupportedMediaTypeException).message).not.toContain("header is missing");
        });

        test("multipart/form-data without a boundary parameter throws MalformedBodyException (400) naming the boundary — the decoder is never reached", async () =>
        {
            // A boundary-less multipart declaration is unparseable by
            // definition (RFC 2046 §5.1.1 makes the parameter mandatory), so
            // the rejection happens up front with a reason the client can fix.
            // The TYPE itself is one the endpoint consumes — only its
            // parameters are broken — so this stays the malformed 400 and
            // must NOT drift into the 415 media-type refusal.
            const caught = await captureRejection(
                new HttpRequestBody(createFormRequest("anything", "multipart/form-data")).formData()
            );

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect(caught).not.toBeInstanceOf(UnsupportedMediaTypeException);
            expect((caught as MalformedBodyException).message).toContain("boundary parameter is missing");
        });

        test("Regression: a declared boundary with a non-multipart body throws MalformedBodyException with the decoder's reason on cause — not an untyped decoder Error", async () =>
        {
            // The runtime's multipart decoder rejects bodies that never
            // contain the declared boundary. That throw is a parse failure of
            // client-supplied bytes — the typed 400 wrap applies, with the
            // decoder's own message preserved on `cause` for diagnostics.
            const caught = await captureRejection(
                new HttpRequestBody(createFormRequest("this is not multipart at all", "multipart/form-data; boundary=expected-boundary")).formData()
            );

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toBe("The request body is not valid form data.");
            expect((caught as MalformedBodyException).cause).toBeInstanceOf(Error);
        });
    });

    describe("body size limit (applyMaxBytes)", () =>
    {
        function postRequest(body: string, contentType: string = "application/json"): Request
        {
            return new Request("https://voltis.test/items", {
                method: "POST",
                body: body,
                headers: { "Content-Type": contentType },
            });
        }

        // A stream-backed body carries no Content-Length at all — the
        // chunked-transfer shape the kernel's declared-size pre-check can
        // never see, which this layer exists to catch.
        function streamPostRequest(body: string): Request
        {
            return new Request("https://voltis.test/items", {
                method: "POST",
                body: new ReadableStream({
                    start: function(controller)
                    {
                        controller.enqueue(new TextEncoder().encode(body));
                        controller.close();
                    },
                }),
            });
        }

        test("unarmed (the default), even a large body reads without any framework cap", async () =>
        {
            const body = new HttpRequestBody(postRequest("a".repeat(100000)));

            expect((await body.text()).length).toBe(100000);
        });

        test("armed, an oversized body throws PayloadTooLargeException from text()", async () =>
        {
            const body = new HttpRequestBody(postRequest("a".repeat(600)));
            body.applyMaxBytes(512);

            await expect(body.text()).rejects.toThrow(PayloadTooLargeException);
        });

        test("the rejection message carries the ACTUAL byte count — pinning this as the body-read path, not the declared pre-check", async () =>
        {
            const body = new HttpRequestBody(postRequest("a".repeat(600)));
            body.applyMaxBytes(512);

            await expect(body.text()).rejects.toThrow(
                "The request body of 600 bytes exceeds the 512-byte limit for this route."
            );
        });

        test("an oversized INVALID JSON body throws PayloadTooLargeException from json() — the limit fires before JSON.parse ever runs", async () =>
        {
            // "aaaa…" is not parseable JSON. If the size check ran after
            // parsing, this would surface as a SyntaxError — the
            // PayloadTooLargeException proves the oversized payload is
            // rejected before the parser (and any schema validation
            // downstream of it) touches a byte.
            const body = new HttpRequestBody(postRequest("a".repeat(600)));
            body.applyMaxBytes(512);

            await expect(body.json()).rejects.toThrow(PayloadTooLargeException);
        });

        test("an oversized body throws from bytes() and arrayBuffer() too — every accessor funnels through the same chokepoint", async () =>
        {
            const oversizedBytes = new HttpRequestBody(postRequest("a".repeat(600)));
            oversizedBytes.applyMaxBytes(512);
            await expect(oversizedBytes.bytes()).rejects.toThrow(PayloadTooLargeException);

            const oversizedBuffer = new HttpRequestBody(postRequest("a".repeat(600)));
            oversizedBuffer.applyMaxBytes(512);
            await expect(oversizedBuffer.arrayBuffer()).rejects.toThrow(PayloadTooLargeException);
        });

        test("an oversized body throws from xml() before the hardened XML parser runs", async () =>
        {
            // "aaaa…" is not well-formed XML, so a post-parse check would
            // surface the parser's malformed-XML error instead — the
            // PayloadTooLargeException pins that the cap fires first.
            const body = new HttpRequestBody(postRequest("a".repeat(600), "application/xml"));
            body.applyMaxBytes(512);

            await expect(body.xml()).rejects.toThrow(PayloadTooLargeException);
        });

        test("an oversized form payload throws from formData() before the multipart decoder runs", async () =>
        {
            const body = new HttpRequestBody(postRequest(
                "field=" + "a".repeat(600),
                "application/x-www-form-urlencoded"
            ));
            body.applyMaxBytes(512);

            await expect(body.formData()).rejects.toThrow(PayloadTooLargeException);
        });

        test("a wrong-type form request is refused as 415 before the size cap can fire — the media-type dispatch never reads the body", async () =>
        {
            // Precedence pin: the form media-type dispatch runs before any
            // bytes are buffered, so a request that is BOTH the wrong type
            // and oversized reports the media-type refusal (415), never the
            // size-cap 413. If the dispatch ever moved back behind the body
            // read, this surfaces as PayloadTooLargeException and fails.
            const body = new HttpRequestBody(postRequest("a".repeat(600), "text/plain"));
            body.applyMaxBytes(512);

            await expect(body.formData()).rejects.toThrow(UnsupportedMediaTypeException);
        });

        test("a body exactly at the limit is allowed — the limit is inclusive (off-by-one boundary guard)", async () =>
        {
            const body = new HttpRequestBody(postRequest("a".repeat(512)));
            body.applyMaxBytes(512);

            expect((await body.text()).length).toBe(512);
        });

        test("a body under the limit is allowed", async () =>
        {
            const body = new HttpRequestBody(postRequest("a".repeat(100)));
            body.applyMaxBytes(512);

            expect((await body.text()).length).toBe(100);
        });

        test("an empty-body request never trips the limit — there are no bytes to measure", async () =>
        {
            const body = new HttpRequestBody(new Request("https://voltis.test/items", { method: "POST" }));
            body.applyMaxBytes(512);

            expect(await body.text()).toBe("");
        });

        test("a stream body with no Content-Length is still capped on its actual bytes", async () =>
        {
            const body = new HttpRequestBody(streamPostRequest("a".repeat(600)));
            body.applyMaxBytes(512);

            await expect(body.text()).rejects.toThrow(PayloadTooLargeException);
        });

        test("a stream body exactly at the limit is allowed", async () =>
        {
            const body = new HttpRequestBody(streamPostRequest("a".repeat(512)));
            body.applyMaxBytes(512);

            expect((await body.text()).length).toBe(512);
        });

        test("the rejection memoises with the bytes promise — every later read of the same body rethrows consistently", async () =>
        {
            const body = new HttpRequestBody(postRequest("a".repeat(600)));
            body.applyMaxBytes(512);

            await expect(body.text()).rejects.toThrow(PayloadTooLargeException);
            // A different accessor on the same instance must surface the same
            // rejection, not a confusing "Body already used" stream error.
            await expect(body.json()).rejects.toThrow(PayloadTooLargeException);
            await expect(body.bytes()).rejects.toThrow(PayloadTooLargeException);
        });
    });
});
