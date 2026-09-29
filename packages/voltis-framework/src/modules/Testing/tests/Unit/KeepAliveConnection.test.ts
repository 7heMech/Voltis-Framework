import { afterEach, describe, expect, test } from "bun:test";
import { KeepAliveConnection } from "@voltis/modules/Testing/Internal/Http/KeepAliveConnection";

/**
 * The keep-alive helper's HTTP/1.1 framing, driven against a scripted raw
 * TCP server so the tests control exactly which bytes arrive and where the
 * wire splits them. The hazards pinned here are the byte-vs-text ones:
 * `Content-Length` counts octets (never UTF-16 code units), and a multi-byte
 * character split across TCP chunks must decode intact because the body is
 * only decoded once its full byte range has arrived.
 */

type ScriptedServer = {
    readonly port: number;
    readonly stop: () => void;
};

const startedServers: ScriptedServer[] = [];
const openedConnections: KeepAliveConnection[] = [];

afterEach(() => {
    for (const connection of openedConnections)
    {
        connection.close();
    }

    openedConnections.length = 0;

    for (const server of startedServers)
    {
        server.stop();
    }

    startedServers.length = 0;
});

function encodeText(text: string): Uint8Array
{
    return new TextEncoder().encode(text);
}

function concatBytes(...byteChunks: readonly Uint8Array[]): Uint8Array
{
    const totalByteLength = byteChunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    const combinedBytes = new Uint8Array(totalByteLength);
    let writeOffset = 0;

    for (const chunk of byteChunks)
    {
        combinedBytes.set(chunk, writeOffset);
        writeOffset += chunk.byteLength;
    }

    return combinedBytes;
}

function buildResponseHead(contentLengthBytes: number | null): Uint8Array
{
    const contentLengthLine = contentLengthBytes === null ? "" : `content-length: ${contentLengthBytes}\r\n`;

    return encodeText(
        `HTTP/1.1 200 OK\r\ncontent-type: text/plain; charset=utf-8\r\n${contentLengthLine}\r\n`
    );
}

/**
 * A raw TCP server that answers every incoming request by writing the
 * scripted chunks in order, pausing between writes so each lands as its own
 * TCP segment — the deterministic way to place a wire split exactly where a
 * test wants one. With `closeAfterLastChunk` it ends the connection once
 * the last chunk is written, the way a server delimits a response by the
 * close itself.
 */
function startScriptedServer(responseChunks: readonly Uint8Array[], closeAfterLastChunk: boolean = false): ScriptedServer
{
    const listener = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
            data: async function(socket, _requestBytes): Promise<void>
            {
                for (const [chunkIndex, responseChunk] of responseChunks.entries())
                {
                    if (chunkIndex > 0)
                    {
                        await Bun.sleep(15);
                    }

                    socket.write(responseChunk);
                }

                if (closeAfterLastChunk)
                {
                    socket.end();
                }
            },
        },
    });

    const scriptedServer: ScriptedServer = {
        port: listener.port,
        stop: function(): void
        {
            listener.stop(true);
        },
    };

    startedServers.push(scriptedServer);

    return scriptedServer;
}

type RecordingServer = ScriptedServer & {
    readonly receivedText: () => string;
    readonly waitForDataEvents: (count: number) => Promise<void>;
};

/**
 * A raw TCP server that records every byte it receives and answers
 * `200 ok` only once a complete request head has arrived — so a test can
 * observe a request that is on the wire but not yet dispatchable. Data
 * events are counted, so a test synchronises on the server actually
 * having read bytes rather than on a sleep.
 */
function startRecordingServer(): RecordingServer
{
    let receivedText = "";
    let dataEventCount = 0;
    const waitingForDataEvents: Array<{ readonly count: number; readonly resolve: () => void }> = [];

    const listener = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
            data: function(socket, requestBytes): void
            {
                receivedText += new TextDecoder("utf-8").decode(requestBytes);
                dataEventCount += 1;

                for (const waiter of waitingForDataEvents.filter((pending) => dataEventCount >= pending.count))
                {
                    waiter.resolve();
                }

                if (receivedText.includes("\r\n\r\n"))
                {
                    socket.write(concatBytes(buildResponseHead(2), encodeText("ok")));
                }
            },
        },
    });

    const recordingServer: RecordingServer = {
        port: listener.port,
        stop: function(): void
        {
            listener.stop(true);
        },
        receivedText: function(): string
        {
            return receivedText;
        },
        waitForDataEvents: function(count: number): Promise<void>
        {
            if (dataEventCount >= count)
            {
                return Promise.resolve();
            }

            return new Promise<void>((resolve) =>
            {
                waitingForDataEvents.push({ count: count, resolve: resolve });
            });
        },
    };

    startedServers.push(recordingServer);

    return recordingServer;
}

