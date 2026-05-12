import type { Context } from "@voltis/modules/Http/Context";
import { FallbackExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/FallbackExceptionHandler";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { log } from "@voltis/modules/Logging/Helpers/log";

export class DefaultExceptionHandler extends FallbackExceptionHandler
{
    public report(error: unknown, context: Context): void
    {
        if (error instanceof HttpException && error.statusCode < 500)
        {
            return;
        }

        // `ValidationException` is no longer an `HttpException`
        // (it's channel-agnostic), but it still represents a
        // 4xx-equivalent client error in HTTP terms — a normal
        // 422 response. Suppress logging the same way we
        // suppress every other 4xx so validation failures don't
        // flood production logs.
        if (error instanceof ValidationException)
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
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
                cause: error instanceof Error && error.cause !== undefined ? error.cause : undefined,
            }
        );
    }

    public render(error: unknown, context: Context): void
    {
        if (error instanceof ValidationException)
        {
            // `ValidationException` is channel-agnostic — it does
            // not carry a status code. The HTTP boundary is the
            // right place to map it to 422 Unprocessable Entity,
            // which is the documented contract for the validation
            // pipeline's HTTP response shape. Other channels (CLI,
            // jobs) have their own handler chains that translate
            // the same exception however their transport requires.
            context.response.json(
                {
                    code: error.code,
                    message: this.prefixStatus(HttpStatus.UNPROCESSABLE_ENTITY, error.message),
                    errors: error.errors,
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
            return;
        }

        if (error instanceof TooManyRequestsException)
        {
            if (error.retryAfter !== null)
            {
                context.response.setHeader("Retry-After", String(error.retryAfter));
            }

            context.response.json(
                { code: error.code, message: this.prefixStatus(error.statusCode, error.message) },
                error.statusCode
            );
            return;
        }

        if (error instanceof ServiceUnavailableException)
        {
            if (error.retryAfter !== null)
            {
                context.response.setHeader("Retry-After", String(error.retryAfter));
            }

            context.response.json(
                { code: error.code, message: this.prefixStatus(error.statusCode, error.message) },
                error.statusCode
            );
            return;
        }

        if (error instanceof HttpException)
        {
            context.response.json(
                { code: error.code, message: this.prefixStatus(error.statusCode, error.message) },
                error.statusCode
            );
            return;
        }

        context.response.json(
            { code: "internal_server_error", message: "500 Internal Server Error" },
            HttpStatus.INTERNAL_SERVER_ERROR
        );
    }

    public renderNotFound(context: Context): void
    {
        context.response.json(
            { code: "not_found", message: "404 Not Found" },
            HttpStatus.NOT_FOUND
        );
    }

    public renderMethodNotAllowed(context: Context, allowHeader: string): void
    {
        context.response
            .setHeader("Allow", allowHeader)
            .json(
                { code: "method_not_allowed", message: "405 Method Not Allowed" },
                HttpStatus.METHOD_NOT_ALLOWED
            );
    }

    private prefixStatus(statusCode: number, message: string): string
    {
        return `${statusCode} ${message}`;
    }
}
