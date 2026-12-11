import { InvalidIpAddressError } from "#voltis/modules/Http/TrustedProxy/Errors/InvalidIpAddressError";

export type IpAddressFamily = "ipv4" | "ipv6";

/**
 * An immutable, parsed IP address held as its normalised byte form —
 * 4 bytes for IPv4, 16 bytes for IPv6. The byte representation is what
 * makes CIDR containment (see {@link IpRange}) a simple, family-uniform
 * mask comparison rather than string arithmetic.
 *
 * ## IPv4-mapped IPv6 collapse (load-bearing for the trust gate)
 *
 * An address written as `::ffff:a.b.c.d` (or its hex form
 * `::ffff:aabb:ccdd`) is collapsed to its 4-byte IPv4 form with family
 * `ipv4`. This is not cosmetic: a dual-stack Bun socket can report a
 * connecting IPv4 proxy as `::ffff:10.0.0.1`, and the operator's trust
 * list will contain the plain IPv4 CIDR `10.0.0.0/8`. Without the
 * collapse the families would differ, the containment check would
 * return `false`, the trust gate would stay shut, and the real proxy
 * would be treated as an untrusted client — "works on an IPv4 dev box,
 * silently breaks behind a dual-stack load balancer". The collapse keeps
 * the two spellings of the same address comparable.
 *
 * IPv4-*compatible* addresses (`::a.b.c.d`, without the `ffff` marker)
 * are deliberately NOT collapsed — they are a deprecated, distinct form
 * and stay `ipv6`.
 */
export class IpAddress
{
    private readonly addressBytes: Uint8Array;
    private readonly addressFamily: IpAddressFamily;

    private constructor(addressBytes: Uint8Array, addressFamily: IpAddressFamily)
    {
        this.addressBytes = addressBytes;
        this.addressFamily = addressFamily;
    }

    /**
     * Parse a string into an {@link IpAddress}, throwing
     * {@link InvalidIpAddressError} on malformed input. Use
     * {@link tryParse} where invalid input is expected and should be
     * skipped rather than raised.
     */
    public static parse(value: string): IpAddress
    {
        const parsed = IpAddress.tryParse(value);

        if (parsed === null)
        {
            throw new InvalidIpAddressError(value);
        }

        return parsed;
    }

    /**
     * Non-throwing parse: returns `null` on malformed input. This is the
     * hot-path entry used when normalising forwarded-header hops, where
     * junk values are expected and simply dropped.
     */
    public static tryParse(value: string): IpAddress | null
    {
        // A colon means IPv6 (IPv4 never contains one); otherwise IPv4.
        if (value.includes(":"))
        {
            const ipv6Bytes = IpAddress.parseIpv6Bytes(value);

            if (ipv6Bytes === null)
            {
                return null;
            }

            if (IpAddress.isIpv4Mapped(ipv6Bytes))
            {
                return new IpAddress(ipv6Bytes.slice(12, 16), "ipv4");
            }

            return new IpAddress(ipv6Bytes, "ipv6");
        }

        const ipv4Bytes = IpAddress.parseIpv4Bytes(value);

        if (ipv4Bytes === null)
        {
            return null;
        }

        return new IpAddress(ipv4Bytes, "ipv4");
    }

    /**
     * Cheap validity check — `true` when {@link tryParse} would succeed.
     */
    public static isValid(value: string): boolean
    {
        return IpAddress.tryParse(value) !== null;
    }

    /**
     * The address family — `"ipv4"` (32-bit) or `"ipv6"` (128-bit).
     * Note IPv4-mapped IPv6 is reported as `"ipv4"` (see class docs).
     */
    public get family(): IpAddressFamily
    {
        return this.addressFamily;
    }

    /**
     * Total bit-width of the address: 32 for IPv4, 128 for IPv6. Used as
     * the implicit prefix length for a bare IP in {@link IpRange}.
     */
    public get bitLength(): number
    {
        return this.addressFamily === "ipv4" ? 32 : 128;
    }

    /**
     * A defensive copy of the normalised address bytes (length 4 or 16).
     */
    public toBytes(): Uint8Array
    {
        return this.addressBytes.slice();
    }

    /**
     * Byte-wise, family-aware equality. An IPv4 address and an IPv6
     * address are never equal — but an IPv4-mapped IPv6 literal equals
     * the plain IPv4 address it collapses to, because both normalise to
     * the same 4-byte `ipv4` value.
     */
    public equals(other: IpAddress): boolean
    {
        if (this.addressFamily !== other.addressFamily)
        {
            return false;
        }

        if (this.addressBytes.length !== other.addressBytes.length)
        {
            return false;
        }

        for (let index = 0; index < this.addressBytes.length; index++)
        {
            if (this.addressBytes[index] !== other.addressBytes[index])
            {
                return false;
            }
        }

        return true;
    }

    /**
     * Canonical string form — dotted-quad for IPv4, RFC 5952 compressed
     * form for IPv6. Intended for logging and diagnostics.
     */
    public toString(): string
    {
        if (this.addressFamily === "ipv4")
        {
            return `${this.addressBytes[0]}.${this.addressBytes[1]}.${this.addressBytes[2]}.${this.addressBytes[3]}`;
        }

        return IpAddress.formatIpv6(this.addressBytes);
    }

    private static parseIpv4Bytes(value: string): Uint8Array | null
    {
        const parts = value.split(".");

        if (parts.length !== 4)
        {
            return null;
        }

        const bytes = new Uint8Array(4);

        for (let index = 0; index < 4; index++)
        {
            const part = parts[index];

            if (part.length === 0 || part.length > 3)
            {
                return null;
            }

            for (let charIndex = 0; charIndex < part.length; charIndex++)
            {
                const code = part.charCodeAt(charIndex);

                if (code < 48 || code > 57)
                {
                    return null;
                }
            }

            // Reject a leading zero on a multi-digit octet (`01`, `00`)
            // so an octal-looking value can never be silently accepted
            // as decimal.
            if (part.length > 1 && part[0] === "0")
            {
                return null;
            }

            const octet = Number(part);

            if (octet > 255)
            {
                return null;
            }

            bytes[index] = octet;
        }

        return bytes;
    }

