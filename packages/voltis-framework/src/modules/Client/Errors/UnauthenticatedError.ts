import { RequestFailedError } from "./RequestFailedError";

/**
 * Thrown when the server answered a request with a `401`: nobody is
 * signed in, most often because the session ended while the page was
 * open. The client runs its `onUnauthenticated` option first, so an
 * application handles a lost sign-in in one place, such as by showing
 * its sign-in page.
 *
 * It is a `RequestFailedError`, with the answer's status and body, so
 * code that catches that error catches this one too. Its `code` is its
 * own.
 */
export class UnauthenticatedError extends RequestFailedError
{
    public static override readonly displayName: string = "UnauthenticatedError";

    /** The status that means nobody is signed in. */
    public static readonly STATUS: 401 = 401;

    public override readonly code: string = "client-unauthenticated";

    public constructor(message: string, body: unknown, options?: { cause?: unknown })
    {
        super(message, UnauthenticatedError.STATUS, body, options);
        this.name = "UnauthenticatedError";
    }
}
