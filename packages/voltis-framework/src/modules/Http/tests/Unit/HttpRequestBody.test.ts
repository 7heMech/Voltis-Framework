import { describe, expect, test } from "bun:test";
import { HttpRequestBody } from "#voltis/modules/Http/HttpRequestBody";
import { MalformedBodyException } from "#voltis/modules/Http/Exceptions/MalformedBodyException";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { PayloadTooLargeException } from "#voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { UnsupportedMediaTypeException } from "#voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import type { RequestBodyStream } from "#voltis/modules/Http/Streaming/RequestBodyStream";
import { RequestBodyAlreadyBufferedError } from "#voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyBufferedError";
import { RequestBodyAlreadyStreamedError } from "#voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyStreamedError";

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
 * Build a POST request whose body is raw bytes rather than a string, so a
 * test can inject deliberately malformed UTF-8 (or a BOM prefix) that a JS
 * string literal could never hold. `request.bytes()` hands these exact
 * bytes to the strict decoder under test.
 */
function createRawRequest(bodyBytes: Uint8Array, contentType: string): Request
{
    return new Request("https://voltis.test/items", {
        method:  "POST",
        body:    bodyBytes,
        headers: { "Content-Type": contentType },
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

    describe("json() holds a body to the JSON body limits before anything else walks it", () =>
    {
        // Regression: no limit on a JSON body's shape let one nested body inside the
        // byte limit hold the server for seconds in the input transforms, and a body
        // nested 100,000 deep overflow the call stack in a later walk and answer 500.
        test("a body nested deeper than the limit is refused with MalformedInputException (400), and the input transforms never see it", async () =>
        {
            let transformRuns = 0;
            const body = new HttpRequestBody(createJsonRequest("[[[[1]]]]"), new JsonBodyShapeGuard({ maxDepth: 3 }));

            body.applyInputTransformRunner((input) =>
            {
                transformRuns += 1;

                return input;
            });

            const caught = await captureRejection(body.json());

            expect(caught).toBeInstanceOf(MalformedInputException);
            expect((caught as MalformedInputException).statusCode).toBe(400);
            expect(transformRuns).toBe(0);
        });

        test("the limit is checked before the prototype-key check: a body past it with a __proto__ key is refused for its shape", async () =>
        {
            const caught = await captureRejection(
                new HttpRequestBody(createJsonRequest("{\"__proto__\":{\"a\":[1]}}"), new JsonBodyShapeGuard({ maxDepth: 2 })).json()
            );

            expect(caught).toBeInstanceOf(MalformedInputException);
        });

        test("a body nested 100,000 deep is refused with a 400 under the default limits, not a RangeError", async () =>
        {
            const caught = await captureRejection(new HttpRequestBody(createJsonRequest(`${"[".repeat(100_000)}${"]".repeat(100_000)}`)).json());

            expect(caught).toBeInstanceOf(MalformedInputException);
            expect((caught as MalformedInputException).clientMessage).toBe(
                "The request body nests arrays and objects more deeply than this server accepts."
            );
        });

        test("a body built with no guard is held to the default limits, and one inside them parses", async () =>
        {
            const insideLimits = `${"[".repeat(JsonBodyShapeGuard.DEFAULT_MAX_DEPTH)}${"]".repeat(JsonBodyShapeGuard.DEFAULT_MAX_DEPTH)}`;
            const pastLimits = `[${insideLimits}]`;

            expect(await new HttpRequestBody(createJsonRequest(insideLimits)).json()).toBeArray();
            expect(await captureRejection(new HttpRequestBody(createJsonRequest(pastLimits)).json())).toBeInstanceOf(MalformedInputException);
        });

        test("a refused body is refused again on a second read, as every parse rejection is memoised", async () =>
        {
            const body = new HttpRequestBody(createJsonRequest("[1,2,3]"), new JsonBodyShapeGuard({ maxValues: 3 }));

            const firstRefusal = await captureRejection(body.json());
            const secondRefusal = await captureRejection(body.json());

            expect(firstRefusal).toBeInstanceOf(MalformedInputException);
            expect(secondRefusal).toBe(firstRefusal);
        });
    });

    describe("strict UTF-8 decoding (text / json / xml)", () =>
    {
        // 0xC3 opens a two-byte sequence, but 0x28 "(" is not a continuation
        // byte (0x80–0xBF), so these two bytes are not well-formed UTF-8 — the
        // canonical "invalid UTF-8" example.
        const invalidUtf8 = new Uint8Array([0xC3, 0x28]);

        test("a well-formed multibyte body still decodes — strict mode accepts valid UTF-8", async () =>
        {
            // The guard that the strict decoder does not over-reject: a 2-byte
            // accent, 3-byte CJK and a 4-byte astral emoji are all valid UTF-8
            // and must round-trip through json() unchanged.
            const body = new HttpRequestBody(createJsonRequest("{\"msg\":\"café 世界 🌍\"}"));

            expect(await body.json<{ msg: string }>()).toEqual({ msg: "café 世界 🌍" });
        });

        test("Regression: a body that is not well-formed UTF-8 throws MalformedBodyException (400) from text(), with the decoder TypeError on cause — not silent U+FFFD repair", async () =>
        {
            // The bug class this guards: lenient decoding would turn the bad
            // bytes into U+FFFD and hand corrupted text to the handler. Strict
            // decoding rejects it as a typed client error instead — the message
            // names the UTF-8 reason and the original TypeError stays on cause
            // for diagnostics without leaking into the response.
            const caught = await captureRejection(new HttpRequestBody(createRawRequest(invalidUtf8, "text/plain")).text());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).statusCode).toBe(400);
            expect((caught as MalformedBodyException).code).toBe("malformed_body");
            expect((caught as MalformedBodyException).message).toBe("The request body is not valid UTF-8.");
            expect((caught as MalformedBodyException).cause).toBeInstanceOf(TypeError);
        });

        test("json() rejects malformed UTF-8 with the UTF-8 reason, NOT the invalid-JSON reason — the decode fires before JSON.parse", async () =>
        {
            // The bad byte sits inside an otherwise-valid JSON string, so under
            // lenient decoding this body would parse cleanly to { name: U+FFFD }.
            // Pinning the "not valid UTF-8" message (not "not valid JSON") proves
            // both that strict decoding is active and that the decode runs before
            // the JSON parse. If decoding ever reverted to lenient, json() would
            // resolve instead of reject and this case fails.
            const prefix = new TextEncoder().encode("{\"name\":\"");
            const suffix = new TextEncoder().encode("\"}");
            const malformed = new Uint8Array([...prefix, 0xFF, ...suffix]);

            const caught = await captureRejection(new HttpRequestBody(createRawRequest(malformed, "application/json")).json());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toBe("The request body is not valid UTF-8.");
            expect((caught as MalformedBodyException).message).not.toContain("not valid JSON");
        });

        test("xml() rejects malformed UTF-8 with the UTF-8 reason, NOT the invalid-XML reason — the decode fires before the XML parser", async () =>
        {
            // Mirror of the json() case: a malformed byte between valid XML tags.
            // The "not valid UTF-8" message pins that the decode rejects before
            // the hardened XML parser is ever reached.
            const prefix = new TextEncoder().encode("<root>");
            const suffix = new TextEncoder().encode("</root>");
            const malformed = new Uint8Array([...prefix, 0xFF, ...suffix]);

            const caught = await captureRejection(new HttpRequestBody(createRawRequest(malformed, "application/xml")).xml());

            expect(caught).toBeInstanceOf(MalformedBodyException);
            expect((caught as MalformedBodyException).message).toBe("The request body is not valid UTF-8.");
            expect((caught as MalformedBodyException).message).not.toContain("not valid XML");
        });

        test("a leading UTF-8 BOM is accepted and consumed — a BOM-prefixed JSON body parses and the BOM is not treated as malformed", async () =>
        {
            // EF BB BF is the UTF-8 BOM: valid UTF-8, so strict mode must not
            // reject it. The default ignoreBOM:false also consumes it, so the
            // decoded text is clean JSON. JSON.parse throws on a leading U+FEFF,
            // so a successful parse proves the BOM was stripped, not left in the
            // string.
            const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
            const jsonBytes = new TextEncoder().encode("{\"a\":1}");
            const withBom = new Uint8Array([...bom, ...jsonBytes]);

            const body = new HttpRequestBody(createRawRequest(withBom, "application/json"));

            expect(await body.json<{ a: number }>()).toEqual({ a: 1 });
        });

        test("text() strips the leading BOM rather than surfacing it as a U+FEFF character", async () =>
        {
            // Pins the consume-the-BOM behaviour precisely at the text layer:
            // the decoded body starts with the real first character, not U+FEFF
            // (which would be charCodeAt(0) === 0xFEFF if the BOM leaked through).
            const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
            const withBom = new Uint8Array([...bom, ...new TextEncoder().encode("hello")]);

            const text = await new HttpRequestBody(createRawRequest(withBom, "text/plain")).text();

            expect(text).toBe("hello");
            expect(text.charCodeAt(0)).not.toBe(0xFEFF);
        });

        test("every body is decoded on its own: a body cut off mid-character leaves nothing behind for the next body", async () =>
        {
            // One decoder serves every body. 0xC3 opens a two-byte "é" and
            // 0xA9 completes it, so if the first body's unfinished 0xC3 were
            // kept, the second body's lone 0xA9 would decode as "é" instead of
            // being refused as the malformed body it is.
            const cutOffBody = new HttpRequestBody(createRawRequest(new Uint8Array([0x61, 0xC3]), "text/plain"));
            const loneContinuationBody = new HttpRequestBody(createRawRequest(new Uint8Array([0xA9]), "text/plain"));
            const wellFormedBody = new HttpRequestBody(createRawRequest(new TextEncoder().encode("café"), "text/plain"));

            const cutOffCaught = await captureRejection(cutOffBody.text());
            const loneContinuationCaught = await captureRejection(loneContinuationBody.text());

            expect(cutOffCaught).toBeInstanceOf(MalformedBodyException);
            expect(loneContinuationCaught).toBeInstanceOf(MalformedBodyException);
            expect((loneContinuationCaught as MalformedBodyException).message).toBe("The request body is not valid UTF-8.");
            expect(await wellFormedBody.text()).toBe("café");
        });

        test("each body's leading BOM is consumed, not only the first body's", async () =>
        {
            const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
            const firstBody = new HttpRequestBody(createRawRequest(new Uint8Array([...bom, 0x61]), "text/plain"));
            const secondBody = new HttpRequestBody(createRawRequest(new Uint8Array([...bom, 0x62]), "text/plain"));

            expect(await firstBody.text()).toBe("a");
            expect(await secondBody.text()).toBe("b");
        });

        test("Regression: a strict-decode rejection memoises with the text promise — a second read rethrows the same typed error", async () =>
        {
            // The decode rejection is cached on the text promise like the parse
            // rejections are: a second text() re-awaits the rejected promise and
            // throws the same MalformedBodyException instance rather than
            // re-reading the spent stream or resolving to a stale value.
            const body = new HttpRequestBody(createRawRequest(invalidUtf8, "text/plain"));

            const firstCaught = await captureRejection(body.text());
            const secondCaught = await captureRejection(body.text());

            expect(firstCaught).toBeInstanceOf(MalformedBodyException);
            expect(secondCaught).toBe(firstCaught);
        });
    });

    describe("raw byte accessors bypass strict decoding (the non-UTF-8 escape hatch)", () =>
    {
        // Deliberately not valid UTF-8: an "H", a Latin-1 "é" (0xE9), a
        // never-valid 0xFF, a NUL, and a lone continuation byte (0x80). The
        // strict text decoder rejects these, but the raw accessors must hand
        // them back verbatim — this is the escape hatch that keeps an endpoint
        // consuming Latin-1, binary, or any non-UTF-8 payload possible.
        const nonUtf8Bytes = new Uint8Array([0x48, 0xE9, 0xFF, 0x00, 0x80]);

        test("bytes() returns the raw body verbatim for a body that is not valid UTF-8 — no rejection, no U+FFFD substitution", async () =>
        {
            const body = new HttpRequestBody(createRawRequest(nonUtf8Bytes, "application/octet-stream"));

            const raw = await body.bytes();

            expect([...raw]).toEqual([...nonUtf8Bytes]);
        });

        test("arrayBuffer() likewise returns the raw bytes for a non-UTF-8 body, never rejecting", async () =>
        {
            const body = new HttpRequestBody(createRawRequest(nonUtf8Bytes, "application/octet-stream"));

            const raw = new Uint8Array(await body.arrayBuffer());

            expect([...raw]).toEqual([...nonUtf8Bytes]);
        });

        test("a single body rejects through text() yet still yields raw bytes through bytes() — strict decoding governs only the text accessors", async () =>
        {
            // Pins that the two paths are independent on one body: text() rejects
            // the malformed UTF-8, but the buffered bytes are still readable, so
            // reaching for the escape hatch never requires giving up the typed
            // accessors elsewhere on the same request.
            const body = new HttpRequestBody(createRawRequest(nonUtf8Bytes, "application/octet-stream"));

            const textRejection = await captureRejection(body.text());
            expect(textRejection).toBeInstanceOf(MalformedBodyException);

            const raw = await body.bytes();
            expect([...raw]).toEqual([...nonUtf8Bytes]);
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

    describe("a read Bun cuts off at its transport ceiling", () =>
    {
        // Bun rejects a buffered read with this exact error once the body
        // crosses `maxRequestBodySize` (verified on 1.4.5), after answering
        // the client with its own terse 413.
        const bunCeilingMessage = "Request body exceeded maxRequestBodySize";

        // A body whose read fails part-way with `readFailure` — the shape
        // Bun hands the framework when the transport cuts a body off.
        function requestWhoseReadFails(readFailure: unknown, contentType: string = "application/json"): Request
        {
            return new Request("https://voltis.test/items", {
                method: "POST",
                headers: { "Content-Type": contentType },
                body: new ReadableStream<Uint8Array>({
                    start: function(controller)
                    {
                        controller.enqueue(new TextEncoder().encode("{\"partial\":"));
                    },
                    pull: function(controller)
                    {
                        controller.error(readFailure);
                    },
                }),
            });
        }

        test("unwinds as PayloadTooLargeException naming the transport ceiling, with Bun's error kept as cause", async () =>
        {
            const bunRejection = new Error(bunCeilingMessage);
            const body = new HttpRequestBody(requestWhoseReadFails(bunRejection));
            body.applyMaxBytes(512);

            const failure = await captureRejection(body.bytes());

            // Regression: this rejection once escaped unmapped, and the kernel
            // logged it as an unhandled error-level 500 the client never saw.
            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect((failure as PayloadTooLargeException).message).toContain("server-wide transport ceiling");
            expect((failure as PayloadTooLargeException).cause).toBe(bunRejection);
        });

        test("json() reports it as the 413, never a malformed-body 400 — the cut-off body never reaches the parser", async () =>
        {
            const body = new HttpRequestBody(requestWhoseReadFails(new Error(bunCeilingMessage)));

            const failure = await captureRejection(body.json());

            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect(failure).not.toBeInstanceOf(MalformedBodyException);
        });

        test("formData() maps it the same way — every buffered accessor funnels through the one read", async () =>
        {
            const body = new HttpRequestBody(requestWhoseReadFails(
                new Error(bunCeilingMessage),
                "application/x-www-form-urlencoded"
            ));

            expect(await captureRejection(body.formData())).toBeInstanceOf(PayloadTooLargeException);
        });

        test("is mapped with no framework cap armed too — Bun's own default ceiling still bounds a headless boot", async () =>
        {
            const body = new HttpRequestBody(requestWhoseReadFails(new Error(bunCeilingMessage)));

            expect(await captureRejection(body.text())).toBeInstanceOf(PayloadTooLargeException);
        });

        test("a client disconnect's AbortError propagates as the same instance, for the kernel's quiet-abort path", async () =>
        {
            const disconnect = new DOMException("The connection was closed.", "AbortError");
            const body = new HttpRequestBody(requestWhoseReadFails(disconnect));

            expect(await captureRejection(body.bytes())).toBe(disconnect);
        });

        test("any other read failure propagates untouched rather than being claimed as a 413", async () =>
        {
            const unrelatedFailure = new TypeError("the upstream source broke");
            const body = new HttpRequestBody(requestWhoseReadFails(unrelatedFailure));

            expect(await captureRejection(body.bytes())).toBe(unrelatedFailure);
        });

        test("the mapped rejection memoises — a later read of the same body rethrows the same 413", async () =>
        {
            const body = new HttpRequestBody(requestWhoseReadFails(new Error(bunCeilingMessage)));

            const firstFailure = await captureRejection(body.text());
            const secondFailure = await captureRejection(body.bytes());

            expect(firstFailure).toBeInstanceOf(PayloadTooLargeException);
            expect(secondFailure).toBe(firstFailure);
        });
    });

    describe("deep-frozen immutable parsed body (json / xml)", () =>
    {
        test("json() returns a structure frozen at every depth — nested objects and arrays included", async () =>
        {
            // The parsed body is a per-request, memoised, shared read-model. A shallow
            // freeze would leave nested values writable, so a later read in the same
            // request could observe a mutation it never made. Pin the freeze at every
            // depth so the read-model contract holds all the way down.
            const body = new HttpRequestBody(createJsonRequest("{\"user\":{\"role\":\"user\"},\"tags\":[\"a\",\"b\"]}"));

            const parsed = await body.json<{ user: { role: string }; tags: string[] }>();

            expect(Object.isFrozen(parsed)).toBe(true);
            expect(Object.isFrozen(parsed.user)).toBe(true);
            expect(Object.isFrozen(parsed.tags)).toBe(true);
        });

        test("json() — mutating a nested value throws rather than silently corrupting what a later read sees", async () =>
        {
            // Regression: a nested write like `(await request.json()).user.role = "admin"` used to
            // mutate the shared parse in place, silently corrupting the read-model another layer had
            // already read. Deep-freezing makes that write throw in strict mode instead.
            const body = new HttpRequestBody(createJsonRequest("{\"user\":{\"role\":\"user\"}}"));

            const parsed = await body.json<{ user: { role: string } }>();

            expect(() => { parsed.user.role = "admin"; }).toThrow(TypeError);
            expect(parsed.user.role).toBe("user");
        });

        test("json() freezes a top-level array root and its elements, not only object roots", async () =>
        {
            // json() faithfully parses any JSON document, arrays included, so the freeze must
            // cover an array root — a shallow guard that only handled object roots would leave
            // an array body writable.
            const body = new HttpRequestBody(createJsonRequest("[{\"a\":1},{\"b\":2}]"));

            const parsed = await body.json<Array<Record<string, number>>>();

            expect(Object.isFrozen(parsed)).toBe(true);
            expect(Object.isFrozen(parsed[0])).toBe(true);
            expect(() => { parsed.push({ c: 3 }); }).toThrow(TypeError);
        });

        test("xml() returns a document frozen at every depth — matching json()", async () =>
        {
            // XML parses to plain nested objects, so it earns the same read-model treatment as
            // JSON. Asserting Object.isFrozen on a nested node also empirically confirms the
            // parser yields plain (freezable) objects rather than opaque class instances the
            // freezer would (correctly) skip as leaves.
            const body = new HttpRequestBody(createXmlRequest("<root><user><role>user</role></user></root>"));

            const parsed = await body.xml<{ root: { user: { role: string } } }>();

            expect(Object.isFrozen(parsed)).toBe(true);
            expect(Object.isFrozen(parsed.root)).toBe(true);
            expect(Object.isFrozen(parsed.root.user)).toBe(true);
            expect(() => { parsed.root.user.role = "admin"; }).toThrow(TypeError);
        });

        test("Regression: the freeze runs AFTER the input-transform runner — a mutating transform still applies", async () =>
        {
            // The built-in transforms mutate the parsed object in place. If the freeze ran
            // BEFORE the runner, those writes would throw and normalisation would break. Arming
            // a mutating runner and observing its effect on a frozen result pins the order:
            // transform first, freeze second.
            const body = new HttpRequestBody(createJsonRequest("{\"name\":\"  Ada  \"}"));
            body.applyInputTransformRunner((input) =>
            {
                const record = input as { name: string };
                record.name = record.name.trim();
                return input;
            });

            const parsed = await body.json<{ name: string }>();

            expect(parsed.name).toBe("Ada");
            expect(Object.isFrozen(parsed)).toBe(true);
        });

        test("raw byte access stays mutable even though json() is frozen — the freeze is scoped to the parsed view, not the body bytes", async () =>
        {
            // The immutability contract governs the parsed, structured read-model only. Low-level
            // raw access must remain a mutable escape hatch: bytes() hands back a writable copy on
            // the very same request whose json() is frozen.
            const body = new HttpRequestBody(createJsonRequest("{\"a\":1}"));

            expect(Object.isFrozen(await body.json())).toBe(true);

            const raw = await body.bytes();
            expect(Object.isFrozen(raw)).toBe(false);
            expect(() => { raw[0] = 0; }).not.toThrow();
        });

        test("structuredClone of the frozen json() yields a mutable copy — the sanctioned mutate path", async () =>
        {
            // The documented way to get a writable version of the parsed body: clone it. The clone
            // is a fresh, unfrozen structure the caller owns; the original stays frozen, so the
            // read-model is never disturbed.
            const body = new HttpRequestBody(createJsonRequest("{\"user\":{\"role\":\"user\"}}"));

            const parsed = await body.json<{ user: { role: string } }>();
            const draft = structuredClone(parsed);
            draft.user.role = "admin";

            expect(draft.user.role).toBe("admin");
            expect(parsed.user.role).toBe("user");
            expect(Object.isFrozen(parsed)).toBe(true);
        });
    });

    describe("one-shot consumption modes (buffered vs streamed)", () =>
    {
        // A POST whose body arrives as a pull-per-read stream of the given
        // text chunks — the chunked-transfer shape openStream relays.
        function chunkedStreamRequest(chunks: readonly string[]): Request
        {
            const encoder = new TextEncoder();
            let index = 0;

            return new Request("https://voltis.test/items", {
                method: "POST",
                body: new ReadableStream<Uint8Array>(
                    {
                        pull: function(controller): void
                        {
                            if (index >= chunks.length)
                            {
                                controller.close();
                                return;
                            }

                            controller.enqueue(encoder.encode(chunks[index] as string));
                            index += 1;
                        },
                    },
                    { highWaterMark: 0 }
                ),
            });
        }

        function bodilessRequest(): Request
        {
            return new Request("https://voltis.test/items", { method: "GET" });
        }

        // Capped drain: a stream that never ends fails the test loudly
        // instead of stalling the runner to the per-test timeout (the
        // engine suite's pattern).
        async function drainStreamed(bodyStream: RequestBodyStream, maximumReads: number = 64): Promise<string[]>
        {
            const decoder = new TextDecoder();
            const received: string[] = [];

            for await (const chunk of bodyStream)
            {
                received.push(decoder.decode(chunk));

                if (received.length > maximumReads)
                {
                    throw new Error(`The stream did not complete within ${maximumReads} reads.`);
                }
            }

            return received;
        }

        test("openStream relays the actual request body — chunk boundaries preserved through the native Request", async () =>
        {
            const body = new HttpRequestBody(chunkedStreamRequest(["alpha-", "beta"]));

            const streamed = body.openStream(RequestAbortBroker.standalone());
            const received = await drainStreamed(streamed);

            expect(received).toEqual(["alpha-", "beta"]);
            expect(streamed.bytesRead).toBe(10);
        });

        test("every readBytes-funnel accessor refuses after openStream — text/json/xml/bytes/arrayBuffer reject with RequestBodyAlreadyStreamedError", async () =>
        {
            const body = new HttpRequestBody(chunkedStreamRequest(["claimed"]));
            body.openStream(RequestAbortBroker.standalone());

            for (const read of [body.text(), body.json(), body.xml(), body.bytes(), body.arrayBuffer()])
            {
                const caught = await captureRejection(read);

                expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
                expect((caught as RequestBodyAlreadyStreamedError).message).toContain("read the request body through a buffered accessor");
            }
        });

        test("formData() refuses after openStream with its own operation named in the message", async () =>
        {
            const body = new HttpRequestBody(chunkedStreamRequest(["claimed"]));
            body.openStream(RequestAbortBroker.standalone());

            const caught = await captureRejection(body.formData());

            expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
            expect((caught as RequestBodyAlreadyStreamedError).message).toContain("parse the request body as form data");
        });

        test("openStream refuses after a buffered read has begun — text(), json(), formData(), and bytes() each claim the buffered mode", async () =>
        {
            const claims: Array<(body: HttpRequestBody) => Promise<unknown>> = [
                function(body) { return body.text(); },
                function(body) { return body.json(); },
                function(body) { return body.formData(); },
                function(body) { return body.bytes(); },
            ];

            for (const claim of claims)
            {
                const body = new HttpRequestBody(new Request("https://voltis.test/items", {
                    method: "POST",
                    body: "{\"a\":1}",
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                }));

                await claim(body).catch(function() { /* json() of a form body may reject — the claim still lands */ });

                expect(function() { body.openStream(RequestAbortBroker.standalone()); })
                    .toThrow(RequestBodyAlreadyBufferedError);
            }
        });

        test("a second openStream refuses — the message names the second open, not a buffered accessor", () =>
        {
            const body = new HttpRequestBody(chunkedStreamRequest(["once"]));
            body.openStream(RequestAbortBroker.standalone());

            try
            {
                body.openStream(RequestAbortBroker.standalone());
                throw new Error("unreachable — the second open must refuse");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(RequestBodyAlreadyStreamedError);
                expect((error as RequestBodyAlreadyStreamedError).message).toContain("open a second body stream");
            }
        });

        test("Regression: a bodiless formData() still claims the buffered mode — its empty-FormData early-return cannot bypass the one-shot contract", async () =>
        {
            // formData() is the one accessor with a bodiless path that never
            // reaches the readBytes funnel; before the guard was mirrored
            // there, formData()-then-openStream succeeded on a bodiless
            // request while text()-then-openStream refused.
            const body = new HttpRequestBody(bodilessRequest());

            expect((await body.formData()).entries().next().done).toBe(true);
            expect(function() { body.openStream(RequestAbortBroker.standalone()); })
                .toThrow(RequestBodyAlreadyBufferedError);
        });

        test("a bodiless buffered read claims the mode too — text() then openStream refuses even though no bytes exist", async () =>
        {
            const body = new HttpRequestBody(bodilessRequest());

            expect(await body.text()).toBe("");
            expect(function() { body.openStream(RequestAbortBroker.standalone()); })
                .toThrow(RequestBodyAlreadyBufferedError);
        });

        test("a bodiless openStream yields an empty complete stream and still flips the mode — the contract is the consumption MODE, not bytes", async () =>
        {
            const body = new HttpRequestBody(bodilessRequest());

            const streamed = body.openStream(RequestAbortBroker.standalone());
            const received = await drainStreamed(streamed);

            expect(received).toHaveLength(0);
            expect(streamed.bytesRead).toBe(0);

            const caught = await captureRejection(body.text());
            expect(caught).toBeInstanceOf(RequestBodyAlreadyStreamedError);
        });

        test("Regression: a memoised cap rejection still claims the buffered mode — openStream after a 413 read refuses rather than double-reading the native body", async () =>
        {
            const body = new HttpRequestBody(new Request("https://voltis.test/items", {
                method: "POST",
                body: "a".repeat(600),
            }));
            body.applyMaxBytes(512);

            await expect(body.text()).rejects.toThrow(PayloadTooLargeException);
            expect(function() { body.openStream(RequestAbortBroker.standalone()); })
                .toThrow(RequestBodyAlreadyBufferedError);
        });

        test("the buffered mode set by the first read does not disturb memoisation — two text() calls still consume the native stream once", async () =>
        {
            const { request, counts } = createConsumptionCountingRequest("<doc>memoised</doc>");
            const body = new HttpRequestBody(request);

            const first = await body.text();
            const second = await body.text();

            expect(first).toBe(second);
            expect(counts.bytesCalls + counts.arrayBufferCalls).toBe(1);
        });

        test("the armed body-size cap reaches the streamed reader — a chunked body over the limit rejects mid-stream with the streamed-path message", async () =>
        {
            const body = new HttpRequestBody(chunkedStreamRequest(["a".repeat(400), "b".repeat(400)]));
            body.applyMaxBytes(512);

            const streamed = body.openStream(RequestAbortBroker.standalone());
            const caught = await captureRejection((async function()
            {
                const chunks = streamed[Symbol.asyncIterator]();

                while ((await chunks.next()).done !== true) { /* consume */ }
            })());

            expect(caught).toBeInstanceOf(PayloadTooLargeException);
            // Pin WHICH cap layer fired: the streamed per-chunk tally, not
            // the buffered assertWithinBodyLimit wording.
            expect((caught as PayloadTooLargeException).message).toContain("The streamed request body exceeded the 512-byte limit");
        });

        test("an empty-string POST body counts as a present body — openStream completes with zero bytes rather than refusing", async () =>
        {
            // Platform quirk pin: `body: ""` yields a non-null native body
            // stream, so hasBody is true and the streamed mode opens over
            // an immediately-complete source.
            const body = new HttpRequestBody(new Request("https://voltis.test/items", {
                method: "POST",
                body: "",
            }));

            const streamed = body.openStream(RequestAbortBroker.standalone());
            const received = await drainStreamed(streamed);

            expect(received.join("")).toBe("");
            expect(streamed.bytesRead).toBe(0);
        });
    });
});
