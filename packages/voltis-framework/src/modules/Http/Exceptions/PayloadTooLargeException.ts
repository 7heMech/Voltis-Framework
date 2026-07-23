import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when an incoming request body exceeds the effective body-size
 * limit for the matched route — the route's `.maxBodySize(...)` override
 * when declared, otherwise the global `http.maxBodySize` config value.
 *
 * The framework raises it from three places: the kernel's `Content-Length`
 * pre-check (an honestly-declared oversized body is rejected before
 * anything is buffered); the body-read layer in `HttpRequestBody` (a body
 * whose `Content-Length` was absent or untruthful is rejected after
 * buffering but before any parsing or validation runs); and the per-chunk
 * tally in `RequestBodyStream` (a `request.bodyStream()` consumer crossing
 * the limit mid-stream is rejected before the overrunning chunk is
 * delivered, without buffering the rest).
 *
 * Renders as HTTP 413 Payload Too Large (RFC 9110: "Content Too Large").
 * Note that Bun's transport-level `maxRequestBodySize` ceiling produces
 * its own terse 413 without ever invoking the framework — this exception
 * covers the framework-enforced per-route limits beneath that ceiling.
 */
export class PayloadTooLargeException extends HttpException
{
    public static override readonly displayName: string = "PayloadTooLargeException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.PAYLOAD_TOO_LARGE,
            "payload_too_large",
            message ?? "Payload Too Large.",
            options
        );
        this.name = "PayloadTooLargeException";
    }
}
