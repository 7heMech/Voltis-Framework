import { IpAddress } from "#voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import type { IpAddressFamily } from "#voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { InvalidCidrRangeError } from "#voltis/modules/Http/TrustedProxy/Errors/InvalidCidrRangeError";

/**
 * A single trusted-proxy entry: either a CIDR range (`10.0.0.0/8`,
 * `2001:db8::/32`) or a bare IP address (treated as a `/32` for IPv4,
 * `/128` for IPv6 — i.e. an exact single-host match).
 *
 * Containment is a family-uniform byte-mask comparison (see
 * {@link contains}). A non-aligned base such as `10.0.0.5/8` is
 * accepted and behaves as `10.0.0.0/8` — the host bits below the prefix
 * are ignored.
 */
export class IpRange
{
    private readonly baseAddress: IpAddress;
    private readonly prefixLength: number;

    private constructor(baseAddress: IpAddress, prefixLength: number)
    {
        this.baseAddress = baseAddress;
        this.prefixLength = prefixLength;
    }

    /**
     * Parse a CIDR range or bare IP, throwing {@link InvalidCidrRangeError}
     * on malformed input. This is what `TrustedProxyConfiguration.fromConfig`
     * uses at boot, so a typo'd entry fails the boot loudly.
     */
    public static parse(value: string): IpRange
    {
        const parsed = IpRange.tryParse(value);

        if (parsed === null)
        {
            throw new InvalidCidrRangeError(value);
        }

        return parsed;
    }

    /**
     * Non-throwing parse: returns `null` on malformed input.
     */
    public static tryParse(value: string): IpRange | null
    {
        const slashIndex = value.indexOf("/");

        if (slashIndex === -1)
        {
            const bareAddress = IpAddress.tryParse(value);

            if (bareAddress === null)
            {
                return null;
            }

            return new IpRange(bareAddress, bareAddress.bitLength);
        }

        const addressPart = value.slice(0, slashIndex);
        const prefixPart = value.slice(slashIndex + 1);
        const baseAddress = IpAddress.tryParse(addressPart);

        if (baseAddress === null)
        {
            return null;
        }

        // The prefix must be a plain non-negative integer — no sign, no
        // decimal point, no trailing characters — within the address's
        // bit-width.
        if (prefixPart.length === 0 || /^[0-9]+$/.test(prefixPart) === false)
        {
            return null;
        }

        // Reject a leading zero on a multi-digit prefix (`08`, `032`),
        // mirroring the leading-zero octet rule in IpAddress so the parser
        // is uniformly strict and an octal-looking typo can never be
        // silently accepted. A bare `0` (the /0 default route) is length 1,
        // so it is still allowed.
        if (prefixPart.length > 1 && prefixPart[0] === "0")
        {
            return null;
        }

        const prefixLength = Number(prefixPart);

        if (prefixLength > baseAddress.bitLength)
        {
            return null;
        }

        return new IpRange(baseAddress, prefixLength);
    }

    public get family(): IpAddressFamily
    {
        return this.baseAddress.family;
    }

    /**
     * Whether `candidate` falls inside this range.
     *
     * A candidate of a different family is never contained — note that
     * IPv4-mapped IPv6 was already collapsed to `ipv4` by
     * {@link IpAddress}, so this comparison is on the post-normalisation
     * family (write mapped ranges as IPv4 CIDRs, not IPv6).
     *
     * The match compares the high `prefixLength` bits: every whole byte
     * the prefix covers must be equal, plus the partial high-bits of the
     * next byte under a mask.
     */
    public contains(candidate: IpAddress): boolean
    {
        if (candidate.family !== this.baseAddress.family)
        {
            return false;
        }

        const baseBytes = this.baseAddress.toBytes();
        const candidateBytes = candidate.toBytes();
        const fullBytes = this.prefixLength >> 3;
        const remainderBits = this.prefixLength & 7;

        for (let index = 0; index < fullBytes; index++)
        {
            if (baseBytes[index] !== candidateBytes[index])
            {
                return false;
            }
        }

        if (remainderBits !== 0)
        {
            const mask = (0xff << (8 - remainderBits)) & 0xff;

            if ((baseBytes[fullBytes] & mask) !== (candidateBytes[fullBytes] & mask))
            {
                return false;
            }
        }

        return true;
    }
}
