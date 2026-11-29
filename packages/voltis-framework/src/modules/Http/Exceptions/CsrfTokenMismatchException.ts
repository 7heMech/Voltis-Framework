import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import type { CsrfComparedOrigins } from "@voltis/modules/Http/Types/CsrfComparedOrigins";

/**
 * Thrown by the CSRF middleware when a request that would change
 * something carried no CSRF token, or one that is not the session's.
 * Answered with a `403`, or, for a form a browser submitted from one of
 * the application's own pages, with a redirect back to the form.
 *
 * `isFromOwnPage` says whether the browser marked the request as sent
 * from one of the application's own pages. Such a request most often
 * holds a token from a session that has since ended, so its answer
 * carries a new token for the page to send the request again with. A
 * request that said nothing of where it came from is given none.
 */
export class CsrfTokenMismatchException extends HttpException
{
    public static override readonly displayName: string = "CsrfTokenMismatchException";

    public readonly isFromOwnPage: boolean;

    public readonly comparedOrigins: CsrfComparedOrigins;

    public constructor(isFromOwnPage: boolean, comparedOrigins: CsrfComparedOrigins, options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "csrf_token_mismatch",
            "The request's CSRF token was missing or is no longer the session's. Send the request again with the current token.",
            options
        );
        this.name = "CsrfTokenMismatchException";
        this.isFromOwnPage = isFromOwnPage;
        this.comparedOrigins = comparedOrigins;
    }
}
