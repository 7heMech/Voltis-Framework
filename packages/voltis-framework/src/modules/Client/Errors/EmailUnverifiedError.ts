import { RequestFailedError } from "./RequestFailedError";

/**
 * Thrown when the server refused a request because the signed-in
 * user's email address is not verified: a `403` whose code is
 * `email_unverified`, which a route that needs a verified address
 * answers. The client runs its `onEmailUnverified` option first, so an
 * application sends the person to the page where they verify their
 * address in one place.
 *
 * It is a `RequestFailedError`, with the answer's status and body, so
 * code that catches that error catches this one too. Its `code` is its
 * own.
 */
export class EmailUnverifiedError extends RequestFailedError
{
    public static override readonly displayName: string = "EmailUnverifiedError";

    /** The status the server refuses such a request with. */
    public static readonly STATUS: 403 = 403;

    /** The code in the body of that answer, which tells it from every other `403`. */
    public static readonly ANSWER_CODE: string = "email_unverified";

    public override readonly code: string = "client-email-unverified";

    public constructor(message: string, body: unknown, options?: { cause?: unknown })
    {
        super(message, EmailUnverifiedError.STATUS, body, options);
        this.name = "EmailUnverifiedError";
    }
}
