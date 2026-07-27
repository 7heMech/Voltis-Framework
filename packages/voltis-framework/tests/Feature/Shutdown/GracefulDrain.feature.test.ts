import { describe, expect, test } from "bun:test";
import type { Socket } from "bun";
import type { ShutdownObserver, ShutdownReport, ShutdownStepRecord } from "@voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { DrainProbeStore } from "../fixtures/shutdown-app/modules/Drain/Application/Services/DrainProbeStore";
import { HandlerHoldGate } from "../fixtures/shutdown-app-short-drain/modules/Hold/Application/Services/HandlerHoldGate";
import { HoldProbeStore } from "../fixtures/shutdown-app-short-drain/modules/Hold/Application/Services/HoldProbeStore";

/**
 * Graceful shutdown as a client experiences it: a real app, bound to a real
 * ephemeral port, drained while genuine traffic is still on the wire.
 *
 * Two fixtures back the suite. `shutdown-app` configures a generous 5s shared
 * drain window and serves the three shapes of traffic a drain has to handle —
 * an instant buffered response, a slow-but-finite request, and an open
 * server-sent event stream. `shutdown-app-short-drain` configures a 250ms
 * window and serves a request that neither finishes nor unwinds when aborted,
 * which is the only way to reach the deadline path.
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
// it. (On Bun 1.3.14 an errored chunked body still terminates cleanly from the
// client's side, so the frame — not the termination mode — is the signal.)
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

/**
 * A progress observer used purely as a synchronisation point. The first
 * `drainProgress` tick is emitted only after the server has flipped into its
 * draining state and closed the listener, so awaiting it is the deterministic
 * way to say "the refusal guard is live now" — no sleeping and guessing.
 */
class DrainProgressWatcher implements ShutdownObserver
{
    private readonly firstDrainPoll: Promise<void>;
    private resolveFirstDrainPoll: (() => void) | null = null;

    public constructor()
    {
        this.firstDrainPoll = new Promise<void>((resolve) =>
        {
            this.resolveFirstDrainPoll = resolve;
        });
    }

    public get whenDrainPollingBegan(): Promise<void>
    {
        return this.firstDrainPoll;
    }

    public shutdownStarted(): void
    {
        // Nothing to observe at the start of the sequence.
    }

    public drainProgress(_pendingRequests: number): void
    {
        this.resolveFirstDrainPoll?.();
        this.resolveFirstDrainPoll = null;
    }

    public stepFinished(_record: ShutdownStepRecord): void
    {
        // Step records are asserted from the returned report instead.
    }

    public shutdownFinished(_report: ShutdownReport): void
    {
        // The final report is asserted from the resolved shutdown() promise.
    }

    public forcedExit(_signalName: string): void
    {
        // Forced exits are process-level behaviour, out of scope for this suite.
    }
}

type RawHttpResponse = {
    readonly statusLine: string;
    readonly headerBlock: string;
    readonly body: string;
};

/**
 * A raw TCP keep-alive connection that speaks HTTP/1.1 by hand.
 *
 * `fetch` cannot exercise the draining guard: it opens a fresh connection per
 * call, and a fresh connection is refused at the TCP level once the listener
 * has closed — which never reaches the fetch closure at all. Only a request
 * arriving on an ALREADY-ESTABLISHED connection is still delivered to it
 * (Bun 1.3.14), which is exactly the case the 503 guard exists for.
 */
class KeepAliveConnection
{
    private static readonly RESPONSE_TIMEOUT_MS: number = 3_000;

    private readonly port: number;
    private socket: Socket<undefined> | null = null;
    private bufferedText: string = "";
    private connectionFailure: Error | null = null;
    private wakeReader: (() => void) | null = null;

    private constructor(port: number)
    {
        this.port = port;
    }

    public static async open(port: number): Promise<KeepAliveConnection>
    {
        const connection = new KeepAliveConnection(port);

        connection.socket = await Bun.connect({
            hostname: "127.0.0.1",
            port: port,
            socket: {
                data: function(_socket, chunk: Buffer): void
                {
                    connection.acceptBytes(chunk);
                },
                error: function(_socket, socketError: Error): void
                {
                    connection.acceptFailure(socketError);
                },
            },
        });

        return connection;
    }

