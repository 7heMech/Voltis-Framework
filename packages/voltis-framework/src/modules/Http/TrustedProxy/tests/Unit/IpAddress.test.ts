import { describe, expect, test } from "bun:test";

import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { InvalidIpAddressError } from "@voltis/modules/Http/TrustedProxy/Errors/InvalidIpAddressError";

describe("IpAddress", () => {
    describe("IPv4 parsing", () => {
        test("parses the boundary and typical dotted-quad forms", () => {
            expect(IpAddress.parse("0.0.0.0").family).toBe("ipv4");
            expect(IpAddress.parse("255.255.255.255").family).toBe("ipv4");
            expect(IpAddress.parse("192.168.1.1").toString()).toBe("192.168.1.1");
            expect(IpAddress.parse("192.168.1.1").bitLength).toBe(32);
        });

        test("rejects malformed IPv4 — out-of-range octet, wrong arity, and leading zeros", () => {
            // Leading zeros are rejected so an octal-looking octet can never
            // be silently read as decimal.
            expect(IpAddress.tryParse("256.0.0.1")).toBeNull();
            expect(IpAddress.tryParse("1.2.3")).toBeNull();
            expect(IpAddress.tryParse("1.2.3.4.5")).toBeNull();
            expect(IpAddress.tryParse("01.2.3.4")).toBeNull();
            expect(IpAddress.tryParse("1.2.3.-1")).toBeNull();
            expect(IpAddress.tryParse("")).toBeNull();
        });
    });

    describe("IPv6 parsing", () => {
        test("parses compressed, loopback, full, and link-local forms", () => {
            expect(IpAddress.parse("::").family).toBe("ipv6");
            expect(IpAddress.parse("::1").family).toBe("ipv6");
            expect(IpAddress.parse("2001:db8::1").bitLength).toBe(128);
            expect(IpAddress.parse("2001:0db8:0000:0000:0000:0000:0000:0001").toString()).toBe("2001:db8::1");
            expect(IpAddress.parse("fe80::1").family).toBe("ipv6");
        });

        test("rejects malformed IPv6 — double '::', over-long group, and non-hex", () => {
            expect(IpAddress.tryParse(":::")).toBeNull();
            expect(IpAddress.tryParse("2001:db8::1::2")).toBeNull();
            expect(IpAddress.tryParse("gggg::1")).toBeNull();
            expect(IpAddress.tryParse("10000::")).toBeNull();
            expect(IpAddress.tryParse("1:2:3:4:5:6:7:8:9")).toBeNull();
        });

        test("rejects a zone identifier — a scoped address is not a routable client", () => {
            expect(IpAddress.tryParse("fe80::1%eth0")).toBeNull();
        });
    });

    describe("IPv4-mapped IPv6 collapse (the dual-stack trust-gate trap)", () => {
        test("collapses ::ffff:a.b.c.d to a 4-byte IPv4 address", () => {
            const mapped = IpAddress.parse("::ffff:10.0.0.1");

            expect(mapped.family).toBe("ipv4");
            expect(mapped.toString()).toBe("10.0.0.1");
        });

        test("collapses the hex spelling of a mapped address too", () => {
            // ::ffff:0a00:0001 is the hex form of ::ffff:10.0.0.1.
            const mapped = IpAddress.parse("::ffff:0a00:0001");

            expect(mapped.family).toBe("ipv4");
            expect(mapped.toString()).toBe("10.0.0.1");
        });

        test("collapses the fully-expanded (uncompressed) mapped form, not just the :: shorthand", () => {
            // Some dual-stack stacks emit the mapped address WITHOUT '::'
            // compression: 0:0:0:0:0:ffff:10.0.0.1 instead of ::ffff:10.0.0.1.
            // That spelling walks the non-compressed branch of the IPv6 parser,
            // so guard it explicitly — a refactor that broke it would silently
            // shut the trust gate on a real dual-stack proxy (§R1).
            const mapped = IpAddress.parse("0:0:0:0:0:ffff:10.0.0.1");

            expect(mapped.family).toBe("ipv4");
            expect(mapped.toString()).toBe("10.0.0.1");
            expect(mapped.bitLength).toBe(32);
        });

        test("does NOT collapse a non-mapped embedded-IPv4 address (no ffff marker)", () => {
            // 64:ff9b::/96 (NAT64) carries an embedded IPv4 tail but is a
            // genuine IPv6 address, not a mapped one.
            expect(IpAddress.parse("64:ff9b::1.2.3.4").family).toBe("ipv6");
        });
    });

    describe("parse vs tryParse vs isValid", () => {
        test("parse throws InvalidIpAddressError on malformed input", () => {
            expect(() => IpAddress.parse("not-an-ip")).toThrow(InvalidIpAddressError);
        });

        test("isValid mirrors tryParse success", () => {
            expect(IpAddress.isValid("10.0.0.1")).toBe(true);
            expect(IpAddress.isValid("2001:db8::1")).toBe(true);
            expect(IpAddress.isValid("999.0.0.1")).toBe(false);
        });
    });

    describe("equals — family-aware", () => {
        test("equal bytes and family compare equal", () => {
            expect(IpAddress.parse("10.0.0.1").equals(IpAddress.parse("10.0.0.1"))).toBe(true);
            expect(IpAddress.parse("2001:db8::1").equals(IpAddress.parse("2001:db8::1"))).toBe(true);
        });

        test("an IPv4 address never equals an IPv6 address", () => {
            // ::1.2.3.4 is IPv4-COMPATIBLE (not mapped) so it stays ipv6 and
            // is therefore never equal to the plain IPv4 1.2.3.4.
            expect(IpAddress.parse("1.2.3.4").equals(IpAddress.parse("::1.2.3.4"))).toBe(false);
        });

        test("a mapped IPv4 equals the plain IPv4 it collapses to", () => {
            expect(IpAddress.parse("::ffff:10.0.0.5").equals(IpAddress.parse("10.0.0.5"))).toBe(true);
        });
    });

    describe("adversarial parsing (type-domain hazards)", () => {
        test("hex is case-insensitive — uppercase groups and the mapped marker both parse", () => {
            expect(IpAddress.parse("2001:DB8::1").family).toBe("ipv6");
            expect(IpAddress.parse("::FFFF:10.0.0.1").family).toBe("ipv4");
            expect(IpAddress.parse("::FFFF:10.0.0.1").toString()).toBe("10.0.0.1");
        });

        test("a mapped address reports the IPv4 bit-length (32), not 128", () => {
            expect(IpAddress.parse("::ffff:10.0.0.1").bitLength).toBe(32);
        });

        test("the maximal full IPv6 address parses", () => {
            expect(IpAddress.parse("ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff").family).toBe("ipv6");
        });

        test("a single leading or trailing colon (not '::') is rejected — it implies an empty group", () => {
            expect(IpAddress.tryParse(":1:2:3:4:5:6:7")).toBeNull();
            expect(IpAddress.tryParse("1:2:3:4:5:6:7:")).toBeNull();
        });

        test("IPv4 with a trailing dot, empty octet, or wrong arity is rejected", () => {
            expect(IpAddress.tryParse("1.2.3.4.")).toBeNull();
            expect(IpAddress.tryParse("1.2.3.")).toBeNull();
            expect(IpAddress.tryParse("1.2..4")).toBeNull();
        });

        test("a multi-digit zero octet '00' is rejected (leading-zero rule); a single '0' is fine", () => {
            expect(IpAddress.tryParse("1.2.3.00")).toBeNull();
            expect(IpAddress.parse("1.2.3.0").toString()).toBe("1.2.3.0");
        });

        test("surrounding whitespace is NOT tolerated — callers must trim before parsing", () => {
            // The forwarded-header path trims each hop before parsing; parse
            // itself stays strict so a stray space can never slip through.
            expect(IpAddress.tryParse(" 10.0.0.1")).toBeNull();
            expect(IpAddress.tryParse("10.0.0.1 ")).toBeNull();
        });
    });
});
