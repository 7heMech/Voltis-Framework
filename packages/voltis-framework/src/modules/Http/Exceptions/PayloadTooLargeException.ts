import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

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
 * Bun's transport-level `maxRequestBodySize` ceiling answers a body
 * beyond it with its own terse 413 instead: before the framework runs
 * for a declared `Content-Length`, and mid-read for a chunked body.
 * `RequestBodyStream` maps that mid-read rejection to this exception
 * too, but the client already has Bun's answer by then — this
 * exception's response covers the per-route limits beneath the ceiling.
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