    public sendGetRequest(path: string): void
    {
        this.requireSocket().write(
            `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${this.port}\r\nConnection: keep-alive\r\n\r\n`
        );
    }

    public async readNextResponse(): Promise<RawHttpResponse>
    {
        const deadline = performance.now() + KeepAliveConnection.RESPONSE_TIMEOUT_MS;

        for (;;)
        {
            const framed = this.splitFramedResponse();

            if (framed !== null)
            {
                this.bufferedText = framed.remainder;

                return framed.response;
            }

            if (this.connectionFailure !== null)
            {
                throw new Error(
                    `The keep-alive connection failed before a complete response arrived: ${this.connectionFailure}`
                );
            }

            if (performance.now() > deadline)
            {
                throw new Error(
                    `Timed out waiting for a complete response. Buffered: ${JSON.stringify(this.bufferedText)}`
                );
            }

            await new Promise<void>((resolve) =>
            {
                this.wakeReader = resolve;
                setTimeout(resolve, 10);
            });
        }
    }

    public close(): void
    {
        this.socket?.end();
    }

    private acceptBytes(chunk: Buffer): void
    {
        this.bufferedText += chunk.toString("utf-8");
        this.wakeReader?.();
    }

    private acceptFailure(socketError: Error): void
    {
        // Surfaced by readNextResponse rather than swallowed — a connection
        // that dies mid-test must fail the test loudly, not time out with an
        // unexplained empty buffer.
        this.connectionFailure = socketError;
        this.wakeReader?.();
    }

    private requireSocket(): Socket<undefined>
    {
        if (this.socket === null)
        {
            throw new Error("The keep-alive connection has not been opened yet.");
        }

        return this.socket;
    }

    /**
     * Split one complete HTTP/1.1 response off the front of the buffered bytes,
     * or return null while it is still incomplete. Content-Length framing is
     * enough here: every response this suite reads over a raw socket is a small
     * buffered body.
     */
    private splitFramedResponse(): { readonly response: RawHttpResponse; readonly remainder: string } | null
    {
        const headerBlockEnd = this.bufferedText.indexOf("\r\n\r\n");

        if (headerBlockEnd === -1)
        {
            return null;
        }

        const head = this.bufferedText.slice(0, headerBlockEnd);
        const contentLengthMatch = /\r\ncontent-length:\s*(\d+)/i.exec(`\r\n${head}`);
        const contentLength = contentLengthMatch === null ? 0 : Number(contentLengthMatch[1]);
        const bodyStart = headerBlockEnd + 4;

        if (this.bufferedText.length - bodyStart < contentLength)
        {
            return null;
        }

        const [statusLine, ...headerLines] = head.split("\r\n");

        return {
            response: {
                statusLine: statusLine ?? "",
                headerBlock: headerLines.join("\r\n"),
                body: this.bufferedText.slice(bodyStart, bodyStart + contentLength),
            },
            remainder: this.bufferedText.slice(bodyStart + contentLength),
        };
    }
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

