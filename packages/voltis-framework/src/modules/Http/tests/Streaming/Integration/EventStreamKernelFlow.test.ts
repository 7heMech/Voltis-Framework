import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { createRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import {
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Server-sent events through the full HTTP kernel: a route arms
 * `context.response.eventStream()`, the kernel finalises the response, and
 * the returned native `Response` body carries WHATWG event-stream frames.
 * These tests reassemble frames off the real reader — the SSE preset
 * headers, multi-event framing, the mid-stream failure contract (the
 * reader REJECTS; truncation is detectable, never stamped complete), and
 * the `Last-Event-ID` → `request.lastEventId()` resume flow.
 *
 * Serialisation variants and heartbeat mechanics are unit-tier concerns;
 * heartbeats are disabled (`heartbeatIntervalMs: 0`) throughout so the
 * flows stay deterministic.
 */

// Splits a fully-read SSE body into its frames: each frame is terminated by
// a blank line, so the split drops the trailing empty segment(s).
function parseSseFrames(rawBody: string): string[]
{
    return rawBody.split("\n\n").filter((frame) => frame.length > 0);
}

function createBrokeredContext(path: string, broker: RequestAbortBroker): Context
{
    return testContext(new Request(`https://voltis.test${path}`, { method: "GET" }), { abortBroker: broker });
}

describe("Server-sent events through the HTTP kernel (integration)", () =>
{
    test("a full SSE route delivers the preset headers and multiple parseable event frames (event, id, and data fields intact)", async () =>
    {
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.get("/ticker", (context) =>
        {
            return context.response.eventStream(async (stream) =>
            {
                await stream.send("connected");
                await stream.send({ price: 101 }, { event: "tick", id: "1" });
                await stream.send({ price: 102 }, { event: "tick", id: "2" });
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/ticker", { method: "GET" }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
        expect(response.headers.get("Cache-Control")).toBe("private, no-cache, no-transform");
        expect(response.headers.get("X-Accel-Buffering")).toBe("no");
        // No Content-Length on the finalised SSE Response — a stale length
        // would contradict the chunked stream framing.
        expect(response.headers.get("Content-Length")).toBeNull();

        const frames = parseSseFrames(await response.text());

        expect(frames).toEqual([
            "data: connected",
            "event: tick\nid: 1\ndata: {\"price\":101}",
            "event: tick\nid: 2\ndata: {\"price\":102}",
        ]);
    });

    test("a producer error after the first event rejects the body reader (never a clean done) and writes one engine error-level log entry", async () =>
    {
        const broker = RequestAbortBroker.standalone();
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.get("/flaky", (context) =>
        {
            return context.response.eventStream(async (stream) =>
            {
                await stream.send("first", { id: "1" });
                throw new Error("Producer exploded mid-stream.");
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(createTestServiceContainer());

        const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

        try
        {
            const response = await httpKernel.handle(createBrokeredContext("/flaky", broker));

            const reader = response.body!.getReader();
            const decoder = new TextDecoder();
            let received = "";

            // The first event arrives intact before the failure. Safety-capped
            // so a broken stream fails the test instead of hanging it.
            for (let readCount = 0; readCount < 16 && received.includes("id: 1\ndata: first\n\n") === false; readCount += 1)
            {
                const { done, value } = await reader.read();

                expect(done).toBe(false);

                if (value !== undefined)
                {
                    received += decoder.decode(value, { stream: true });
                }
            }

            expect(received).toContain("id: 1\ndata: first\n\n");

            // Truncation must be detectable: the stream is ERRORED, so the next
            // read rejects with the producer's error — it never resolves done.
            await expect(reader.read()).rejects.toThrow("Producer exploded mid-stream.");

            await flushTestLogger();

            // The engine is the single reporter for a mid-stream failure —
            // exactly one error-level HTTP entry naming the committed-headers
            // truncation, and no other HTTP-channel record.
            const engineRecords = capturingTransport.records().filter(
                (record) => record.message.includes("Streamed response producer failed after headers were sent")
            );
            expect(engineRecords).toHaveLength(1);
            expect(engineRecords[0]!.level).toBe(LogLevel.ERROR);
            expect(engineRecords[0]!.channel).toBe("HTTP");

            const httpRecords = capturingTransport.records().filter((record) => record.channel === "HTTP");
            expect(httpRecords).toHaveLength(1);

            // A producer bug is not a client disconnect — the request's
            // composite signal must not have been aborted.
            expect(broker.isAborted).toBe(false);
        }
        finally
        {
            restoreLogger();
        }
    });

    test("request.lastEventId() surfaces the Last-Event-ID request header in the handler and drives a resume: only events after the client's last id are re-sent", async () =>
    {
        const observedLastEventIds: Array<string | null> = [];

        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.get("/feed", (context) =>
        {
            return context.response.eventStream(async (stream) =>
            {
                const lastEventId = context.request.lastEventId();
                observedLastEventIds.push(lastEventId);

                const allEvents = [
                    { id: "1", payload: "alpha" },
                    { id: "2", payload: "beta" },
                    { id: "3", payload: "gamma" },
                ];

                const resumeFromIndex = lastEventId === null
                    ? 0
                    : allEvents.findIndex((event) => event.id === lastEventId) + 1;

                for (const event of allEvents.slice(resumeFromIndex))
                {
                    await stream.send(event.payload, { id: event.id });
                }
            }, { heartbeatIntervalMs: 0 });
        });
        router.compile(createTestServiceContainer());

        // A fresh connection sends no Last-Event-ID: the full history flows.
        const freshResponse = await httpKernel.handle(createRequestContext("/feed", { method: "GET" }));

        expect(parseSseFrames(await freshResponse.text())).toEqual([
            "id: 1\ndata: alpha",
            "id: 2\ndata: beta",
            "id: 3\ndata: gamma",
        ]);

        // A reconnecting EventSource echoes the last id it saw — the handler
        // resumes from there instead of replaying everything.
        const resumedResponse = await httpKernel.handle(createRequestContext("/feed", {
            method: "GET",
            headers: { "Last-Event-ID": "2" },
        }));

        expect(parseSseFrames(await resumedResponse.text())).toEqual([
            "id: 3\ndata: gamma",
        ]);

        expect(observedLastEventIds).toEqual([null, "2"]);
    });
});
