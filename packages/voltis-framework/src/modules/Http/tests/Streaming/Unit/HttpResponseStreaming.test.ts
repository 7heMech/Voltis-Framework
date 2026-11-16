import { describe, expect, test } from "bun:test";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import { InvalidHeartbeatIntervalError } from "@voltis/modules/Http/Streaming/Errors/InvalidHeartbeatIntervalError";
import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { RedactionSentinels } from "@voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Response-level streaming wiring on {@link HttpResponse}: the
 * `hasStreamingBody` derivation, the discard semantics every body write
 * funnels through (`replaceBody` + the framework discard sentinel), the
 * `stream()` / `eventStream()` header and status contracts, per-route
 * heartbeat validation at call time, and the constructor's broker /
 * streaming-config threading.
 *
 * Everything here is observed from OUTSIDE the response — via the public
 * getters, a relayed source's own `cancel` callback, and a threaded
 * broker's signal — never by touching privates. The stream ENGINE's own
 * lifecycle (laziness, backpressure, terminal-state logging) is covered by
 * the StreamedResponseBody suite, not here.
 */

type RecordingRelaySource = {
    readonly source: ReadableStream<Uint8Array>;
    readonly cancelReasons: unknown[];
};

/**
 * A relay source whose underlying `cancel` records every reason it is
 * cancelled with — the outside-observable window onto WHICH reason the
 * framework used when it tore an unconsumed stream body down.
 */
function createRecordingRelaySource(): RecordingRelaySource
{
    const cancelReasons: unknown[] = [];

    const source = new ReadableStream<Uint8Array>({
        cancel: function (reason: unknown): void
        {
            cancelReasons.push(reason);
        },
    });

    return { source, cancelReasons };
}

/**
 * Every call that replaces or clears the current body. Shared by the
 * `hasStreamingBody` and `streamedBodyEngine` tables — html/text/xml/setBody
 * included — so each row pins that the call routes through the `replaceBody`
 * choke point rather than leaving a stale armed stream (or a stale engine
 * handle on it) behind.
 */
const bodyDiscardingCalls: ReadonlyArray<[string, (response: HttpResponse) => void]> = [
    ["json()", (response) => { response.json({ ok: true }); }],
    ["html()", (response) => { response.html("x"); }],
    ["text()", (response) => { response.text("x"); }],
    ["xml()", (response) => { response.xml({ ok: true }); }],
    ["setBody() with a plain string", (response) => { response.setBody("plain string"); }],
    ["discardBody()", (response) => { response.discardBody(); }],
    ["notModified()", (response) => { response.notModified(); }],
    ["reset()", (response) => { response.reset(); }],
    ["empty()", (response) => { response.empty(); }],
    ["redirect()", (response) => { response.redirect("https://voltis.test/next"); }],
];

/** Buffered body writers — none of them ever arms a streaming body. */
const bufferedBodyWriters: ReadonlyArray<[string, (response: HttpResponse) => void]> = [
    ["json()", (response) => { response.json({ ok: true }); }],
    ["text()", (response) => { response.text("plain"); }],
    ["html()", (response) => { response.html("<p>x</p>"); }],
    ["xml()", (response) => { response.xml({ ok: true }); }],
    ["xmlRaw()", (response) => { response.xmlRaw("<status>ok</status>"); }],
    ["setBody() with a plain string", (response) => { response.setBody("plain string"); }],
    ["empty()", (response) => { response.empty(); }],
    ["redirect()", (response) => { response.redirect("https://voltis.test/next"); }],
];

/**
 * The engine currently armed on a response, failing the test loudly when
 * there is none — so identity assertions read against a concrete engine
 * instead of an optional chain that would quietly compare `undefined`.
 */
function armedEngineOf(response: HttpResponse): StreamedResponseBody
{
    const engine = response.streamedBodyEngine;

    if (engine === null)
    {
        throw new Error("Expected the response to carry a streamed body engine, but it had none.");
    }

    return engine;
}

/** The response's current body, typed as the stream it is expected to be. */
function armedBodyOf(response: HttpResponse): ReadableStream<Uint8Array>
{
    return response.body as ReadableStream<Uint8Array>;
}

