import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Streamed response bodies across the assembled stack, over a real socket.
 *
 * The `http-streaming` fixture registers streaming routes whose server-side
 * observations (producer start, `request.signal` aborts with their reason,
 * `Last-Event-ID` reads) are recorded in a probe store keyed per test and
 * exposed by GET `/stream/probe?key=K` — because those observations are
 * exactly the behaviour a black-box wire assertion cannot see directly.
 *
 * This suite pins the raw `response.stream()` surface: incremental chunk
 * delivery with clean completion, client-disconnect propagation into the
 * composite `request.signal`, the HEAD-discard path where the producer never
 * runs, and the opt-in guarantee that buffered routes are untouched.
 */

type ProbeSnapshot = {
    readonly armed: boolean;
    readonly producerStarted: boolean;
    readonly abortReasonMessages: readonly string[];
    readonly lastEventIds: readonly (string | null)[];
};

async function fetchProbeSnapshot(featureApp: FeatureApp, probeKey: string): Promise<ProbeSnapshot>
{
    const response = await featureApp.fetch(`/stream/probe?key=${probeKey}`);

    return await response.json() as ProbeSnapshot;
}

// Poll the probe endpoint until the predicate holds or the bound elapses —
// disconnect propagation crosses a real socket, so the server-side record is
// eventually consistent from the client's point of view. Fails loud with the
// last snapshot so a timeout is diagnosable.
async function pollProbeUntil(
    featureApp: FeatureApp,
    probeKey: string,
    predicate: (snapshot: ProbeSnapshot) => boolean,
    timeoutMs: number
): Promise<ProbeSnapshot>
{
    const deadline = Date.now() + timeoutMs;
    let snapshot = await fetchProbeSnapshot(featureApp, probeKey);

    while (predicate(snapshot) === false)
    {
        if (Date.now() >= deadline)
        {
            throw new Error(
                `Probe condition not met within ${timeoutMs}ms — last snapshot: ${JSON.stringify(snapshot)}`
            );
        }

        await Bun.sleep(25);
        snapshot = await fetchProbeSnapshot(featureApp, probeKey);
    }

    return snapshot;
}

function requireBody(response: Response): ReadableStream<Uint8Array>
{
    if (response.body === null)
    {
        throw new Error("Expected the response to carry a streamed body.");
    }

    return response.body;
}

