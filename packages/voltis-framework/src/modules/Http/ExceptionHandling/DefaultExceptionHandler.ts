import type { Context } from "@voltis/modules/Http/Context";
import { ExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandler";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { log } from "@voltis/modules/Logging/Helpers/log";

export class DefaultExceptionHandler extends ExceptionHandler
{
    public report(error: unknown): void
    {
        if (error instanceof HttpException && error.statusCode < 500)
        {
            return;
        }

        log().channel("HTTP").error("An unhandled exception occurred.", { error });
    }

    public render(error: unknown, context: Context): void
    {
        if (error instanceof ValidationException)
        {
            context.response.json(
                { message: error.message, errors: error.errors },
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

            context.response.json({ message: error.message }, error.statusCode);
            return;
        }

        if (error instanceof HttpException)
        {
            context.response.json({ message: error.message }, error.statusCode);
            return;
        }

        context.response.json(
            { message: "Internal Server Error" },
            HttpStatus.INTERNAL_SERVER_ERROR
        );
    }

    public renderNotFound(context: Context): void
    {
        context.response.json({ message: "Not Found" }, HttpStatus.NOT_FOUND);
    }

    public renderMethodNotAllowed(context: Context, allowHeader: string): void
    {
        context.response
            .setHeader("Allow", allowHeader)
            .json({ message: "Method Not Allowed" }, HttpStatus.METHOD_NOT_ALLOWED);
    }
}
