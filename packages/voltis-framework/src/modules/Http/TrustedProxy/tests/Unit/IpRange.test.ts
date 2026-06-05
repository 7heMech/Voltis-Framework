import { describe, expect, test } from "bun:test";

import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { IpRange } from "@voltis/modules/Http/TrustedProxy/Ip/IpRange";
import { InvalidCidrRangeError } from "@voltis/modules/Http/TrustedProxy/Errors/InvalidCidrRangeError";

function contains(range: string, candidate: string): boolean
{
    return IpRange.parse(range).contains(IpAddress.parse(candidate));
}

describe("IpRange", () => {
    describe("prefix boundaries", () => {
        test("/0 matches every address of the same family (and only that family)", () => {
            expect(contains("0.0.0.0/0", "203.0.113.1")).toBe(true);
            expect(contains("0.0.0.0/0", "10.0.0.1")).toBe(true);
            expect(IpRange.parse("0.0.0.0/0").contains(IpAddress.parse("2001:db8::1"))).toBe(false);

            expect(contains("::/0", "2001:db8::1")).toBe(true);
            expect(IpRange.parse("::/0").contains(IpAddress.parse("10.0.0.1"))).toBe(false);
        });

        test("/32 (IPv4) and /128 (IPv6) are exact single-host matches", () => {
            expect(contains("10.0.0.1/32", "10.0.0.1")).toBe(true);
            expect(contains("10.0.0.1/32", "10.0.0.2")).toBe(false);
            expect(contains("2001:db8::1/128", "2001:db8::1")).toBe(true);
            expect(contains("2001:db8::1/128", "2001:db8::2")).toBe(false);
        });

        test("a bare IP is treated as a full-length prefix", () => {
            expect(contains("10.1.2.3", "10.1.2.3")).toBe(true);
            expect(contains("10.1.2.3", "10.1.2.4")).toBe(false);
        });
    });

    describe("byte-aligned and partial-byte masks", () => {
        test("10.0.0.0/8 covers the whole first octet", () => {
            expect(contains("10.0.0.0/8", "10.255.255.255")).toBe(true);
            expect(contains("10.0.0.0/8", "11.0.0.0")).toBe(false);
        });

        test("192.168.1.0/23 exercises a non-byte-aligned prefix mask", () => {
            // /23 splits inside the third octet: 192.168.0.0–192.168.1.255.
            expect(contains("192.168.1.0/23", "192.168.0.0")).toBe(true);
            expect(contains("192.168.1.0/23", "192.168.1.255")).toBe(true);
            expect(contains("192.168.1.0/23", "192.168.2.0")).toBe(false);
        });

        test("a non-aligned base is treated as its network address", () => {
            // 10.0.0.5/8 behaves exactly as 10.0.0.0/8.
            expect(contains("10.0.0.5/8", "10.9.9.9")).toBe(true);
        });

        test("2001:db8::/32 covers the IPv6 prefix", () => {
            expect(contains("2001:db8::/32", "2001:db8:ffff::1")).toBe(true);
            expect(contains("2001:db8::/32", "2001:db9::1")).toBe(false);
        });
    });

    describe("cross-family and mapped IPv4", () => {
        test("an IPv4 CIDR contains an IPv4-mapped IPv6 candidate (post-collapse)", () => {
            // The dual-stack case: the peer arrives as ::ffff:10.0.0.5 but
            // the operator wrote the trust list as an IPv4 CIDR.
            expect(IpRange.parse("10.0.0.0/8").contains(IpAddress.parse("::ffff:10.0.0.5"))).toBe(true);
        });

        test("an IPv4 CIDR contains the UNCOMPRESSED mapped form too (trust gate, §R1)", () => {
            // Same dual-stack scenario, but the peer is reported in the fully-
            // expanded 0:0:0:0:0:ffff:a.b.c.d spelling. The gate must open for
            // the real proxy regardless of which mapped spelling the socket emits.
            expect(IpRange.parse("10.0.0.0/8").contains(IpAddress.parse("0:0:0:0:0:ffff:10.0.0.5"))).toBe(true);
        });

        test("candidate and range of different families never match", () => {
            expect(IpRange.parse("10.0.0.0/8").contains(IpAddress.parse("2001:db8::1"))).toBe(false);
            expect(IpRange.parse("2001:db8::/32").contains(IpAddress.parse("10.0.0.1"))).toBe(false);
        });
    });

    describe("rejects malformed ranges", () => {
        test("out-of-range prefixes and non-numeric / non-IP parts throw", () => {
            expect(() => IpRange.parse("10.0.0.0/33")).toThrow(InvalidCidrRangeError);
            expect(() => IpRange.parse("::/129")).toThrow(InvalidCidrRangeError);
            expect(() => IpRange.parse("10.0.0.0/-1")).toThrow(InvalidCidrRangeError);
            expect(() => IpRange.parse("10.0.0.0/abc")).toThrow(InvalidCidrRangeError);
            expect(() => IpRange.parse("not-an-ip/8")).toThrow(InvalidCidrRangeError);
        });

        test("tryParse returns null instead of throwing", () => {
            expect(IpRange.tryParse("10.0.0.0/33")).toBeNull();
            expect(IpRange.tryParse("garbage")).toBeNull();
        });

        test("a leading-zero prefix is rejected, mirroring the octet rule", () => {
            // `/^[0-9]+$/` alone would accept "08"/"032" and silently parse
            // 10.0.0.0/08 as /8. IpAddress rejects leading-zero octets to
            // avoid octal ambiguity; the prefix parser must be equally
            // strict so an octal-looking typo fails the boot rather than
            // being quietly normalised.
            expect(() => IpRange.parse("10.0.0.0/08")).toThrow(InvalidCidrRangeError);
            expect(() => IpRange.parse("10.0.0.0/032")).toThrow(InvalidCidrRangeError);
            expect(IpRange.tryParse("2001:db8::/064")).toBeNull();
        });

        test("a bare /0 (the default route) is still accepted — only multi-digit leading zeros are rejected", () => {
            // Regression guard: the leading-zero rule must not over-reach
            // and swallow the legitimate single-digit "0" prefix.
            expect(IpRange.tryParse("0.0.0.0/0")).not.toBeNull();
            expect(contains("0.0.0.0/0", "203.0.113.1")).toBe(true);
        });
    });

    describe("more prefix-mask boundaries", () => {
        test("a sub-byte IPv4 prefix (/1) masks within the first byte", () => {
            expect(contains("128.0.0.0/1", "200.0.0.0")).toBe(true);
            expect(contains("128.0.0.0/1", "127.255.255.255")).toBe(false);
        });

        test("a non-byte-aligned IPv6 prefix (/36) masks within the fifth byte", () => {
            // /36 = 4 whole bytes + 4 bits, so only the high nibble of byte 5
            // must match.
            expect(contains("2001:db8:8000::/36", "2001:db8:8fff::1")).toBe(true);
            expect(contains("2001:db8:8000::/36", "2001:db8:9000::1")).toBe(false);
        });

        test("a bare IPv6 address is an exact /128 match", () => {
            expect(contains("2001:db8::1", "2001:db8::1")).toBe(true);
            expect(contains("2001:db8::1", "2001:db8::2")).toBe(false);
        });
    });
});
