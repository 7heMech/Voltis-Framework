import { describe, expect, test } from "bun:test";
import type { ShutdownReport, ShutdownStepRecord } from "@voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { DrainProbeStore } from "../fixtures/shutdown-app/modules/Drain/Application/Services/DrainProbeStore";
import { KeepAliveConnection } from "@voltis/modules/Testing/Internal/Http/KeepAliveConnection";

/**
 * Graceful shutdown as a client experiences it: a real app, bound to a real
 * ephemeral port, drained while genuine traffic is still on the wire.
 *
 * Deliberately small, per the feature-testing rules: refusal, deadline
 * termination and stop coalescing are held more strongly at the unit and
 * integration tiers, so this suite keeps only what the ASSEMBLED surface
 * can prove — the config-wired drain reaching the server through a real
 * boot (with the report recording it), the SSE shutdown frame as a client
 * reads it off the wire, a shutdown's length when a client has left an
 * unused connection open, and multi-boot drain-state isolation.
 *
 * One fixture backs the suite: `shutdown-app` configures a generous 5s
 * shared drain window and serves an instant buffered response, a
 * slow-but-finite request, and an open server-sent event stream.
 *
 * Observations that never reach the wire (whether a handler completed on its
 * own, which abort reason the drain fanned out) are recorded by the fixture
 * routes in a probe store the test imports directly — after a drain there is no
 * listener left to expose them over HTTP.
 */

// The exact reason `RequestAbortBroker.abortForServerShutdown()` fans out at
// the drain deadline. Asserting the literal keeps the tests honest about WHICH
// abort path fired: a client disconnect ("The client disconnected before the
// response completed.") and a heartbeat failure ("The connection was lost — a
// heartbeat write failed.") carry different messages entirely.
const SERVER_SHUTDOWN_ABORT_MESSAGE = "The server is shutting down before the response completed.";

// The final SSE comment frame an event stream receives when the drain closes
// it. It is the discriminator between the two shutdown stream paths: event
// streams close cleanly after this frame, finite streams are errored without
// it. The frame is written by the framework, so it identifies the path
// regardless of how the runtime ends a terminated body on the wire.
const EVENT_STREAM_SHUTDOWN_FRAME = ": server shutting down";

function uniqueProbeKey(prefix: string): string
{
    return `${prefix}-${crypto.randomUUID()}`;
}

/**
 * Poll an in-process condition until it holds, failing loud with what was being
 * waited for. Used to hold a test back until a request is genuinely mid-flight,
 * so "shutdown began while traffic was live" is a fact rather than a hopeful
 * sleep.
 */
async function waitUntilTrue(
    describeExpectation: string,
    isSatisfied: () => boolean,
    timeoutMs: number
): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (isSatisfied() === false)
    {
        if (performance.now() >= deadline)
        {
            throw new Error(`Timed out after ${timeoutMs}ms waiting for ${describeExpectation}.`);
        }

        await Bun.sleep(5);
    }
}

function httpDrainStep(report: ShutdownReport): ShutdownStepRecord
{
    const drainRecords = report.steps.filter((stepRecord) => stepRecord.step === "http-drain");
    const drainRecord = drainRecords[0];

    if (drainRecord === undefined)
    {
        throw new Error(
            `The shutdown report has no 'http-drain' step — recorded steps: ` +
            `${report.steps.map((stepRecord) => stepRecord.step).join(", ")}`
        );
    }

    return drainRecord;
}


// Structural reader type: only read/cancel are used, and naming a concrete
// reader type trips the divergence between Bun's global reader (readMany
// extension) and the web-streams one.
type BodyStreamReader = {
    read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
    cancel(reason?: unknown): Promise<void>;
};

/**
 * Incremental reader over an open event-stream body. Distinguishes the two ways
 * a stream can finish: `isEnded` with no `streamFailure` is a clean close,
 * while a rejected read is recorded as the failure that ended it. Every wait is
 * bounded and fails loud with what had been collected, so a stream the drain
 * forgot to end surfaces as a diagnosable failure rather than a hung runner.
 */
class EventStreamCollector
{
    private readonly reader: BodyStreamReader;
    private readonly decoder: TextDecoder;
    private collectedText: string;
    private ended: boolean;
    private failure: unknown;

    public constructor(response: Response)
    {
        if (response.body === null)
        {
            throw new Error("Expected the event-stream response to carry a streamed body.");
        }

        this.reader = response.body.getReader();
        this.decoder = new TextDecoder();
        this.collectedText = "";
        this.ended = false;
        this.failure = null;
    }

    public get text(): string
    {
        return this.collectedText;
    }

    public get isEnded(): boolean
    {
        return this.ended;
    }

    public get streamFailure(): unknown
    {
        return this.failure;
    }

