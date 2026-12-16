import { TrustedProxyError } from "#voltis/modules/Http/TrustedProxy/Errors/TrustedProxyError";

/**
 * Thrown by {@link IpAddress.parse} when a string is not a valid IPv4
 * or IPv6 address.
 *
 * The non-throwing {@link IpAddress.tryParse} returns `null` instead —
 * that is the variant used on the hot path (normalising forwarded-header
 * hops), where malformed values are expected and simply dropped rather
 * than surfaced as errors.
 */
export class InvalidIpAddressError extends TrustedProxyError
{
    public static override readonly displayName: string = "InvalidIpAddressError";

    public override readonly code = "invalid-ip-address" as const;
    public readonly input: string;

    public constructor(input: string, options?: { cause?: unknown })
    {
        super(`Value ${JSON.stringify(input)} is not a valid IPv4 or IPv6 address.`, options);
        this.name = "InvalidIpAddressError";
        this.input = input;
    }
}
