import { describe, expect, test } from "bun:test";

import { TrustedHostMatcher } from "@voltis/modules/Http/TrustedProxy/TrustedHostMatcher";

function matches(patterns: readonly string[], candidate: string): boolean
{
    return new TrustedHostMatcher(patterns).matches(candidate);
}

describe("TrustedHostMatcher", () => {
    describe("exact host matching", () => {
        test("an exact pattern matches only itself", () => {
            expect(matches(["shop.example.com"], "shop.example.com")).toBe(true);
            expect(matches(["shop.example.com"], "api.example.com")).toBe(false);
            expect(matches(["shop.example.com"], "example.com")).toBe(false);
        });

        test("an exact apex pattern matches the apex but not its subdomains", () => {
            // An exact 'example.com' entry is the apex-only form; it must NOT
            // leak trust to subdomains the way '*.example.com' would.
            expect(matches(["example.com"], "example.com")).toBe(true);
            expect(matches(["example.com"], "api.example.com")).toBe(false);
        });

        test("an unlisted host is rejected (the allowlist fails closed)", () => {
            expect(matches(["shop.example.com"], "attacker.test")).toBe(false);
        });
    });

    describe("leading-label wildcard matching", () => {
        test("'*.example.com' matches a single-label subdomain", () => {
            expect(matches(["*.example.com"], "api.example.com")).toBe(true);
        });

        test("'*.example.com' matches a deeply nested subdomain", () => {
            // The wildcard is suffix-anchored on '.example.com', so any depth
            // of subdomain label nesting in front of it is accepted.
            expect(matches(["*.example.com"], "a.b.example.com")).toBe(true);
            expect(matches(["*.example.com"], "a.b.c.d.example.com")).toBe(true);
        });
    });

    describe("wildcard anti-bypass boundaries (security linchpin)", () => {
        test("apex bypass: '*.example.com' does NOT match the bare apex 'example.com'", () => {
            // A leading-label wildcard requires at least one label before the
            // suffix dot. If the apex matched, an operator listing only
            // '*.example.com' would unintentionally trust the apex too.
            expect(matches(["*.example.com"], "example.com")).toBe(false);
        });

        test("dot-boundary anti-bypass: '*.example.com' does NOT match 'evilexample.com'", () => {
            // The load-bearing dot: storing the suffix as '.example.com' means
            // a host that merely ends in the same letters without the dot
            // boundary ('evilexample.com') can never satisfy the suffix check.
            expect(matches(["*.example.com"], "evilexample.com")).toBe(false);
        });

        test("suffix-injection anti-bypass: '*.example.com' does NOT match 'example.com.evil.com'", () => {
            // The attacker appends their own apex after the trusted name. The
            // candidate ends in '.evil.com', not '.example.com', so the
            // endsWith() suffix check rejects it — the trusted name appearing
            // mid-string must never grant trust.
            expect(matches(["*.example.com"], "example.com.evil.com")).toBe(false);
        });

        test("shared-suffix-letters anti-bypass: a host sharing trailing letters without the dot boundary is rejected", () => {
            // 'notexample.com' shares the trailing 'example.com' letters but
            // lacks the '.' separator, so it is not a subdomain and must be
            // rejected. This is the canary for any future refactor that
            // weakens the suffix from '.example.com' back to 'example.com'.
            expect(matches(["*.example.com"], "notexample.com")).toBe(false);
        });

        test("the wildcard does not match a sibling apex that differs only by the label boundary", () => {
            // 'xexample.com' (no dot before 'example.com') must not be treated
            // as a subdomain of example.com.
            expect(matches(["*.example.com"], "xexample.com")).toBe(false);
        });
    });

    describe("case-insensitivity (DNS semantics)", () => {
        test("an upper-case candidate matches a lower-case exact pattern", () => {
            expect(matches(["api.example.com"], "API.EXAMPLE.COM")).toBe(true);
        });

        test("a mixed-case wildcard pattern matches a lower-case candidate", () => {
            // The pattern is normalised to lower-case at construction time, so
            // operator capitalisation in config never affects matching.
            expect(matches(["*.Example.COM"], "api.example.com")).toBe(true);
        });

        test("an upper-case candidate matches a wildcard pattern", () => {
            expect(matches(["*.example.com"], "API.EXAMPLE.COM")).toBe(true);
        });
    });

    describe("whitespace trimming", () => {
        test("leading/trailing whitespace in an exact pattern is trimmed", () => {
            expect(matches(["  shop.example.com  "], "shop.example.com")).toBe(true);
        });

        test("leading/trailing whitespace in a wildcard pattern is trimmed", () => {
            expect(matches(["  *.example.com\t"], "api.example.com")).toBe(true);
        });

        test("leading/trailing whitespace in the candidate is trimmed", () => {
            expect(matches(["shop.example.com"], "  shop.example.com  ")).toBe(true);
            expect(matches(["*.example.com"], "\tapi.example.com\n")).toBe(true);
        });
    });

    describe("empty and whitespace candidates", () => {
        test("an empty candidate is rejected", () => {
            expect(matches(["shop.example.com"], "")).toBe(false);
        });

        test("a whitespace-only candidate is rejected after trimming", () => {
            // Trimming reduces '   ' to '', which short-circuits to false
            // before any exact or wildcard check runs.
            expect(matches(["*.example.com"], "   ")).toBe(false);
        });
    });

    describe("isEmpty", () => {
        test("isEmpty is true when no patterns are configured", () => {
            expect(new TrustedHostMatcher([]).isEmpty).toBe(true);
        });

        test("isEmpty is true when only blank / whitespace patterns are supplied", () => {
            // Blank patterns are dropped at construction time, so a list of
            // pure whitespace still yields an empty matcher and the firewall
            // stays disabled rather than silently trusting nothing useful.
            expect(new TrustedHostMatcher(["", "   ", "\t"]).isEmpty).toBe(true);
        });

        test("isEmpty is false when an exact pattern is configured", () => {
            expect(new TrustedHostMatcher(["example.com"]).isEmpty).toBe(false);
        });

        test("isEmpty is false when only a wildcard pattern is configured", () => {
            expect(new TrustedHostMatcher(["*.example.com"]).isEmpty).toBe(false);
        });

        test("an empty matcher matches nothing", () => {
            expect(new TrustedHostMatcher([]).matches("example.com")).toBe(false);
        });
    });

    describe("mixed exact + wildcard pattern lists", () => {
        const patterns = ["example.com", "shop.example.com", "*.internal.example.com"];

        test("the exact apex entry matches", () => {
            expect(matches(patterns, "example.com")).toBe(true);
        });

        test("an exact subdomain entry matches", () => {
            expect(matches(patterns, "shop.example.com")).toBe(true);
        });

        test("the wildcard entry matches a subdomain of its suffix", () => {
            expect(matches(patterns, "service.internal.example.com")).toBe(true);
        });

        test("a host outside every entry is rejected", () => {
            // Neither an exact match nor a subdomain of '.internal.example.com'.
            expect(matches(patterns, "blog.example.com")).toBe(false);
        });

        test("the wildcard's own apex is not matched unless listed exactly", () => {
            // 'internal.example.com' is the apex of the '*.internal.example.com'
            // wildcard, and it is not an exact entry, so it is rejected.
            expect(matches(patterns, "internal.example.com")).toBe(false);
        });
    });

    describe("edge cases", () => {
        test("a candidate equal to the wildcard suffix (sans the wildcard label) is rejected as the apex", () => {
            // '*.example.com' is stored as '.example.com'. The candidate
            // 'example.com' has length equal to the suffix minus the leading
            // dot; the length-strict check ensures only true subdomains pass.
            expect(matches(["*.example.com"], "example.com")).toBe(false);
        });

        test("a single-character label in front of the wildcard suffix is accepted", () => {
            // The minimum valid subdomain: one character then the suffix.
            expect(matches(["*.example.com"], "a.example.com")).toBe(true);
        });

        test("a repeated pattern in the list still matches its host — duplicates are harmless", () => {
            // Listing the same exact pattern twice neither breaks matching nor
            // changes the result. This pins only that a duplicate is harmless;
            // it does not (and cannot, from the public surface) assert the Set
            // physically collapses the entry.
            expect(matches(["example.com", "example.com"], "example.com")).toBe(true);
        });

        test("a port-bearing candidate is NOT matched (caller must pass the port-less host)", () => {
            // The matcher deliberately does not strip ports; the contract is
            // that callers pass the effective host already without a port.
            // A leaked 'host:port' string therefore fails the exact check.
            expect(matches(["example.com"], "example.com:8080")).toBe(false);
        });
    });

    describe("adversarial host-domain hazards (fail-closed)", () => {
        test("trailing-dot FQDN fails closed against both the wildcard and the exact Set", () => {
            // A fully-qualified domain name carries a trailing root-zone dot
            // ('api.example.com.'). The matcher never strips it, so it defeats
            // BOTH match paths: the wildcard suffix '.example.com' is no longer
            // at the end of the string (it ends in '.com.'), and the exact Set
            // holds 'example.com', not 'example.com.'. Trusting an FQDN variant
            // of an allowlisted host would be a bypass, so both must reject.
            expect(matches(["*.example.com"], "api.example.com.")).toBe(false);
            expect(matches(["example.com"], "example.com.")).toBe(false);
        });

        test("wildcard-looking-but-inert footgun: bare '*' is a literal exact host, not match-everything", () => {
            // '*' does not start with '*.', so it is stored as the literal exact
            // host '*' rather than a wildcard suffix. It therefore matches only
            // the impossible host '*' and never acts as a catch-all. An operator
            // reaching for '*' expecting "trust everything" instead trusts
            // nothing real — the firewall stays closed.
            expect(matches(["*"], "example.com")).toBe(false);
            expect(matches(["*"], "*")).toBe(true);
        });

        test("over-broad public-suffix wildcard '*.com' trusts any '.com' host but still rejects the bare apex 'com'", () => {
            // '*.com' is a legal but dangerously broad pattern: it is stored as
            // the suffix '.com' and trusts every '.com' subdomain ('evil.com').
            // This documents that trust scope. The apex 'com' is still rejected
            // because the length-strict check requires at least one label before
            // the suffix dot — guarding the apex-rejection branch.
            expect(matches(["*.com"], "evil.com")).toBe(true);
            expect(matches(["*.com"], "com")).toBe(false);
        });

        test("internal whitespace in the candidate is not normalised away — trim only strips the ends", () => {
            // Trimming removes leading/trailing whitespace only; an interior
            // space is preserved, so 'ex ample.com' is not equal to the exact
            // entry 'example.com' and is rejected. The matcher must never
            // silently collapse a host that contains embedded whitespace.
            expect(matches(["example.com"], "ex ample.com")).toBe(false);
        });

        test("prototype-pollution keys are treated as ordinary host strings (the Set-backed store is immune to a {}[key] swap)", () => {
            // A plain-object lookup ('{}[candidate]') would return inherited
            // members for '__proto__'/'constructor', wrongly reporting a match.
            // The store is a Set, so these are just unlisted strings and are
            // rejected; and an allowlist entry literally named '__proto__'
            // matches only the host '__proto__', proving membership is by value.
            expect(matches(["example.com"], "__proto__")).toBe(false);
            expect(matches(["example.com"], "constructor")).toBe(false);
            expect(matches(["__proto__"], "__proto__")).toBe(true);
        });
    });
});
