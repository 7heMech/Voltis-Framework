import { ClientError } from "./ClientError";

/**
 * Thrown when the server did not answer a call within its time limit:
 * the client's `timeoutMs` option, or the call's own. The client stops
 * waiting, and the call rejects with this.
 *
 * The server may still be working on the request, and may yet carry it
 * out: a request that changes something, sent once and timed out, may
 * have changed it.
 */
export class RequestTimedOutError extends ClientError
{
    public static override readonly displayName: string = "RequestTimedOutError";

    public readonly code = "client-request-timed-out" as const;
    public readonly method: string;
    public readonly path: string;

    /** The time limit that passed, in milliseconds. */
    public readonly timeoutMs: number;

    public constructor(method: string, path: string, timeoutMs: number, options?: { cause?: unknown })
    {
        super(
            `The server did not answer ${method} ${path} within ${timeoutMs} ms, so the client stopped waiting. `
            + "The server may still carry the request out.",
            options
        );
        this.name = "RequestTimedOutError";
        this.method = method;
        this.path = path;
        this.timeoutMs = timeoutMs;
    }
}
