import { describe, expect, test } from "bun:test";
import { HttpRequestBody } from "@voltis/modules/Http/HttpRequestBody";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";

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
        test("throws an error whose message states the body is empty when the request has no body", async () =>
        {
            // A POST with no body has request.body === null, so readBytes()
            // yields the zero-length buffer and parseXml() rejects before ever
            // reaching the parser. The message must name the empty-body cause so
            // a caller / the 400 translation layer can distinguish it from a
            // genuine parse failure.
            const body = new HttpRequestBody(new Request("https://voltis.test/items", { method: "POST" }));

            const attempt = body.xml();

            await expect(attempt).rejects.toThrow("Cannot parse request body as XML because the body is empty.");
        });

        test("throws the empty-body error for a present-but-zero-length body, not a parser error", async () =>
        {
            // Edge case distinct from the no-body case above: the body stream
            // exists but decodes to "". The length===0 guard must still fire and
            // surface the empty-body message rather than handing "" to the XML
            // parser (which would otherwise return {} silently).
            const body = new HttpRequestBody(createXmlRequest(""));

            const attempt = body.xml();

            await expect(attempt).rejects.toThrow("the body is empty");
        });
    });

    describe("xml() propagates XmlBodyParser rejections", () =>
    {
        test("Regression: a DOCTYPE body is rejected by the security guard and the throw propagates through xml()", async () =>
        {
            // The DOCTYPE pre-scan in XmlBodyParser is the XXE / entity-expansion
            // defence for untrusted bodies. This pins that request.xml() does not
            // swallow that rejection — the security-guard message must surface so
            // the boundary can turn it into a 400. Asserting the guard's specific
            // wording (not a bare "rejects") proves the DOCTYPE path fired and not
            // some other parse failure.
            const body = new HttpRequestBody(createXmlRequest("<!DOCTYPE foo><root/>"));

            const attempt = body.xml();

            await expect(attempt).rejects.toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("a non-well-formed body surfaces the well-formedness rejection — a different path from the DOCTYPE guard and the empty-body check", async () =>
        {
            // A lone "<" is not a DOCTYPE and is not empty, but it is not
            // well-formed XML — it trips the SyntaxValidator pre-pass. The
            // assertion pins the "Malformed XML:" prefix so this case cannot pass
            // by accidentally hitting the DOCTYPE guard or the empty-body guard
            // instead — it must be the well-formedness path that rejects.
            const body = new HttpRequestBody(createXmlRequest("<"));

            const attempt = body.xml();

            await expect(attempt).rejects.toThrow("Malformed XML:");
        });

        test("Regression: a rejection is not memoised as a success — a second xml() rejects with the same error", async () =>
        {
            // The memo caches the promise unconditionally, so when the first
            // xml() rejects the cached promise stays rejected: a second xml()
            // re-awaits it and throws the same error rather than resolving to a
            // stale/blank value. Pinning the identical well-formedness message on
            // both calls proves the rejection is sticky, not silently swallowed.
            const body = new HttpRequestBody(createXmlRequest("<"));

            await expect(body.xml()).rejects.toThrow("Malformed XML:");
            await expect(body.xml()).rejects.toThrow("Malformed XML:");
        });
    });

    describe("xml() propagates well-formedness rejections for structurally-broken XML", () =>
    {
        // XmlBodyParser runs a SyntaxValidator pre-pass, so structurally-broken
        // bodies that fast-xml-parser would once have best-effort-parsed are now
        // rejected. These pin that request.xml()'s wrapper surfaces that
        // rejection (it does not swallow it or fall back to a partial object),
        // and that the malformed-XML path stays distinct from the empty-body
        // guard. Exhaustive well-formedness cases live in XmlBodyParser's own
        // suite; here we confirm propagation through the wrapper.

        test("Regression: an unclosed root tag is rejected rather than resolved to a best-effort object", async () =>
        {
            const body = new HttpRequestBody(createXmlRequest("<root>"));

            await expect(body.xml()).rejects.toThrow("Malformed XML:");
        });

        test("Regression: a mismatched closing tag is rejected rather than resolved to a nested best-effort shape", async () =>
        {
            // <a><b></a> — the </a> closes against an open <b>. Previously the
            // lenient parser yielded { a: { b: "" } }; it is now rejected.
            const body = new HttpRequestBody(createXmlRequest("<a><b></a>"));

            await expect(body.xml()).rejects.toThrow("Malformed XML:");
        });

        test("Regression: bare text with no markup is rejected via the malformed-XML path, not the empty-body guard", async () =>
        {
            // "hello" has length > 0, so it passes the empty-body check and
            // reaches the parser layer, where the well-formedness pre-pass
            // rejects it. Capturing the message proves the rejection is the
            // malformed-XML path ("Malformed XML:") and NOT the empty-body path
            // (whose message names an empty body) — the two must stay distinct.
            const body = new HttpRequestBody(createXmlRequest("hello"));

            let message = "";

            try
            {
                await body.xml();
            }
            catch (error)
            {
                message = (error as Error).message;
            }

            expect(message).toContain("Malformed XML:");
            expect(message).not.toContain("the body is empty");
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
