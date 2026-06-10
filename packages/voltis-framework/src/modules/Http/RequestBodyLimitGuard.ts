import type { Context } from "@voltis/modules/Http/Context";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";

/**
 * The kernel's `Content-Length` pre-check — the cheapest layer of the
 * request-body size enforcement. A request that honestly declares an
 * oversized body is rejected with 413 before middleware runs and
 * before a single body byte is buffered.
 *
 * A missing or non-numeric `Content-Length` passes through untouched:
 * those bodies are caught by the body-read layer in `HttpRequestBody`
 * (armed by the kernel via `request.applyBodyLimit`), with Bun's
 * `maxRequestBodySize` transport ceiling backstopping everything.
 */
export class RequestBodyLimitGuard
{
    public enforce(context: Context, effectiveLimitBytes: number): void
    {
        const declaredContentLength = context.request.header("Content-Length");

        if (declaredContentLength === null)
        {
            return;
        }

        const declaredBytes = Number(declaredContentLength);

        if (Number.isFinite(declaredBytes) === false)
        {
            return;
        }

        if (declaredBytes > effectiveLimitBytes)
        {
            throw new PayloadTooLargeException(
                `The declared request body size of ${declaredBytes} bytes exceeds ` +
                `the ${effectiveLimitBytes}-byte limit for this route.`
            );
        }
    }
}
