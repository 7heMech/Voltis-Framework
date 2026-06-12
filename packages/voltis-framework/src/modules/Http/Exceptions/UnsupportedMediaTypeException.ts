import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when the request declares (or fails to declare) a media type
 * the endpoint cannot consume — a `Content-Type: text/plain` body sent
 * to a JSON-validating route, a non-XML type passed to `request.xml()`,
 * or a `formData()` read on a request without the explicit form
 * Content-Type that form parsing requires.
 *
 * Renders as HTTP 415 Unsupported Media Type (RFC 9110 §15.5.16). This
 * is deliberately distinct from `MalformedBodyException` (HTTP 400):
 * 415 means "the declared type is not one this endpoint consumes" —
 * the body bytes are never read — while 400 means "the type was
 * acceptable but the content could not be parsed as that type". The
 * split gives clients an actionable signal: fix the Content-Type
 * header versus fix the payload.
 *
 * The offending media type (lower-cased, parameters stripped) is
 * carried on `mediaType` for handlers that want to log or branch on
 * it. `null` means the request declared no Content-Type at all on a
 * path that requires one.
 */
export class UnsupportedMediaTypeException extends HttpException
{
    public static override readonly displayName: string = "UnsupportedMediaTypeException";

    public readonly mediaType: string | null;

    public constructor(mediaType: string | null = null, message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            message ?? "Unsupported Media Type.",
            options
        );
        this.name = "UnsupportedMediaTypeException";
        this.mediaType = mediaType;
    }
}
