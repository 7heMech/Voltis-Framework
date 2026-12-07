import { RequestFailedError } from "./RequestFailedError";

/**
 * Thrown when a request needed the session's CSRF token, the client held
 * none, and the route named by the client's `csrfTokenPath` option did
 * not give one: it answered with a status outside the `2xx` range, such
 * as a `500` while the application cannot reach its database. The
 * request the token was for is not sent.
 *
 * It is a `RequestFailedError`, with the status and the body of the
 * token route's answer, so code that catches a failed request catches
 * this one too. Its `code` is its own.
 */
export class CsrfTokenUnavailableError extends RequestFailedError
{
    public static override readonly displayName: string = "CsrfTokenUnavailableError";

    public override readonly code: string = "client-csrf-token-unavailable";

    public constructor(message: string, status: number, body: unknown, options?: { cause?: unknown })
    {
        super(message, status, body, options);
        this.name = "CsrfTokenUnavailableError";
    }
}