/** Consume a streamed body to completion and decode it as UTF-8 text. */
// Capped drain: a stream that never ends fails the test loudly instead of
// stalling the runner to the per-test timeout (the engine suite's pattern).
async function drainToText(readable: ReadableStream<Uint8Array>, maximumReads: number = 64): Promise<string>
{
    const reader = readable.getReader();
    const decoder = new TextDecoder("utf-8");
    let text = "";
    let streamCompleted = false;

    for (let readCount = 0; readCount < maximumReads; readCount++)
    {
        const { done, value } = await reader.read();

        if (done === true)
        {
            streamCompleted = true;
            break;
        }

        if (value !== undefined)
        {
            text += decoder.decode(value, { stream: true });
        }
    }

    if (streamCompleted === false)
    {
        throw new Error(`The stream did not complete within ${maximumReads} reads.`);
    }

    text += decoder.decode();
    return text;
}

describe("HttpResponse.hasStreamingBody — derived truth table", () => {
    test("is false on a fresh response with no body", () => {
        expect(new HttpResponse().hasStreamingBody).toBe(false);
    });

    test("is false for a buffered body — json() alone never reads as streaming", () => {
        const response = new HttpResponse().json({ ok: true });

        expect(response.hasStreamingBody).toBe(false);
    });

    test("is true after stream(callback)", () => {
        const response = new HttpResponse();

        response.stream(() => {});

        expect(response.hasStreamingBody).toBe(true);
        response.discardBody();
    });

    test("is true after eventStream(callback)", () => {
        const response = new HttpResponse();

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(response.hasStreamingBody).toBe(true);
        response.discardBody();
    });

    test("is true after a raw setBody(readable) — the escape hatch counts as a streaming body too", () => {
        const response = new HttpResponse();

        response.setBody(new ReadableStream<Uint8Array>({}));

        expect(response.hasStreamingBody).toBe(true);
        response.discardBody();
    });

    test.each(bodyDiscardingCalls)(
        "flips back to false when %s discards an armed stream body",
        (_label, discard) => {
            const response = new HttpResponse();
            response.stream(() => {});
            expect(response.hasStreamingBody).toBe(true);

            discard(response);

            expect(response.hasStreamingBody).toBe(false);
        }
    );
});

describe("HttpResponse body replacement — framework-discard semantics", () => {
    // Each body-writing helper must cancel an unconsumed prior stream body
    // with the SENTINEL (identity, not equivalence) so the engine treats
    // the teardown as a framework discard: the relayed source is released
    // and the request's abort broker is NOT fired — a discard is not a
    // client disconnect. The html/text/xml/setBody rows pin that every
    // body write funnels through the replaceBody choke point.
    const sentinelDiscardingCalls: ReadonlyArray<[string, (response: HttpResponse) => void]> = [
        ["json()", (response) => { response.json({ replaced: true }); }],
        ["html()", (response) => { response.html("x"); }],
        ["text()", (response) => { response.text("x"); }],
        ["xml()", (response) => { response.xml({ replaced: true }); }],
        ["setBody() with a plain string", (response) => { response.setBody("plain string"); }],
        ["notModified()", (response) => { response.notModified(); }],
        ["reset()", (response) => { response.reset(); }],
        ["discardBody()", (response) => { response.discardBody(); }],
    ];

    test.each(sentinelDiscardingCalls)(
        "%s cancels an armed relay source with the discard sentinel (identity) and leaves the threaded broker un-aborted",
        async (_label, discard) => {
            const broker = RequestAbortBroker.standalone();
            const response = new HttpResponse(broker);
            const { source, cancelReasons } = createRecordingRelaySource();

            response.stream(source);
            discard(response);
            await Bun.sleep(0);

            expect(cancelReasons).toHaveLength(1);
            expect(cancelReasons[0]).toBe(StreamedResponseBody.bodyDiscardedReason);
            expect(broker.isAborted).toBe(false);
            expect(broker.signal.aborted).toBe(false);
        }
    );

    test("a second stream() replacing the first cancels the first relayed source with the sentinel — replacement is a framework discard, not a disconnect", async () => {
        const broker = RequestAbortBroker.standalone();
        const response = new HttpResponse(broker);
        const { source: firstSource, cancelReasons } = createRecordingRelaySource();

        response.stream(firstSource);
        response.stream(() => {});
        await Bun.sleep(0);

        expect(cancelReasons).toHaveLength(1);
        expect(cancelReasons[0]).toBe(StreamedResponseBody.bodyDiscardedReason);
        expect(broker.isAborted).toBe(false);

        response.discardBody();
    });

    test("a callback-mode producer never runs when the body is discarded before consumption — no user code for a body nobody reads", async () => {
        let producerRan = false;
        const response = new HttpResponse();

        response.stream(() => {
            producerRan = true;
        });
        response.discardBody();

        // Two macrotask turns: had the discard (or the arming itself)
        // erroneously started the producer, the flag would have flipped.
        await Bun.sleep(0);
        await Bun.sleep(0);

        expect(producerRan).toBe(false);
    });

    test("replacing a stream body that has already errored still uses the replacement, and logs the failed cancel at debug, naming the request and the error, never a body", async () => {
        const { transport, restore } = installCapturingLogger();
        log().setLevel(LogLevel.DEBUG);

        try
        {
            const sentinels = new RedactionSentinels();
            const replacementValue = sentinels.plant("replacement");
            const response = new HttpResponse(
                RequestAbortBroker.fromNativeRequest(new Request("https://voltis.test/download", { method: "GET" }))
            );

            response.stream(async (writer) => {
                await writer.write(sentinels.plant("chunk"));
            });

            // A finite stream the shutdown drain ends before anyone reads it
            // is errored, never closed, so cancelling it rejects.
            response.streamedBodyEngine?.endForServerShutdown();

            response.json({ value: replacementValue });
            await Bun.sleep(0);
            await flushTestLogger();

            expect(response.body).toBe(JSON.stringify({ value: replacementValue }));
            expect(response.hasStreamingBody).toBe(false);

            const debugRecords = transport.records().filter((record) => record.channel === "HTTP" && record.level === LogLevel.DEBUG);

            expect(debugRecords.map((record) => record.message)).toEqual([
                "Cancelling a discarded streamed response body failed — the replacement body is used regardless.",
            ]);
            expect(debugRecords[0]?.context).toEqual({
                method: "GET",
                url: "https://voltis.test/download",
                error: RequestAbortBroker.serverShutdownReason.message,
            });
            sentinels.assertAbsentFromLogRecords(transport.records());
        }
        finally
        {
            restore();
        }
    });
});

