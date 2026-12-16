import { HttpHeaderError } from "#voltis/modules/Http/Headers/Errors/HttpHeaderError";

/**
 * Thrown when a `Cache-Control` directive is given an invalid argument —
 * principally a `delta-seconds` value (`max-age`, `s-maxage`,
 * `stale-while-revalidate`, `stale-if-error`) that is not a non-negative
 * integer. RFC 9111 §1.2.2 defines `delta-seconds` as a non-negative decimal
 * integer, so fractional, negative, or non-finite inputs cannot be expressed
 * and are rejected at the call site rather than silently floored.
 *
 * Raised from {@link CacheControl}. A programmer error, so it throws rather
 * than returning a `Result`.
 */
export class InvalidCacheDirectiveError extends HttpHeaderError
{
    public static override readonly displayName: string = "InvalidCacheDirectiveError";

    public override readonly code = "invalid-cache-directive" as const;
    public readonly directive: string;

    public constructor(directive: string, reason: string, options?: { cause?: unknown })
    {
        super(
            `Invalid \`${directive}\` Cache-Control directive: ${reason}`,
            options
        );
        this.name = "InvalidCacheDirectiveError";
        this.directive = directive;
    }
}
