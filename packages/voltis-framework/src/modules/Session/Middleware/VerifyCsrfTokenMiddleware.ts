import type { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { CsrfOriginException } from "@voltis/modules/Http/Exceptions/CsrfOriginException";
import { CsrfTokenMismatchException } from "@voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
import { ContentTypeHeader } from "@voltis/modules/Http/Headers/ContentTypeHeader";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { CsrfOriginCheck } from "@voltis/modules/Session/Csrf/CsrfOriginCheck";
import { CsrfTokenNames } from "@voltis/modules/Session/Csrf/CsrfTokenNames";
import { RequestOrigin } from "@voltis/modules/Session/Enums/RequestOrigin";
import type { SessionSettings } from "@voltis/modules/Session/SessionSettings";

/**
 * Refuses a request that would change something unless it came from one
 * of the application's own pages and carries the session's CSRF token:
 *
 *     container.middlewareGroup(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware]);
 *
 * `GET`, `HEAD` and `OPTIONS` pass. Every other method, read from
 * `request.method`, so a form that names `DELETE` in `_method` is
 * checked as a `DELETE`, goes through two checks in this order:
 *
 * - **Where the request came from** (`CsrfOriginCheck`). A request from
 *   another site is refused with `CsrfOriginException` before the
 *   session is read.
 * - **The token.** It is read from the `X-CSRF-Token` header. Only when
 *   the request has no such header, and its body is a form, is it read
 *   from the form's `_token` field. It is never read from a JSON body.
 *   A token that is missing or not the session's is refused with
 *   `CsrfTokenMismatchException`.
 *
 * What a refused token leaves behind depends on where the request came
 * from. From one of the application's own pages, the session is given a
 * token when it has none, so the answer carries one and the page can
 * send the request again. From a request that said nothing of where it
 * came from, nothing is made or stored.
 *
 * It runs after `SessionMiddleware`: with sessions on, a route with no
 * session started throws `SessionNotStartedError`. With
 * `session.enabled` false there is no session to hold a token, so only
 * where the request came from is checked.
 *
 * A route that reads its body as a stream sends the token in the
 * header, since reading a form's `_token` field buffers the body.
 */
export class VerifyCsrfTokenMiddleware extends Middleware
{
    public static readonly displayName: string = "VerifyCsrfTokenMiddleware";

    /** The methods that change nothing, which pass unchecked. */
    private static readonly UNCHECKED_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
        HttpMethod.GET,
        HttpMethod.HEAD,
        HttpMethod.OPTIONS,
    ]);

    /**
     * Whether a request handled as `method` is checked: every method
     * but the ones that change nothing.
     */
    public static checksMethod(method: HttpMethod): boolean
    {
        return VerifyCsrfTokenMiddleware.UNCHECKED_METHODS.has(method) === false;
    }

    /** The content types of a body a browser's form sends. */
    private static readonly FORM_MEDIA_TYPES: ReadonlySet<string> = new Set<string>([MediaType.Form, MediaType.Multipart]);

    public constructor(
        private readonly originCheck: CsrfOriginCheck,
        private readonly settings: SessionSettings
    )
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const request = context.request;

        if (VerifyCsrfTokenMiddleware.checksMethod(request.method) === false)
        {
            return next();
        }

        const originReading = this.originCheck.judge(request);

        if (originReading.origin === RequestOrigin.AnotherSite)
        {
            throw new CsrfOriginException(originReading.comparedOrigins);
        }

        if (this.settings.isEnabled === false)
        {
            return next();
        }

        // Throws `SessionNotStartedError` on a route the session
        // middleware does not run on.
        const session = context.session;
        const submittedToken = await VerifyCsrfTokenMiddleware.readSubmittedToken(request);

        if (session.verifyCsrfToken(submittedToken))
        {
            return next();
        }

        const isFromOwnPage = originReading.origin === RequestOrigin.OwnPage;

        if (isFromOwnPage)
        {
            // Makes a token when the session has none, so the refusal's
            // answer carries one for the page to send the request again with.
            session.csrfToken();
        }

        throw new CsrfTokenMismatchException({
            isFromOwnPage: isFromOwnPage,
            hasSubmittedToken: VerifyCsrfTokenMiddleware.isSubmitted(submittedToken),
            comparedOrigins: originReading.comparedOrigins,
        });
    }

    /**
     * The token the request sent: its `X-CSRF-Token` header, or, when it
     * has no such header and its body is a form, the form's `_token`
     * field. `null` when it sent neither.
     */
    private static async readSubmittedToken(request: HttpRequest): Promise<unknown>
    {
        const headerToken = request.header(CsrfTokenNames.HEADER_NAME);

        if (headerToken !== null)
        {
            return headerToken;
        }

        if (VerifyCsrfTokenMiddleware.hasFormBody(request) === false)
        {
            return null;
        }

        return await request.body.get(CsrfTokenNames.FORM_FIELD_NAME);
    }

    /** Whether the request sent a token at all: `false` for none, and for an empty one. */
    private static isSubmitted(submittedToken: unknown): boolean
    {
        return submittedToken !== null && submittedToken !== undefined && submittedToken !== "";
    }

    private static hasFormBody(request: HttpRequest): boolean
    {
        const contentType = request.header("Content-Type");

        return contentType !== null && VerifyCsrfTokenMiddleware.FORM_MEDIA_TYPES.has(ContentTypeHeader.parse(contentType).mediaType);
    }
}
