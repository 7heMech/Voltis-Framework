import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown by the HTTP kernel's forwarded-header firewall when RFC 7239
 * mode (`config('http').useForwardedHeader`) is active and a request
 * from a trusted peer carries BOTH the RFC 7239 `Forwarded` header and
 * one or more legacy `X-Forwarded-*` headers.
 *
 * A correctly-configured RFC 7239 edge sends `Forwarded` and strips the
 * legacy family. Receiving both is ambiguous — and a known spoofing
 * vector — so the request is rejected with 400 rather than silently
 * choosing a source. This is the operator contract for enabling RFC 7239
 * mode: the edge proxy MUST strip `X-Forwarded-*`.
 *
 * The client is told only that its forwarded headers conflict, in
 * `clientMessage`. The message, which says what the edge proxy must
 * send, is the server's own.
 *
 * Userland-targetable via the HttpKernel's `exceptionHandlers`.
 */
export class ConflictingForwardedHeadersException extends HttpException
{
    public static override readonly displayName: string = "ConflictingForwardedHeadersException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.BAD_REQUEST,
            "conflicting_forwarded_headers",
            message ?? "Conflicting forwarded headers.",
            { cause: options?.cause, clientMessage: "Conflicting forwarded headers." }
        );
        this.name = "ConflictingForwardedHeadersException";
    }
}