/**
 * A raw TCP server that closes each connection, without answering, the
 * moment any bytes arrive on it.
 */
function startClosingServer(): ScriptedServer
{
    const listener = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
            data: function(socket): void
            {
                socket.end();
            },
        },
    });

    const closingServer: ScriptedServer = {
        port: listener.port,
        stop: function(): void
        {
            listener.stop(true);
        },
    };

    startedServers.push(closingServer);

    return closingServer;
}

async function openTrackedConnection(port: number): Promise<KeepAliveConnection>
{
    const connection = await KeepAliveConnection.open(port);

    openedConnections.push(connection);

    return connection;
}

describe("KeepAliveConnection HTTP/1.1 framing", () => {
    test("a multi-byte body split across TCP chunks decodes intact — bytes are buffered and only a complete body is decoded", async () => {
        // "héllo 🙂" is 11 octets (é = 2, 🙂 = 4). The wire split lands two
        // bytes INTO the emoji's four-byte sequence — a per-chunk decode
        // would corrupt both halves into replacement characters.
        const bodyBytes = encodeText("héllo 🙂");
        const splitInsideEmoji = 9;
        const firstWireChunk = concatBytes(
            buildResponseHead(bodyBytes.byteLength),
            bodyBytes.slice(0, splitInsideEmoji)
        );
        const secondWireChunk = bodyBytes.slice(splitInsideEmoji);

        const server = startScriptedServer([firstWireChunk, secondWireChunk]);
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/emoji");
        const response = await connection.readNextResponse();

        expect(response.statusLine).toBe("HTTP/1.1 200 OK");
        expect(response.body).toBe("héllo 🙂");
    });

    test("Content-Length counts octets, not UTF-16 code units — a pipelined second response stays intact after a four-byte, two-unit body", async () => {
        // "🙂" is 4 octets but 2 UTF-16 code units. Framing by code units
        // would wait for four UNITS, steal the start of the pipelined
        // second response into the first body, and mis-place the remainder.
        const emojiBodyBytes = encodeText("🙂");
        const secondBodyBytes = encodeText("ok");
        const bothResponses = concatBytes(
            buildResponseHead(emojiBodyBytes.byteLength),
            emojiBodyBytes,
            buildResponseHead(secondBodyBytes.byteLength),
            secondBodyBytes
        );

        const server = startScriptedServer([bothResponses]);
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/pipelined");
        const firstResponse = await connection.readNextResponse();
        const secondResponse = await connection.readNextResponse();

        expect(firstResponse.body).toBe("🙂");
        expect(secondResponse.statusLine).toBe("HTTP/1.1 200 OK");
        expect(secondResponse.body).toBe("ok");
    });

    test("a response without Content-Length fails loud naming the unsupported framing — never an empty body with the payload left buffered", async () => {
        const server = startScriptedServer([
            concatBytes(buildResponseHead(null), encodeText("hello")),
        ]);
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/unframed");

        const framingError = await connection.readNextResponse().then(
            () => null,
            (error: unknown) => error
        );

        expect(framingError).toBeInstanceOf(Error);
        expect((framingError as Error).message).toContain("no Content-Length header");
        // The message names both framings the connection can read, so a
        // reader knows what a server must send for the read to work.
        expect((framingError as Error).message).toContain("only Content-Length framing, or Connection: close framing, is supported");
    });
});

