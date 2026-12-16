import { describe, expect, test } from "bun:test";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Server-sent events across the assembled stack, over a real socket.
 *
 * The `http-streaming` fixture serves SSE routes through the real
 * `response.eventStream()` surface: deterministic multiframe bodies
 * (heartbeats disabled per-route), a quiet stream on the fixture's
 * config-driven 120 ms heartbeat interval, a `Last-Event-ID` reconnect
 * round-trip, and a 40-second silent stream for the idle-timeout survival
 * proof (slow-gated).
 *
 * Frames are read incrementally off the response body reader — an SSE body
 * has no end until the server closes it, so `response.text()` is only usable
 * on routes that close deterministically.
 */

// Runs only under VOLTIS_TEST_SLOW=true — the idle-survival case necessarily
// spends ~40 real seconds holding a silent connection open.
const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * Incremental reader over a streamed response body: collects decoded text,
 * supports bounded waits for expected fragments, and fails loud (with
 * everything collected so far) on timeout — never hangs the runner.
 */
// Structural reader type: only read/cancel are used, and naming a concrete
// reader type trips the divergence between Bun's global reader (readMany
// extension) and the web-streams one.
type BodyStreamReader = {
    read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
    cancel(reason?: unknown): Promise<void>;
};

class StreamingBodyCollector
{
    private readonly reader: BodyStreamReader;
    private readonly decoder: TextDecoder;
    private collected: string;
    private ended: boolean;

    public constructor(response: Response)
    {
        if (response.body === null)
        {
            throw new Error("Expected the response to carry a streamed body.");
        }

        this.reader = response.body.getReader();
        this.decoder = new TextDecoder();
        this.collected = "";
        this.ended = false;
    }

    public get text(): string
    {
        return this.collected;
    }

    public get isEnded(): boolean
    {
        return this.ended;
    }

    public async waitForOccurrences(fragment: string, occurrences: number, timeoutMs: number): Promise<void>
    {
        const deadline = Date.now() + timeoutMs;

        while (this.countOccurrences(fragment) < occurrences)
        {
            if (this.ended === true)
            {
                throw new Error(
                    `Stream ended before ${occurrences} occurrence(s) of ${JSON.stringify(fragment)} arrived` +
                    ` — collected: ${JSON.stringify(this.collected)}`
                );
            }

            const remainingMs = deadline - Date.now();

            if (remainingMs <= 0)
            {
                throw new Error(
                    `Timed out after ${timeoutMs}ms waiting for ${occurrences} occurrence(s) of ` +
                    `${JSON.stringify(fragment)} — collected: ${JSON.stringify(this.collected)}`
                );
            }

            await this.readNextChunk(remainingMs);
        }
    }

    public async readToEnd(timeoutMs: number): Promise<string>
    {
        const deadline = Date.now() + timeoutMs;

        while (this.ended === false)
        {
            const remainingMs = deadline - Date.now();

            if (remainingMs <= 0)
            {
                throw new Error(
                    `Timed out after ${timeoutMs}ms waiting for the stream to end` +
                    ` — collected: ${JSON.stringify(this.collected)}`
                );
            }

            await this.readNextChunk(remainingMs);
        }

        return this.collected;
    }

    public async cancel(): Promise<void>
    {
        if (this.ended === true)
        {
            return;
        }

        this.ended = true;
        await this.reader.cancel();
    }

    private async readNextChunk(timeoutMs: number): Promise<void>
    {
        let timer: ReturnType<typeof setTimeout> | undefined;

        const timeout = new Promise<"timeout">((resolve) =>
        {
            timer = setTimeout(() => resolve("timeout"), timeoutMs);
        });

        const read = this.reader.read().then((result) =>
        {
            if (result.done === true)
            {
                this.ended = true;
            }
            else if (result.value !== undefined)
            {
                this.collected += this.decoder.decode(result.value, { stream: true });
            }

            return "read" as const;
        });

        const winner = await Promise.race([read, timeout]);
        clearTimeout(timer);

        if (winner === "timeout")
        {
            throw new Error(
                `No chunk arrived within ${timeoutMs}ms — collected: ${JSON.stringify(this.collected)}`
            );
        }
    }

    private countOccurrences(fragment: string): number
    {
        return this.collected.split(fragment).length - 1;
    }
}