    private static parseIpv6Bytes(value: string): Uint8Array | null
    {
        // A zone identifier (`fe80::1%eth0`) is not a routable address —
        // reject it rather than silently stripping it.
        if (value.includes("%") || value.length === 0)
        {
            return null;
        }

        const doubleColonIndex = value.indexOf("::");
        const hasCompression = doubleColonIndex !== -1;

        let headPart: string;
        let tailPart: string;

        if (hasCompression)
        {
            // A second "::" is illegal — zero-compression may appear once.
            if (value.indexOf("::", doubleColonIndex + 1) !== -1)
            {
                return null;
            }

            headPart = value.slice(0, doubleColonIndex);
            tailPart = value.slice(doubleColonIndex + 2);
        }
        else
        {
            headPart = value;
            tailPart = "";
        }

        const headGroups = headPart.length > 0 ? headPart.split(":") : [];
        const tailGroups = tailPart.length > 0 ? tailPart.split(":") : [];

        // An embedded IPv4 dotted-quad can only be the final group, on
        // whichever side carries the address tail.
        const ipv4HostSide = hasCompression ? tailGroups : headGroups;
        let embeddedIpv4: Uint8Array | null = null;

        if (ipv4HostSide.length > 0 && ipv4HostSide[ipv4HostSide.length - 1].includes("."))
        {
            embeddedIpv4 = IpAddress.parseIpv4Bytes(ipv4HostSide[ipv4HostSide.length - 1]);

            if (embeddedIpv4 === null)
            {
                return null;
            }

            ipv4HostSide.pop();
        }

        const headBytes = IpAddress.hexGroupsToBytes(headGroups);
        const tailBytes = IpAddress.hexGroupsToBytes(tailGroups);

        if (headBytes === null || tailBytes === null)
        {
            return null;
        }

        const bytes = new Uint8Array(16);
        const embeddedByteCount = embeddedIpv4 === null ? 0 : 4;

        if (hasCompression)
        {
            const rightByteCount = tailBytes.length + embeddedByteCount;

            // "::" must expand to at least one 16-bit (2-byte) group, so
            // the explicit groups can occupy at most 14 of the 16 bytes.
            if (headBytes.length + rightByteCount > 14)
            {
                return null;
            }

            bytes.set(headBytes, 0);

            const rightOffset = 16 - rightByteCount;
            bytes.set(tailBytes, rightOffset);

            if (embeddedIpv4 !== null)
            {
                bytes.set(embeddedIpv4, rightOffset + tailBytes.length);
            }
        }
        else
        {
            // No compression: every byte must be accounted for exactly.
            if (headBytes.length + embeddedByteCount !== 16)
            {
                return null;
            }

            bytes.set(headBytes, 0);

            if (embeddedIpv4 !== null)
            {
                bytes.set(embeddedIpv4, headBytes.length);
            }
        }

        return bytes;
    }

    private static hexGroupsToBytes(groups: readonly string[]): Uint8Array | null
    {
        const bytes = new Uint8Array(groups.length * 2);

        for (let index = 0; index < groups.length; index++)
        {
            const group = groups[index];

            if (group.length === 0 || group.length > 4)
            {
                return null;
            }

            for (let charIndex = 0; charIndex < group.length; charIndex++)
            {
                if (!IpAddress.isHexDigit(group.charCodeAt(charIndex)))
                {
                    return null;
                }
            }

            const groupValue = parseInt(group, 16);
            bytes[index * 2] = (groupValue >> 8) & 0xff;
            bytes[index * 2 + 1] = groupValue & 0xff;
        }

        return bytes;
    }

    private static isHexDigit(code: number): boolean
    {
        return (code >= 48 && code <= 57)    // 0-9
            || (code >= 97 && code <= 102)   // a-f
            || (code >= 65 && code <= 70);   // A-F
    }

    private static isIpv4Mapped(bytes: Uint8Array): boolean
    {
        for (let index = 0; index < 10; index++)
        {
            if (bytes[index] !== 0)
            {
                return false;
            }
        }

        return bytes[10] === 0xff && bytes[11] === 0xff;
    }

    private static formatIpv6(bytes: Uint8Array): string
    {
        const groups: number[] = [];

        for (let index = 0; index < 16; index += 2)
        {
            groups.push((bytes[index] << 8) | bytes[index + 1]);
        }

        // Find the longest run of consecutive zero groups (length >= 2)
        // to replace with "::", per RFC 5952.
        let bestStart = -1;
        let bestLength = 0;
        let currentStart = -1;
        let currentLength = 0;

        for (let index = 0; index < groups.length; index++)
        {
            if (groups[index] === 0)
            {
                if (currentStart === -1)
                {
                    currentStart = index;
                    currentLength = 1;
                }
                else
                {
                    currentLength++;
                }

                if (currentLength > bestLength)
                {
                    bestLength = currentLength;
                    bestStart = currentStart;
                }
            }
            else
            {
                currentStart = -1;
                currentLength = 0;
            }
        }

        if (bestLength < 2)
        {
            return groups.map((group) => group.toString(16)).join(":");
        }

        const left = groups.slice(0, bestStart).map((group) => group.toString(16)).join(":");
        const right = groups.slice(bestStart + bestLength).map((group) => group.toString(16)).join(":");

        return `${left}::${right}`;
    }
}
