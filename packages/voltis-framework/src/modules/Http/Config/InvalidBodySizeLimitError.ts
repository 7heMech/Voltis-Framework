/**
 * Thrown when a request-body size limit is not a positive whole number
 * of bytes. Two sources raise it:
 *
 *   - `HttpFrameworkModule.register` at boot, when `http.maxBodySize`
 *     is missing from `config/http.ts` or malformed. `maxBodySize` is a
 *     required value: it is forwarded to `Bun.serve`'s
 *     `maxRequestBodySize` transport ceiling and enforced per-request
 *     by the kernel, so an absent or invalid value would silently leave
 *     the server on Bun's permissive default. Failing loud at boot
 *     keeps the contract honest and the fix mechanical.
 *   - Route registration, when `.maxBodySize(...)` (or a group's
 *     `maxBodySize` option) is called with an unusable value — surfaced
 *     at registration time rather than as a misbehaving limit on the
 *     first request.
 *
 * This is a library / mechanism failure (a config or registration value
 * is unusable), not an HTTP-status response, so it extends `Error`
 * directly rather than `HttpException` — mirroring
 * `HttpConfigMissingError`.
 */
export class InvalidBodySizeLimitError extends Error
{
    public static readonly displayName: string = "InvalidBodySizeLimitError";

    public readonly code = "http-invalid-body-size-limit" as const;

    public constructor(source: string, offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            `${source} must be a positive whole number of bytes — e.g. ` +
            `ByteSize.mebibytes(16) or 16777216 — but got ` +
            `${InvalidBodySizeLimitError.describeValue(offendingValue)}.`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidBodySizeLimitError";
    }

    private static describeValue(offendingValue: unknown): string
    {
        if (typeof offendingValue === "string")
        {
            return `'${offendingValue}'`;
        }

        return String(offendingValue);
    }
}
