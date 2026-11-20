import { ClientError } from "./ClientError";

/**
 * Thrown when the server answered a request with anything the client
 * cannot hand back as the value asked for: a status outside the `2xx`
 * range, or a `2xx` answer whose body is not JSON.
 *
 * `status` is the answer's status. `body` is what it carried: the
 * parsed value when the body was JSON, the text when it was not, and
 * `null` when there was none. A `422` reaches here when it is not in
 * the framework's validation shape, or when it answers a `get()` or a
 * `delete()`.
 */
export class RequestFailedError extends ClientError
{
    public static override readonly displayName: string = "RequestFailedError";

    public readonly code = "client-request-failed" as const;
    public readonly status: number;
    public readonly body: unknown;

    public constructor(message: string, status: number, body: unknown, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "RequestFailedError";
        this.status = status;
        this.body = body;
    }
}
