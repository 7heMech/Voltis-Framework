import { CsrfRequestNames } from "#voltis/modules/Http/Csrf/CsrfRequestNames";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import type { CsrfComparedOrigins } from "#voltis/modules/Http/Types/CsrfComparedOrigins";
import type { CsrfTokenRefusalDetails } from "#voltis/modules/Http/Types/CsrfTokenRefusalDetails";

/**
 * Thrown by the CSRF middleware when a request that would change
 * something carried no CSRF token, or one that is not the session's.
 * Answered with a `403`, or, for a form a browser submitted from one of
 * the application's own pages, with a redirect back to the form.
 *
 * Its message, for the server's log and the application's own
 * handlers, says which of the two it was and what the client does
 * next, which depends on where the request came from. The client is
 * told only whether the token was missing or invalid, in
 * `clientMessage`. What the message says is decided by:
 *
 * - `hasSubmittedToken` says whether the request sent a token at all.
 * - `isFromOwnPage` says whether the browser marked the request as sent
 *   from one of the application's own pages. Such a request most often
 *   holds a token from a session that has since ended, so its answer
 *   carries a new token for the page to send the request again with. A
 *   request that said nothing of where it came from is given none.
 */
export class CsrfTokenMismatchException extends HttpException
{
    public static override readonly displayName: string = "CsrfTokenMismatchException";

    public readonly isFromOwnPage: boolean;

    public readonly hasSubmittedToken: boolean;

    public readonly comparedOrigins: CsrfComparedOrigins;

    public constructor(details: CsrfTokenRefusalDetails, options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "csrf_token_mismatch",
            CsrfTokenMismatchException.describeRefusal(details),
            { cause: options?.cause, clientMessage: CsrfTokenMismatchException.clientMessageFor(details) }
        );
        this.name = "CsrfTokenMismatchException";
        this.isFromOwnPage = details.isFromOwnPage;
        this.hasSubmittedToken = details.hasSubmittedToken;
        this.comparedOrigins = details.comparedOrigins;
    }

    /** What the client is told: that the token was missing or invalid, and nothing of how it is checked. */
    private static clientMessageFor(details: CsrfTokenRefusalDetails): string
    {
        return details.hasSubmittedToken
            ? "The request's CSRF token is invalid or has expired. Reload the page and try again."
            : "The request has no CSRF token. Reload the page and try again.";
    }

    /** What was wrong with the request's token, then what the client does to have the request accepted. */
    private static describeRefusal(details: CsrfTokenRefusalDetails): string
    {
        const whatWasWrong = details.hasSubmittedToken
            ? "The request's CSRF token is not the session's current token. A session's token is replaced when its user "
                + "signs in or out, and a new session has a new one, so a page loaded before either holds a token that no "
                + "longer matches."
            : "The request carried no CSRF token. Every request that can change something must carry the session's "
                + `token, in the ${CsrfRequestNames.HEADER_NAME} header or, from a form, in its `
                + `${CsrfRequestNames.FORM_FIELD_NAME} field. A token in a JSON body is not read.`;

        const whatToDoNext = details.isFromOwnPage
            ? `Send the request again with the token in this response's ${CsrfRequestNames.HEADER_NAME} header, or reload the page.`
            : "Read the current token from one of the application's pages, then send the request again with it.";

        return `${whatWasWrong} ${whatToDoNext}`;
    }
}
