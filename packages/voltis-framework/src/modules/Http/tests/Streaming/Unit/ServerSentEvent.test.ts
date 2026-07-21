import { describe, expect, test } from "bun:test";
import { ServerSentEvent } from "@voltis/modules/Http/Streaming/ServerSentEvent";
import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";
import { InvalidServerSentEventError } from "@voltis/modules/Http/Streaming/Errors/InvalidServerSentEventError";

/**
 * Runs a construction that is expected to fail validation and returns the
 * typed error so each test can pin WHICH validation branch fired (via a
 * message fragment unique to that branch), not merely that something threw.
 */
function captureInvalidEventError(construct: () => ServerSentEvent): InvalidServerSentEventError
{
    let captured: unknown = null;

    try
    {
        construct();
    }
    catch (error)
    {
        captured = error;
    }

    if (captured === null)
    {
        throw new Error("Expected ServerSentEvent.create to throw InvalidServerSentEventError, but it returned normally.");
    }

    expect(captured).toBeInstanceOf(InvalidServerSentEventError);

    return captured as InvalidServerSentEventError;
}

describe("ServerSentEvent", () => {
    describe("serialisation of data payloads", () => {
        test("a bare string payload becomes one data line followed by the blank-line frame terminator", () => {
            const event = ServerSentEvent.create("hello");

            expect(event.serialise()).toBe("data: hello\n\n");
        });

        test("a string payload is carried verbatim, never JSON-quoted", () => {
            // JSON.stringify("hello") would produce '"hello"' — the string
            // fast-path must bypass JSON entirely so clients receive raw text.
            const event = ServerSentEvent.create("hello");

            expect(event.data).toBe("hello");
            expect(event.serialise()).not.toContain("\"hello\"");
        });

        test("an object payload is JSON.stringified so it round-trips as parseable JSON", () => {
            const event = ServerSentEvent.create({ price: 101.9, symbol: "VLT" });

            expect(event.data).toBe("{\"price\":101.9,\"symbol\":\"VLT\"}");
            expect(event.serialise()).toBe("data: {\"price\":101.9,\"symbol\":\"VLT\"}\n\n");
        });

        test("a number payload is JSON.stringified", () => {
            const event = ServerSentEvent.create(42);

            expect(event.data).toBe("42");
            expect(event.serialise()).toBe("data: 42\n\n");
        });

        test("a null payload is JSON.stringified to the literal 'null'", () => {
            const event = ServerSentEvent.create(null);

            expect(event.data).toBe("null");
            expect(event.serialise()).toBe("data: null\n\n");
        });

        test("an array payload is JSON.stringified", () => {
            const event = ServerSentEvent.create([1, 2, 3]);

            expect(event.data).toBe("[1,2,3]");
            expect(event.serialise()).toBe("data: [1,2,3]\n\n");
        });

        test("a boolean payload is JSON.stringified", () => {
            const event = ServerSentEvent.create(true);

            expect(event.data).toBe("true");
            expect(event.serialise()).toBe("data: true\n\n");
        });

        test("an empty-string payload still emits exactly one empty data line", () => {
            // The event must carry a data buffer or the client dispatches
            // nothing — an empty payload is a valid, dispatchable event.
            const event = ServerSentEvent.create("");

            expect(event.serialise()).toBe("data: \n\n");
        });

        test("a line break inside a JSON string value stays JSON-escaped, so the frame remains a single data line", () => {
            // JSON.stringify escapes "\n" to the two characters "\\n" —
            // structured payloads can never smuggle a raw line break into
            // the wire framing.
            const event = ServerSentEvent.create({ message: "line one\nline two" });

            expect(event.serialise()).toBe("data: {\"message\":\"line one\\nline two\"}\n\n");
        });
    });

    describe("multiline string payload splitting", () => {
        test("LF-separated payload lines each become their own data line", () => {
            const event = ServerSentEvent.create("line one\nline two");

            expect(event.serialise()).toBe("data: line one\ndata: line two\n\n");
        });

        test("CRLF-separated payload lines each become their own data line — CRLF is one break, not two", () => {
            // A CRLF pair must produce two data lines, never an empty third
            // line between them.
            const event = ServerSentEvent.create("line one\r\nline two");

            expect(event.serialise()).toBe("data: line one\ndata: line two\n\n");
        });

        test("lone-CR-separated payload lines each become their own data line", () => {
            // The event-stream grammar recognises lone CR as a line break;
            // leaving a raw CR inside a data line would corrupt the framing.
            const event = ServerSentEvent.create("line one\rline two");

            expect(event.serialise()).toBe("data: line one\ndata: line two\n\n");
        });

        test("mixed CRLF, CR, and LF breaks in one payload all split consistently", () => {
            const event = ServerSentEvent.create("a\r\nb\rc\nd");

            expect(event.serialise()).toBe("data: a\ndata: b\ndata: c\ndata: d\n\n");
        });

        test("a trailing line break yields a trailing empty data line, preserving the payload losslessly", () => {
            // Per WHATWG event-stream processing the client joins data lines
            // with LF and strips only the final LF — so ["hello", ""] on the
            // wire reassembles to "hello\n" exactly as sent.
            const event = ServerSentEvent.create("hello\n");

            expect(event.serialise()).toBe("data: hello\ndata: \n\n");
        });

        test("U+2028 LINE SEPARATOR is payload data, not a line break — only CR, LF, and CRLF split", () => {
            const payloadWithLineSeparator = "a\u2028b";

            expect(payloadWithLineSeparator.length).toBe(3);
            expect(payloadWithLineSeparator.charCodeAt(1)).toBe(0x2028);

            const event = ServerSentEvent.create(payloadWithLineSeparator);

            expect(event.serialise()).toBe("data: a\u2028b\n\n");
        });
    });

    describe("field order and full frames", () => {
        test("a full frame serialises fields in the exact order event, id, retry, data and ends with a blank line", () => {
            const event = ServerSentEvent.create("payload", { event: "tick", id: "42", retry: 3000 });

            expect(event.serialise()).toBe("event: tick\nid: 42\nretry: 3000\ndata: payload\n\n");
        });

        test("omitted optional fields emit no lines at all", () => {
            const event = ServerSentEvent.create("payload", { event: "tick" });

            const serialised = event.serialise();

            expect(serialised).toBe("event: tick\ndata: payload\n\n");
            expect(serialised).not.toContain("id:");
            expect(serialised).not.toContain("retry:");
        });

        test("a retry-only frame emits the retry line before the data line", () => {
            const event = ServerSentEvent.create("payload", { retry: 0 });

            expect(event.serialise()).toBe("retry: 0\ndata: payload\n\n");
        });

        test("an id-only frame emits the id line before the data line", () => {
            const event = ServerSentEvent.create("payload", { id: "abc" });

            expect(event.serialise()).toBe("id: abc\ndata: payload\n\n");
        });
    });

    describe("unicode payloads", () => {
        test("an astral emoji (surrogate pair) passes through serialise byte-identically", () => {
            const smiley = "\u{1F642}";

            // Astral code points occupy two UTF-16 code units — pin the pair
            // so the fixture cannot silently drift to a BMP character.
            expect(smiley.length).toBe(2);
            expect(smiley.charCodeAt(0)).toBe(0xd83d);
            expect(smiley.charCodeAt(1)).toBe(0xde42);

            const event = ServerSentEvent.create(smiley);

            expect(event.serialise()).toBe(`data: ${smiley}\n\n`);
        });

        test("a decomposed combining mark is preserved exactly — no silent Unicode normalisation", () => {
            // "e" + U+0301 COMBINING ACUTE ACCENT renders as an accented e
            // but is two code points; the escape form pins the decomposed
            // fixture so an editor cannot silently NFC-normalise the literal
            // to the precomposed \u00E9.
            const decomposedEAcute = "e\u0301";

            expect(decomposedEAcute.length).toBe(2);
            expect(decomposedEAcute.charCodeAt(1)).toBe(0x0301);

            const event = ServerSentEvent.create(decomposedEAcute);
            const serialised = event.serialise();

            expect(serialised).toBe("data: e\u0301\n\n");
            // The precomposed form U+00E9 must not appear — serialise does
            // not normalise, it carries the caller's code points verbatim.
            expect(serialised.includes("\u00E9")).toBe(false);
        });

        test("emoji mixed into multiline data splits on the line break without touching the surrogate pair", () => {
            const event = ServerSentEvent.create("\u{1F680} launched\nstage two");

            expect(event.serialise()).toBe("data: \u{1F680} launched\ndata: stage two\n\n");
        });
    });

    describe("serialiseComment", () => {
        test("a single-line comment becomes one ': ' line followed by the blank-line terminator", () => {
            expect(ServerSentEvent.serialiseComment("heartbeat")).toBe(": heartbeat\n\n");
        });

        test("multiline comment text becomes one comment line per segment", () => {
            expect(ServerSentEvent.serialiseComment("first\nsecond")).toBe(": first\n: second\n\n");
        });

        test("CRLF breaks inside comment text split exactly like LF", () => {
            expect(ServerSentEvent.serialiseComment("first\r\nsecond")).toBe(": first\n: second\n\n");
        });

        test("an empty comment still produces a complete, terminated frame", () => {
            expect(ServerSentEvent.serialiseComment("")).toBe(": \n\n");
        });
    });

    describe("getters", () => {
        test("data, event, id, and retry round-trip the values given to create", () => {
            const event = ServerSentEvent.create("payload", { event: "tick", id: "42", retry: 3000 });

            expect(event.data).toBe("payload");
            expect(event.event).toBe("tick");
            expect(event.id).toBe("42");
            expect(event.retry).toBe(3000);
        });

        test("event, id, and retry are undefined when the options object omits them", () => {
            const event = ServerSentEvent.create("payload", {});

            expect(event.event).toBeUndefined();
            expect(event.id).toBeUndefined();
            expect(event.retry).toBeUndefined();
        });

        test("event, id, and retry are undefined when no options argument is given at all", () => {
            const event = ServerSentEvent.create("payload");

            expect(event.data).toBe("payload");
            expect(event.event).toBeUndefined();
            expect(event.id).toBeUndefined();
            expect(event.retry).toBeUndefined();
        });
    });

    describe("validation — the id NUL rule", () => {
        test("an id containing U+0000 is rejected at create time, and the rejection comes from the NUL rule, not the line-break rule", () => {
            const idWithNul = "abc\x00def";

            // Pin that the fixture genuinely contains code point 0 — the
            // escape form keeps this file plain text while the byte matters.
            expect(idWithNul.charCodeAt(3)).toBe(0);
            expect(idWithNul.length).toBe(7);

            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: idWithNul }));

            expect(error.message).toContain("'id'");
            expect(error.message).toContain("NUL character (U+0000)");
            expect(error.message).not.toContain("line breaks");
        });

        test("an id containing both NUL and a line break reports the NUL rule — that check runs first", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: "a\x00b\nc" }));

            expect(error.message).toContain("NUL character (U+0000)");
            expect(error.message).not.toContain("line breaks");
        });
    });

    describe("validation — the id line-break rule", () => {
        test("an id containing LF is rejected by the line-break rule, not the NUL rule", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: "abc\ndef" }));

            expect(error.message).toContain("'id'");
            expect(error.message).toContain("must not contain line breaks");
            expect(error.message).not.toContain("NUL");
        });

        test("an id containing lone CR is rejected by the line-break rule", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: "abc\rdef" }));

            expect(error.message).toContain("'id'");
            expect(error.message).toContain("must not contain line breaks");
        });

        test("an id containing CRLF is rejected by the line-break rule", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: "abc\r\ndef" }));

            expect(error.message).toContain("'id'");
            expect(error.message).toContain("must not contain line breaks");
        });
    });

    describe("validation — the event line-break rule", () => {
        test("an event name containing LF is rejected, and the message names the event field, not the id field", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { event: "tick\ntock" }));

            expect(error.message).toContain("'event'");
            expect(error.message).toContain("must not contain line breaks");
            expect(error.message).not.toContain("'id'");
        });

        test("an event name containing lone CR is rejected by the same rule", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { event: "tick\rtock" }));

            expect(error.message).toContain("'event'");
            expect(error.message).toContain("must not contain line breaks");
        });

        test("the NUL exclusion is id-specific — an event name containing U+0000 is accepted", () => {
            // WHATWG event-stream processing only discards U+0000 in the
            // last-event-id; the event type field has no NUL rule, so the
            // validator deliberately leaves it alone.
            const eventNameWithNul = "tick\x00tock";

            expect(eventNameWithNul.charCodeAt(4)).toBe(0);

            const event = ServerSentEvent.create("data", { event: eventNameWithNul });

            expect(event.event).toBe(eventNameWithNul);
        });
    });

    describe("validation — the retry rule", () => {
        test("a negative retry is rejected, and the message quotes the offending value", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: -1 }));

            expect(error.message).toContain("'retry'");
            expect(error.message).toContain("non-negative whole number");
            expect(error.message).toContain("-1");
        });

        test("a fractional retry is rejected, and the message quotes the offending value", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: 1.5 }));

            expect(error.message).toContain("non-negative whole number");
            expect(error.message).toContain("1.5");
        });

        test("a NaN retry is rejected, and the message quotes NaN", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: Number.NaN }));

            expect(error.message).toContain("non-negative whole number");
            expect(error.message).toContain("NaN");
        });

        test("an Infinity retry is rejected — retry must be a whole number of milliseconds", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: Number.POSITIVE_INFINITY }));

            expect(error.message).toContain("non-negative whole number");
            expect(error.message).toContain("Infinity");
        });

        test("retry 0 is valid — an immediate-reconnect hint — and serialises as 'retry: 0'", () => {
            const event = ServerSentEvent.create("data", { retry: 0 });

            expect(event.retry).toBe(0);
            expect(event.serialise()).toBe("retry: 0\ndata: data\n\n");
        });

        test("the largest safe integer is the upper bound — valid, and serialises as all digits exactly", () => {
            const event = ServerSentEvent.create("data", { retry: Number.MAX_SAFE_INTEGER });

            expect(event.retry).toBe(Number.MAX_SAFE_INTEGER);
            expect(event.serialise()).toBe("retry: 9007199254740991\ndata: data\n\n");
        });

        test("the first unsafe integer (2^53) is rejected even though it still stringifies as digits — integer precision is already lost there", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: 2 ** 53 }));

            expect(error.message).toContain("safe-integer range");
            expect(error.message).toContain("9007199254740992");
        });

        test("a retry of 1e21 is rejected — it would stringify to exponential notation, which the WHATWG parser silently ignores", () => {
            // Number.isInteger(1e21) is true, so a bare integer check would
            // admit it; the wire would then carry 'retry: 1e+21', a no-op
            // the client drops. The safe-integer bound keeps the fail-loud
            // contract honest.
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: 1e21 }));

            expect(error.message).toContain("safe-integer range");
            expect(error.message).toContain("1e+21");
        });

        test("negative zero is accepted as an integer and serialises as 'retry: 0' on the wire", () => {
            // -0 passes Number.isSafeInteger and is not < 0, and String(-0)
            // drops the sign — the wire never carries a negative-zero hint.
            const event = ServerSentEvent.create("data", { retry: -0 });

            expect(event.serialise()).toBe("retry: 0\ndata: data\n\n");
        });
    });

    describe("validation — the data serialisability rule", () => {
        // By the time an event is sent the response headers are committed,
        // so a payload that cannot serialise must fail at CREATE time —
        // deferring it to serialise() would corrupt a live stream instead
        // of surfacing at the call site.

        test("an undefined payload is rejected at create time, and the message names the data field and the non-serialising type", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create(undefined));

            expect(error.message).toContain("'data'");
            expect(error.message).toContain("undefined does not serialise to JSON");
        });

        test("a function payload is rejected — JSON.stringify maps functions to the value undefined", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create(() => "tick"));

            expect(error.message).toContain("'data'");
            expect(error.message).toContain("function does not serialise to JSON");
        });

        test("a symbol payload is rejected — JSON.stringify maps symbols to the value undefined", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create(Symbol("tick")));

            expect(error.message).toContain("'data'");
            expect(error.message).toContain("symbol does not serialise to JSON");
        });

        test("a BigInt payload is rejected by the JSON-unrepresentable branch, carrying the stringify error as cause", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create(1n));

            expect(error.message).toContain("'data'");
            expect(error.message).toContain("cannot be represented as JSON");
            expect(error.cause).toBeInstanceOf(TypeError);
        });

        test("a circular structure is rejected by the JSON-unrepresentable branch, not the undefined-mapping branch", () => {
            const circular: { self?: unknown } = {};
            circular.self = circular;

            const error = captureInvalidEventError(() => ServerSentEvent.create(circular));

            expect(error.message).toContain("cannot be represented as JSON");
            expect(error.message).not.toContain("does not serialise to JSON");
            expect(error.cause).toBeInstanceOf(TypeError);
        });

        test("null remains a valid payload — JSON.stringify(null) is the string 'null', not undefined", () => {
            // The guard must reject only values JSON maps to the VALUE
            // undefined; null serialises to a real JSON literal.
            const event = ServerSentEvent.create(null);

            expect(event.serialise()).toBe("data: null\n\n");
        });
    });

    describe("optional field acceptance", () => {
        test("id, event, and retry are all optional individually and together", () => {
            expect(() => ServerSentEvent.create("data")).not.toThrow();
            expect(() => ServerSentEvent.create("data", {})).not.toThrow();
            expect(() => ServerSentEvent.create("data", { id: "1" })).not.toThrow();
            expect(() => ServerSentEvent.create("data", { event: "tick" })).not.toThrow();
            expect(() => ServerSentEvent.create("data", { retry: 5 })).not.toThrow();
        });

        test("an empty-string id is valid — WHATWG uses it to reset the client's last event ID", () => {
            const event = ServerSentEvent.create("data", { id: "" });

            expect(event.id).toBe("");
            expect(event.serialise()).toBe("id: \ndata: data\n\n");
        });
    });

    describe("InvalidServerSentEventError family membership", () => {
        test("the error is an HttpStreamingError, enabling one family-wide handler registration", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { retry: -1 }));

            expect(error).toBeInstanceOf(HttpStreamingError);
            expect(error).toBeInstanceOf(Error);
        });

        test("the error carries the stable machine-readable code 'http-invalid-server-sent-event'", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: "a\nb" }));

            expect(error.code).toBe("http-invalid-server-sent-event");
        });

        test("the error name and static displayName survive minification-safe diagnostics", () => {
            const error = captureInvalidEventError(() => ServerSentEvent.create("data", { id: "a\x00b" }));

            expect(error.name).toBe("InvalidServerSentEventError");
            expect(InvalidServerSentEventError.displayName).toBe("InvalidServerSentEventError");
        });
    });
});