describe("KeepAliveConnection Connection: close framing", () => {
    test("a response with Connection: close and no Content-Length is delimited by the close — the body is what arrived before it", async () => {
        // The shape of a runtime-level refusal such as a bare 413: no body
        // framing at all, just a close. Everything received after the head
        // and before the close is the body; here that is nothing.
        const server = startScriptedServer(
            [encodeText("HTTP/1.1 413 Request Entity Too Large\r\nConnection: close\r\n\r\n")],
            true
        );
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/refused");
        const response = await connection.readNextResponse();

        expect(response.statusLine).toBe("HTTP/1.1 413 Request Entity Too Large");
        expect(response.headerBlock).toBe("Connection: close");
        expect(response.body).toBe("");
    });

    test("a close-delimited body split across TCP chunks is read whole — the response completes at the close, never at a chunk boundary", async () => {
        const server = startScriptedServer(
            [encodeText("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nfirst-"), encodeText("second")],
            true
        );
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/eof-framed");
        const response = await connection.readNextResponse();

        expect(response.body).toBe("first-second");
    });

    test("Connection: close does not excuse a missing Content-Length when the server keeps the connection open — the read times out rather than inventing an end", async () => {
        // Only the close can delimit such a body. A server that declares
        // the close but never performs it leaves the response incomplete.
        const server = startScriptedServer([encodeText("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\npartial")]);
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/never-closed");

        await expect(connection.readNextResponse()).rejects.toThrow("Timed out waiting for a complete response");
    }, 10_000);
});

describe("KeepAliveConnection request staging and connection lifecycle", () => {
    test("sendRequestHead writes a complete head for any method with no body — a declared Content-Length is a body the connection never sends", async () => {
        const server = startRecordingServer();
        const connection = await openTrackedConnection(server.port);

        connection.sendRequestHead("POST", "/declared", [["Content-Length", "4096"]]);
        await connection.readNextResponse();

        expect(server.receivedText()).toBe(
            `POST /declared HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Length: 4096\r\nConnection: keep-alive\r\n\r\n`
        );
    });

    test("a request begun and completed later reaches the server as one request — its head stays incomplete until completeRequest()", async () => {
        // The shutdown-drain tests start the drain between the two halves,
        // so the first half must genuinely be on the server's side of the
        // wire while the head is still unterminated.
        const server = startRecordingServer();
        const connection = await openTrackedConnection(server.port);

        connection.beginGetRequest("/staged");
        await server.waitForDataEvents(1);

        expect(server.receivedText()).toBe(`GET /staged HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n`);
        expect(server.receivedText()).not.toContain("\r\n\r\n");

        connection.completeRequest();
        const response = await connection.readNextResponse();

        expect(response.statusLine).toBe("HTTP/1.1 200 OK");
        expect(response.body).toBe("ok");

        // The two halves add up to exactly the bytes sendGetRequest writes
        // in one go — staging changes the timing, never the request.
        expect(server.receivedText()).toBe(
            `GET /staged HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: keep-alive\r\n\r\n`
        );
    });

    test("additional headers go on the wire as their own lines, in order — a repeated name is two lines, never one folded value", async () => {
        // The forwarded-header feature tests need a request shaped like one a
        // header-adding proxy produces: the same name on two lines. A client
        // that folds repeated names into one comma-joined line could not
        // exercise that shape, so the raw connection writes them verbatim.
        const server = startRecordingServer();
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/proxied", [
            ["X-Forwarded-Host", "evil.example"],
            ["X-Forwarded-Host", "shop.example.com"],
        ]);
        await connection.readNextResponse();

        expect(server.receivedText()).toBe(
            `GET /proxied HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n` +
            "X-Forwarded-Host: evil.example\r\nX-Forwarded-Host: shop.example.com\r\n" +
            "Connection: keep-alive\r\n\r\n"
        );
    });

    test("staging misuse fails loud — completing with nothing begun, or beginning a second request before the first completes", async () => {
        const server = startRecordingServer();
        const connection = await openTrackedConnection(server.port);

        expect(() => connection.completeRequest()).toThrow("no half-sent request to complete");

        connection.beginGetRequest("/first");

        expect(() => connection.beginGetRequest("/second")).toThrow("already half-sent");
    });

    test("a server that closes without answering fails readNextResponse loud as a close — never a silent timeout — and waitUntilClosedByPeer observes it", async () => {
        const server = startClosingServer();
        const connection = await openTrackedConnection(server.port);

        connection.sendGetRequest("/never-answered");
        await connection.waitUntilClosedByPeer();

        const closeError = await connection.readNextResponse().then(
            () => null,
            (error: unknown) => error
        );

        expect(closeError).toBeInstanceOf(Error);
        expect((closeError as Error).message).toContain("closed the connection before a complete response arrived");
    });
});
