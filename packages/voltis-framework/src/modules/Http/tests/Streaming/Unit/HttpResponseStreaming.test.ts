import { describe, expect, test } from "bun:test";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import { InvalidHeartbeatIntervalError } from "@voltis/modules/Http/Streaming/Errors/InvalidHeartbeatIntervalError";
import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";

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

/** Consume a streamed body to completion and decode it as UTF-8 text. */
async function drainToText(readable: ReadableStream<Uint8Array>): Promise<string>
{
    const reader = readable.getReader();
    const decoder = new TextDecoder("utf-8");
    let text = "";

    while (true)
    {
        const { done, value } = await reader.read();

        if (done === true)
        {
            break;
        }

        if (value !== undefined)
        {
            text += decoder.decode(value, { stream: true });
        }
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

    // Every buffered body writer appears here — html/text/xml/setBody
    // included — pinning that each one routes through the replaceBody
    // choke point rather than leaving a stale armed stream behind.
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
});

describe("HttpResponse.eventStream() — preset headers and status", () => {
    test("sets the exact SSE preset headers: Content-Type with charset, no-cache no-transform, and X-Accel-Buffering off", () => {
        const response = new HttpResponse();

        response.eventStream(async () => {}, { heartbeatIntervalMs: 0 });

        expect(response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
        expect(response.headers.get("Cache-Control")).toBe("no-cache, no-transform");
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
        expect(response.headers.get("Cache-Control")).toBe("no-cache, no-transform");

        response.setHeader("Cache-Control", "no-cache, no-transform, private");

        expect(response.headers.get("Cache-Control")).toBe("no-cache, no-transform, private");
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

describe("HttpResponse.setBody(readable) — the raw escape hatch", () => {
    test("forwards the exact stream instance to the wire with no wrapping and no preset headers", () => {
        const readable = new ReadableStream<Uint8Array>({});
        const response = new HttpResponse();

        response.setBody(readable);

        expect(response.hasStreamingBody).toBe(true);
        expect(response.body).toBe(readable);
        // NO lifecycle arming means no headers either — not even a
        // Content-Type fallback.
        expect([...response.headers.keys()]).toHaveLength(0);

        expect(response.toBunResponse().body).toBe(readable);
    });
});
