import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when a request to a signed route carries a missing, invalid, or
 * expired signature — rendered as 403 Forbidden. Distinct from the Encryption
 * module's `InvalidSignatureError` (a low-level HMAC-mismatch mechanism error):
 * this is the HTTP-boundary translation, which userland can render as a custom
 * "link expired" page by registering a handler for it.
 */
export class InvalidSignatureException extends HttpException
{
    public static override readonly displayName: string = "InvalidSignatureException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "invalid_signature",
            message ?? "The URL signature is missing, invalid, or has expired.",
            options
        );
        this.name = "InvalidSignatureException";
    }
}
