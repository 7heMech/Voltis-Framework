import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import type { CsrfComparedOrigins } from "@voltis/modules/Http/Types/CsrfComparedOrigins";

/**
 * Thrown by the CSRF middleware when a request that would change
 * something was sent by a page of another origin, a sibling subdomain
 * included. Answered with a `403`. Nothing is read from or written to
 * the session for such a request, and its answer carries no CSRF token.
 *
 * Its message, which says what counts as another origin, is for the
 * server's log and the application's own handlers. The client is told
 * only that the request came from another site, in `clientMessage`.
 *
 * `comparedOrigins` is what the request said of where it came from,
 * beside the application's own origin, for the refusal's log record.
 */
export class CsrfOriginException extends HttpException
{
    public static override readonly displayName: string = "CsrfOriginException";

    public readonly comparedOrigins: CsrfComparedOrigins;

    public constructor(comparedOrigins: CsrfComparedOrigins, options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "csrf_cross_site_request",
            "The request was sent by a page of another origin, and a request that can change something is accepted only "
                + "from one of this application's own pages. A subdomain, another port and another scheme are each another origin.",
            { cause: options?.cause, clientMessage: "The request was sent from another site, so it was refused." }
        );
        this.name = "CsrfOriginException";
        this.comparedOrigins = comparedOrigins;
    }
}
