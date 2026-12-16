import { describe, expect, test } from "bun:test";

import { IpAddress } from "#voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { TrustedProxyConfiguration } from "#voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { InvalidCidrRangeError } from "#voltis/modules/Http/TrustedProxy/Errors/InvalidCidrRangeError";
import { InvalidTrustedHeaderError } from "#voltis/modules/Http/TrustedProxy/Errors/InvalidTrustedHeaderError";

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

        test("duplicate header tokens collapse into the set — 'for,for,proto' does not throw and honours only for + proto", () => {
            // The resolved header set is a Set, so a repeated token is a
            // no-op rather than an error. 'for,for,proto' is a valid (if
            // redundant) restriction: it must parse cleanly and honour
            // exactly the named headers, never the unnamed host/port.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHeaders: "for,for,proto",
            });

            expect(configuration.trustsForwardedFor()).toBe(true);
            expect(configuration.trustsForwardedProto()).toBe(true);
            expect(configuration.trustsForwardedHost()).toBe(false);
            expect(configuration.trustsForwardedPort()).toBe(false);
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

        test("a bare '*' in trustedHosts is flagged AND arms a deny-all firewall (non-empty allowlist, nothing matches)", () => {
            // Unlike trustedProxies — where '*' means trust-all — a bare '*' in
            // trustedHosts does not start with '*.', so it is stored as the
            // literal exact host '*' that matches no real Host header. The
            // allowlist is non-empty (so the firewall runs) yet nothing
            // matches, so every request is rejected with 400. The
            // hostAllowlistHasBareWildcard flag drives the boot warning that
            // surfaces this fail-closed surprise.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "*",
            });

            expect(configuration.hostAllowlistHasBareWildcard).toBe(true);
            expect(configuration.hasTrustedHostAllowlist).toBe(true);
            expect(configuration.isTrustedHost("shop.example.com")).toBe(false);
        });

        test("a '*.example.com' wildcard is NOT a bare-'*' misconfiguration — it matches subdomains and is not flagged", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "*.example.com",
            });

            expect(configuration.hostAllowlistHasBareWildcard).toBe(false);
            expect(configuration.isTrustedHost("api.example.com")).toBe(true);
        });

        test("a bare '*' is still flagged when mixed with valid exact hosts — the '*' entry is inert dead weight", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: ["*", "shop.example.com"],
            });

            expect(configuration.hostAllowlistHasBareWildcard).toBe(true);
            // The real host still resolves; only the '*' entry matches nothing.
            expect(configuration.isTrustedHost("shop.example.com")).toBe(true);
            expect(configuration.isTrustedHost("evil.example")).toBe(false);
        });

        test("an exact-host allowlist with no '*' is not flagged", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com",
            });

            expect(configuration.hostAllowlistHasBareWildcard).toBe(false);
        });

        test("an empty allowlist is not flagged — no firewall runs, so there is nothing to warn about", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });

            expect(configuration.hostAllowlistHasBareWildcard).toBe(false);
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

    describe("feature flags round-trip from config to their getters", () => {
        test("useRealIpFallback maps to honoursRealIpHeader and defaults to false when omitted", () => {
            // The X-Real-IP fallback is opt-in: it must stay off unless the
            // app explicitly turns it on, so an nginx deployment that forgot
            // to set it never silently consults a non-standard header.
            const omitted = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });
            const explicitlyFalse = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useRealIpFallback: false,
            });
            const enabled = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useRealIpFallback: true,
            });

            expect(omitted.honoursRealIpHeader).toBe(false);
            expect(explicitlyFalse.honoursRealIpHeader).toBe(false);
            expect(enabled.honoursRealIpHeader).toBe(true);
        });

        test("useForwardedPrefix maps to honoursForwardedPrefix and defaults to false when omitted", () => {
            // X-Forwarded-Prefix rewrites generated URLs, so it must stay off
            // by default — an app served at the root must not start emitting
            // a sub-path it never asked for.
            const omitted = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });
            const explicitlyFalse = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedPrefix: false,
            });
            const enabled = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedPrefix: true,
            });

            expect(omitted.honoursForwardedPrefix).toBe(false);
            expect(explicitlyFalse.honoursForwardedPrefix).toBe(false);
            expect(enabled.honoursForwardedPrefix).toBe(true);
        });

        test("useForwardedHeader maps to honoursRfc7239ForwardedHeader and defaults to false when omitted", () => {
            // RFC 7239 mode changes which header family is authoritative and
            // adds conflict rejection — it must be a deliberate opt-in, never
            // implied by merely configuring proxies.
            const omitted = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });
            const explicitlyFalse = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedHeader: false,
            });
            const enabled = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedHeader: true,
            });

            expect(omitted.honoursRfc7239ForwardedHeader).toBe(false);
            expect(explicitlyFalse.honoursRfc7239ForwardedHeader).toBe(false);
            expect(enabled.honoursRfc7239ForwardedHeader).toBe(true);
        });

        test("the disabled() default leaves every feature flag off", () => {
            const disabled = TrustedProxyConfiguration.disabled();

            expect(disabled.honoursRealIpHeader).toBe(false);
            expect(disabled.honoursForwardedPrefix).toBe(false);
            expect(disabled.honoursRfc7239ForwardedHeader).toBe(false);
            expect(disabled.maxForwardedForHops).toBe(0);
        });

        test("the three boolean flags are independent — enabling one does not enable the others", () => {
            // Each flag must read its own config key. A wiring slip that
            // crossed two keys would only show up when exactly one is set.
            const onlyPrefix = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedPrefix: true,
            });

            expect(onlyPrefix.honoursForwardedPrefix).toBe(true);
            expect(onlyPrefix.honoursRealIpHeader).toBe(false);
            expect(onlyPrefix.honoursRfc7239ForwardedHeader).toBe(false);
        });
    });

    describe("maxForwardedForHops normalisation", () => {
        test("omitted (undefined) normalises to 0 — unlimited", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("an explicit 0 stays 0 — unlimited", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: 0,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("a positive integer is kept verbatim", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: 3,
            });

            expect(configuration.maxForwardedForHops).toBe(3);
        });

        test("a negative value collapses to 0 — a nonsensical cap must not become a real bound", () => {
            // A negative cap could otherwise be compared as a length limit
            // and reject every chain; clamping to 0 (unlimited) is the safe
            // reading of an invalid value.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: -5,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("a negative fractional value collapses to 0 — the <= 0 guard catches it before Math.floor", () => {
            // -2.5 is the negative-fractional corner of the type domain:
            // it is finite, so it must be rejected by the `value <= 0`
            // guard, not by the Number.isFinite check. Math.floor(-2.5)
            // would be -3 — a nonsensical negative cap — so the guard must
            // intercept it first and normalise to 0 (unlimited).
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: -2.5,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("a fractional value is floored to the integer hop count", () => {
            // Hops are whole units. 2.9 means 'at most two hops', so it must
            // floor to 2, never round up to 3 (which would admit an extra,
            // less-trustworthy client-side hop).
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: 2.9,
            });

            expect(configuration.maxForwardedForHops).toBe(2);
        });

        test("a fractional value between 0 and 1 floors to 0 — unlimited, not a one-hop cap", () => {
            // floor(0.9) === 0, and 0 means unlimited. The value never
            // silently becomes a one-hop bound.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: 0.9,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("NaN normalises to 0 — Number.isFinite(NaN) is false", () => {
            // NaN is the classic IEEE 754 footgun: NaN <= 0 is false, so the
            // guard must reject it via the Number.isFinite check, not the
            // <= 0 comparison. Otherwise a NaN cap would survive Math.floor
            // and poison every later hop comparison.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: Number.NaN,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("positive Infinity normalises to 0 — a non-finite cap is treated as unlimited", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: Number.POSITIVE_INFINITY,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("negative Infinity normalises to 0", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: Number.NEGATIVE_INFINITY,
            });

            expect(configuration.maxForwardedForHops).toBe(0);
        });

        test("a large positive integer is preserved (no upper clamp)", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                maxForwardedForHops: 1000,
            });

            expect(configuration.maxForwardedForHops).toBe(1000);
        });
    });

    describe("requiresEagerValidation reflects the firewall / RFC 7239 conditions", () => {
        test("false for a default app — no host allowlist and RFC 7239 off keeps resolution lazy", () => {
            // The unconfigured app must pay no per-request validation cost.
            const configuration = TrustedProxyConfiguration.fromConfig({ trustedProxies: "10.0.0.0/8" });

            expect(configuration.requiresEagerValidation()).toBe(false);
        });

        test("true when a trustedHosts allowlist is set — the host firewall must run", () => {
            // The eager path here is the host firewall; pin that the
            // allowlist alone (RFC 7239 off) is enough to require it.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: ["example.com"],
            });

            expect(configuration.hasTrustedHostAllowlist).toBe(true);
            expect(configuration.honoursRfc7239ForwardedHeader).toBe(false);
            expect(configuration.requiresEagerValidation()).toBe(true);
        });

        test("true when useForwardedHeader is on — conflict rejection must run", () => {
            // The eager path here is RFC 7239 conflict rejection; pin that
            // the flag alone (no allowlist) is enough to require it.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedHeader: true,
            });

            expect(configuration.hasTrustedHostAllowlist).toBe(false);
            expect(configuration.honoursRfc7239ForwardedHeader).toBe(true);
            expect(configuration.requiresEagerValidation()).toBe(true);
        });

        test("true when BOTH conditions hold — the both-conditions case stays true", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: ["example.com"],
                useForwardedHeader: true,
            });

            expect(configuration.requiresEagerValidation()).toBe(true);
        });

        test("the other feature flags do not trigger eager validation on their own", () => {
            // prefix and real-IP fallback resolve lazily; only the host
            // allowlist and RFC 7239 mode force the eager path. A regression
            // that OR'd in an extra flag would flip this to true.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                useForwardedPrefix: true,
                useRealIpFallback: true,
            });

            expect(configuration.requiresEagerValidation()).toBe(false);
        });
    });

    describe("trustedHosts accepts a comma-separated string and an array equivalently", () => {
        test("a comma-separated string is split, trimmed, and each host becomes a member", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com, api.example.com",
            });

            expect(configuration.hasTrustedHostAllowlist).toBe(true);
            expect(configuration.isTrustedHost("shop.example.com")).toBe(true);
            expect(configuration.isTrustedHost("api.example.com")).toBe(true);
            expect(configuration.isTrustedHost("evil.example.com")).toBe(false);
        });

        test("the equivalent array form produces the same membership", () => {
            const stringForm = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com, api.example.com",
            });
            const arrayForm = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: ["shop.example.com", "api.example.com"],
            });

            for (const host of ["shop.example.com", "api.example.com", "evil.example.com"])
            {
                expect(arrayForm.isTrustedHost(host)).toBe(stringForm.isTrustedHost(host));
            }
        });

        test("a wildcard pattern matches subdomains but not the apex", () => {
            // *.example.com is a leading-label wildcard: it matches any
            // subdomain but NOT the bare apex, mirroring the documented
            // contract on trustedHosts.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "*.example.com",
            });

            expect(configuration.isTrustedHost("api.example.com")).toBe(true);
            expect(configuration.isTrustedHost("example.com")).toBe(false);
        });

        test("the dot-boundary regression guard — *.example.com matches strict subdomains, never the apex, never a same-suffix impostor", () => {
            // The leading-dot suffix ('.example.com') is the load-bearing
            // part of the wildcard check. Without the dot boundary,
            // 'evilexample.com' would slip through because it ends in the
            // same letters as the apex. The guard pins all four corners of
            // the boundary at the config API:
            //   - a direct subdomain matches
            //   - a deep multi-label subdomain matches
            //   - the bare apex does NOT match (no label before the dot)
            //   - a same-suffix impostor does NOT match (no dot before it)
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "*.example.com",
            });

            expect(configuration.isTrustedHost("api.example.com")).toBe(true);
            expect(configuration.isTrustedHost("a.b.example.com")).toBe(true);
            expect(configuration.isTrustedHost("example.com")).toBe(false);
            expect(configuration.isTrustedHost("evilexample.com")).toBe(false);
        });

        test("host membership is case-insensitive", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "Shop.Example.COM",
            });

            expect(configuration.isTrustedHost("shop.example.com")).toBe(true);
            expect(configuration.isTrustedHost("SHOP.EXAMPLE.COM")).toBe(true);
        });

        test("blank and whitespace-only host entries are dropped, leaving no allowlist", () => {
            // An all-blank trustedHosts must NOT produce a one-member-of-empty
            // allowlist; it should collapse to 'no allowlist configured'.
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "  ,   ,",
            });

            expect(configuration.hasTrustedHostAllowlist).toBe(false);
            expect(configuration.isTrustedHost("shop.example.com")).toBe(false);
        });

        test("an empty-string trustedHosts disables the allowlist (matches the template default)", () => {
            const configuration = TrustedProxyConfiguration.fromConfig({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "",
            });

            expect(configuration.hasTrustedHostAllowlist).toBe(false);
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