describe("HttpResponse.eventStream() — preset headers and status", () => {
    test("sets the exact SSE preset headers: Content-Type with charset, private no-cache no-transform, and X-Accel-Buffering off", () => {
        const response = new HttpResponse();

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
        expect(response.headers.get("Cache-Control")).toBe("private, no-cache, no-transform");
        expect(response.headers.get("X-Accel-Buffering")).toBe("no");
        response.discardBody();
    });

    test("deletes a pre-set Content-Length — a stale length would contradict the chunked stream framing", () => {
        const response = new HttpResponse();
        response.setHeader("Content-Length", "1234");

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(response.headers.has("Content-Length")).toBe(false);
        response.discardBody();
    });

    test("forces the status to 200 over a previously-set status", () => {
        const response = new HttpResponse();
        response.setStatus(HttpStatus.NOT_FOUND);

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(response.status).toBe(HttpStatus.OK);
        response.discardBody();
    });

    test("a LATER setHeader() overrides a preset — headers are written at call time, last write wins", () => {
        const response = new HttpResponse();

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });
        expect(response.headers.get("Cache-Control")).toBe("private, no-cache, no-transform");

        response.setHeader("Cache-Control", "no-store, no-transform");

        expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
        response.discardBody();
    });
});

describe("HttpResponse.stream() — Content-Type and status resolution", () => {
    test("an explicit contentType option always wins — even over an existing Content-Type header, verbatim with no charset appended", () => {
        const response = new HttpResponse();
        response.setHeader("Content-Type", "text/plain; charset=utf-8");

        response.stream(() => {}, { contentType: "text/csv" });

        expect(response.headers.get("Content-Type")).toBe("text/csv");
        response.discardBody();
    });

    test("with no option, an existing Content-Type is kept untouched", () => {
        const response = new HttpResponse();
        response.setHeader("Content-Type", "text/markdown");

        response.stream(() => {});

        expect(response.headers.get("Content-Type")).toBe("text/markdown");
        response.discardBody();
    });

    test("with no option and no existing header, application/octet-stream is the fallback", () => {
        const response = new HttpResponse();

        response.stream(() => {});

        expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
        response.discardBody();
    });

    test("the status option sets the response status", () => {
        const response = new HttpResponse();

        response.stream(() => {}, { status: HttpStatus.CREATED });

        expect(response.status).toBe(HttpStatus.CREATED);
        response.discardBody();
    });

    test("an omitted status leaves the current status untouched — stream() never forces 200 the way eventStream() does", () => {
        const response = new HttpResponse();
        response.setStatus(HttpStatus.ACCEPTED);

        response.stream(() => {});

        expect(response.status).toBe(HttpStatus.ACCEPTED);
        response.discardBody();
    });

    test("the callback form deletes a pre-set Content-Length — the length is unknown at arm time, so any earlier value is stale", () => {
        const response = new HttpResponse();
        response.setHeader("Content-Length", "1234");

        response.stream(() => {});

        expect(response.headers.has("Content-Length")).toBe(false);
        response.discardBody();
    });

    test("the relay form deletes a pre-set Content-Length too — both arm paths strip it, mirroring eventStream()", () => {
        const response = new HttpResponse();
        response.setHeader("Content-Length", "1234");

        response.stream(new ReadableStream<Uint8Array>({}));

        expect(response.headers.has("Content-Length")).toBe(false);
        response.discardBody();
    });

    test("a Content-Length set AFTER stream() is kept — last write wins for the rare caller who genuinely knows the total length", () => {
        const response = new HttpResponse();

        response.stream(() => {});
        response.setHeader("Content-Length", "2048");

        expect(response.headers.get("Content-Length")).toBe("2048");
        response.discardBody();
    });
});

