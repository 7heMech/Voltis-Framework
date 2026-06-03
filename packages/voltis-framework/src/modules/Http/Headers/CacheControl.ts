import { InvalidCacheDirectiveError } from "@voltis/modules/Http/Headers/Errors/InvalidCacheDirectiveError";

/**
 * Immutable builder for a `Cache-Control` response header value (RFC 9111).
 *
 * Construction starts from a cacheability factory (`public`, `private`,
 * `noStore`, `noCache`) or `empty`, after which fluent instance methods layer
 * on further directives. Every method returns a NEW instance — the value
 * object is never mutated in place — matching the `AcceptHeader` /
 * `ContentTypeHeader` value-object convention.
 *
 *     CacheControl.public().maxAge(31536000).immutable()
 *     // -> "public, max-age=31536000, immutable"
 *
 *     CacheControl.noStore()              // -> "no-store"
 *     CacheControl.private().maxAge(0).mustRevalidate()
 *     // -> "private, max-age=0, must-revalidate"
 *
 * Directives are emitted in a fixed, conventional order regardless of the
 * order they were added, so output is deterministic. The builder does NOT
 * police contradictory combinations a caller assembles (e.g. `no-store` with
 * `max-age`); it emits them verbatim and leaves directive semantics to the
 * caches that read them. `delta-seconds` arguments are validated strictly —
 * see {@link maxAge}.
 */
export class CacheControl
{
    // Fixed emission order (RFC 9111 directive tokens). Serialisation walks
    // this list, so the rendered header is deterministic no matter the order
    // directives were applied in.
    private static readonly DIRECTIVE_ORDER: readonly string[] = [
        "public",
        "private",
        "no-cache",
        "no-store",
        "max-age",
        "s-maxage",
        "must-revalidate",
        "proxy-revalidate",
        "no-transform",
        "immutable",
        "stale-while-revalidate",
        "stale-if-error",
    ];

    // Present directives only. The value is `true` for valueless directives
    // (e.g. `public`) or the already-stringified delta-seconds (e.g. `"3600"`).
    private readonly directives: ReadonlyMap<string, string | true>;

    private constructor(directives: ReadonlyMap<string, string | true>)
    {
        this.directives = directives;
    }

    /**
     * Start from an empty directive set, for building an arbitrary combination
     * that does not begin with one of the cacheability factories.
     */
    public static empty(): CacheControl
    {
        return new CacheControl(new Map());
    }

    /**
     * Start with `public` — the response may be stored by any cache, including
     * shared (proxy / CDN) caches.
     */
    public static public(): CacheControl
    {
        return CacheControl.empty().withFlag("public");
    }

    /**
     * Start with `private` — the response is intended for a single user and
     * must not be stored by shared caches (the browser cache is still allowed).
     */
    public static private(): CacheControl
    {
        return CacheControl.empty().withFlag("private");
    }

    /**
     * Start with `no-store` — no cache may store any part of the response.
     * The strongest directive; use for responses carrying sensitive data.
     */
    public static noStore(): CacheControl
    {
        return CacheControl.empty().withFlag("no-store");
    }

    /**
     * Start with `no-cache` — a stored response must be revalidated with the
     * origin before reuse. (Despite the name, this permits storage; it forbids
     * reuse without revalidation.)
     */
    public static noCache(): CacheControl
    {
        return CacheControl.empty().withFlag("no-cache");
    }

    /**
     * `max-age=<seconds>` — the freshness lifetime for private (and shared,
     * absent `s-maxage`) caches. `seconds` must be a non-negative integer.
     */
    public maxAge(seconds: number): CacheControl
    {
        return this.withDeltaSeconds("max-age", seconds);
    }

    /**
     * `s-maxage=<seconds>` — the freshness lifetime for shared caches,
     * overriding `max-age` for them. `seconds` must be a non-negative integer.
     */
    public sharedMaxAge(seconds: number): CacheControl
    {
        return this.withDeltaSeconds("s-maxage", seconds);
    }

    /**
     * `must-revalidate` — once stale, a cache must revalidate with the origin
     * and must not serve the stale response if the origin is unreachable.
     */
    public mustRevalidate(): CacheControl
    {
        return this.withFlag("must-revalidate");
    }

    /**
     * `proxy-revalidate` — like `must-revalidate`, but applies only to shared
     * caches.
     */
    public proxyRevalidate(): CacheControl
    {
        return this.withFlag("proxy-revalidate");
    }

    /**
     * `no-transform` — caches and proxies must not transform the payload
     * (e.g. recompress images).
     */
    public noTransform(): CacheControl
    {
        return this.withFlag("no-transform");
    }

    /**
     * `immutable` — the representation will not change over its freshness
     * lifetime, so clients need not revalidate on reload. Pair with a long
     * `max-age` for fingerprinted static assets.
     */
    public immutable(): CacheControl
    {
        return this.withFlag("immutable");
    }

    /**
     * `stale-while-revalidate=<seconds>` — a cache may serve a stale response
     * for up to `seconds` while it revalidates in the background. `seconds`
     * must be a non-negative integer.
     */
    public staleWhileRevalidate(seconds: number): CacheControl
    {
        return this.withDeltaSeconds("stale-while-revalidate", seconds);
    }

    /**
     * `stale-if-error=<seconds>` — a cache may serve a stale response for up to
     * `seconds` when revalidation fails with an error. `seconds` must be a
     * non-negative integer.
     */
    public staleIfError(seconds: number): CacheControl
    {
        return this.withDeltaSeconds("stale-if-error", seconds);
    }

    /**
     * Render the `Cache-Control` header value, e.g. `public, max-age=3600`.
     * Present directives are emitted in {@link DIRECTIVE_ORDER}; an empty
     * builder renders the empty string.
     */
    public toHeaderValue(): string
    {
        const parts: string[] = [];

        for (const token of CacheControl.DIRECTIVE_ORDER)
        {
            const value = this.directives.get(token);

            if (value === undefined)
            {
                continue;
            }

            parts.push(value === true ? token : `${token}=${value}`);
        }

        return parts.join(", ");
    }

    private withFlag(token: string): CacheControl
    {
        const next = new Map(this.directives);
        next.set(token, true);

        return new CacheControl(next);
    }

    private withDeltaSeconds(token: string, seconds: number): CacheControl
    {
        // RFC 9111 §1.2.2 delta-seconds: a non-negative decimal integer.
        // `Number.isInteger` rejects NaN, Infinity, and fractional values in
        // one check; the sign check rejects negatives. Fail loud rather than
        // silently flooring a value the caller clearly did not intend.
        if (Number.isInteger(seconds) === false || seconds < 0)
        {
            throw new InvalidCacheDirectiveError(
                token,
                `requires a non-negative integer number of seconds (RFC 9111 delta-seconds), received ${seconds}.`
            );
        }

        const next = new Map(this.directives);
        next.set(token, String(seconds));

        return new CacheControl(next);
    }
}
