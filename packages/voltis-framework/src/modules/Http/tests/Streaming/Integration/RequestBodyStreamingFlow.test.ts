import { describe, expect, test } from "bun:test";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import {
    createJsonRequestContext,
    createRequestContext,
} from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import {
    installCapturingLogger,
    flushTestLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The streamed request body through the full HTTP kernel: a route consumes
 * `context.request.bodyStream()` while `HttpKernel.handle()` owns routing,
 * the body-limit arming, exception rendering, and finalisation. These tests
 * pin the assembled contracts — the kernel-armed per-route cap reaching the
 * stream as a negotiated 413, a consumption-mode conflict failing loud as a
 * 500, and a mid-consumption disconnect unwinding through the kernel's
 * quiet-abort suppression.
 *
 * Reader mechanics (chunk relay, tallying, normalisation shapes) are
 * unit-tier concerns owned by RequestBodyStream.test.ts and are not
 * re-tested here.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// A pull-per-read stream body of the given text chunks — the shape of a
// chunked-transfer upload arriving over the wire.
function chunkedBody(chunks: readonly string[]): ReadableStream<Uint8Array>
{
    let index = 0;

    return new ReadableStream<Uint8Array>(
        {
            pull: function(controller): void
            {
                if (index >= chunks.length)
                {
                    controller.close();
                    return;
                }

                controller.enqueue(encoder.encode(chunks[index] as string));
                index += 1;
            },
        },
        { highWaterMark: 0 }
    );
}

// A stream body that delivers one chunk and then dies — the shape of a
// client that disconnected mid-upload.
function disconnectingBody(): ReadableStream<Uint8Array>
{
    let delivered = false;

    return new ReadableStream<Uint8Array>(
        {
            pull: function(controller): void
            {
                if (delivered === false)
                {
                    controller.enqueue(encoder.encode("first"));
                    delivered = true;
                    return;
                }

                controller.error(new Error("socket vanished"));
            },
        },
        { highWaterMark: 0 }
    );
}

describe("Streamed request bodies through the HTTP kernel (integration)", () =>
{
    test("a route consumes a multi-chunk streamed body and responds with what it read — chunk boundaries preserved through dispatch", async () =>
    {
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.post("/upload", async (context) =>
        {
            const received: string[] = [];

            for await (const chunk of context.request.bodyStream())
            {
                received.push(decoder.decode(chunk));
            }

            return context.response.json({ chunks: received });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(
            createRequestContext("/upload", { method: "POST", body: chunkedBody(["part-one-", "part-two"]) })
        );

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ chunks: ["part-one-", "part-two"] });
    });

    test("the route's .maxBodySize(...) reaches the stream: an oversized chunked body renders the negotiated 413 mid-consumption, the handler never completes, and nothing logs at error level", async () =>
    {
        const { transport, restore } = installCapturingLogger();

        try
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());
            let handlerCompleted = false;
            let observedBytes = 0;

            router.post("/upload", async (context) =>
            {
                const bodyStream = context.request.bodyStream();

                for await (const discardedChunk of bodyStream)
                {
                    void discardedChunk;
                    observedBytes = bodyStream.bytesRead;
                }

                handlerCompleted = true;
                return context.response.json({ ok: true });
            }).maxBodySize(1024);
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/upload", {
                method: "POST",
                body: chunkedBody(["a".repeat(800), "b".repeat(800)]),
            }));

            expect(response.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);

            const payload = await response.json() as { code: string; message: string };
            expect(payload.code).toBe("payload_too_large");
            // Pin WHICH cap layer fired: the streamed per-chunk tally's
            // message, not the Content-Length pre-check's ("declared") and
            // not the buffered read layer's ("The request body of N bytes").
            expect(payload.message).toContain("The streamed request body exceeded the 1024-byte limit");

            expect(handlerCompleted).toBe(false);
            // Memory-bound pin: the handler saw at most the bytes under the
            // cap — the overrunning chunk was rejected, never delivered.
            expect(observedBytes).toBeLessThanOrEqual(1024);

            await flushTestLogger();
            // A 413 is a client error the default handler deliberately does
            // not report — an error-level entry here would page on noise.
            expect(transport.records().filter(function(record) { return record.level === LogLevel.ERROR; })).toHaveLength(0);
        }
        finally
        {
            restore();
        }
    });

    test("with no route override the global http.maxBodySize caps the stream the same way", async () =>
    {
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            globalMaxBodySize: 1024,
        });

        router.post("/upload", async (context) =>
        {
            for await (const discardedChunk of context.request.bodyStream()) { void discardedChunk; }
            return context.response.json({ ok: true });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createJsonRequestContext("/upload", {
            method: "POST",
            body: chunkedBody(["a".repeat(2048)]),
        }));

        expect(response.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
        expect(((await response.json()) as { message: string }).message).toContain("exceeded the 1024-byte limit");
    });

    test("a consumption-mode conflict inside a handler is a LOUD failure — the negotiated 500 renders and the error is reported at error level", async () =>
    {
        const { transport, restore } = installCapturingLogger();

        try
        {
            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.post("/conflicted", async (context) =>
            {
                await context.request.json();
                // Crossing consumption modes is a programmer error — the
                // typed throw must unwind to the default 500 path, never be
                // quietly absorbed.
                context.request.bodyStream();
                return context.response.json({ unreachable: true });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createJsonRequestContext("/conflicted", {
                method: "POST",
                body: "{\"a\":1}",
            }));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(((await response.json()) as { code: string }).code).toBe("internal_server_error");

            await flushTestLogger();
            const errorRecords = transport.records().filter(function(record) { return record.level === LogLevel.ERROR; });
            expect(errorRecords.length).toBeGreaterThanOrEqual(1);
            // Pin WHICH failure produced the 500: the buffered->streamed mode
            // conflict specifically, not some other unhandled throw between
            // json() and here. The generic 500 response body carries no cause,
            // so the reported error message is the only discriminating signal —
            // only RequestBodyAlreadyBufferedError names the buffered-accessor
            // claim, so a regression that stopped the conflict throwing (or
            // threw something else) can no longer pass this case green.
            expect(errorRecords.some(function(record)
            {
                return String(record.context["error"]).includes("already been read through a buffered accessor");
            })).toBe(true);
        }
        finally
        {
            restore();
        }
    });

    test("a mid-consumption disconnect unwinds through the kernel's quiet-abort suppression — debug entry, empty 500, no error-level record", async () =>
    {
        const { transport, restore } = installCapturingLogger();

        try
        {
            log().setLevel(LogLevel.DEBUG);

            const router = new Router();
            const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

            router.post("/upload", async (context) =>
            {
                for await (const discardedChunk of context.request.bodyStream()) { void discardedChunk; }
                return context.response.json({ unreachable: true });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/upload", {
                method: "POST",
                body: disconnectingBody(),
            }));

            // Nobody receives this response — the socket is gone. The kernel
            // still finalises a minimal empty 500 for the transport layer.
            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(await response.text()).toBe("");

            await flushTestLogger();

            const quietAbortRecords = transport.records().filter(function(record)
            {
                return record.level === LogLevel.DEBUG
                    && record.message.includes("Client disconnected mid-request");
            });
            expect(quietAbortRecords).toHaveLength(1);
            expect(transport.records().filter(function(record) { return record.level === LogLevel.ERROR; })).toHaveLength(0);
        }
        finally
        {
            restore();
        }
    });

    test("a bodiless request can open the stream — the route reads zero bytes and responds normally", async () =>
    {
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.get("/drain", async (context) =>
        {
            const bodyStream = context.request.bodyStream();

            for await (const discardedChunk of bodyStream) { void discardedChunk; }

            return context.response.json({ receivedBytes: bodyStream.bytesRead });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/drain", { method: "GET" }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ receivedBytes: 0 });
    });

    test("an armed-but-unconsumed stream leaves the response path untouched — the handler's buffered JSON still round-trips", async () =>
    {
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.post("/open-only", (context) =>
        {
            context.request.bodyStream();
            return context.response.json({ opened: true });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/open-only", {
            method: "POST",
            body: chunkedBody(["never-read"]),
        }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ opened: true });
    });

    test("the buffered path is untouched on an app with streaming routes — an ordinary json() route round-trips exactly as before", async () =>
    {
        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.post("/upload", async (context) =>
        {
            for await (const discardedChunk of context.request.bodyStream()) { void discardedChunk; }
            return context.response.json({ streamed: true });
        });
        router.post("/items", async (context) =>
        {
            return context.response.json({ received: await context.request.json() });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/items", {
            method: "POST",
            body: "{\"name\":\"buffered\"}",
            headers: { "Content-Type": "application/json" },
        }));

        expect(response.status).toBe(HttpStatus.OK);
        expect(await response.json()).toEqual({ received: { name: "buffered" } });
    });

    test("PayloadTooLargeException from the stream is the same exception family the buffered cap throws — one taxonomy for both paths", () =>
    {
        // Contract pin, not behaviour: userland handlers registered for
        // PayloadTooLargeException catch BOTH cap layers, so the streamed
        // path must never fork a parallel error type.
        const streamedFailure = new PayloadTooLargeException("The streamed request body exceeded the 8-byte limit for this route after 9 bytes.");

        expect(streamedFailure.statusCode).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
        expect(streamedFailure.code).toBe("payload_too_large");
    });
});