describe("HttpResponse.stream() / eventStream() — fluent return", () => {
    test("stream() returns the SAME response instance with the streamed body armed on it", () => {
        const response = new HttpResponse();

        const returned = response.stream(() => {});

        expect(returned).toBe(response);
        expect(response.hasStreamingBody).toBe(true);
        response.discardBody();
    });

    test("eventStream() returns the SAME response instance with the streamed body armed on it", () => {
        const response = new HttpResponse();

        const returned = response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(returned).toBe(response);
        expect(response.hasStreamingBody).toBe(true);
        response.discardBody();
    });
});

describe("HttpResponse.eventStream() — per-route heartbeatIntervalMs validation at call time", () => {
    test.each([
        ["a negative interval", -1, "-1"],
        ["a fractional interval", 2.5, "2.5"],
        ["NaN", Number.NaN, "NaN"],
    ])(
        "rejects %s with InvalidHeartbeatIntervalError naming the eventStream OPTION — the call-time branch, not the config-file one",
        (_label, badInterval, rendered) => {
            const response = new HttpResponse();
            const arm = (): void =>
            {
                response.eventStream(async () => {}, { heartbeatIntervalMs: badInterval });
            };

            expect(arm).toThrow(InvalidHeartbeatIntervalError);
            // Pins WHICH source phrase the error carries: the per-route
            // option, not "http.streaming.heartbeatIntervalMs" (the
            // boot-time config validator's phrase).
            expect(arm).toThrow("The 'heartbeatIntervalMs' eventStream option");
            expect(arm).toThrow(`but got ${rendered}.`);

            // Validation runs BEFORE any body is armed — a rejected call
            // leaves the response exactly as it was.
            expect(response.hasStreamingBody).toBe(false);
            expect(response.body).toBeNull();
        }
    );

    test("the thrown error is an HttpStreamingError family member with its stable code, and does not name the config key", () => {
        let thrown: unknown;

        try
        {
            new HttpResponse().eventStream(async () => {}, { heartbeatIntervalMs: -1 });
        }
        catch (error)
        {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(InvalidHeartbeatIntervalError);
        expect(thrown).toBeInstanceOf(HttpStreamingError);

        const heartbeatError = thrown as InvalidHeartbeatIntervalError;
        expect(heartbeatError.code).toBe("http-invalid-heartbeat-interval");
        expect(heartbeatError.name).toBe("InvalidHeartbeatIntervalError");
        expect(heartbeatError.message).not.toContain("http.streaming.heartbeatIntervalMs");
    });

    test.each([
        ["0 — the explicit per-route heartbeat disable", 0],
        ["the framework default of 15000 spelled out", 15000],
    ])("accepts %s and arms the stream body", (_label, validInterval) => {
        const response = new HttpResponse();

        expect(() => response.eventStream(async () => {}, { heartbeatIntervalMs: validInterval }))
            .not.toThrow();

        expect(response.hasStreamingBody).toBe(true);
        response.discardBody();
    });
});

describe("HttpResponse.eventStream() — heartbeat interval resolution (behavioural)", () => {
    test("with a constructor streamingConfig and NO per-route option, heartbeat comment frames appear once the body is consumed", async () => {
        const response = new HttpResponse(undefined, { heartbeatIntervalMs: 20 });

        // The producer sends nothing and stays alive for several intervals
        // — any frames on the wire can therefore only be heartbeats.
        response.eventStream(async () => {
            await Bun.sleep(70);
        });

        const text = await drainToText(response.body as ReadableStream<Uint8Array>);

        expect(text).toContain(": heartbeat\n\n");
    });

    test("a per-route heartbeatIntervalMs of 0 disables heartbeats even when the constructor config would enable them", async () => {
        const response = new HttpResponse(undefined, { heartbeatIntervalMs: 10 });

        response.eventStream(async (stream) => {
            await stream.send("tick");
            // Long enough for ~5 config-interval heartbeats — if the
            // option did not override the constructor config, frames
            // would show up on the wire below.
            await Bun.sleep(50);
        }, { heartbeatIntervalMs: 0 });

        const text = await drainToText(response.body as ReadableStream<Uint8Array>);

        expect(text).toContain("data: tick\n\n");
        expect(text).not.toContain("heartbeat");
    });
});

describe("HttpResponse constructor — broker and config threading", () => {
    test("a bare new HttpResponse() streams end-to-end via a lazily-created standalone broker, with strings UTF-8 encoded on the wire", async () => {
        const response = new HttpResponse();
        const observedSignals: AbortSignal[] = [];

        response.stream(async (stream) => {
            observedSignals.push(stream.signal);
            await stream.write("hello ");
            // Astral-plane probe: the emoji must survive the string
            // to-bytes boundary intact (UTF-8, never mangled halves).
            await stream.write("\u{1F30D}");
        });

        const text = await drainToText(response.body as ReadableStream<Uint8Array>);

        expect(text).toBe("hello \u{1F30D}");
        expect(observedSignals).toHaveLength(1);
        expect(observedSignals[0]).toBeInstanceOf(AbortSignal);
        expect(observedSignals[0]?.aborted).toBe(false);
    });

    test("a threaded broker's signal IS the writer's signal — the same instance, not a copy", async () => {
        const broker = RequestAbortBroker.standalone();
        const response = new HttpResponse(broker);
        const observedSignals: AbortSignal[] = [];

        response.stream((stream) => {
            observedSignals.push(stream.signal);
        });

        await drainToText(response.body as ReadableStream<Uint8Array>);

        expect(observedSignals).toHaveLength(1);
        expect(observedSignals[0]).toBe(broker.signal);
    });
});

describe("HttpResponse.setBody(readable) — the header-silent escape hatch", () => {
    // A native-signal broker whose release is observable from outside:
    // once released, firing the native controller must NOT abort the
    // composite signal.
    function createNativeBroker(): { broker: RequestAbortBroker; nativeController: AbortController }
    {
        const nativeController = new AbortController();
        const request = new Request("https://voltis.test/raw", { signal: nativeController.signal });

        return { broker: RequestAbortBroker.fromNativeRequest(request), nativeController: nativeController };
    }

    test("arms the relay lifecycle — the body is the engine's stream, not the raw source, and headers stay untouched", () => {
        const readable = new ReadableStream<Uint8Array>({});
        const response = new HttpResponse();

        response.setBody(readable);

        expect(response.hasStreamingBody).toBe(true);
        // Wrapped: the wire consumes the engine's lifecycle-managed
        // stream, never the raw source directly.
        expect(response.body).not.toBe(readable);
        expect(response.body).toBeInstanceOf(ReadableStream);
        // The differentiator from stream(): ZERO header opinions — not
        // even the octet-stream Content-Type fallback — and no status
        // change.
        expect([...response.headers.keys()]).toHaveLength(0);
        expect(response.status).toBe(HttpStatus.OK);
    });

    test("header-silence includes Content-Length — a pre-set value survives the hatch untouched, unlike stream()/eventStream()", () => {
        const response = new HttpResponse();
        response.setHeader("Content-Length", "4096");

        response.setBody(new ReadableStream<Uint8Array>({}));

        expect(response.headers.get("Content-Length")).toBe("4096");
        response.discardBody();
    });

    test("re-setting the current streamed body is a no-op — no double wrap, no discard of the in-flight stream", () => {
        const response = new HttpResponse();
        response.setBody(new ReadableStream<Uint8Array>({}));
        const armedBody = response.body;

        response.setBody(armedBody as ReadableStream<Uint8Array>);

        expect(response.body).toBe(armedBody);
    });

    test("the source stays lazy through the hatch — never pulled until the client actually consumes", async () => {
        let pulled = false;
        // highWaterMark 0 on the SOURCE: a default-strategy stream
        // prefills itself one microtask after construction (WHATWG HWM-1
        // behaviour), which would trip `pulled` without the engine doing
        // anything. At 0, the source's pull fires only on a genuine read
        // — so `pulled` observes the ENGINE's laziness, nothing else.
        const source = new ReadableStream<Uint8Array>({
            pull: function (controller: ReadableStreamDefaultController<Uint8Array>): void
            {
                pulled = true;
                controller.close();
            },
        }, { highWaterMark: 0 });
        const response = new HttpResponse();

        response.setBody(source);

        // A non-lazy wrap (prefill pull) would have fired by now.
        await Bun.sleep(5);
        expect(pulled).toBe(false);

        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        await reader.read();
        expect(pulled).toBe(true);
    });

    test("consumer cancellation propagates — the raw source is cancelled and request.signal aborts with the client-disconnect reason", async () => {
        const broker = RequestAbortBroker.standalone();
        const response = new HttpResponse(broker);
        const { source, cancelReasons } = createRecordingRelaySource();

        response.setBody(source);
        await (response.body as ReadableStream<Uint8Array>).cancel(new Error("client walked away"));
        await Bun.sleep(0);

        expect(cancelReasons).toHaveLength(1);
        expect(broker.isAborted).toBe(true);
        expect(broker.signal.reason).toBeInstanceOf(DOMException);
        expect((broker.signal.reason as DOMException).name).toBe("AbortError");
    });

    test("a framework discard cancels the raw source with the sentinel and does NOT abort the signal — discard semantics hold through the hatch", async () => {
        const broker = RequestAbortBroker.standalone();
        const response = new HttpResponse(broker);
        const { source, cancelReasons } = createRecordingRelaySource();

        response.setBody(source);
        response.json({ replaced: true });
        await Bun.sleep(0);

        expect(cancelReasons).toHaveLength(1);
        expect(cancelReasons[0]).toBe(StreamedResponseBody.bodyDiscardedReason);
        expect(broker.isAborted).toBe(false);
    });

    test("the documented middleware transform pattern holds — piping the armed body through a TransformStream and re-setting it keeps the chain live end-to-end", async () => {
        const response = new HttpResponse();
        response.stream(async (stream) =>
        {
            await stream.write("alpha,");
            await stream.write("beta");
        }, { contentType: "text/plain" });

        // pipeThrough LOCKS the armed body, so re-setting does not discard
        // it; the hatch wraps the transformed stream in a second engine and
        // the chain stays backpressured. Default transform strategies are
        // deliberate: a zero-high-water-mark writable stalls pipeThrough's
        // pump, so the documented pattern (and this pin) uses the defaults
        // and trades the first chunk's laziness for a working chain.
        const armedBody = response.body as ReadableStream<Uint8Array>;
        const transform = new TransformStream<Uint8Array, Uint8Array>({
            transform: function (chunk: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>): void
            {
                controller.enqueue(new TextEncoder().encode(new TextDecoder().decode(chunk).toUpperCase()));
            },
        });

        response.setBody(armedBody.pipeThrough(transform));

        expect(await drainToText(response.body as ReadableStream<Uint8Array>)).toBe("ALPHA,BETA");
    });

    test("the broker is released at stream completion — a native abort AFTER the body finished no longer fires request.signal", async () => {
        const { broker, nativeController } = createNativeBroker();
        const response = new HttpResponse(broker);
        const source = new ReadableStream<Uint8Array>({
            start: function (controller: ReadableStreamDefaultController<Uint8Array>): void
            {
                controller.enqueue(new TextEncoder().encode("all of it"));
                controller.close();
            },
        });

        response.setBody(source);

        await drainToText(response.body as ReadableStream<Uint8Array>);
        await Bun.sleep(0);

        nativeController.abort(new Error("late native abort"));
        expect(broker.isAborted).toBe(false);
    });
});

describe("HttpResponse.streamedBodyEngine — the shutdown drain's handle on the current streaming body", () => {
    // The drain reaches a live stream's lifecycle exclusively through this
    // getter: it ends the stream and reads its kind (SSE closes cleanly,
    // finite errors). Two properties matter — the engine handed back must
    // be the one that produced the body currently on the response, and no
    // engine may survive the body it belonged to.
    test("stream(callback) exposes the engine behind the current body — the very stream the wire consumes", () => {
        const response = new HttpResponse();

        response.stream(() => {});

        const engine = armedEngineOf(response);
        // Identity, not merely "some engine": ending a detached engine
        // would leave the real in-flight stream running through shutdown.
        expect(engine.readable).toBe(armedBodyOf(response));
        expect(engine.isEventStream).toBe(false);

        response.discardBody();
    });

    test("stream(readable) — the relay form — exposes its engine, classified as a finite stream", () => {
        const response = new HttpResponse();

        response.stream(new ReadableStream<Uint8Array>({}));

        expect(armedEngineOf(response).readable).toBe(armedBodyOf(response));
        expect(armedEngineOf(response).isEventStream).toBe(false);

        response.discardBody();
    });

    test("eventStream() exposes an engine that reports itself as an event stream — the classification the drain reads to close SSE cleanly", () => {
        const response = new HttpResponse();

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(armedEngineOf(response).readable).toBe(armedBodyOf(response));
        expect(armedEngineOf(response).isEventStream).toBe(true);

        response.discardBody();
    });

    test("a raw setBody(readable) exposes an engine too — the header-silent hatch is drained like any other streaming body", () => {
        const response = new HttpResponse();

        response.setBody(new ReadableStream<Uint8Array>({}));

        expect(armedEngineOf(response).readable).toBe(armedBodyOf(response));
        expect(armedEngineOf(response).isEventStream).toBe(false);

        response.discardBody();
    });

    test("is null on a fresh response that has no body at all", () => {
        expect(new HttpResponse().streamedBodyEngine).toBeNull();
    });

    test.each(bufferedBodyWriters)("is null for a buffered body written by %s — there is no stream for the drain to end", (_label, write) => {
        const response = new HttpResponse();

        write(response);

        expect(response.streamedBodyEngine).toBeNull();
    });

    test.each(bodyDiscardingCalls)(
        "goes back to null when %s replaces an armed streaming body — a stale engine never outlives its body",
        (_label, discard) => {
            const response = new HttpResponse();
            response.stream(() => {});
            expect(response.streamedBodyEngine).not.toBeNull();

            discard(response);

            expect(response.streamedBodyEngine).toBeNull();
        }
    );

    test("a second stream() hands back the NEW engine — never the discarded first one", () => {
        const response = new HttpResponse();
        response.stream(() => {});
        const firstEngine = armedEngineOf(response);

        response.stream(() => {});

        expect(armedEngineOf(response)).not.toBe(firstEngine);
        expect(armedEngineOf(response).readable).toBe(armedBodyOf(response));
        // The replaced engine was torn down by the discard, so a drain
        // holding the old reference would be ending an already-dead stream
        // while the live one ran on.
        expect(firstEngine.isEnded).toBe(true);

        response.discardBody();
    });

    test("re-setting the SAME armed body keeps the engine — the drain does not lose its handle on an in-flight stream", () => {
        const response = new HttpResponse();
        response.setBody(new ReadableStream<Uint8Array>({}));
        const armedEngine = armedEngineOf(response);

        // setBody short-circuits on an identical body rather than wrapping
        // it a second time; the engine must survive that short-circuit.
        response.setBody(armedBodyOf(response));

        expect(armedEngineOf(response)).toBe(armedEngine);
        expect(armedEngine.isEnded).toBe(false);

        response.discardBody();
    });

    test("the pipeThrough middleware pattern re-homes the getter onto the outer engine wrapping the transformed stream", async () => {
        const response = new HttpResponse();
        response.stream(async (stream) => {
            await stream.write("alpha");
        }, { contentType: "text/plain" });

        const innerEngine = armedEngineOf(response);
        const armedBody = armedBodyOf(response);

        // pipeThrough LOCKS the armed body, so the re-set does not discard
        // it — but the drain must still reach whatever is now ON the
        // response, which is the outer wrapper rather than the inner
        // producer feeding it.
        response.setBody(armedBody.pipeThrough(new TransformStream<Uint8Array, Uint8Array>()));

        expect(armedEngineOf(response)).not.toBe(innerEngine);
        expect(armedEngineOf(response).readable).toBe(armedBodyOf(response));

        expect(await drainToText(armedBodyOf(response))).toBe("alpha");
    });
});
