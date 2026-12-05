import { afterEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveEventStream } from "@voltis/modules/Testing/Internal/Http/LiveEventStream";

/**
 * The live suites about streams ended with their session read each
 * stream through this reader, as a browser's `EventSource` reads one.
 * It is tested here against a small Bun server standing in for the
 * app: a reader that missed the end of a stream, read a refusal as a
 * stream, took a heartbeat for an event, or reported an aborted stream
 * as closed cleanly would let a live case pass, or fail, for the wrong
 * reason.
 */

/** What the stub server saw of the stream's request. */
type SeenStreamRequest = { readonly cookie: string | null; readonly accept: string | null; readonly fetchSite: string | null };

/** A stream the stub server is holding open, which a case writes to and closes. */
type HeldStream = {
    readonly write: (text: string) => void;
    readonly close: () => void;
};

const textEncoder = new TextEncoder();
let stubServer: ReturnType<typeof Bun.serve> | null = null;

/**
 * Serves one event stream at every path, writing `firstText` at once.
 * `heldStream` is the first stream it holds open, so a case decides
 * what is written next and when the server closes it.
 */
function serveEventStream(
    firstText: string,
    headers: Record<string, string> = {}
): { readonly baseUrl: string; readonly seen: SeenStreamRequest[]; readonly heldStream: Promise<HeldStream> }
{
    const seen: SeenStreamRequest[] = [];
    const firstHeldStream = Promise.withResolvers<HeldStream>();

    stubServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: function (request: Request): Response
        {
            seen.push({
                cookie: request.headers.get("Cookie"),
                accept: request.headers.get("Accept"),
                fetchSite: request.headers.get("Sec-Fetch-Site"),
            });

            const body = new ReadableStream<Uint8Array>({
                start: function (controller): void
                {
                    controller.enqueue(textEncoder.encode(firstText));
                    firstHeldStream.resolve({
                        write: (text) => controller.enqueue(textEncoder.encode(text)),
                        close: () => controller.close(),
                    });
                },
            });

            return new Response(body, { headers: { "Content-Type": "text/event-stream", ...headers } });
        },
    });

    return { baseUrl: `http://127.0.0.1:${stubServer.port}`, seen: seen, heldStream: firstHeldStream.promise };
}

describe("LiveEventStream", () =>
{
    afterEach(async () =>
    {
        await LiveEventStream.closeEveryStream();
        await stubServer?.stop(true);
        stubServer = null;
    });

    test("it asks for an event stream as a page does, with the cookie given, and answers the first event's data", async () =>
    {
        const { baseUrl, seen } = serveEventStream("event: who\ndata: {\"user\":\"ada\"}\n\n");

        const stream = await LiveEventStream.open(`${baseUrl}/stream`, "user_session=abc");

        expect(await stream.firstEventData<{ readonly user: string }>()).toEqual({ user: "ada" });
        expect(stream.status).toBe(200);
        expect(seen).toEqual([{ cookie: "user_session=abc", accept: "text/event-stream", fetchSite: "same-origin" }]);
    });

    test("a comment frame, such as a heartbeat, is kept in the text and is never read as an event", async () =>
    {
        const { baseUrl, heldStream } = serveEventStream(": heartbeat\n\n");

        const stream = await LiveEventStream.open(`${baseUrl}/stream`, null);

        (await heldStream).write("event: who\ndata: 7\n\n");

        expect(await stream.firstEventData<number>()).toBe(7);
        expect(stream.events).toEqual([{ event: "who", data: 7 }]);
    });

    test("a stream the server closes ends cleanly, with everything its body held, and says it has ended", async () =>
    {
        const { baseUrl, heldStream } = serveEventStream("event: who\ndata: 1\n\n");

        const stream = await LiveEventStream.open(`${baseUrl}/stream`, null);

        await stream.firstEventData<number>();
        (await heldStream).write(": session ended\n\n");
        (await heldStream).close();

        const ending = await stream.endingWithin(1_000);

        expect(ending?.closedCleanly).toBe(true);
        expect(ending?.text).toBe("event: who\ndata: 1\n\n: session ended\n\n");
        expect(stream.hasEnded).toBe(true);
    });

    test("a stream still open when the bound passes is answered as not ended, and stays readable", async () =>
    {
        const { baseUrl } = serveEventStream("event: who\ndata: 1\n\n");

        const stream = await LiveEventStream.open(`${baseUrl}/stream`, null);

        await stream.firstEventData<number>();

        expect(await stream.endingWithin(50)).toBeNull();
        expect(stream.hasEnded).toBe(false);
    });

    test("close() aborts the request, and the stream ends as an error rather than a clean close", async () =>
    {
        const { baseUrl } = serveEventStream("event: who\ndata: 1\n\n");

        const stream = await LiveEventStream.open(`${baseUrl}/stream`, null);

        await stream.firstEventData<number>();
        await stream.close();

        const ending = await stream.endingWithin(1_000);

        expect(ending?.closedCleanly).toBe(false);
        expect(stream.hasEnded).toBe(true);
    });

    test("closeEveryStream() aborts every stream a case opened and left open", async () =>
    {
        const { baseUrl } = serveEventStream("event: who\ndata: 1\n\n");
        const firstStream = await LiveEventStream.open(`${baseUrl}/one`, null);
        const secondStream = await LiveEventStream.open(`${baseUrl}/two`, null);

        await LiveEventStream.closeEveryStream();

        expect([firstStream.hasEnded, secondStream.hasEnded]).toEqual([true, true]);
    });

    test("the request id the server named in X-Request-Id is read off the answer", async () =>
    {
        const { baseUrl } = serveEventStream("event: who\ndata: 1\n\n", { "X-Request-Id": "request-7" });

        const stream = await LiveEventStream.open(`${baseUrl}/stream`, null);

        expect(stream.requestId).toBe("request-7");
    });

    test("an answer that is not a stream, such as a refusal, is read to its end at once, and asking for its first event fails saying it sent none", async () =>
    {
        stubServer = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: function (): Response
            {
                return new Response("{\"code\":\"unauthorised\"}", { status: 401, headers: { "Content-Type": "application/json" } });
            },
        });

        const stream = await LiveEventStream.open(`http://127.0.0.1:${stubServer.port}/stream`, null);
        const ending = await stream.endingWithin(1_000);
        const failure = await FailureCapture.rejection(async () => await stream.firstEventData<unknown>(), Error);

        expect(stream.status).toBe(401);
        expect(ending?.text).toBe("{\"code\":\"unauthorised\"}");
        expect(stream.events).toEqual([]);
        expect(failure.message).toContain("ended before it sent an event");
    });
});