    public async waitForText(fragment: string, timeoutMs: number): Promise<void>
    {
        const deadline = performance.now() + timeoutMs;

        while (this.collectedText.includes(fragment) === false)
        {
            if (this.ended === true)
            {
                throw new Error(
                    `The stream ended before ${JSON.stringify(fragment)} arrived` +
                    ` — collected: ${JSON.stringify(this.collectedText)}`
                );
            }

            const remainingMs = deadline - performance.now();

            if (remainingMs <= 0)
            {
                throw new Error(
                    `Timed out after ${timeoutMs}ms waiting for ${JSON.stringify(fragment)}` +
                    ` — collected: ${JSON.stringify(this.collectedText)}`
                );
            }

            await this.readNextChunk(remainingMs);
        }
    }

    public async readUntilEnded(timeoutMs: number): Promise<void>
    {
        const deadline = performance.now() + timeoutMs;

        while (this.ended === false)
        {
            const remainingMs = deadline - performance.now();

            if (remainingMs <= 0)
            {
                throw new Error(
                    `Timed out after ${timeoutMs}ms waiting for the stream to end` +
                    ` — collected: ${JSON.stringify(this.collectedText)}`
                );
            }

            await this.readNextChunk(remainingMs);
        }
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

        const read = this.reader.read().then(
            (result) =>
            {
                if (result.done === true)
                {
                    this.ended = true;
                }
                else if (result.value !== undefined)
                {
                    this.collectedText += this.decoder.decode(result.value, { stream: true });
                }

                return "read" as const;
            },
            (readError: unknown) =>
            {
                // A rejected read means the body was torn down rather than
                // closed — recorded, not swallowed, so a test can assert which
                // of the two happened.
                this.ended = true;
                this.failure = readError;

                return "read" as const;
            }
        );

        const winner = await Promise.race([read, timeout]);
        clearTimeout(timer);

        if (winner === "timeout")
        {
            throw new Error(
                `No chunk arrived within ${Math.round(timeoutMs)}ms` +
                ` — collected: ${JSON.stringify(this.collectedText)}`
            );
        }
    }
}

