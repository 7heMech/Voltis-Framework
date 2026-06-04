import { describe, expect, test } from "bun:test";

import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { InvalidCidrRangeError } from "@voltis/modules/Http/TrustedProxy/Errors/InvalidCidrRangeError";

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

    describe("deferred-feature seams round-trip (parsed now, consumed later)", () => {
        test("trustedHosts and trustForwardedHeader are exposed read-only", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: ["example.com"],
                trustForwardedHeader: true,
            });

            expect(configuration.trustedHostAllowlist).toEqual(["example.com"]);
            expect(configuration.honoursRfc7239ForwardedHeader).toBe(true);
        });

        test("they default to empty / false when unset", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });

            expect(configuration.trustedHostAllowlist).toEqual([]);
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

        test("trustedHeaders is case-insensitive and silently ignores unknown names", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHeaders: "FOR, Proto, bogus",
            });

            expect(configuration.trustsForwardedFor()).toBe(true);
            expect(configuration.trustsForwardedProto()).toBe(true);
            expect(configuration.trustsForwardedHost()).toBe(false);
            expect(configuration.trustsForwardedPort()).toBe(false);
        });
    });
});
