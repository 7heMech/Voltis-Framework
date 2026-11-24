import type { Socket } from "bun";

/**
 * One complete HTTP/1.1 response read off a {@link KeepAliveConnection}:
 * the status line, the raw header block, and the body decoded as UTF-8.
 */
export type RawHttpResponse = {
    readonly statusLine: string;
    readonly headerBlock: string;
    readonly body: string;
};

/**
 * A raw TCP keep-alive connection that speaks HTTP/1.1 by hand, for the
 * tests that must control exactly when a request's bytes reach a server.
 *
 * `fetch` cannot do this: it opens a fresh connection per call, and a
 * fresh connection is refused at the TCP level once a listener has
 * closed — which never reaches the server's fetch closure at all. The
 * shutdown drain's 503 guard answers the requests that still arrive once
 * the drain has begun: the listener closes and idle keep-alive
 * connections that have served a request close with it, but a request
 * whose bytes were already arriving is still delivered, for as long as
 * the drain leaves its connection open. {@link beginGetRequest} and
 * {@link completeRequest} put a request on the wire in two halves, so a
 * test can start the drain between them — a case that behaves the same
 * on every platform, unlike a connection opened before the drain that
 * sends nothing until after it. {@link sendRequestHead} sends a head with
 * no body, for a server's answer to a declared body size alone; and the
 * header lines a test supplies go out verbatim, so a repeated name is two
 * lines, as a header-adding proxy writes them.
 *
 * Shared test infrastructure for any tier that needs raw HTTP/1.1
 * framing, so the framing logic lives in one place rather than being
 * maintained twice.
 */
export class KeepAliveConnection
{
    private static readonly RESPONSE_TIMEOUT_MS: number = 3_000;

    // Everything a GET request's head carries after its request line and
    // Host header, up to and including the blank line that ends the head.
    private static readonly REQUEST_HEAD_REMAINDER: string = "Connection: keep-alive\r\n\r\n";