describe("Graceful HTTP drain across a real shutdown (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("the config-wired drain waits for every in-flight request — the slowest of several still gets its complete response, and the report records the completed step", async () => {
        // The feature tier's unique contribution over the Server unit tier:
        // `app.shutdown.httpDrainTimeoutMs` from config/app.ts genuinely
        // reaches HttpServer.stop through a real boot, and the drain's
        // outcome lands in the ShutdownReport the caller receives.
        const featureApp = await FeatureApp.serve("shutdown-app");
        const quickKey = uniqueProbeKey("quick");
        const slowestKey = uniqueProbeKey("slowest");

        const quickRequest = featureApp.fetch(`/slow?key=${quickKey}&ms=300`);
        const slowestRequest = featureApp.fetch(`/slow?key=${slowestKey}&ms=600`);

        await waitUntilTrue(
            "both /slow handlers to enter",
            () => DrainProbeStore.snapshot(quickKey).handlerEntered
                && DrainProbeStore.snapshot(slowestKey).handlerEntered,
            2_000
        );

        const shutdownRun = featureApp.app.shutdown();

        // Pin that this stayed the MULTI-request case: both handlers were
        // still unanswered when the drain began. A quick request that
        // happened to finish before shutdown() would silently reduce this
        // to the single-request case and the "waits for every request"
        // claim would go untested.
        const quickUnansweredAtShutdown = DrainProbeStore.snapshot(quickKey).handlerCompleted === false;
        const slowestUnansweredAtShutdown = DrainProbeStore.snapshot(slowestKey).handlerCompleted === false;

        const [quickResponse, slowestResponse] = await Promise.all([quickRequest, slowestRequest]);

        expect(quickResponse.status).toBe(200);
        expect(slowestResponse.status).toBe(200);
        expect(await quickResponse.json()).toEqual({ completed: true, key: quickKey });
        expect(await slowestResponse.json()).toEqual({ completed: true, key: slowestKey });

        expect(quickUnansweredAtShutdown).toBe(true);
        expect(slowestUnansweredAtShutdown).toBe(true);

        const report = await shutdownRun;
        expect(report.outcome).toBe("clean");

        const drainStep = httpDrainStep(report);
        expect(drainStep.outcome).toBe("completed");

        // The drain did not stop at the first request to finish: it was still
        // open ~600ms later when the slowest one completed.
        expect(drainStep.durationMs).toBeGreaterThanOrEqual(400);

        for (const probeKey of [quickKey, slowestKey])
        {
            const probeSnapshot = DrainProbeStore.snapshot(probeKey);
            expect(probeSnapshot.handlerCompleted).toBe(true);
            expect(probeSnapshot.abortReasonMessages).toEqual([]);
        }
    }, 15_000);

    test("an open event stream is ended proactively: the client receives the ': server shutting down' comment frame last, then a clean end of stream", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app");
        const probeKey = uniqueProbeKey("sse");

        const response = await featureApp.fetch(`/sse/live?key=${probeKey}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toContain("text/event-stream");

        const collector = new EventStreamCollector(response);

        // Read a real event first, so the stream is established and consumed —
        // an armed-but-unread body takes a different path (no final frame).
        await collector.waitForText("id: live-1", 2_000);

        const shutdownRun = featureApp.app.shutdown();
        await collector.readUntilEnded(3_000);

        expect(collector.isEnded).toBe(true);
        expect(collector.text).toContain(EVENT_STREAM_SHUTDOWN_FRAME);

        // The comment frame is the LAST thing on the wire — the stream closed
        // straight after announcing itself rather than continuing to emit.
        expect(collector.text.trimEnd().endsWith(EVENT_STREAM_SHUTDOWN_FRAME)).toBe(true);
        expect(collector.streamFailure).toBeNull();

        const report = await shutdownRun;
        expect(report.outcome).toBe("clean");

        // Pins WHICH teardown ended the stream: the shutdown fan-out's reason,
        // not a client disconnect and not a heartbeat failure.
        expect(DrainProbeStore.snapshot(probeKey).abortReasonMessages)
            .toEqual([SERVER_SHUTDOWN_ABORT_MESSAGE]);
    }, 15_000);

    test("a connection a client opened and never used does not hold a real shutdown open — the drain step ends far inside the configured window, and the shutdown is clean", async () => {
        // What a developer sees after visiting the app in a browser and
        // pressing Ctrl+C: the browser's spare connection is still open and
        // has sent nothing. The runtime's graceful stop waits ten seconds
        // for such a connection; the drain must not.
        const featureApp = await FeatureApp.serve("shutdown-app");
        expect((await featureApp.fetch("/health")).status).toBe(200);

        const unusedConnection = await KeepAliveConnection.open(Number(new URL(featureApp.baseUrl).port));

        try
        {
            // Lets the server accept the connection, so the shutdown begins
            // with the server holding it.
            await Bun.sleep(50);

            const report = await featureApp.app.shutdown();

            expect(report.outcome).toBe("clean");

            const drainStep = httpDrainStep(report);

            expect(drainStep.outcome).toBe("completed");

            // The fixture's window is 5 seconds, and the runtime's own idle
            // timeout ten. Ending inside one second means the drain ended
            // because no request was in flight, not because either ran out.
            expect(drainStep.durationMs).toBeLessThan(1_000);

            // The client finds the connection gone the next time it uses
            // it: on macOS the drain has closed it, and on Linux, where the
            // operating system held it back from the server until it
            // carried data, the operating system resets it. A connection
            // the shutdown left open would carry this request to a server
            // that has stopped.
            unusedConnection.sendGetRequest("/health");

            await expect(unusedConnection.readNextResponse()).rejects.toThrow("before a complete response arrived");
        }
        finally
        {
            unusedConnection.close();
        }
    }, 15_000);

    test("booting, serving and draining twice in one process leaves no drain state behind — the second app serves normally instead of answering 503", async () => {
        const firstApp = await FeatureApp.serve("shutdown-app");
        expect((await firstApp.fetch("/health")).status).toBe(200);

        const firstReport = await firstApp.app.shutdown();
        expect(firstReport.outcome).toBe("clean");

        FeatureTestHarness.resetFrameworkGlobals();

        const secondApp = await FeatureApp.serve("shutdown-app");
        const secondHealth = await secondApp.fetch("/health");

        // A draining flag or a memoised stop leaking across boots would show up
        // here as the refusal response, not a served one.
        expect(secondHealth.status).toBe(200);
        expect(await secondHealth.json()).toEqual({ ok: true });

        // The second app drains its own in-flight traffic just as the first did.
        const probeKey = uniqueProbeKey("second-boot");
        const inFlightRequest = secondApp.fetch(`/slow?key=${probeKey}&ms=200`);
        await waitUntilTrue(
            "the second app's /slow handler to enter",
            () => DrainProbeStore.snapshot(probeKey).handlerEntered,
            2_000
        );

        const secondShutdown = secondApp.app.shutdown();

        expect((await inFlightRequest).status).toBe(200);

        const secondReport = await secondShutdown;
        expect(secondReport.outcome).toBe("clean");
        expect(secondReport).not.toBe(firstReport);
        expect(DrainProbeStore.snapshot(probeKey).handlerCompleted).toBe(true);
    }, 20_000);
});
