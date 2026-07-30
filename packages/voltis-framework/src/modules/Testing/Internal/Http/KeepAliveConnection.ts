import type { Socket } from "bun";

/**
 * A raw TCP keep-alive connection that speaks HTTP/1.1 by hand, for the tests
 * that must reach a server's fetch closure on an ALREADY-ESTABLISHED
 * connection.
 *
 * `fetch` cannot do this: it opens a fresh connection per call, and a fresh
 * connection is refused at the TCP level once a listener has closed — which
 * never reaches the closure at all. Only a request arriving on a connection
 * opened BEFORE the listener closed is still delivered to it (Bun 1.3.14),
 * which is exactly the case the shutdown drain's 503 guard exists for.
 *
 * Shared between the Server-tier unit tests (which own the guard's response
 * shape) and the feature tier (which owns what the assembled surface adds),
 * so the HTTP/1.1 framing logic lives in one place rather than being
 * maintained twice.
 */
export type RawHttpResponse = {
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
export class KeepAliveConnection
{
    private static readonly RESPONSE_TIMEOUT_MS: number = 3_000;

    private readonly port: number;
    private socket: Socket<undefined> | null = null;
    // Raw octets, deliberately NOT decoded on arrival: Content-Length counts
    // bytes, and a per-chunk decode would corrupt any multi-byte sequence
    // split across a TCP chunk boundary. Text exists only after a complete
    // response has been split off.
    private bufferedBytes: Uint8Array = new Uint8Array(0);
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
                this.bufferedBytes = framed.remainder;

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
                    `Timed out waiting for a complete response. Buffered: ${JSON.stringify(this.decodeForDiagnostics())}`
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
        const combinedBytes = new Uint8Array(this.bufferedBytes.byteLength + chunk.byteLength);
        combinedBytes.set(this.bufferedBytes, 0);
        combinedBytes.set(chunk, this.bufferedBytes.byteLength);

        this.bufferedBytes = combinedBytes;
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
     * Split one complete HTTP/1.1 response off the front of the buffered
     * octets, or return null while it is still incomplete. All framing
     * arithmetic is in BYTES — `Content-Length` counts octets, never UTF-16
     * code units — and the body is decoded to text only once its full byte
     * range is present, so a multi-byte character can never be mis-framed or
     * decoded around a chunk split. Only Content-Length framing is supported;
     * a response without the header fails loud rather than being read as an
     * empty body with the real payload left in the buffer.
     */
    private splitFramedResponse(): { readonly response: RawHttpResponse; readonly remainder: Uint8Array } | null
    {
        const headerBlockEnd = KeepAliveConnection.indexOfHeaderTerminator(this.bufferedBytes);

        if (headerBlockEnd === -1)
        {
            return null;
        }

        // The head is ASCII by the HTTP/1.1 grammar, so decoding it before
        // the body has fully arrived is safe.
        const head = new TextDecoder("utf-8").decode(this.bufferedBytes.slice(0, headerBlockEnd));
        const contentLengthMatch = /\r\ncontent-length:\s*(\d+)/i.exec(`\r\n${head}`);

        if (contentLengthMatch === null)
        {
            throw new Error(
                "The response carries no Content-Length header — only Content-Length framing is supported " +
                `on this raw connection (chunked or EOF-delimited responses cannot be split off). Head: ${JSON.stringify(head)}`
            );
        }

        const contentLength = Number(contentLengthMatch[1]);
        const bodyStart = headerBlockEnd + 4;

        if (this.bufferedBytes.byteLength - bodyStart < contentLength)
        {
            return null;
        }

        const [statusLine, ...headerLines] = head.split("\r\n");
        const bodyBytes = this.bufferedBytes.slice(bodyStart, bodyStart + contentLength);

        return {
            response: {
                statusLine: statusLine ?? "",
                headerBlock: headerLines.join("\r\n"),
                body: new TextDecoder("utf-8").decode(bodyBytes),
            },
            remainder: this.bufferedBytes.slice(bodyStart + contentLength),
        };
    }

    /** The `\r\n\r\n` head terminator's byte offset, or -1 while absent. */
    private static indexOfHeaderTerminator(bytes: Uint8Array): number
    {
        for (let byteIndex = 0; byteIndex + 3 < bytes.byteLength; byteIndex++)
        {
            if (
                bytes[byteIndex] === 0x0d
                && bytes[byteIndex + 1] === 0x0a
                && bytes[byteIndex + 2] === 0x0d
                && bytes[byteIndex + 3] === 0x0a
            )
            {
                return byteIndex;
            }
        }

        return -1;
    }

    /** Lossy text view of the buffer, for timeout diagnostics only. */
    private decodeForDiagnostics(): string
    {
        return new TextDecoder("utf-8").decode(this.bufferedBytes);
    }
}
