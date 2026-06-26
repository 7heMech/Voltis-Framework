/**
 * Thrown when `app.url` — the request-independent base every absolute URL is
 * built against — is unset or unusable. Three sites raise it:
 *
 *   - `HttpFrameworkModule.boot` at boot, when `app.url` is absent from
 *     `config/app.ts`. It is a required key: nearly every app builds absolute
 *     links (redirects, signed URLs, email/verification links), so a missing
 *     base is a misconfiguration, not a supported lighter mode. Set it to your
 *     public URL, or to `''` to opt out of absolute URL generation explicitly.
 *   - `HttpFrameworkModule.boot` at boot, when `app.url` is present but
 *     non-empty and NOT a well-formed absolute http(s) URL. A typo'd base
 *     (`'htp://x'`, `'example.com'`) fails loud here rather than on the first
 *     redirect or signed-URL request, where it would be later and noisier.
 *   - `UrlGenerator` at use, when an ABSOLUTE URL is requested while `app.url`
 *     is the empty-string opt-out. The opt-out means "this app builds no
 *     absolute URLs", so actually building one is a usage error surfaced at the
 *     call — never a silently relative URL emitted where an absolute was asked.
 *
 * This is a library / mechanism failure (a config value is unusable), not an
 * HTTP-status response, so it extends `Error` directly rather than
 * `HttpException` — mirroring `HttpConfigMissingError` / `InvalidBodySizeLimitError`.
 */
export class InvalidApplicationUrlError extends Error
{
    public static readonly displayName: string = "InvalidApplicationUrlError";

    public readonly code = "http-invalid-application-url" as const;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "InvalidApplicationUrlError";
    }
}
