import { describe, expect, test } from "bun:test";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The happy raw-streaming path through the full HTTP kernel: a route arms
 * `context.response.stream()`, `HttpKernel.handle()` finalises the
 * response, and the returned native `Response` carries a live streamed
 * body. These tests pin the assembled ordering contract — status and
 * headers (cookies, after-middleware writes, the Date stamp) settle at
 * finalisation while the LAZY producer has not yet run, and the body then
 * flows incrementally off the real reader.
 *
 * Engine mechanics (backpressure timing, writer errors, serialisation
 * variants) are unit-tier concerns and are not re-tested here. SSE kernel
 * flows are owned by EventStreamKernelFlow.test.ts — this file keeps raw
 * `stream()` flows only.
 */

type Deferred = {
    readonly promise: Promise<void>;
    readonly resolve: () => void;
};

function createDeferred(): Deferred
{
    let resolve!: () => void;

    const promise = new Promise<void>((promiseResolve) =>
    {
        resolve = promiseResolve;
    });

    return { promise: promise, resolve: resolve };
}

// After-middleware (code after `await next()`) writing a header onto the
// finalised response — possible on a streamed response precisely because
// headers settle before the lazy body flows.
class ResponseStampAfterMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.setHeader("X-After-Middleware", "ran");
        return response;
    }
}

// Structural on purpose: naming a concrete ReadableStreamDefaultReader
// trips the divergence between Bun's global reader type and the
// node:stream/web one (they disagree on Bun's readMany extension), so the
// read helpers name only the single member they use.
type BodyChunkReader = {
    read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
};

async function readUntilContains(
    reader: BodyChunkReader,
    decoder: TextDecoder,
    accumulated: string,
    needle: string
): Promise<string>
{
    let received = accumulated;

    // Safety cap so a broken stream fails the test instead of hanging it.
    for (let readCount = 0; readCount < 16; readCount += 1)
    {
        if (received.includes(needle) === true)
        {
            return received;
        }

        const { done, value } = await reader.read();

        expect(done).toBe(false);

        if (value !== undefined)
        {
            received += decoder.decode(value, { stream: true });
        }
    }

    throw new Error(`Stream never delivered the expected text: ${needle}`);
}

// Capped drain: a stream that never ends fails the test loudly instead of
// stalling the runner to the per-test timeout (the engine suite's pattern).
async function drainRemaining(
    reader: BodyChunkReader,
    decoder: TextDecoder,
    accumulated: string,
    maximumReads: number = 64
): Promise<string>
{
    let received = accumulated;

    for (let readCount = 0; readCount < maximumReads; readCount++)
    {
        const { done, value } = await reader.read();

        if (done === true)
        {
            return received;
        }

        if (value !== undefined)
        {
            received += decoder.decode(value, { stream: true });
        }
    }

    throw new Error(`The stream did not complete within ${maximumReads} reads.`);
}

describe("Streamed responses through the HTTP kernel (integration)", () =>
{
    test("chunks arrive incrementally off the native Response body while the producer is provably still mid-flight, with no Content-Length and a stamped Date header", async () =>
    {
        const gate = createDeferred();
        let producerFinished = false;

        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.get("/export", (context) =>
        {
            return context.response.stream(async (stream) =>
            {
                await stream.write("first-chunk;");
                await gate.promise;
                await stream.write("second-chunk;");
                producerFinished = true;
            });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/export", { method: "GET" }));

        expect(response.status).toBe(HttpStatus.OK);
        // A streamed body has no known length — the transport owns framing.
        expect(response.headers.get("Content-Length")).toBeNull();
        // The finaliser stamps Date on streamed responses too (RFC 7231 §7.1.1.2).
        expect(response.headers.get("Date")).not.toBeNull();

        const reader = response.body!.getReader();
        const decoder = new TextDecoder();

        // The first chunk is readable while the producer is gated on an
        // unresolved promise — incremental delivery, not buffer-then-send.
        let received = await readUntilContains(reader, decoder, "", "first-chunk;");
        expect(producerFinished).toBe(false);

        gate.resolve();

        received = await drainRemaining(reader, decoder, received);
        expect(received).toBe("first-chunk;second-chunk;");
        expect(producerFinished).toBe(true);
    });

    test("cookies queued by the handler appear as Set-Cookie on the streamed response before the lazy producer has run (headers settle before the stream flows)", async () =>
    {
        let producerStarted = false;

        const router = new Router();
        const httpKernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry());

        router.get("/stream-with-cookie", (context) =>
        {
            context.response.cookie("session", "abc");

            return context.response.stream(async (stream) =>
            {
                producerStarted = true;
                await stream.write("payload");
            });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/stream-with-cookie", { method: "GET" }));

        const setCookieHeaders = response.headers.getSetCookie();
        expect(setCookieHeaders).toHaveLength(1);
        expect(setCookieHeaders[0]).toContain("session=abc");

        // The ordering invariant: cookie flush (and every other header)
        // completed at finalisation while the producer had not yet run —
        // headers can never chase an already-flowing body.
        expect(producerStarted).toBe(false);

        expect(await response.text()).toBe("payload");
        expect(producerStarted).toBe(true);
    });

    test("a header written by after-middleware (after await next()) is present on the wire for a streamed response", async () =>
    {
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        middlewareGlobalRegistry.registerAfterMiddleware(ResponseStampAfterMiddleware);

        router.get("/download", (context) =>
        {
            return context.response.stream(async (stream) =>
            {
                await stream.write("body-bytes");
            });
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/download", { method: "GET" }));

        expect(response.headers.get("X-After-Middleware")).toBe("ran");
        expect(await response.text()).toBe("body-bytes");
    });
});
