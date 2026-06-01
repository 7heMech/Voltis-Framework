import { describe, expect, test } from "bun:test";
import { HttpRequestBody } from "@voltis/modules/Http/HttpRequestBody";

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

        test("a genuinely unparseable body surfaces the parser's own failure — a different path from the DOCTYPE guard and the empty-body check", async () =>
        {
            // A lone "<" is not a DOCTYPE, is not empty, and is not well-formed:
            // it trips fast-xml-parser's tokeniser. The assertion pins the
            // parser's own message ("readTagExp returned undefined") so this case
            // cannot pass by accidentally hitting the DOCTYPE guard or the
            // empty-body guard instead — it must be the parse path that throws.
            const body = new HttpRequestBody(createXmlRequest("<"));

            const attempt = body.xml();

            await expect(attempt).rejects.toThrow("readTagExp returned undefined");
        });

        test("Regression: a parse failure is not memoised as a success — a second xml() rejects with the same error", async () =>
        {
            // The memo caches the promise unconditionally, so when the first
            // xml() rejects the cached promise stays rejected: a second xml()
            // re-awaits it and throws the same error rather than resolving to a
            // stale/blank value. Pinning the identical parser message on both
            // calls proves the rejection is sticky, not silently swallowed.
            const body = new HttpRequestBody(createXmlRequest("<"));

            await expect(body.xml()).rejects.toThrow("readTagExp returned undefined");
            await expect(body.xml()).rejects.toThrow("readTagExp returned undefined");
        });
    });

    describe("xml() lenient acceptance of structurally-broken-but-tokenisable XML", () =>
    {
        // XmlBodyParser is hardened against attack vectors (DOCTYPE / entity
        // expansion / prototype pollution / depth), NOT against well-formedness.
        // Only a small set of inputs reject (a lone unparseable token, a
        // DOCTYPE, depth/entity-limit breaches); a great many malformed bodies
        // are instead accepted as a best-effort object. These tests characterise
        // that sharp edge so it cannot drift silently: if a future parser-config
        // change (e.g. enabling a strict mode) flipped any of these from
        // "accepted" to "rejected", the resolved value would change shape or the
        // call would start throwing, and one of these assertions would break.
        // A caller must not assume xml() rejects every malformed body — these
        // are the boundary cases proving it does not.

        test("an unclosed root tag resolves to a best-effort object rather than rejecting", async () =>
        {
            const body = new HttpRequestBody(createXmlRequest("<root>"));

            await expect(body.xml()).resolves.toEqual({ root: "" });
        });

        test("a mismatched closing tag resolves to a best-effort object rather than rejecting", async () =>
        {
            // <a><b></a> — the </a> closes against an open <b>; the parser does
            // not enforce matched tags and yields a nested best-effort shape.
            const body = new HttpRequestBody(createXmlRequest("<a><b></a>"));

            await expect(body.xml()).resolves.toEqual({ a: { b: "" } });
        });

        test("leading non-markup text before a valid element is discarded, not rejected", async () =>
        {
            const body = new HttpRequestBody(createXmlRequest("garbage<root/>"));

            await expect(body.xml()).resolves.toEqual({ root: "" });
        });

        test("a body of bare text with no markup at all resolves to an empty object", async () =>
        {
            // Distinct from the empty-body guard: "hello" has length > 0 so it
            // passes the length===0 check and reaches the parser, which finds no
            // element and returns {}. This is the silent-acceptance floor — a
            // body that is not XML in any sense still does not throw.
            const body = new HttpRequestBody(createXmlRequest("hello"));

            await expect(body.xml()).resolves.toEqual({});
        });
    });
});
