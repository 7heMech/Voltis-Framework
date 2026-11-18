import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { InvalidHttpDateError } from "@voltis/modules/DateTime/Errors/InvalidHttpDateError";
import type { Context } from "@voltis/modules/Http/Context";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ErrorPageRenderer } from "@voltis/modules/Http/ExceptionHandling/ErrorPageRenderer";
import { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { DefaultExceptionHandlerOptions } from "@voltis/modules/Http/ExceptionHandling/Types/DefaultExceptionHandlerOptions";
import { FallbackExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/FallbackExceptionHandler";
import { ValidationFailureRedirect } from "@voltis/modules/Http/ExceptionHandling/ValidationFailureRedirect";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { ErrorViewRenderContext } from "@voltis/modules/Http/View/ErrorViewRenderContext";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

export class DefaultExceptionHandler extends FallbackExceptionHandler
{
    private readonly errorPageRenderer: ErrorPageRenderer;
    private readonly urlGenerator: UrlGenerator | null;
    private readonly contentSecurityPolicyUsesNonce: boolean;

    public constructor(options: DefaultExceptionHandlerOptions = {})
    {
        super();

        this.errorPageRenderer = new ErrorPageRenderer(
            options.viewRenderer ?? new ViewRenderer(new HtmlSanitiser()),
            options.errorViews ?? ErrorViewMap.empty()
        );
        this.urlGenerator = options.urlGenerator ?? null;
        this.contentSecurityPolicyUsesNonce = options.contentSecurityPolicyUsesNonce === true;
    }

    public report(error: unknown, context: Context): void
    {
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
        const url = context.request.pathWithQueryString;

        log().channel("HTTP").error(
            `Unhandled exception on ${method} ${url}`,
            {
                method,
                url,
                statusCode,
                error: ThrownValueDescriber.messageOf(error),
                stack: ThrownValueDescriber.stackOf(error),
                cause: ThrownValueDescriber.causeOf(error),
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
                this.prefixStatus(HttpStatus.UNPROCESSABLE_ENTITY, error.message),
                error.errors
            );
            return;
        }

        if (error instanceof TooManyRequestsException)
        {
            if (error.retryAfter !== null)
            {
                context.response.setHeader("Retry-After", String(error.retryAfter));
            }

            this.renderNegotiated(context, error.statusCode, error.code, this.prefixStatus(error.statusCode, error.message));
            return;
        }

        if (error instanceof ServiceUnavailableException)
        {
            if (error.retryAfter !== null)
            {
                context.response.setHeader("Retry-After", String(error.retryAfter));
            }

            this.renderNegotiated(context, error.statusCode, error.code, this.prefixStatus(error.statusCode, error.message));
            return;
        }

        if (error instanceof HttpException)
        {
            this.renderNegotiated(context, error.statusCode, error.code, this.prefixStatus(error.statusCode, error.message));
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
            this.renderNegotiated(context, HttpStatus.BAD_REQUEST, error.code, this.prefixStatus(HttpStatus.BAD_REQUEST, error.message));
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
            this.renderNegotiated(context, HttpStatus.CONFLICT, "conflict", "409 Conflict");
            return;
        }

        this.renderNegotiated(context, HttpStatus.INTERNAL_SERVER_ERROR, "internal_server_error", "500 Internal Server Error");
    }

    public renderServerError(context: Context): void
    {
        try
        {
            this.renderNegotiated(
                context,
                HttpStatus.INTERNAL_SERVER_ERROR,
                "internal_server_error",
                "500 Internal Server Error"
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
                {
                    error: ThrownValueDescriber.messageOf(renderError),
                    stack: ThrownValueDescriber.stackOf(renderError),
                }
            );

            context.response.reset();
            context.response.json(
                { code: "internal_server_error", message: "500 Internal Server Error" },
                HttpStatus.INTERNAL_SERVER_ERROR
            );
        }
    }

    public renderNotFound(context: Context): void
    {
        this.renderNegotiated(context, HttpStatus.NOT_FOUND, "not_found", "404 Not Found");
    }

    public renderMethodNotAllowed(context: Context, allowHeader: string): void
    {
        context.response.setHeader("Allow", allowHeader);
        this.renderNegotiated(context, HttpStatus.METHOD_NOT_ALLOWED, "method_not_allowed", "405 Method Not Allowed");
    }

    /**
     * Render an error response in the format the client prefers.
     *
     * JSON clients (and AJAX requests) get the framework's stable
     * `{ code, message, errors? }` shape; browsers and other HTML clients
     * get the page the {@link ErrorPageRenderer} renders: the view the
     * application mapped to the status, or the built-in page. The decision
     * is the request's own `wantsJson()` — so the same exception is a JSON
     * body for an API caller and an HTML page for a browser, with no
     * per-handler work.
     *
     * The page's views render with no session to read, whichever route
     * failed, and are given only the status, the message and the field
     * errors, so an error view shows no more than the built-in page.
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
            context.response.json(
                errors === undefined
                    ? { code: code, message: message }
                    : { code: code, message: message, errors: errors },
                status
            );

            return;
        }

        const errorPage = this.errorPageRenderer.render(
            { status: status, message: message, fieldErrors: errors ?? {} },
            new ErrorViewRenderContext(
                this.contentSecurityPolicyUsesNonce ? () => context.cspNonce : null,
                this.urlGenerator
            )
        );

        context.response.html(errorPage, status);
    }

    private prefixStatus(statusCode: number, message: string): string
    {
        return `${statusCode} ${message}`;
    }
}
