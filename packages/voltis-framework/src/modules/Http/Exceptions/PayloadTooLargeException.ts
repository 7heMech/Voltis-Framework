import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { HttpExceptionOptions } from "#voltis/modules/Http/Types/HttpExceptionOptions";

/**
 * Thrown when an incoming request body exceeds the effective body-size
 * limit for the matched route — the route's `.maxBodySize(...)` override
 * when declared, otherwise the global `http.maxBodySize` config value.
 *
 * The framework raises it at each layer of that limit: the kernel's
 * `Content-Length` pre-check (an honestly-declared oversized body is
 * rejected before anything is buffered); the body-read layer in
 * `HttpRequestBody` (a body whose `Content-Length` was absent or
 * untruthful is rejected after buffering but before any parsing or
 * validation runs); and the per-chunk tally in `RequestBodyStream` (a
 * `request.bodyStream()` consumer crossing the limit mid-stream is
 * rejected before the overrunning chunk is delivered, without buffering
 * the rest).
 *
 * Renders as HTTP 413 Payload Too Large (RFC 9110: "Content Too Large").
 * Bun's transport-level `maxRequestBodySize` ceiling — set a fixed margin
 * above the largest limit, so the layers above answer first — sends its
 * own terse 413 for a body beyond it: before the framework runs for a
 * declared `Content-Length`, and mid-read for a chunked body. Both read
 * modes map that mid-read rejection to this exception too (see
 * `TransportCeilingRejection`), so the request unwinds as a client error
 * rather than an unhandled 500, though the client already has Bun's
 * answer by then.
 */
export class PayloadTooLargeException extends HttpException
{
    public static override readonly displayName: string = "PayloadTooLargeException";

    public constructor(message?: string, options?: HttpExceptionOptions)
    {
        super(
            HttpStatus.PAYLOAD_TOO_LARGE,
            "payload_too_large",
            message ?? "Payload Too Large",
            options
        );
        this.name = "PayloadTooLargeException";
    }
}
