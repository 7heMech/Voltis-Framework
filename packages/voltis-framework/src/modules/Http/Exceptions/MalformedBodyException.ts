import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when the incoming HTTP request body cannot be parsed in the
 * shape the route expects — typically a malformed JSON document on a
 * `Content-Type: application/json` request, or a multipart payload
 * whose syntax the form decoder rejects.
 *
 * Renders as HTTP 400 Bad Request. Two deliberate distinctions place
 * this exception in the middle of the body-failure spectrum:
 * `UnsupportedMediaTypeException` (HTTP 415) means "the declared
 * Content-Type is not one this endpoint consumes — the body was never
 * read", and `ValidationException` (HTTP 422 Unprocessable Entity)
 * means "the body parsed cleanly but its contents fail validation".
 * This one means "the media type was acceptable, but the content
 * could not be parsed as that type". The three cases hit different
 * status codes per the HTTP spec, and they also benefit from
 * different userland handling — userland may want to log
 * malformed-body events distinctly from validation failures (e.g. as
 * a possible client misconfiguration or abuse signal).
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
