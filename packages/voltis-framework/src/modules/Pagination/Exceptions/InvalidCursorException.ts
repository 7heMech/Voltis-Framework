import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";

/**
 * A pagination cursor a request carried could not be used — rendered
 * as 400 Bad Request with code `invalid_cursor`, so a client learns to
 * start the walk again and nothing else. The default message says what
 * to do and nothing about why: which check refused the token (a failed
 * decryption, a failed signature, a fingerprint mismatch, a malformed
 * payload) is exactly what an attacker probing cursors wants to learn,
 * and no layer records it — the `cause` is the Database module's own
 * refusal, whose message is equally fixed and which carries no cause
 * of its own. The default exception handler logs nothing for a 4xx, so
 * a refused cursor reaches a log only through a handler userland
 * registers. A custom message may replace the default when the thrower
 * has something safe to say — a cursor sent in the wrong direction,
 * for one.
 *
 * It lives in the Pagination module rather than in Http, which knows no
 * pagination concept: this module IS the HTTP-facing pagination layer,
 * so its HTTP translation sits beside the reader and the links. Userland
 * renders it differently by registering a handler for it, exactly as
 * for any `HttpException`.
 */
export class InvalidCursorException extends HttpException
{
    public static override readonly displayName: string = "InvalidCursorException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.BAD_REQUEST,
            "invalid_cursor",
            message ?? "The pagination cursor is invalid. Request the first page again.",
            options
        );
        this.name = "InvalidCursorException";
    }
}
