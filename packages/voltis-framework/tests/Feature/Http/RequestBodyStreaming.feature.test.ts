import { describe, expect, test } from "bun:test";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { ByteSize } from "@voltis/modules/Utilities/ByteSize/ByteSize";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * Streamed request bodies across the assembled stack, over a real socket.
 *
 * The `http-streaming` fixture's upload routes consume
 * `request.bodyStream()` and record their server-side observations (chunk
 * sizes, `bytesRead`, caught failures, `request.signal` aborts) in the
 * probe store exposed by GET `/stream/probe?key=K` — because incremental
 * consumption and disconnect evidence are exactly the behaviours a
 * black-box wire assertion cannot see directly.
 *
 * This suite pins the wire-level contracts only: incremental chunked
 * delivery, client-abort propagation into `request.signal`, the framework's
 * negotiated 413 owning an oversized chunked body against a capped route
 * (with the memory bound the mid-stream cap promises) and against a route on
 * the global limit read slowly (the transport ceiling's margin), and the
 * armed-but-unconsumed shape completing cleanly. Reader mechanics and
 * kernel flows are owned by the unit and integration tiers.
 */

type UploadProbeSnapshot = {
    readonly armed: boolean;
    readonly abortReasonMessages: readonly string[];
    readonly uploadChunkSizes: readonly number[];
    readonly uploadCaughtErrors: readonly string[];
    readonly uploadBytesReadAtEnd: number | null;
    readonly uploadCompleted: boolean;
};

async function fetchProbeSnapshot(featureApp: FeatureApp, probeKey: string): Promise<UploadProbeSnapshot>
{
    const response = await featureApp.fetch(`/stream/probe?key=${probeKey}`);

    return await response.json() as UploadProbeSnapshot;
}

// Poll the probe endpoint until the predicate holds or the bound elapses —
// disconnect propagation crosses a real socket, so the server-side record is
// eventually consistent from the client's point of view. Fails loud with the
// last snapshot so a timeout is diagnosable.
async function pollProbeUntil(
    featureApp: FeatureApp,
    probeKey: string,
    predicate: (snapshot: UploadProbeSnapshot) => boolean,
    timeoutMs: number
): Promise<UploadProbeSnapshot>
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

// A paced pull-per-read upload body: each read delivers the next chunk
// after a short delay, so the server provably receives multiple distinct
// reads rather than one coalesced buffer. Bun's fetch sends a
// ReadableStream body as Transfer-Encoding: chunked with no Content-Length.
function pacedUploadBody(chunks: readonly string[], delayMs: number): ReadableStream<Uint8Array>
{
    const encoder = new TextEncoder();
    let index = 0;

    return new ReadableStream<Uint8Array>(
        {
            pull: async function(controller): Promise<void>
            {
                if (index >= chunks.length)
                {
                    controller.close();
                    return;
                }

                await Bun.sleep(delayMs);
                controller.enqueue(encoder.encode(chunks[index] as string));
                index += 1;
            },
        },
        { highWaterMark: 0 }
    );
}

// An upload body that keeps producing until the fetch is aborted — for the
// mid-upload disconnect scenario.
function endlessUploadBody(delayMs: number): ReadableStream<Uint8Array>
{
    const encoder = new TextEncoder();

    return new ReadableStream<Uint8Array>(
        {
            pull: async function(controller): Promise<void>
            {
                await Bun.sleep(delayMs);
                controller.enqueue(encoder.encode("still-uploading-"));
            },
        },
        { highWaterMark: 0 }
    );
}

// An upload body produced as fast as the socket takes it — for the
// slow-reader scenario, where Bun takes bytes off the socket ahead of the
// handler.
function fastUploadBody(totalBytes: number): ReadableStream<Uint8Array>
{
    const chunkBytes = 64 * 1024;
    let sentBytes = 0;

    return new ReadableStream<Uint8Array>({
        pull: function(controller): void
        {
            if (sentBytes >= totalBytes)
            {
                controller.close();
                return;
            }

            controller.enqueue(new Uint8Array(chunkBytes).fill(0x78));
            sentBytes += chunkBytes;
        },
    });
}

describe("Streamed request bodies over the wire (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    test("a chunked POST is consumed incrementally — the route observes multiple distinct chunks and reports the exact byte total", async () =>
    {
        const featureApp = await FeatureApp.serve("http-streaming");
        const probeKey = `upload-${crypto.randomUUID()}`;

        const chunks = ["first-part-", "second-part-", "third-part"];
        const expectedBytes = chunks.join("").length;

        const response = await featureApp.fetch(`/stream/upload?key=${probeKey}`, {
            method: "POST",
            headers: { Accept: "application/json" },
            body: pacedUploadBody(chunks, 40),
        });

        expect(response.status).toBe(200);

        const payload = await response.json() as { receivedBytes: number; chunkCount: number };
        expect(payload.receivedBytes).toBe(expectedBytes);

        const snapshot = await fetchProbeSnapshot(featureApp, probeKey);
        expect(snapshot.uploadCompleted).toBe(true);
        expect(snapshot.uploadBytesReadAtEnd).toBe(expectedBytes);
        expect(snapshot.uploadChunkSizes.reduce(function(sum, size) { return sum + size; }, 0)).toBe(expectedBytes);
        // The paced writes are 40 ms apart, so an incremental server MUST
        // observe more than one read — a buffer-then-deliver transport
        // would collapse the body into a single chunk.
        expect(snapshot.uploadChunkSizes.length).toBeGreaterThanOrEqual(2);
        // The request concluded normally — a clean upload is not a
        // disconnect, so the signal must never have fired.
        expect(snapshot.abortReasonMessages).toHaveLength(0);
    });

    test("aborting the client fetch mid-upload reaches the route: the read fails, request.signal aborts with the client-disconnect reason, and the handler never completes", async () =>
    {
        const featureApp = await FeatureApp.serve("http-streaming");
        const probeKey = `upload-abort-${crypto.randomUUID()}`;
        const abortController = new AbortController();

        const uploadAttempt = featureApp.fetch(`/stream/upload?key=${probeKey}`, {
            method: "POST",
            body: endlessUploadBody(30),
            signal: abortController.signal,
        }).then(
            function() { return "resolved" as const; },
            function() { return "rejected" as const; }
        );

        // Let the server observe at least one chunk so the abort is
        // provably mid-consumption, not before dispatch.
        await pollProbeUntil(
            featureApp,
            probeKey,
            function(probed) { return probed.uploadChunkSizes.length >= 1; },
            2000
        );

        abortController.abort();

        expect(await uploadAttempt).toBe("rejected");

        // The disconnect crosses a real socket before the server can observe
        // it — poll the probe (bounded) until the route has seen the abort.
        const snapshot = await pollProbeUntil(
            featureApp,
            probeKey,
            function(probed) { return probed.abortReasonMessages.length >= 1; },
            2000
        );

        // Pin WHICH abort path fired: the client-disconnect reason, not the
        // heartbeat-failure one.
        expect(snapshot.abortReasonMessages[0]).toContain("client disconnected");
        expect(snapshot.abortReasonMessages[0]).not.toContain("heartbeat");
        // The consumption loop failed with that same canonical reason and
        // the handler never reached its completion marker.
        expect(snapshot.uploadCaughtErrors[0]).toContain("client disconnected");
        expect(snapshot.uploadCompleted).toBe(false);
    });

    test("an oversized chunked body against the 8 KiB-capped route gets the framework's negotiated 413 shortly after the cap — not Bun's transport rejection, and not a full buffer", async () =>
    {
        const featureApp = await FeatureApp.serve("http-streaming");
        const probeKey = `upload-capped-${crypto.randomUUID()}`;

        const oversizedChunks = Array.from({ length: 8 }, function() { return "x".repeat(4 * 1024); });

        // Connection: close keeps this request's connection out of the
        // keep-alive pool. The server answers the 413 EARLY — mid-upload —
        // so the connection still carries the client's half-sent chunked
        // body; reusing it for the probe request would corrupt that next
        // request into a transport-level 400.
        const response = await featureApp.fetch(`/stream/upload-capped?key=${probeKey}`, {
            method: "POST",
            headers: { Accept: "application/json", Connection: "close" },
            body: pacedUploadBody(oversizedChunks, 10),
        });

        expect(response.status).toBe(413);

        const payload = await response.json() as { code: string; message: string };
        expect(payload.code).toBe("payload_too_large");
        // Pin WHICH cap layer fired: the streamed per-chunk tally's message
        // — not the Content-Length pre-check ("declared"), not the buffered
        // read layer ("The request body of N bytes"), and not Bun's terse
        // transport 413 (which carries no negotiated JSON body at all).
        expect(payload.message).toContain("The streamed request body exceeded the 8192-byte limit");

        const snapshot = await fetchProbeSnapshot(featureApp, probeKey);
        // The memory bound the mid-stream cap promises: consumption stopped
        // within one chunk of the limit instead of buffering to the 16 MiB
        // global ceiling.
        expect(snapshot.uploadBytesReadAtEnd).not.toBeNull();
        expect(snapshot.uploadBytesReadAtEnd as number).toBeLessThanOrEqual(8192 + 4096);
        expect(snapshot.uploadCaughtErrors[0]).toContain("exceeded the 8192-byte limit");
        expect(snapshot.uploadCompleted).toBe(false);
        // An oversized body is a client error, not a disconnect — the
        // request signal must not have fired.
        expect(snapshot.abortReasonMessages).toHaveLength(0);
    });

    slowTest("an oversized upload to a route on the global limit still gets the framework's negotiated 413 from a slow reader — the ceiling's margin outruns Bun's read-ahead", async () =>
    {
        // `/stream/upload` declares no override, so its limit IS the
        // fixture's 16 MiB global and the transport ceiling sits the
        // server's margin above it. Bun takes bytes off the socket ahead of
        // a slow reader; unless the margin covers that lead, Bun's own bare
        // 413 cuts in before the per-chunk cap sees the crossing chunk.
        const featureApp = await FeatureApp.serve("http-streaming");
        const probeKey = `upload-slow-reader-${crypto.randomUUID()}`;

        const response = await featureApp.fetch(`/stream/upload?key=${probeKey}&pauseMs=25`, {
            method: "POST",
            headers: { Accept: "application/json", Connection: "close" },
            body: fastUploadBody(ByteSize.mebibytes(24)),
        });

        expect(response.status).toBe(413);

        // Bun's transport 413 carries no body at all, so a negotiated
        // envelope naming the per-chunk cap proves the framework answered.
        const responseText = await response.text();
        expect(responseText).not.toBe("");

        const payload = JSON.parse(responseText) as { code: string; message: string };
        expect(payload.code).toBe("payload_too_large");
        expect(payload.message).toContain("The streamed request body exceeded the 16777216-byte limit");
    }, 15_000);

    test("a route that opens bodyStream() without reading it still delivers its buffered response, and the app keeps serving afterwards", async () =>
    {
        const featureApp = await FeatureApp.serve("http-streaming");

        const response = await featureApp.fetch("/stream/upload-unconsumed", {
            method: "POST",
            body: "an-upload-nobody-reads",
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ opened: true });

        // The connection concluded cleanly server-side — a follow-up
        // request on the same app round-trips normally.
        const followUp = await featureApp.fetch("/buffered");
        expect(await followUp.json()).toEqual({ ok: true, kind: "buffered" });
    });
});
