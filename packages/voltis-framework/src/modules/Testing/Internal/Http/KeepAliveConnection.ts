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
