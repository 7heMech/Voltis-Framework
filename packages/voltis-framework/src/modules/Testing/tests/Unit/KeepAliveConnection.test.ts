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
 * test wants one.
 */
function startScriptedServer(responseChunks: readonly Uint8Array[]): ScriptedServer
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
        expect((framingError as Error).message).toContain("only Content-Length framing is supported");
    });
});
