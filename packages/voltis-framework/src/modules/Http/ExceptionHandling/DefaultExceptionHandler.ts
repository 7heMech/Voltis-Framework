import type { Context } from "@voltis/modules/Http/Context";
import { FrameworkExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/FrameworkExceptionHandler";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { log } from "@voltis/modules/Logging/Helpers/log";

export class DefaultExceptionHandler extends FrameworkExceptionHandler
{
    public report(error: unknown, context: Context): void
    {
        if (error instanceof HttpException && error.statusCode < 500)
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
            context.response.json(
                {
                    code: error.code,
                    message: this.prefixStatus(error.statusCode, error.message),
                    errors: error.errors,
                },
                error.statusCode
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