describe("Server-sent events over the wire (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("GET /sse/multiline carries the proxy-safety headers and serialises multiline + JSON events into exact WHATWG frames", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");

        const response = await featureApp.fetch("/sse/multiline");

        expect(response.status).toBe(200);

        // All three proxy-safety headers, exactly as eventStream() sets them:
        // the SSE media type with an explicit charset, private + no-cache +
        // no-transform (for this client alone, and an intermediary must never
        // buffer/compress the stream), and the Nginx per-response buffering
        // opt-out.
        expect(response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
        expect(response.headers.get("Cache-Control")).toBe("private, no-cache, no-transform");
        expect(response.headers.get("X-Accel-Buffering")).toBe("no");

        // Heartbeats are disabled on this route and the producer closes
        // deterministically, so the entire body is exact: multiline data
        // splits into one `data:` line per segment (the client reassembles
        // them with newlines), field order is event, id, then data, and each
        // frame ends with a blank line.
        const body = await response.text();

        expect(body).toBe(
            "event: report\n" +
            "id: report-7\n" +
            "data: line-one\n" +
            "data: line-two\n" +
            "data: line-three\n" +
            "\n" +
            "event: summary\n" +
            "id: report-8\n" +
            "data: {\"status\":\"done\"}\n" +
            "\n"
        );
    });

    test("a quiet SSE route without a per-route override heartbeats on the config interval — proving config threading end to end", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");

        const response = await featureApp.fetch("/sse/quiet-heartbeat");
        const collector = new StreamingBodyCollector(response);

        try
        {
            // The producer sends one event then stays silent, so everything
            // after the first frame comes from the heartbeat timer. The
            // fixture config sets 120 ms; requiring TWO comment frames within
            // the 2 s bound pins a repeating config-driven interval — under
            // the 15 s framework default (i.e. broken config threading) not
            // even one frame could arrive in time.
            await collector.waitForOccurrences(": heartbeat\n\n", 2, 2000);
        }
        finally
        {
            await collector.cancel();
        }

        expect(collector.text).toContain("data: listening");
        expect(collector.text.split(": heartbeat\n\n").length - 1).toBeGreaterThanOrEqual(2);
    });

    test("Last-Event-ID round-trip: a reconnect carrying the last received id resumes the stream from the next event", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");
        const probeKey = `resume-${crypto.randomUUID()}`;

        // First connection: no Last-Event-ID header — the stream starts from
        // event 1 and closes after three events.
        const firstResponse = await featureApp.fetch(`/sse/resume?key=${probeKey}`);
        const firstBody = await firstResponse.text();

        expect(firstBody).toBe(
            "event: update\nid: 1\ndata: update-1\n\n" +
            "event: update\nid: 2\ndata: update-2\n\n" +
            "event: update\nid: 3\ndata: update-3\n\n"
        );

        // Reconnect the way an EventSource does: echo the LAST id received on
        // the wire (parsed from the frames, not assumed) as Last-Event-ID.
        const receivedIds = [...firstBody.matchAll(/^id: (.+)$/gm)].map((match) => match[1]);
        expect(receivedIds).toEqual(["1", "2", "3"]);

        const lastReceivedId = receivedIds[receivedIds.length - 1] ?? "";
        const secondResponse = await featureApp.fetch(`/sse/resume?key=${probeKey}`, {
            headers: { "Last-Event-ID": lastReceivedId },
        });
        const secondBody = await secondResponse.text();

        expect(secondBody).toBe(
            "event: update\nid: 4\ndata: update-4\n\n" +
            "event: update\nid: 5\ndata: update-5\n\n" +
            "event: update\nid: 6\ndata: update-6\n\n"
        );

        // The probe pins what request.lastEventId() actually returned on each
        // connection: null on the fresh connect, the echoed id on reconnect.
        const probeResponse = await featureApp.fetch(`/stream/probe?key=${probeKey}`);
        const snapshot = await probeResponse.json() as { lastEventIds: readonly (string | null)[] };

        expect(snapshot.lastEventIds).toEqual([null, "3"]);
    });

    // The wire proof of server.timeout(request, 0): the server's idle
    // timeout closes a connection after 33 to 36 silent seconds (35, which
    // the runtime counts in four-second steps), so a heartbeat-disabled
    // stream that stays quiet for 40 s and THEN delivers a final event
    // demonstrates the framework disabled the timeout for the streamed
    // response. Necessarily slow (~40 s) — gated behind VOLTIS_TEST_SLOW
    // like the Hashing module's calibration cases.
    slowTest("a heartbeat-disabled silent SSE stream survives past the server's idle timeout and still delivers a final event", async () => {
        const featureApp = await FeatureApp.serve("http-streaming");
        const startedAtMs = Date.now();

        const response = await featureApp.fetch("/sse/idle");
        const collector = new StreamingBodyCollector(response);

        try
        {
            // The opening event arrives promptly...
            await collector.waitForOccurrences("data: open", 1, 3000);

            // ...then the route is silent for 40 s (no heartbeats, no data).
            // If the idle timeout were still armed the connection would die
            // by 36 s and this wait would fail with an ended/errored stream.
            await collector.waitForOccurrences("data: survived", 1, 45_000);
        }
        finally
        {
            await collector.cancel();
        }

        const elapsedMs = Date.now() - startedAtMs;

        // The final event can only have arrived after the server-side 40 s
        // quiet period — i.e. the connection genuinely outlived the idle
        // timeout's latest close, at 36 s, rather than the event racing in
        // early.
        expect(elapsedMs).toBeGreaterThan(36_000);
        expect(collector.text).toContain("id: idle-2");
    }, 60_000);
});