    test("a slow request that is mid-flight when shutdown begins still receives its complete 200 response, and the drain waits for it", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app");
        const probeKey = uniqueProbeKey("slow");

        const inFlightRequest = featureApp.fetch(`/slow?key=${probeKey}&ms=300`);

        // Shutdown must begin while the handler is genuinely running — not
        // before it is dispatched, which would prove nothing about draining.
        await waitUntilTrue(
            "the /slow handler to enter",
            () => DrainProbeStore.snapshot(probeKey).handlerEntered,
            2_000
        );

        const shutdownRun = featureApp.app.shutdown();

        const response = await inFlightRequest;
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ completed: true, key: probeKey });

        const report = await shutdownRun;
        expect(report.outcome).toBe("clean");

        const drainStep = httpDrainStep(report);
        expect(drainStep.outcome).toBe("completed");

        // The drain genuinely waited for the request rather than resolving as
        // soon as the listener closed — the handler still had ~300ms to run.
        expect(drainStep.durationMs).toBeGreaterThanOrEqual(150);

        const probeSnapshot = DrainProbeStore.snapshot(probeKey);
        expect(probeSnapshot.handlerCompleted).toBe(true);

        // Pins WHICH path produced the 200: the request finished on its own
        // inside the window. Had it been terminated at the deadline instead,
        // its signal would carry the server-shutdown abort reason.
        expect(probeSnapshot.abortReasonMessages).toEqual([]);
    }, 15_000);

    test("the drain waits for every in-flight request, not just the first to finish — the slowest of several still receives its complete response", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app");
        const quickKey = uniqueProbeKey("quick");
        const slowestKey = uniqueProbeKey("slowest");

        const quickRequest = featureApp.fetch(`/slow?key=${quickKey}&ms=80`);
        const slowestRequest = featureApp.fetch(`/slow?key=${slowestKey}&ms=600`);

        await waitUntilTrue(
            "both /slow handlers to enter",
            () => DrainProbeStore.snapshot(quickKey).handlerEntered
                && DrainProbeStore.snapshot(slowestKey).handlerEntered,
            2_000
        );

        const shutdownRun = featureApp.app.shutdown();
        const [quickResponse, slowestResponse] = await Promise.all([quickRequest, slowestRequest]);

        expect(quickResponse.status).toBe(200);
        expect(slowestResponse.status).toBe(200);
        expect(await quickResponse.json()).toEqual({ completed: true, key: quickKey });
        expect(await slowestResponse.json()).toEqual({ completed: true, key: slowestKey });

        const report = await shutdownRun;
        expect(report.outcome).toBe("clean");

        // The drain did not stop at the first request to finish: it was still
        // open ~600ms later when the slowest one completed.
        expect(httpDrainStep(report).durationMs).toBeGreaterThanOrEqual(400);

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

    test("an open event stream does not hold the drain open — shutdown resolves in a fraction of the configured drain budget", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app");
        const probeKey = uniqueProbeKey("sse-nonblocking");

        const response = await featureApp.fetch(`/sse/live?key=${probeKey}`);
        const collector = new EventStreamCollector(response);
        await collector.waitForText("id: live-1", 2_000);

        const startedAt = performance.now();
        const report = await featureApp.app.shutdown();
        const elapsedMs = performance.now() - startedAt;

        expect(report.outcome).toBe("clean");

        // Regression guard for the deploy-hangs-forever class of bug: an event
        // stream never ends on its own, so a drain that did not end it
        // proactively would sit out the fixture's whole 5s window (plus the
        // post-deadline force grace) before this call could resolve.
        expect(elapsedMs).toBeLessThan(2_000);
        expect(httpDrainStep(report).durationMs).toBeLessThan(2_000);

        await collector.cancel();
    }, 15_000);

    test("a request arriving on an already-established keep-alive connection during the drain is refused with 503 + Connection: close, and nothing is served once the sequence has finished", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app");
        const connection = await KeepAliveConnection.open(featureApp.app.serverPort);

        try
        {
            connection.sendGetRequest("/health");
            const beforeDrain = await connection.readNextResponse();
            expect(beforeDrain.statusLine).toContain("200");
            expect(beforeDrain.body).toContain("\"ok\":true");

            // Hold the drain open with a real in-flight request, so the second
            // request on the kept-alive connection lands mid-drain.
            const probeKey = uniqueProbeKey("guard");
            const inFlightRequest = featureApp.fetch(`/slow?key=${probeKey}&ms=600`);
            await waitUntilTrue(
                "the /slow handler to enter",
                () => DrainProbeStore.snapshot(probeKey).handlerEntered,
                2_000
            );

            const drainWatcher = new DrainProgressWatcher();
            featureApp.app.onShutdownProgress(drainWatcher);

            const shutdownRun = featureApp.app.shutdown();

            // Wait for the drain's first progress tick, which the sequence only
            // emits once the server is draining and the listener is closed.
            await drainWatcher.whenDrainPollingBegan;

            // The listener is closed by now, yet Bun still delivers requests on
            // the established connection — which is precisely why the framework
            // guards the fetch closure rather than trusting the closed socket.
            connection.sendGetRequest("/health");
            const duringDrain = await connection.readNextResponse();

            expect(duringDrain.statusLine).toContain("503");

            const lowercasedHeaders = duringDrain.headerBlock.toLowerCase();
            expect(lowercasedHeaders).toContain("connection: close");
            expect(lowercasedHeaders).toContain("retry-after: 1");

            // The already-accepted request is untouched by the refusal path.
            expect((await inFlightRequest).status).toBe(200);
            expect(DrainProbeStore.snapshot(probeKey).handlerCompleted).toBe(true);

            await shutdownRun;

            // Once the sequence has finished, no client is served at all. Which
            // way a request fails is the transport's business — a pooled
            // connection still reaches the guard and is refused, a fresh one is
            // rejected before it gets there — so both are admissible, and being
            // SERVED is not.
            const afterShutdownOutcome = await featureApp.fetch("/health").then(
                (response) => `status:${response.status}`,
                () => "connection-refused"
            );

            expect(["status:503", "connection-refused"]).toContain(afterShutdownOutcome);
        }
        finally
        {
            connection.close();
        }
    }, 15_000);

    test("a request that neither finishes nor unwinds is abandoned at the configured httpDrainTimeoutMs: shutdown still resolves, and the request's signal carries the server-shutdown abort reason", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app-short-drain");
        const probeKey = uniqueProbeKey("hold");

        const healthResponse = await featureApp.fetch("/health");
        expect(healthResponse.status).toBe(200);

        const heldRequest = featureApp.fetch(`/hold?key=${probeKey}`);

        // The held request's own fate is deliberately not asserted: whether the
        // client sees a connection error or a very late response depends on the
        // transport, while the contract under test is that the SERVER stops
        // waiting. Both outcomes are observed here purely so the promise is
        // never left unhandled.
        const heldRequestOutcome = heldRequest.then(() => "responded" as const, () => "failed" as const);

        try
        {
            await waitUntilTrue(
                "the /hold handler to enter",
                () => HoldProbeStore.snapshot(probeKey).handlerEntered,
                2_000
            );

            const startedAt = performance.now();
            const report = await featureApp.app.shutdown();
            const elapsedMs = performance.now() - startedAt;

            // An expired drain is a bounded outcome, not a failure: the step
            // completed, and the sequence stays clean.
            expect(report.outcome).toBe("clean");
            expect(httpDrainStep(report).outcome).toBe("completed");

            // It waited out the configured 250ms window before giving up...
            expect(httpDrainStep(report).durationMs).toBeGreaterThanOrEqual(250);

            // ...and then abandoned the request instead of hanging on it — the
            // whole sequence is over long before the 30s overall watchdog.
            expect(elapsedMs).toBeLessThan(5_000);

            const probeSnapshot = HoldProbeStore.snapshot(probeKey);
            expect(probeSnapshot.handlerCompleted).toBe(false);

            // Pins the deadline fan-out as the cause: the drain aborted the
            // request's signal with the server-shutdown reason. A client
            // disconnect or heartbeat failure would read differently.
            expect(probeSnapshot.abortReasonMessages).toEqual([SERVER_SHUTDOWN_ABORT_MESSAGE]);
        }
        finally
        {
            HandlerHoldGate.release(probeKey);
            await Promise.race([heldRequestOutcome, Bun.sleep(2_000)]);
        }
    }, 15_000);

    test("two concurrent shutdown() calls coalesce onto one drain — both callers receive the identical report and the in-flight request is unaffected", async () => {
        const featureApp = await FeatureApp.serve("shutdown-app");
        const probeKey = uniqueProbeKey("coalesce");

        const inFlightRequest = featureApp.fetch(`/slow?key=${probeKey}&ms=300`);
        await waitUntilTrue(
            "the /slow handler to enter",
            () => DrainProbeStore.snapshot(probeKey).handlerEntered,
            2_000
        );

        const firstRun = featureApp.app.shutdown();
        const secondRun = featureApp.app.shutdown();

        const [firstReport, secondReport] = await Promise.all([firstRun, secondRun]);

        // One sequence, not two: identity equality is the signal — a second
        // sequence would produce its own report object.
        expect(secondReport).toBe(firstReport);
        expect(firstReport.steps.filter((stepRecord) => stepRecord.step === "http-drain")).toHaveLength(1);
        expect(firstReport.outcome).toBe("clean");

        // A repeat call must not terminate work the first drain was nursing.
        expect((await inFlightRequest).status).toBe(200);
        expect(DrainProbeStore.snapshot(probeKey).handlerCompleted).toBe(true);
        expect(DrainProbeStore.snapshot(probeKey).abortReasonMessages).toEqual([]);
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
