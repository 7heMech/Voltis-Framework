import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { StaleEntityError } from "#voltis/modules/Database/Errors/StaleEntityError";
import { InvalidHttpDateError } from "#voltis/modules/DateTime/Errors/InvalidHttpDateError";
import type { Context } from "#voltis/modules/Http/Context";
import { CsrfRequestNames } from "#voltis/modules/Http/Csrf/CsrfRequestNames";
import { ErrorPageRenderer } from "#voltis/modules/Http/ExceptionHandling/ErrorPageRenderer";
import { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { DefaultExceptionHandlerOptions } from "#voltis/modules/Http/ExceptionHandling/Types/DefaultExceptionHandlerOptions";
import { FallbackExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/FallbackExceptionHandler";
import { LoggedRequestAddress } from "#voltis/modules/Http/ExceptionHandling/LoggedRequestAddress";
import { ValidationFailureRedirect } from "#voltis/modules/Http/ExceptionHandling/ValidationFailureRedirect";
import { ConflictingForwardedHeadersException } from "#voltis/modules/Http/Exceptions/ConflictingForwardedHeadersException";
import { CsrfOriginException } from "#voltis/modules/Http/Exceptions/CsrfOriginException";
import { CsrfTokenMismatchException } from "#voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import { TooManyRequestsException } from "#voltis/modules/Http/Exceptions/TooManyRequestsException";
import { UntrustedHostException } from "#voltis/modules/Http/Exceptions/UntrustedHostException";
import { ServiceUnavailableException } from "#voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { ErrorViewRenderContext } from "#voltis/modules/Http/View/ErrorViewRenderContext";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";

export class DefaultExceptionHandler extends FallbackExceptionHandler
{
    /**
     * The message a form is sent back with when its CSRF token was no
     * longer the session's, shown beside the form as a field's message is.
     */
    private static readonly STALE_FORM_MESSAGE: string = "This page was open for too long before the form was sent. Please send it again.";

    /** The most of a header's value a refusal's log record keeps, in code points. */
    private static readonly LOGGED_HEADER_VALUE_CODE_POINTS: number = 200;

    private readonly errorPageRenderer: ErrorPageRenderer;
    private readonly urlGenerator: UrlGenerator | null;
    private readonly contentSecurityPolicyUsesNonce: boolean;
    private readonly showsRequestIdOnErrorResponses: boolean;

    public constructor(options: DefaultExceptionHandlerOptions = {})
    {
        super();

        this.errorPageRenderer = new ErrorPageRenderer(
            options.viewRenderer ?? new ViewRenderer(new HtmlSanitiser()),
            options.errorViews ?? ErrorViewMap.empty()
        );
        this.urlGenerator = options.urlGenerator ?? null;
        this.contentSecurityPolicyUsesNonce = options.contentSecurityPolicyUsesNonce === true;
        this.showsRequestIdOnErrorResponses = options.showsRequestIdOnErrorResponses !== false;
    }

    public report(error: unknown, context: Context): void
    {
        // The CSRF refusals and the forwarded-request firewall's are the
        // 4xx this handler records, at debug level: they say why a
        // request was refused, which is how a wrong `app.url`, proxy or
        // trusted-hosts setting is found, and the client is not told it.
        if (error instanceof CsrfOriginException || error instanceof CsrfTokenMismatchException)
        {
            DefaultExceptionHandler.reportCsrfRefusal(error, context);

            return;
        }

        if (error instanceof ConflictingForwardedHeadersException || error instanceof UntrustedHostException)
        {
            DefaultExceptionHandler.reportForwardedRequestRefusal(error, context);

            return;
        }

        // A refusal by one of the input limits is recorded the same way: a
        // request this application should accept, refused by a limit set
        // too low, is found from it. Only a limit throws this class, so a
        // MalformedInputException an application throws is not recorded.
        if (error instanceof InputLimitExceededException)
        {
            DefaultExceptionHandler.reportInputLimitRefusal(error, context);

            return;
        }

        if (error instanceof HttpException && error.statusCode < 500)
        {
            return;
        }

        // `ValidationException` is channel-agnostic, so it is not an
        // `HttpException`, but in HTTP terms it is a client error: a
        // 422, or a redirect back to the form that was submitted. Its
        // logging is suppressed like every other 4xx, so validation
        // failures do not flood production logs.
        if (error instanceof ValidationException)
        {
            return;
        }

        // `InvalidHttpDateError` lives in the datetime module
        // (channel-agnostic), but at the HTTP boundary every
        // realistic source is a peer-supplied malformed date
        // header — `If-Modified-Since: not a date` and friends.
        // The HTTP-side translation is 400 Bad Request; suppress
        // logging in line with every other 4xx so a peer with a
        // broken clock can't fill production logs by hitting any
        // endpoint that reads a date header.
        if (error instanceof InvalidHttpDateError)
        {
            return;
        }

        // `RecordNotFoundError` (and `EntityNotFoundError`, its subclass)
        // and `StaleEntityError` live in the database module (channel-
        // agnostic). At the HTTP boundary they are the 404 and the 409
        // `render()` answers with — a lookup that found nothing, a save
        // that met a row someone else changed — so their logging is
        // suppressed like every other 4xx.
        if (error instanceof RecordNotFoundError || error instanceof StaleEntityError)
        {
            return;
        }

        const statusCode = error instanceof HttpException ? error.statusCode : 500;
        const method = context.request.method;
        // A link's token rides in the query, so the address is written with
        // the value of every query parameter that may carry a secret replaced.
        const url = LoggedRequestAddress.hidingSecrets(context.request.pathWithQueryString);

        // The thrown value itself, so the log writes all of it: its stack,
        // its own fields, its cause chain (`Logging/Formatters/LogValueNormaliser`).
        log().channel("HTTP").error(
            `Unhandled exception on ${method} ${url}`,
            {
                method,
                url,
                statusCode,
                error: error,
            }
        );
    }

    public async render(error: unknown, context: Context): Promise<void>
    {
        if (error instanceof ValidationException)
        {
            // A form a browser submitted is sent back to the page it came
            // from, with its errors and input flashed for that page to
            // show. Every other request gets the 422 below.
            const redirect = await ValidationFailureRedirect.attempt(error, context);

            if (redirect.outcome === "redirected")
            {
                return;
            }

            // `ValidationException` is channel-agnostic — it does
            // not carry a status code. The HTTP boundary is the
            // right place to map it to 422 Unprocessable Entity,
            // which is the documented contract for the validation
            // pipeline's HTTP response shape. Other channels (CLI,
            // jobs) have their own handler chains that translate
            // the same exception however their transport requires.
            this.renderNegotiated(
                context,
                HttpStatus.UNPROCESSABLE_ENTITY,
                error.code,
                error.message,
                error.errors
            );
            return;
        }

        if (error instanceof CsrfTokenMismatchException)
        {
            // A form sent from one of the application's own pages with a
            // token that is no longer the session's is sent back to its
            // page with a message. Every other request gets the 403 below.
            const redirect = await DefaultExceptionHandler.sendStaleFormBack(error, context);

            if (redirect.outcome === "redirected")
            {
                return;
            }

            this.renderNegotiated(context, error.statusCode, error.code, error.clientMessage);
            return;
        }

        if (error instanceof TooManyRequestsException)
        {
            if (error.retryAfter !== null)
            {
                context.response.setHeader("Retry-After", String(error.retryAfter));
            }

            this.renderNegotiated(context, error.statusCode, error.code, error.clientMessage);
            return;
        }

        if (error instanceof ServiceUnavailableException)
        {
            if (error.retryAfter !== null)
            {
                context.response.setHeader("Retry-After", String(error.retryAfter));
            }

            this.renderNegotiated(context, error.statusCode, error.code, error.clientMessage);
            return;
        }

        if (error instanceof HttpException)
        {
            this.renderNegotiated(context, error.statusCode, error.code, error.clientMessage);
            return;
        }

        if (error instanceof InvalidHttpDateError)
        {
            // The HTTP-boundary translation for a malformed peer-
            // supplied date header. Mirrors the ValidationException
            // → 422 mapping above: the error class itself lives in
            // a channel-agnostic module (datetime), and the HTTP
            // layer owns the translation to a status code. Without
            // this mapping a thrown `InvalidHttpDateError` would
            // fall through to the 500 path below, which is wrong
            // for peer input — the input is malformed, not the
            // server.
            this.renderNegotiated(context, HttpStatus.BAD_REQUEST, error.code, error.message);
            return;
        }

        if (error instanceof RecordNotFoundError)
        {
            // A lookup that found nothing — a repository's `findOrFail()`,
            // or a builder's `firstOrFail()` — is the resource the request
            // named not existing. The error lives in the database module,
            // and the HTTP layer owns its translation to 404 Not Found, as
            // for the date header above. The body is the generic one an
            // unmatched route gets: the error's message carries the
            // statement text, which never reaches a client.
            this.renderNotFound(context);
            return;
        }

        if (error instanceof StaleEntityError)
        {
            // A save that met a row someone else changed or deleted since
            // this request loaded it, or a version the caller saw that no
            // longer stands: 409 Conflict, with a generic body, since the
            // message names the table.
            this.renderNegotiated(context, HttpStatus.CONFLICT, "conflict", "Conflict");
            return;
        }

        this.renderNegotiated(context, HttpStatus.INTERNAL_SERVER_ERROR, "internal_server_error", "Internal Server Error");
    }

    /**
     * Sends a form refused for its CSRF token back to its page, when the
     * browser marked the request as sent from one of the application's
     * own pages. The session behind such a form has most often ended
     * while its page was open, so the visitor is told to send it again.
     *
     * What was typed is flashed back only when the request arrived with a
     * stored session. A request with none then stores one small session
     * at most, never the up to 64 KiB a form's input can be.
     */
    private static async sendStaleFormBack(
        error: CsrfTokenMismatchException,
        context: Context
    ): Promise<{ readonly outcome: "redirected" } | { readonly outcome: "not-redirected" }>
    {
        if (error.isFromOwnPage === false)
        {
            return { outcome: "not-redirected" };
        }

        return await ValidationFailureRedirect.sendBackToForm(context, {
            fieldErrors: { [CsrfRequestNames.FORM_FIELD_NAME]: [DefaultExceptionHandler.STALE_FORM_MESSAGE] },
            flashesSubmittedInput: context.hasSession() && context.session.id !== null,
            refusalDescription: "A form refused for its CSRF token",
            answerWhenNotRedirected: "a 403",
        });
    }

    /**
     * Records a request the CSRF check refused, with what the request
     * said of where it came from beside the application's own origin, so
     * a wrong `app.url` can be told from another site's request. No token
     * is ever written. The header values are the client's own, so each is
     * cut to a fixed length.
     *
     * Every refusal is recorded at debug level, like the other answers to
     * a client's mistake, which this handler does not record at all. A
     * page with no token yet has its first request refused once by design,
     * and anyone can send requests from another site, so a record at a
     * higher level would fill the log with what needs no action.
     */
    private static reportCsrfRefusal(error: CsrfOriginException | CsrfTokenMismatchException, context: Context): void
    {
        const request = context.request;
        const comparedOrigins = error.comparedOrigins;
        const refusal = {
            method: request.method,
            path: request.path,
            ...(request.id === null ? {} : { requestId: request.id }),
            code: error.code,
            secFetchSite: DefaultExceptionHandler.cutForLog(comparedOrigins.secFetchSite),
            originHeader: DefaultExceptionHandler.cutForLog(comparedOrigins.originHeader),
            applicationOrigin: comparedOrigins.applicationOrigin,
        };

        if (error instanceof CsrfOriginException)
        {
            log().channel("HTTP").debug(
                "A request that would change something was refused because it was not sent from one of this " +
                "application's own pages. A page of another origin sent it, a sibling subdomain included, or 'app.url' in " +
                "config/app.ts is not the address this application is served at. The record holds what the request said of " +
                "where it came from, beside this application's origin, which is null when 'app.url' is empty.",
                refusal
            );

            return;
        }

        log().channel("HTTP").debug(
            DefaultExceptionHandler.describeTokenRefusal(error),
            { ...refusal, hasSubmittedToken: error.hasSubmittedToken }
        );
    }

    /**
     * The message of a refused token's log record: what the request
     * carried and where it said it came from, then what follows from it.
     */
    private static describeTokenRefusal(error: CsrfTokenMismatchException): string
    {
        const whatTheRequestCarried = error.hasSubmittedToken
            ? "a CSRF token that is not the session's current token"
            : "no CSRF token";

        if (error.isFromOwnPage)
        {
            return `A request from one of this application's own pages carried ${whatTheRequestCarried}. Its answer ` +
                "carries the session's current token, for the page to send the request again with.";
        }

        return `A request that would change something carried ${whatTheRequestCarried}, and said nothing of where it ` +
            "came from, as a client that is not a browser does. A route that such a client calls belongs in a group " +
            "without the CSRF middleware, unless the client sends the session's token as a page does.";
    }

    /**
     * Records a request the forwarded-request firewall refused, with
     * what the client is not told: what the edge proxy must send, or the
     * host the trusted-hosts allowlist does not name, cut to a fixed
     * length since the client sent it. At debug level, as the CSRF
     * refusals are, since anyone can send such a request.
     */
    private static reportForwardedRequestRefusal(
        error: ConflictingForwardedHeadersException | UntrustedHostException,
        context: Context
    ): void
    {
        const request = context.request;
        const refusal = {
            method: request.method,
            path: request.path,
            ...(request.id === null ? {} : { requestId: request.id }),
            code: error.code,
        };

        if (error instanceof ConflictingForwardedHeadersException)
        {
            log().channel("HTTP").debug(
                "A request was refused because a trusted proxy sent both the RFC 7239 Forwarded header and one or more " +
                "legacy X-Forwarded-* headers. With 'http.useForwardedHeader' on, the edge proxy must send only Forwarded " +
                "and strip the legacy headers.",
                refusal
            );

            return;
        }

        log().channel("HTTP").debug(
            "A request was refused because its host is not in 'http.trustedHosts'. When the host is one this " +
            "application serves, add it to that setting.",
            { ...refusal, host: DefaultExceptionHandler.cutForLog(request.host()) }
        );
    }

    /**
     * Records a request refused for input past one of the input limits,
     * with the limit's setting and value, which the client is not told
     * for a JSON body. Nothing the client sent is recorded. At debug
     * level, as the CSRF refusals are, since anyone can send such a
     * request.
     */
    private static reportInputLimitRefusal(error: InputLimitExceededException, context: Context): void
    {
        const request = context.request;

        log().channel("HTTP").debug(
            "A request was refused because its input is past one of the input limits in config/http.ts. When it is a " +
            "request this application should accept, raise the setting the record names.",
            {
                method: request.method,
                path: request.path,
                ...(request.id === null ? {} : { requestId: request.id }),
                code: error.code,
                setting: error.limitSetting,
                limit: error.limit,
            }
        );
    }

    /** A header's value as a log record holds it: its first 200 code points, or `null` when the request sent none. */
    private static cutForLog(headerValue: string | null): string | null
    {
        if (headerValue === null)
        {
            return null;
        }

        return [...headerValue].slice(0, DefaultExceptionHandler.LOGGED_HEADER_VALUE_CODE_POINTS).join("");
    }

    public renderServerError(context: Context): void
    {
        try
        {
            this.renderNegotiated(
                context,
                HttpStatus.INTERNAL_SERVER_ERROR,
                "internal_server_error",
                "Internal Server Error"
            );
        }
        catch (renderError)
        {
            // Absolute last resort. renderServerError is itself a fallback (a
            // crashed handler, a failed cookie flush), so it must never throw —
            // a throw here escapes the kernel as an unhandled rejection. If even
            // the negotiated render fails (a pathological Accept header, an
            // ErrorPageRenderer fault), reset and emit the minimal JSON 500 that
            // cannot itself throw, so a response always reaches the client.
            log().channel("HTTP").error(
                "The default 500 renderer failed — emitting the minimal JSON fallback.",
                { error: renderError }
            );

            context.response.reset();
            context.response.json(
                this.withRequestId({ code: "internal_server_error", message: "500 Internal Server Error" }, context),
                HttpStatus.INTERNAL_SERVER_ERROR
            );
        }
    }

    public renderNotFound(context: Context): void
    {
        this.renderNegotiated(context, HttpStatus.NOT_FOUND, "not_found", "Not Found");
    }

    public renderMethodNotAllowed(context: Context, allowHeader: string): void
    {
        context.response.setHeader("Allow", allowHeader);
        this.renderNegotiated(context, HttpStatus.METHOD_NOT_ALLOWED, "method_not_allowed", "Method Not Allowed");
    }

    /**
     * Render an error response in the format the client prefers.
     *
     * JSON clients (and AJAX requests) get the framework's stable
     * `{ code, message, errors?, requestId? }` shape; browsers and other HTML clients
     * get the page the {@link ErrorPageRenderer} renders: the view the
     * application mapped to the status, or the built-in page. The decision
     * is the request's own `wantsJson()` — so the same exception is a JSON
     * body for an API caller and an HTML page for a browser, with no
     * per-handler work.
     *
     * `message` says what went wrong without the status. The JSON body's
     * `message` is the status followed by it (`404 Not Found`); the page
     * is given the two apart, so it shows the status once.
     *
     * The page's views render with no session to read, whichever route
     * failed, and are given only the status, the message, the field
     * errors and the request's id, so an error view shows no more than
     * the built-in page.
     *
     * Both shapes carry the request's id when the request has one and
     * `http.requestId.errorResponses` is on: the JSON body as `requestId`,
     * and the page as the `requestId` an error view is given.
     *
     * Any `Retry-After` / `Allow` headers set by the caller before this runs
     * persist through both branches (the content methods set only status,
     * body, and Content-Type).
     */
    private renderNegotiated(
        context: Context,
        status: HttpStatus,
        code: string,
        message: string,
        errors?: Readonly<Record<string, string[]>>
    ): void
    {
        // Negotiated errors render as JSON or HTML depending on the request's
        // Accept header, so they vary on it — signal caches accordingly.
        context.response.vary("Accept");

        if (context.request.wantsJson())
        {
            const envelopeMessage = `${status} ${message}`;

            context.response.json(
                this.withRequestId(
                    errors === undefined
                        ? { code: code, message: envelopeMessage }
                        : { code: code, message: envelopeMessage, errors: errors },
                    context
                ),
                status
            );

            return;
        }

        const errorPage = this.errorPageRenderer.render(
            {
                status: status,
                message: message,
                fieldErrors: errors ?? {},
                requestId: this.requestIdToShow(context),
            },
            new ErrorViewRenderContext(
                this.contentSecurityPolicyUsesNonce ? () => context.cspNonce : null,
                this.urlGenerator
            )
        );

        context.response.html(errorPage, status);
    }

    /**
     * The request's id as an error response may show it: the id, or
     * `null` when the request has none or `http.requestId.errorResponses`
     * is off.
     */
    private requestIdToShow(context: Context): string | null
    {
        return this.showsRequestIdOnErrorResponses ? context.request.id : null;
    }

    /**
     * The JSON error body with the request's id added as `requestId`,
     * or the body as it is when no id is to be shown, so a body never
     * carries an empty `requestId`.
     */
    private withRequestId<Envelope extends object>(envelope: Envelope, context: Context): Envelope | (Envelope & { readonly requestId: string })
    {
        const requestId = this.requestIdToShow(context);

        return requestId === null ? envelope : { ...envelope, requestId: requestId };
    }
}