describe("HTTP streamed response bodies over the wire (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("GET /stream/chunks delivers paced writes incrementally — multiple chunks arrive in order and the stream ends cleanly", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");

        const response = await featureApp.fetch("/stream/chunks");
        expect(response.status).toBe(200);

        const reader = requireBody(response).getReader();
        const decoder = new TextDecoder();
        const receivedChunks: string[] = [];

        // A clean end resolves read() with done=true; a truncating error on
        // the stream would reject the read and fail the test loudly. The
        // read cap turns a never-ending stream into a loud failure too,
        // instead of a stall to the per-test timeout.
        let streamCompleted = false;

        for (let readCount = 0; readCount < 64; readCount++)
        {
            const { done, value } = await reader.read();

            if (done === true)
            {
                streamCompleted = true;
                break;
            }

            if (value !== undefined)
            {
                receivedChunks.push(decoder.decode(value, { stream: true }));
            }
        }

        expect(streamCompleted).toBe(true);

        expect(receivedChunks.join("")).toBe("alpha-beta-gamma-delta");

        // The writes are paced 25 ms apart server-side, so the client must
        // observe more than one read — a fully-buffered (non-streaming)
        // response would collapse into a single chunk.
        expect(receivedChunks.length).toBeGreaterThanOrEqual(2);
    });

    test("aborting the client fetch mid-stream reaches the route: request.signal aborts with the client-disconnect reason", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");
        const probeKey = `abort-${crypto.randomUUID()}`;

        const abortController = new AbortController();
        const response = await featureApp.fetch(
            `/stream/abort-watch?key=${probeKey}`,
            { signal: abortController.signal }
        );

        // Consume the first chunk so the producer is definitely running and
        // the response is mid-flight before the client vanishes.
        const reader = requireBody(response).getReader();
        const firstRead = await reader.read();

        expect(firstRead.done).toBe(false);
        expect(new TextDecoder().decode(firstRead.value)).toContain("first-chunk");

        abortController.abort();

        // The disconnect crosses a real socket before the server can observe
        // it — poll the probe (bounded) until the route has seen the abort.
        const snapshot = await pollProbeUntil(
            featureApp,
            probeKey,
            (probed) => probed.abortReasonMessages.length > 0,
            2000
        );

        expect(snapshot.producerStarted).toBe(true);
        expect(snapshot.abortReasonMessages).toHaveLength(1);

        // Pin WHICH abort path fired: the client-disconnect reason, not the
        // heartbeat-failure one (whose distinct message names a heartbeat
        // write) and not a framework discard (which must never abort at all).
        expect(snapshot.abortReasonMessages[0]).toContain("client disconnected");
        expect(snapshot.abortReasonMessages[0]).not.toContain("heartbeat");
    });

    test("HEAD to a streaming route returns 200 with an empty body while the producer never runs", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");
        const headProbeKey = `head-${crypto.randomUUID()}`;

        const headResponse = await featureApp.fetch(
            `/stream/head-probe?key=${headProbeKey}`,
            { method: "HEAD" }
        );

        expect(headResponse.status).toBe(200);
        expect(await headResponse.text()).toBe("");

        // Give a (buggy) late asynchronous producer start a moment to surface
        // before sampling — the contract is that it NEVER starts for HEAD.
        await Bun.sleep(50);

        const headSnapshot = await fetchProbeSnapshot(featureApp, headProbeKey);

        // The handler ran and armed the streamed body...
        expect(headSnapshot.armed).toBe(true);
        // ...but the lazily-started producer never executed: the kernel
        // discarded the body for HEAD before anything consumed it.
        expect(headSnapshot.producerStarted).toBe(false);
        // A framework discard is not a client disconnect — the request signal
        // must not have been aborted.
        expect(headSnapshot.abortReasonMessages).toHaveLength(0);

        // Contrast: GET on the same route streams the full body and runs the
        // producer — proving the HEAD emptiness above is method-driven, not
        // an artefact of an empty route.
        const getProbeKey = `head-contrast-${crypto.randomUUID()}`;
        const getResponse = await featureApp.fetch(`/stream/head-probe?key=${getProbeKey}`);

        expect(await getResponse.text()).toBe("streamed-payload-astreamed-payload-b");

        const getSnapshot = await fetchProbeSnapshot(featureApp, getProbeKey);
        expect(getSnapshot.producerStarted).toBe(true);
    });

    test("a buffered JSON route on the same app round-trips normally after a streamed response — streaming stays opt-in per response", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");

        // Drain a streamed response first so the buffered request runs on an
        // app that has already exercised the streaming path.
        const streamedResponse = await featureApp.fetch("/stream/chunks");
        expect(await streamedResponse.text()).toBe("alpha-beta-gamma-delta");

        const bufferedResponse = await featureApp.fetch("/buffered");

        expect(bufferedResponse.status).toBe(200);
        expect(bufferedResponse.headers.get("Content-Type")).toContain("application/json");
        expect(await bufferedResponse.json()).toEqual({ ok: true, kind: "buffered" });
    });

    test("a producer that fails before its first chunk reaches the client as a failed transfer — never as a complete, empty response", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");

        // Regression guard for a runtime fault fixed in Bun 1.4.1: a body
        // stream that errored before its first byte was sent as a complete,
        // empty response, passing a crashed producer off as an empty
        // success. The failure may surface as the fetch rejecting (nothing
        // was sent) or as the body read rejecting (headers went out first);
        // both are failed transfers. Only a body that reads to a clean end
        // breaks the contract.
        const transferOutcome = await featureApp.fetch("/stream/fails-before-first-chunk").then(
            async function(response): Promise<string>
            {
                try
                {
                    await response.text();

                    return "body read to a clean end";
                }
                catch
                {
                    return "body read failed";
                }
            },
            function(): string
            {
                return "fetch failed";
            }
        );

        expect(transferOutcome).not.toBe("body read to a clean end");

        // The crashed producer never wedges the app.
        const followUp = await featureApp.fetch("/buffered");
        expect(await followUp.json()).toEqual({ ok: true, kind: "buffered" });
    });
});
