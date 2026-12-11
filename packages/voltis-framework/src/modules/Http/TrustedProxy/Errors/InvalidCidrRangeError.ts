import { TrustedProxyError } from "#voltis/modules/Http/TrustedProxy/Errors/TrustedProxyError";

/**
 * Thrown by {@link IpRange.parse} — and therefore by
 * `TrustedProxyConfiguration.fromConfig` at boot — when a configured
 * trusted-proxy entry is not a valid IP or CIDR range: a malformed
 * address, a non-numeric prefix, or a prefix outside `[0, 32]` (IPv4) /
 * `[0, 128]` (IPv6).
 *
 * This fails the boot deliberately. A typo'd trusted-proxy entry must be
 * visible immediately, never silently downgraded to "trust nobody" — a
 * silent downgrade would leave the app reading client IPs from the proxy
 * socket while the operator believed forwarded headers were honoured.
 */
export class InvalidCidrRangeError extends TrustedProxyError
{
    public static override readonly displayName: string = "InvalidCidrRangeError";

    public override readonly code = "invalid-cidr-range" as const;
    public readonly input: string;

    public constructor(input: string, reason?: string, options?: { cause?: unknown })
    {
        const reasonClause = reason !== undefined ? ` ${reason}` : "";
        super(`Value ${JSON.stringify(input)} is not a valid IP address or CIDR range.${reasonClause}`, options);
        this.name = "InvalidCidrRangeError";
        this.input = input;
    }
}