    private readonly port: number;
    private socket: Socket<undefined> | null = null;
    // Raw octets, deliberately NOT decoded on arrival: Content-Length counts
    // bytes, and a per-chunk decode would corrupt any multi-byte sequence
    // split across a TCP chunk boundary. Text exists only after a complete
    // response has been split off.
    private bufferedBytes: Uint8Array = new Uint8Array(0);
    private connectionFailure: Error | null = null;
    private closeRequestedLocally: boolean = false;
    private closedByPeer: boolean = false;
    // The held-back remainder of a request begun with beginGetRequest(), or
    // null while no request is half-sent.
    private pendingRequestRemainder: string | null = null;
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
                close: function(): void
                {
                    connection.acceptClose();
                },
            },
        });

        return connection;
    }

    /**
     * Put a complete GET request on the wire. `additionalHeaders` are
     * written as header lines, verbatim and in order, between the `Host`
     * header and the rest of the head — so a name given twice goes out as
     * two lines, the shape a proxy that adds a header line produces.
     */
    public sendGetRequest(path: string, additionalHeaders: ReadonlyArray<readonly [name: string, value: string]> = []): void
    {
        this.sendRequestHead("GET", path, additionalHeaders);
    }

    /**
     * Put a complete request HEAD on the wire — request line, `Host`, the
     * additional headers verbatim and in order, and the terminating blank
     * line — with no body following. A `Content-Length` among the headers
     * therefore declares a body this connection never sends: the way to
     * observe how a server answers a declared body size on its own, with
     * nothing for the upload to stall on.
     */
    public sendRequestHead(
        method: string,
        path: string,
        additionalHeaders: ReadonlyArray<readonly [name: string, value: string]> = []
    ): void
    {
        const additionalHeaderLines = additionalHeaders
            .map(([name, value]) => `${name}: ${value}\r\n`)
            .join("");

        this.requireSocket().write(
            this.buildRequestLineAndHost(method, path) + additionalHeaderLines + KeepAliveConnection.REQUEST_HEAD_REMAINDER
        );
    }

    /**
     * Put the start of a GET request on the wire — the request line and
     * `Host` header — but hold back the rest of its head, so the server
     * has received part of the request and cannot dispatch it yet. Finish
     * it with {@link completeRequest}.
     */
    public beginGetRequest(path: string): void
    {
        if (this.pendingRequestRemainder !== null)
        {
            throw new Error("A request is already half-sent on this connection — complete it before beginning another.");
        }

        this.requireSocket().write(this.buildRequestLineAndHost("GET", path));
        this.pendingRequestRemainder = KeepAliveConnection.REQUEST_HEAD_REMAINDER;
    }

    /**
     * Write the rest of the head a {@link beginGetRequest} held back,
     * completing the request.
     */
    public completeRequest(): void
    {
        if (this.pendingRequestRemainder === null)
        {
            throw new Error("There is no half-sent request to complete — call beginGetRequest() first.");
        }

        this.requireSocket().write(this.pendingRequestRemainder);
        this.pendingRequestRemainder = null;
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

            if (this.closedByPeer === true)
            {
                throw new Error(
                    "The server closed the connection before a complete response arrived. " +
                    `Buffered: ${JSON.stringify(this.decodeForDiagnostics())}`
                );
            }

            if (performance.now() > deadline)
            {
                throw new Error(
                    `Timed out waiting for a complete response. Buffered: ${JSON.stringify(this.decodeForDiagnostics())}`
                );
            }

            await this.waitForSocketActivity();
        }
    }

    /**
     * Wait for the server to close this connection. Fails loud when the
     * connection is still open after the response timeout.
     */
    public async waitUntilClosedByPeer(): Promise<void>
    {
        const deadline = performance.now() + KeepAliveConnection.RESPONSE_TIMEOUT_MS;

        while (this.closedByPeer === false)
        {
            if (performance.now() > deadline)
            {
                throw new Error("Timed out waiting for the server to close the keep-alive connection.");
            }

            await this.waitForSocketActivity();
        }
    }

    public close(): void
    {
        this.closeRequestedLocally = true;
        this.socket?.end();
    }

    private buildRequestLineAndHost(method: string, path: string): string
    {
        return `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${this.port}\r\n`;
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

    private acceptClose(): void
    {
        // A close this connection asked for itself is teardown, not the
        // server ending the conversation.
        this.closedByPeer = this.closeRequestedLocally === false;
        this.wakeReader?.();
    }

    /**
     * Resolve on the next socket event, or after a short poll interval —
     * whichever comes first — so a waiting loop re-checks its condition
     * promptly without ever blocking past its own deadline.
     */
    private async waitForSocketActivity(): Promise<void>
    {
        await new Promise<void>((resolve) =>
        {
            this.wakeReader = resolve;
            setTimeout(resolve, 10);
        });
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
     * decoded around a chunk split.
     *
     * Two framings are supported: `Content-Length`, and — for a response
     * whose head declares `Connection: close` without one — the close
     * itself, whose body is everything received before the server closed
     * (the shape of a runtime-level refusal such as a bare 413). Any other
     * response without `Content-Length` fails loud rather than being read
     * as an empty body with the real payload left in the buffer.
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
        const bodyStart = headerBlockEnd + 4;
        const contentLengthMatch = /\r\ncontent-length:\s*(\d+)/i.exec(`\r\n${head}`);

        if (contentLengthMatch === null)
        {
            if (/\r\nconnection:\s*close\s*(\r\n|$)/i.test(`\r\n${head}`) === false)
            {
                throw new Error(
                    "The response carries no Content-Length header — only Content-Length framing, or Connection: close " +
                    `framing, is supported on this raw connection (a chunked response cannot be split off). Head: ${JSON.stringify(head)}`
                );
            }

            // Delimited by the close: complete only once the server has closed.
            if (this.closedByPeer === false)
            {
                return null;
            }

            return {
                response: KeepAliveConnection.buildResponse(head, this.bufferedBytes.slice(bodyStart)),
                remainder: new Uint8Array(0),
            };
        }

        const contentLength = Number(contentLengthMatch[1]);

        if (this.bufferedBytes.byteLength - bodyStart < contentLength)
        {
            return null;
        }

        return {
            response: KeepAliveConnection.buildResponse(head, this.bufferedBytes.slice(bodyStart, bodyStart + contentLength)),
            remainder: this.bufferedBytes.slice(bodyStart + contentLength),
        };
    }

    private static buildResponse(head: string, bodyBytes: Uint8Array): RawHttpResponse
    {
        const [statusLine, ...headerLines] = head.split("\r\n");

        return {
            statusLine: statusLine ?? "",
            headerBlock: headerLines.join("\r\n"),
            body: new TextDecoder("utf-8").decode(bodyBytes),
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
