import { describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";
import { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
import { RequestLoggingMiddleware } from "#voltis/modules/Logging/Middleware/RequestLoggingMiddleware";
import { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";
import { KeepAliveConnection } from "#voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import type { RawHttpResponse } from "#voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";
import { LogFileReader } from "../Support/LogFileReader";

/**
 * Request-body size enforcement at the transport edge, over a real socket.
 *
 * The composed lifecycle app sets `http.maxBodySize` to 1024 bytes with no
 * route override, so the transport ceiling forwarded to `Bun.serve`'s
 * `maxRequestBodySize` is that limit plus the server's fixed 4 MiB margin.
 * A body between the limit and the ceiling is the framework's to answer,
 * with its negotiated 413; Bun answers anything beyond the ceiling itself,
 * with a bare 413. These tests pin both sides of that boundary for declared
 * and chunked bodies, and that a body Bun cuts off unwinds as the client
 * error it is rather than being logged as a server failure.
 */

// The fixture's 1 KiB limit plus the server's transport-ceiling margin.
const TRANSPORT_CEILING_BYTES = 1024 + ByteSize.mebibytes(4);

type ErrorEnvelope = {
    readonly code: string;
    readonly message: string;
};

// A body with no Content-Length: Bun's fetch sends a ReadableStream body
// chunked, the shape only the body-read layer and the transport ceiling can
// measure.
function chunkedBody(totalBytes: number): ReadableStream<Uint8Array>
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

            const nextChunkBytes = Math.min(chunkBytes, totalBytes - sentBytes);
            controller.enqueue(new Uint8Array(nextChunkBytes).fill(0x78));
            sentBytes += nextChunkBytes;
        },
    });
}

/** Logs each request, as the starter's `bootstrap/HttpKernel.ts` does. */
class RequestLogHttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware = [RequestLoggingMiddleware];
}

// The lifecycle app with its requests logged and its log written to a file,
// so a test can read back what the framework recorded while serving one.
async function serveLifecycleAppWithFileLog(): Promise<{ readonly featureApp: FeatureApp; readonly logFilePath: string }>
{
    const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
        ...LifecycleAppFixture.overrides(),
        "config/logging.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "logging-file-json.ts"),
        },
    });

    return {
        featureApp: await FeatureApp.serve(applicationRoot, { kernels: { http: new RequestLogHttpKernel() } }),
        logFilePath: joinPath(applicationRoot, "storage/logs/app.log"),
    };
}

// POST /echo as a bare head declaring `declaredBytes` of body that is never
// sent, read back raw — the server's answer to the declared size alone.
async function declaredBodyResponse(featureApp: FeatureApp, declaredBytes: number): Promise<RawHttpResponse>
{
    const connection = await KeepAliveConnection.open(Number(new URL(featureApp.baseUrl).port));

    try
    {
        connection.sendRequestHead("POST", "/echo", [
            ["Content-Type", "application/json"],
            ["Accept", "application/json"],
            ["Content-Length", String(declaredBytes)],
        ]);

        return await connection.readNextResponse();
    }
    finally
    {
        connection.close();
    }
}

describe("HTTP request body size limit (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a POST body comfortably under the 1024-byte cap reaches the handler and round-trips with 200", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const payload = { note: "a".repeat(100) };
        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(payload);
    });

    test("a declared body just over the cap gets the framework's negotiated 413 — the ceiling's margin leaves it to Voltis", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: "x".repeat(1100),
        });

        expect(response.status).toBe(413);

        // The kernel's Content-Length pre-check answered: the negotiated
        // envelope and its "declared" message, never Bun's bare 413.
        const envelope = await response.json() as ErrorEnvelope;
        expect(envelope.code).toBe("payload_too_large");
        expect(envelope.message).toContain("The declared request body size of 1100 bytes exceeds the 1024-byte limit");
    });

    test("a declared body exactly at the transport ceiling is still the framework's to answer — Bun's bound is inclusive", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        // Both sides of the ceiling answer the declared size alone, before
        // any body byte, so the requests here are heads with no body:
        // uploading megabytes into a connection whose server has already
        // answered can stall on the socket buffers, and would only prove
        // the client's upload handling.
        const response = await declaredBodyResponse(featureApp, TRANSPORT_CEILING_BYTES);

        expect(response.statusLine).toBe("HTTP/1.1 413 Payload Too Large");

        const envelope = JSON.parse(response.body) as ErrorEnvelope;
        expect(envelope.code).toBe("payload_too_large");
        expect(envelope.message).toContain(`The declared request body size of ${TRANSPORT_CEILING_BYTES} bytes`);
    });

    test("a declared body one byte past the transport ceiling is refused by Bun with a bare 413, before the framework runs", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await declaredBodyResponse(featureApp, TRANSPORT_CEILING_BYTES + 1);

        // The transport ceiling answers with a bare 413 and closes: no body
        // and no Content-Type. The framework's own negotiated 413 would carry
        // a JSON envelope and a Content-Type header — their absence is the
        // signal that Bun stopped the request before Voltis saw it.
        expect(response.statusLine).toMatch(/^HTTP\/1\.1 413 /);
        expect(response.body).toBe("");
        expect(response.headerBlock.toLowerCase()).not.toContain("content-type");
    });

    test("a chunked body just over the cap is rejected at the body read with the framework's negotiated 413", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", Connection: "close" },
            body: chunkedBody(2048),
        });

        expect(response.status).toBe(413);

        // The body-read layer's message, carrying the ACTUAL byte count —
        // the only layer that can measure a body with no Content-Length.
        const envelope = await response.json() as ErrorEnvelope;
        expect(envelope.code).toBe("payload_too_large");
        expect(envelope.message).toContain("The request body of 2048 bytes exceeds the 1024-byte limit");
    });

    test("a chunked body past the transport ceiling gets Bun's bare 413, and the cut-off read unwinds as a client error — never an error-level 500, nor a client that disconnected", async () => {
        const { featureApp, logFilePath } = await serveLifecycleAppWithFileLog();

        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", Connection: "close" },
            body: chunkedBody(TRANSPORT_CEILING_BYTES + ByteSize.mebibytes(1)),
        });

        expect(response.status).toBe(413);
        expect(await response.text()).toBe("");

        // The app keeps serving after the cut-off.
        const followUp = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ served: true }),
        });
        expect(followUp.status).toBe(200);

        // Regression: the buffered read's rejection once escaped unmapped,
        // so the kernel took it for an unhandled error and logged an
        // error-level "Unhandled exception" for a 500 nobody received.
        // Mapped to PayloadTooLargeException it is a 4xx, which the default
        // handler never logs.
        const entries = await LogFileReader.entriesThrough(
            logFilePath,
            "the follow-up request",
            (entry) => entry.context["status"] === 200
        );
        const errorLevelEntries = entries.filter(function(entry) {
            return entry.level === "error" || entry.level === "fatal";
        });

        expect(errorLevelEntries).toEqual([]);

        // Bun aborts the native signal for the cut-off as it does for a
        // disconnect. The request log must still tell the two apart.
        const cutOffRecord = entries.find((entry) => entry.context["path"] === "/echo");

        expect(cutOffRecord?.level).toBe("warn");
        expect(cutOffRecord?.context["status"]).toBe(413);
        expect(cutOffRecord?.context["clientDisconnected"]).toBeUndefined();
    });
});
