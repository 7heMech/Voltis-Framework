import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when the incoming HTTP request body cannot be parsed in the
 * shape the route expects — typically a malformed JSON document on a
 * `Content-Type: application/json` request, or a request whose
 * Content-Type advertises a format the endpoint cannot consume.
 *
 * Renders as HTTP 400 Bad Request. This is deliberately distinct from
 * `ValidationException` (HTTP 422 Unprocessable Entity): the latter
 * means "the body parsed cleanly but its contents fail validation",
 * whereas this one means "the body could not be parsed at all". The
 * two cases hit different status codes per the HTTP spec, and they
 * also benefit from different userland handling — userland may want
 * to log malformed-body events distinctly from validation failures
 * (e.g. as a possible client misconfiguration or abuse signal).
 *
 * The original parser error (if any) is preserved via `cause` so
 * diagnostics — including the `DefaultExceptionHandler`'s log output —
 * keep the underlying `SyntaxError` available for inspection without
 * leaking it into the HTTP response body.
 */
export class MalformedBodyException extends HttpException
{
    public static override readonly displayName: string = "MalformedBodyException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.BAD_REQUEST,
            "malformed_body",
            message ?? "The request body could not be parsed.",
            options
        );
        this.name = "MalformedBodyException";
    }
}
