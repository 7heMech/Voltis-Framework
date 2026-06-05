/**
 * Module-level base for errors thrown while parsing or validating
 * trusted-proxy inputs — IP addresses, CIDR ranges, and the
 * `config('http').trustedProxies` entries built from them.
 *
 * These are library / mechanism failures (a value could not be parsed
 * into the IP / CIDR grammar), not HTTP-status responses — so the base
 * extends `Error` directly rather than `HttpException`.
 *
 * The class is `abstract` and declares an `abstract readonly code` so
 * every subclass commits to a stable machine-readable identifier; a
 * subclass that forgets to declare `code` fails to compile rather than
 * shipping a silent `undefined`.
 */
export abstract class TrustedProxyError extends Error
{
    public static readonly displayName: string = "TrustedProxyError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "TrustedProxyError";
    }
}
