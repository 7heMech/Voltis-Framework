import { describe, expect, test } from "bun:test";

import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { InvalidCidrRangeError } from "@voltis/modules/Http/TrustedProxy/Errors/InvalidCidrRangeError";
import { InvalidTrustedHeaderError } from "@voltis/modules/Http/TrustedProxy/Errors/InvalidTrustedHeaderError";

function trusts(configuration: TrustedProxyConfiguration, ip: string): boolean
{
    return configuration.isTrustedProxy(IpAddress.parse(ip));
}

describe("TrustedProxyConfiguration", () => {
    describe("the safe default — trust nobody", () => {
        test("fromConfig(undefined), fromConfig({}), and an empty list all trust no proxy", () => {
            for (const configuration of [
                TrustedProxyConfiguration.fromConfig(undefined),
                TrustedProxyConfiguration.fromConfig({}),
                TrustedProxyConfiguration.fromConfig({ trustedProxies: [] }),
                TrustedProxyConfiguration.fromConfig({ trustedProxies: "" }),
                TrustedProxyConfiguration.disabled(),
            ])
            {
                expect(configuration.hasTrustedProxies).toBe(false);
                expect(trusts(configuration, "10.0.0.1")).toBe(false);
                expect(trusts(configuration, "203.0.113.1")).toBe(false);
            }
        });
    });

    describe("parsing (the framework owns it — userland config passes raw values)", () => {
        test("a comma-separated string is split, trimmed, and parsed into ranges", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8, 192.168.0.1",
            });

            expect(trusts(configuration, "10.1.2.3")).toBe(true);
            expect(trusts(configuration, "192.168.0.1")).toBe(true);
            expect(trusts(configuration, "8.8.8.8")).toBe(false);
        });

        test("an array form is accepted and parsed the same way", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: ["10.0.0.0/8", "2001:db8::/32"],
            });

            expect(trusts(configuration, "10.1.2.3")).toBe(true);
            expect(trusts(configuration, "2001:db8::ff")).toBe(true);
            expect(trusts(configuration, "2001:db9::1")).toBe(false);
        });

        test("a malformed CIDR entry throws at fromConfig (fail-loud at boot, never a silent downgrade)", () => {
            expect(() => TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8,not-an-ip" }))
                .toThrow(InvalidCidrRangeError);
        });
    });

    describe("'*' trust-all", () => {
        test("trusts every peer of either family and reports trustsAllProxies", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "*" });

            expect(configuration.trustsAllProxies).toBe(true);
            expect(configuration.hasTrustedProxies).toBe(true);
            expect(trusts(configuration, "203.0.113.1")).toBe(true);
            expect(trusts(configuration, "2001:db8::1")).toBe(true);
        });
    });

    describe("trusted header set", () => {
        test("defaults to all four when proxies are configured but headers are not restricted", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });

            expect(configuration.trustsForwardedFor()).toBe(true);
            expect(configuration.trustsForwardedProto()).toBe(true);
            expect(configuration.trustsForwardedHost()).toBe(true);
            expect(configuration.trustsForwardedPort()).toBe(true);
        });

        test("an explicit restriction honours only the named headers", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHeaders: "for,proto",
            });

            expect(configuration.trustsForwardedFor()).toBe(true);
            expect(configuration.trustsForwardedProto()).toBe(true);
            expect(configuration.trustsForwardedHost()).toBe(false);
            expect(configuration.trustsForwardedPort()).toBe(false);
        });

        test("an empty restriction is treated as no restriction (all four)", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHeaders: "",
            });

            expect(configuration.trustsForwardedHost()).toBe(true);
        });
    });

    describe("host allowlist and RFC 7239 mode are consumed from config", () => {
        test("a configured trustedHosts allowlist reports membership and presence", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: ["example.com"],
                useForwardedHeader: true,
            });

            expect(configuration.hasTrustedHostAllowlist).toBe(true);
            expect(configuration.isTrustedHost("example.com")).toBe(true);
            expect(configuration.isTrustedHost("evil.com")).toBe(false);
            expect(configuration.honoursRfc7239ForwardedHeader).toBe(true);
        });

        test("no allowlist configured — isTrustedHost fails CLOSED (false), and hasTrustedHostAllowlist is false so the firewall never runs", () => {
            // The membership predicate must NOT fail open: an empty allowlist
            // has no members, so isTrustedHost is false for every host. The
            // "no allowlist means no host restriction" opt-in lives in the
            // kernel, which gates on hasTrustedHostAllowlist — so a bare
            // misuse of isTrustedHost denies rather than silently permitting.
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });

            expect(configuration.hasTrustedHostAllowlist).toBe(false);
            expect(configuration.isTrustedHost("anything.example")).toBe(false);
            expect(configuration.honoursRfc7239ForwardedHeader).toBe(false);
        });
    });

    describe("parsing edge cases", () => {
        test("'*' anywhere in a list trips trust-all", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8,*" });

            expect(configuration.trustsAllProxies).toBe(true);
            expect(trusts(configuration, "203.0.113.1")).toBe(true);
        });

        test("array proxy entries are trimmed and blank entries dropped", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: ["  10.0.0.0/8  ", "", "  "],
            });

            expect(configuration.hasTrustedProxies).toBe(true);
            expect(trusts(configuration, "10.1.2.3")).toBe(true);
        });

        test("trustedHeaders is matched case-insensitively", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHeaders: "FOR, Proto",
            });

            expect(configuration.trustsForwardedFor()).toBe(true);
            expect(configuration.trustsForwardedProto()).toBe(true);
            expect(configuration.trustsForwardedHost()).toBe(false);
            expect(configuration.trustsForwardedPort()).toBe(false);
        });
    });

    describe("trustedHeaders fail-loud on unrecognised names", () => {
        test("an unknown header name among valid ones throws InvalidTrustedHeaderError at boot", () => {
            // A typo like 'frowarded' would otherwise be dropped silently —
            // the proxy still opens the gate, but the mistyped header is
            // never honoured. Fail loud instead, matching the CIDR posture.
            expect(() =>
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies: "10.0.0.0/8",
                    trustedHeaders: "for, proto, frowarded",
                })
            ).toThrow(InvalidTrustedHeaderError);
        });

        test("the error names the offending token, not a valid sibling", () => {
            // Pin that the throw comes from the unknown 'bogus' token —
            // 'for' and 'proto' are valid and must not be what trips it.
            try
            {
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies: "10.0.0.0/8",
                    trustedHeaders: "for, bogus, proto",
                });
                throw new Error("expected fromConfig to throw");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(InvalidTrustedHeaderError);
                expect((error as InvalidTrustedHeaderError).headerName).toBe("bogus");
                expect((error as InvalidTrustedHeaderError).message).toContain("bogus");
                expect((error as InvalidTrustedHeaderError).message).toContain("for, proto, host, port");
            }
        });

        test("an all-unrecognised restriction throws rather than silently disabling every header", () => {
            // The 'gate opens but no headers are read' case the throw exists
            // to prevent — every token unknown, so the resolved set would be
            // empty and forwarded headers silently ignored.
            expect(() =>
                TrustedProxyConfiguration.fromConfig({
                    trustedProxies: "10.0.0.0/8",
                    trustedHeaders: "forward",
                })
            ).toThrow(InvalidTrustedHeaderError);
        });

        test("a blank or whitespace-only restriction is still treated as 'all four', not an error", () => {
            // Empty means 'no restriction' (the common single-LB case) and
            // must NOT throw — only genuinely unrecognised names do.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHeaders: "  ,  ",
            });

            expect(configuration.trustsForwardedFor()).toBe(true);
            expect(configuration.trustsForwardedProto()).toBe(true);
            expect(configuration.trustsForwardedHost()).toBe(true);
            expect(configuration.trustsForwardedPort()).toBe(true);
        });
    });
});
