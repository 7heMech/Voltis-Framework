import { describe, expect, test } from "bun:test";
import { SecurityHeadersConfigurationNormaliser } from "#voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { InvalidSecurityHeadersConfigError } from "#voltis/modules/Http/Config/InvalidSecurityHeadersConfigError";
import { XFrameOption } from "#voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import { ReferrerPolicy } from "#voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import type {
    HttpSecurityHeadersConfigShape,
    NormalisedSecurityHeadersPolicy,
} from "#voltis/modules/Http/SecurityHeaders/Config/SecurityHeadersConfig";

const normaliser = new SecurityHeadersConfigurationNormaliser();

/**
 * The four secure-default pairs in their fixed emission order — the exact
 * artefact a zero-config boot produces.
 */
const expectedDefaultHeaderTuples: [string, string][] = [
    ["X-Content-Type-Options", "nosniff"],
    ["X-Frame-Options", "SAMEORIGIN"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["X-XSS-Protection", "0"],
];

/** Flattens the frozen pair list into plain tuples so order AND count pin in one `toEqual`. */
function headerTuplesOf(policy: NormalisedSecurityHeadersPolicy): [string, string][]
{
    return policy.headers.map((headerPair) => [headerPair.name, headerPair.value]);
}

/**
 * Runs a deliberately out-of-domain configuration through the normaliser and
 * pins the failure path: the typed error class plus every distinctive message
 * fragment (the `The 'http.securityHeaders.<key>' config value` source, the
 * requirement phrase, and — where it disambiguates — the rendered offender).
 * The raw `unknown` parameter is the sanctioned escape hatch for adversarial
 * values the config shape's types would otherwise refuse to express.
 */
function expectRejection(configuration: unknown, ...expectedMessageFragments: string[]): void
{
    const attemptNormalisation = (): void =>
    {
        normaliser.normalise(configuration as HttpSecurityHeadersConfigShape | undefined);
    };

    expect(attemptNormalisation).toThrow(InvalidSecurityHeadersConfigError);

    for (const expectedFragment of expectedMessageFragments)
    {
        expect(attemptNormalisation).toThrow(expectedFragment);
    }
}

describe("SecurityHeadersConfigurationNormaliser", () => {
    describe("default output shape", () => {
        test("normalise(undefined) yields exactly the four default pairs in the fixed order, with HSTS null — the header is opt-in", () => {
            const policy = normaliser.normalise(undefined);

            expect(headerTuplesOf(policy)).toEqual(expectedDefaultHeaderTuples);

            // HSTS pins browsers to HTTPS for a chosen duration — a deployment
            // promise the framework must never make for an app that configured
            // nothing, so the zero-config policy carries no HSTS at all.
            expect(policy.hsts).toBeNull();
        });

        test("hsts: {} is the opt-in — an empty options object enables the standard one-year policy with includeSubDomains", () => {
            const policy = normaliser.normalise({ hsts: {} });

            expect(policy.hsts).toEqual({
                value: "max-age=31536000; includeSubDomains",
                maxAgeSeconds: 31_536_000,
                includeSubDomains: true,
                preload: false,
            });
        });

        test("normalise({}) produces a policy deep-equal to normalise(undefined) — an empty block means every secure default", () => {
            expect(normaliser.normalise({})).toEqual(normaliser.normalise(undefined));
        });

        test("the normalised artefact is frozen at every level — the policy, the headers list, each pair, and the hsts object", () => {
            // hsts is opted in here so the freeze assertion lands on a real
            // object — Object.isFrozen(null) is vacuously true.
            const policy = normaliser.normalise({ hsts: {} });

            expect(Object.isFrozen(policy)).toBe(true);
            expect(Object.isFrozen(policy.headers)).toBe(true);
            expect(Object.isFrozen(policy.hsts)).toBe(true);

            for (const headerPair of policy.headers)
            {
                expect(Object.isFrozen(headerPair)).toBe(true);
            }
        });
    });

    describe("disabling individual headers with false", () => {
        test("contentTypeOptions: false removes only the X-Content-Type-Options pair — the siblings remain in order", () => {
            expect(headerTuplesOf(normaliser.normalise({ contentTypeOptions: false }))).toEqual([
                ["X-Frame-Options", "SAMEORIGIN"],
                ["Referrer-Policy", "strict-origin-when-cross-origin"],
                ["X-XSS-Protection", "0"],
            ]);
        });

        test("frameOptions: false removes only the X-Frame-Options pair — the siblings remain in order", () => {
            expect(headerTuplesOf(normaliser.normalise({ frameOptions: false }))).toEqual([
                ["X-Content-Type-Options", "nosniff"],
                ["Referrer-Policy", "strict-origin-when-cross-origin"],
                ["X-XSS-Protection", "0"],
            ]);
        });

        test("referrerPolicy: false removes only the Referrer-Policy pair — the siblings remain in order", () => {
            expect(headerTuplesOf(normaliser.normalise({ referrerPolicy: false }))).toEqual([
                ["X-Content-Type-Options", "nosniff"],
                ["X-Frame-Options", "SAMEORIGIN"],
                ["X-XSS-Protection", "0"],
            ]);
        });

        test("xssProtection: false removes only the X-XSS-Protection pair — the siblings remain in order", () => {
            expect(headerTuplesOf(normaliser.normalise({ xssProtection: false }))).toEqual([
                ["X-Content-Type-Options", "nosniff"],
                ["X-Frame-Options", "SAMEORIGIN"],
                ["Referrer-Policy", "strict-origin-when-cross-origin"],
            ]);
        });

        test("hsts: false collapses the hsts policy to null while the four default pairs remain untouched", () => {
            const policy = normaliser.normalise({ hsts: false });

            expect(policy.hsts).toBeNull();
            expect(headerTuplesOf(policy)).toEqual(expectedDefaultHeaderTuples);
        });
    });

    describe("HSTS value construction", () => {
        test("preload: true appends '; preload' after includeSubDomains", () => {
            const policy = normaliser.normalise({ hsts: { preload: true } });

            expect(policy.hsts).toEqual({
                value: "max-age=31536000; includeSubDomains; preload",
                maxAgeSeconds: 31_536_000,
                includeSubDomains: true,
                preload: true,
            });
        });

        test("includeSubDomains: false omits the includeSubDomains directive from the built value", () => {
            const policy = normaliser.normalise({ hsts: { includeSubDomains: false } });

            expect(policy.hsts).toEqual({
                value: "max-age=31536000",
                maxAgeSeconds: 31_536_000,
                includeSubDomains: false,
                preload: false,
            });
        });

        test("maxAgeSeconds: 0 is valid — max-age=0 tells browsers to forget a previously-set policy", () => {
            const policy = normaliser.normalise({ hsts: { maxAgeSeconds: 0 } });

            expect(policy.hsts).toEqual({
                value: "max-age=0; includeSubDomains",
                maxAgeSeconds: 0,
                includeSubDomains: true,
                preload: false,
            });
        });

        test("maxAgeSeconds at exactly Number.MAX_SAFE_INTEGER is accepted and stringifies in full digits, never exponent notation", () => {
            const policy = normaliser.normalise({ hsts: { maxAgeSeconds: Number.MAX_SAFE_INTEGER } });

            expect(policy.hsts?.maxAgeSeconds).toBe(9_007_199_254_740_991);
            expect(policy.hsts?.value).toBe("max-age=9007199254740991; includeSubDomains");
            expect(policy.hsts?.value.includes("e+")).toBe(false);
        });
    });

    describe("Content-Security-Policy and Permissions-Policy", () => {
        test("a configured policy string emits the enforcing Content-Security-Policy pair verbatim", () => {
            const policy = normaliser.normalise({ contentSecurityPolicy: { policy: "default-src 'self'" } });

            expect(headerTuplesOf(policy)).toContainEqual(["Content-Security-Policy", "default-src 'self'"]);
        });

        test("reportOnly: true emits Content-Security-Policy-Report-Only and NOT the enforcing header name", () => {
            const policy = normaliser.normalise({
                contentSecurityPolicy: { policy: "default-src 'self'", reportOnly: true },
            });
            const headerNames = policy.headers.map((headerPair) => headerPair.name);

            expect(headerNames).toContain("Content-Security-Policy-Report-Only");
            expect(headerNames).not.toContain("Content-Security-Policy");
        });

        test("a configured permissionsPolicy string emits its pair verbatim", () => {
            const policy = normaliser.normalise({ permissionsPolicy: "camera=(), microphone=()" });

            expect(headerTuplesOf(policy)).toContainEqual(["Permissions-Policy", "camera=(), microphone=()"]);
        });

        test("interior spaces and tabs are accepted and emitted verbatim — only the value's edges are restricted to visible characters", () => {
            // The boundary of the edge rule: RFC 9110 field-content allows
            // HTAB and SP between visible characters, and Headers.set()
            // leaves interior whitespace untouched — so the validator must
            // not reject it. Escape in source; the charCodeAt pin proves the
            // interior byte is a genuine HTAB.
            const policyWithInteriorTab = "camera=(),\tmicrophone=()";
            expect(policyWithInteriorTab.charCodeAt(10)).toBe(9);

            const policy = normaliser.normalise({ permissionsPolicy: policyWithInteriorTab });

            expect(headerTuplesOf(policy)).toContainEqual(["Permissions-Policy", policyWithInteriorTab]);
        });

        test("configured CSP and Permissions-Policy pairs appear after the four defaults, in that order", () => {
            const policy = normaliser.normalise({
                contentSecurityPolicy: { policy: "default-src 'self'" },
                permissionsPolicy: "camera=()",
            });

            expect(headerTuplesOf(policy)).toEqual([
                ...expectedDefaultHeaderTuples,
                ["Content-Security-Policy", "default-src 'self'"],
                ["Permissions-Policy", "camera=()"],
            ]);
        });
    });

    describe("enum references", () => {
        test("XFrameOption.Deny and ReferrerPolicy.NoReferrer references are accepted and emitted as their spec spellings", () => {
            const policy = normaliser.normalise({
                frameOptions: XFrameOption.Deny,
                referrerPolicy: ReferrerPolicy.NoReferrer,
            });

            expect(headerTuplesOf(policy)).toEqual([
                ["X-Content-Type-Options", "nosniff"],
                ["X-Frame-Options", "DENY"],
                ["Referrer-Policy", "no-referrer"],
                ["X-XSS-Protection", "0"],
            ]);
        });
    });

    describe("rejection: the securityHeaders block itself", () => {
        // The block's own shape is validated before its keys. Property reads
        // on a non-object all yield undefined — indistinguishable from an
        // absent block — so without this validator a mis-typed block would
        // silently apply every secure default instead of the author's intent.
        // Each case below pins the BLOCK's source key, which is what
        // distinguishes this validator from its per-key siblings.

        test("rejects false — the intuitive 'disable everything' spelling is not the API, and silently applying every default instead would be the opposite of the author's intent", () => {
            // The highest-value case of the family: every key inside the block
            // accepts `false`, which makes `securityHeaders: false` the natural
            // guess for switching the whole feature off. It must fail the boot
            // loudly and say where `false` does belong, never no-op into a
            // fully-hardened policy the author believed they had disabled.
            expectRejection(
                false,
                "The 'http.securityHeaders' config value",
                "must be an options object",
                "disable individual headers with false (or null) on their own keys",
                "but got false."
            );
        });

        test("rejects true — the block has no on-switch; enabling is absence, configuring is an object", () => {
            expectRejection(
                true,
                "The 'http.securityHeaders' config value",
                "must be an options object",
                "but got true."
            );
        });

        test("rejects the number 42", () => {
            expectRejection(
                42,
                "The 'http.securityHeaders' config value",
                "must be an options object",
                "but got 42."
            );
        });

        test("rejects the string 'nosniff' — a single header's value pasted where the block belongs", () => {
            expectRejection(
                "nosniff",
                "The 'http.securityHeaders' config value",
                "must be an options object",
                "but got 'nosniff'."
            );
        });

        test("rejects an array — typeof [] is 'object', so only the array check separates it from a valid block", () => {
            // The rendered offender is pinned as JSON: bare String([]) is the
            // empty string, which would leave the message ending in "got ."
            expectRejection(
                [],
                "The 'http.securityHeaders' config value",
                "must be an options object",
                "but got []."
            );
        });

        test("rejects null — typeof null is 'object' too, and a null block is not an absent one", () => {
            expectRejection(
                null,
                "The 'http.securityHeaders' config value",
                "must be an options object",
                "but got null."
            );
        });

        test("accepts an object carrying only unknown keys — unrecognised keys are ignored, and every known key keeps its default", () => {
            // The boundary of the validator above: the block must be an
            // object, but it is not a closed shape. A typo'd key is inert
            // rather than fatal, so the four defaults must still arrive.
            const policy = normaliser.normalise({ notAHeader: "x" } as unknown as HttpSecurityHeadersConfigShape);

            expect(headerTuplesOf(policy)).toEqual(expectedDefaultHeaderTuples);
        });
    });

    describe("rejection: contentTypeOptions", () => {
        test("rejects 'sniff' — only the literal 'nosniff' is a defined header value", () => {
            expectRejection(
                { contentTypeOptions: "sniff" },
                "The 'http.securityHeaders.contentTypeOptions' config value",
                "must be false, null, or the literal 'nosniff'",
                "but got 'sniff'."
            );
        });

        test("rejects 'NOSNIFF' — value matching is case-sensitive, the spec spelling is lowercase", () => {
            expectRejection(
                { contentTypeOptions: "NOSNIFF" },
                "The 'http.securityHeaders.contentTypeOptions' config value",
                "must be false, null, or the literal 'nosniff'",
                "but got 'NOSNIFF'."
            );
        });

        test("rejects true — the on-switch is absence, not a boolean", () => {
            expectRejection(
                { contentTypeOptions: true },
                "The 'http.securityHeaders.contentTypeOptions' config value",
                "must be false, null, or the literal 'nosniff'",
                "but got true."
            );
        });
    });

    describe("rejection: frameOptions", () => {
        test("rejects 'sameorigin' — enum matching is case-sensitive, the spec spelling is uppercase", () => {
            expectRejection(
                { frameOptions: "sameorigin" },
                "The 'http.securityHeaders.frameOptions' config value",
                "must be false, null, 'DENY', or 'SAMEORIGIN'",
                "but got 'sameorigin'."
            );
        });

        test("rejects the obsolete 'ALLOW-FROM' directive — CSP frame-ancestors replaced it", () => {
            expectRejection(
                { frameOptions: "ALLOW-FROM https://x" },
                "The 'http.securityHeaders.frameOptions' config value",
                "must be false, null, 'DENY', or 'SAMEORIGIN'",
                "but got 'ALLOW-FROM https://x'."
            );
        });

        test("rejects the number 42 — rendered unquoted so the type mistake is visible", () => {
            expectRejection(
                { frameOptions: 42 },
                "The 'http.securityHeaders.frameOptions' config value",
                "must be false, null, 'DENY', or 'SAMEORIGIN'",
                "but got 42."
            );
        });
    });

    describe("rejection: referrerPolicy", () => {
        test("rejects the misspelling 'no-referer' — the header name's famous typo is not a valid token", () => {
            expectRejection(
                { referrerPolicy: "no-referer" },
                "The 'http.securityHeaders.referrerPolicy' config value",
                "must be false, null, or a valid Referrer-Policy token",
                "but got 'no-referer'."
            );
        });

        test("rejects 'unsafe_url' — tokens use hyphens, never underscores", () => {
            expectRejection(
                { referrerPolicy: "unsafe_url" },
                "The 'http.securityHeaders.referrerPolicy' config value",
                "must be false, null, or a valid Referrer-Policy token",
                "but got 'unsafe_url'."
            );
        });
    });

    describe("rejection: xssProtection", () => {
        test("rejects '1; mode=block' — the legacy auditor's filtering modes cannot be re-enabled", () => {
            expectRejection(
                { xssProtection: "1; mode=block" },
                "The 'http.securityHeaders.xssProtection' config value",
                "the legacy auditor can only be kept disabled",
                "but got '1; mode=block'."
            );
        });

        test("rejects '1' — only the disabling literal '0' is accepted", () => {
            expectRejection(
                { xssProtection: "1" },
                "The 'http.securityHeaders.xssProtection' config value",
                "must be false, null, or the literal '0'",
                "but got '1'."
            );
        });

        test("rejects the NUMBER 0 — the valid value is the string '0'; the unquoted rendering pins the type mistake", () => {
            expectRejection(
                { xssProtection: 0 },
                "The 'http.securityHeaders.xssProtection' config value",
                "must be false, null, or the literal '0'",
                "but got 0."
            );
        });
    });

    describe("rejection: hsts (the block itself)", () => {
        test("rejects the number 42 — hsts must be false, null, or an options object", () => {
            expectRejection(
                { hsts: 42 },
                "The 'http.securityHeaders.hsts' config value",
                "must be false, null, or an options object",
                "but got 42."
            );
        });

        test("rejects the string 'on' — hsts has no string form", () => {
            expectRejection(
                { hsts: "on" },
                "The 'http.securityHeaders.hsts' config value",
                "must be false, null, or an options object",
                "but got 'on'."
            );
        });

        test("rejects an array — typeof [] is 'object' but an array is not an options object", () => {
            // JSON rendering keeps the array visible: String([]) would erase it.
            expectRejection(
                { hsts: [] },
                "The 'http.securityHeaders.hsts' config value",
                "must be false, null, or an options object",
                "but got []."
            );
        });
    });

    describe("null as the per-key off-switch", () => {
        test("every top-level key set to null disables exactly that header — null and false are interchangeable off-switches", () => {
            const policy = normaliser.normalise({
                contentTypeOptions: null,
                frameOptions: null,
                referrerPolicy: null,
                xssProtection: null,
                hsts: null,
                contentSecurityPolicy: null,
                permissionsPolicy: null,
            });

            expect(headerTuplesOf(policy)).toEqual([]);
            expect(policy.hsts).toBeNull();
        });

        test("hsts.maxAgeSeconds: null switches HSTS off entirely — no policy exists without a max-age, and null must never coerce to the one-year default", () => {
            // Regression pin: a bare `??` default would silently read null as
            // "absent" and enable a year-long policy the author explicitly
            // nulled out.
            const policy = normaliser.normalise({ hsts: { maxAgeSeconds: null } });

            expect(policy.hsts).toBeNull();
        });

        test("hsts.includeSubDomains: null reads as that option off — the built value carries no includeSubDomains directive", () => {
            const policy = normaliser.normalise({ hsts: { maxAgeSeconds: 600, includeSubDomains: null } });

            expect(policy.hsts?.value).toBe("max-age=600");
            expect(policy.hsts?.includeSubDomains).toBe(false);
        });

        test("hsts.preload: null reads as preload off — no '; preload' token is appended", () => {
            const policy = normaliser.normalise({
                hsts: { maxAgeSeconds: 31_536_000, preload: null },
            });

            expect(policy.hsts?.value).toBe("max-age=31536000; includeSubDomains");
            expect(policy.hsts?.preload).toBe(false);
        });

        test("contentSecurityPolicy.policy: null switches CSP off — no policy string means no header, never an empty one", () => {
            const policy = normaliser.normalise({ contentSecurityPolicy: { policy: null } });

            expect(headerTuplesOf(policy)).toEqual(expectedDefaultHeaderTuples);
        });

        test("contentSecurityPolicy.reportOnly: null reads as report-only off — the ENFORCING header name is emitted", () => {
            const policy = normaliser.normalise({
                contentSecurityPolicy: { policy: "default-src 'self'", reportOnly: null },
            });

            expect(headerTuplesOf(policy)).toContainEqual(["Content-Security-Policy", "default-src 'self'"]);
        });
    });

    describe("rejection: contentSecurityPolicy.policy non-string types", () => {
        // These pin the `typeof value === "string"` half of the header-safe
        // guard directly: without it, the regex's implicit coercion would let
        // a number or a single-element array of a valid policy slip through
        // as its stringified form.
        test("rejects the number 42 — a policy must be a string, and the unquoted rendering pins the type mistake", () => {
            expectRejection(
                { contentSecurityPolicy: { policy: 42 } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string",
                "but got 42."
            );
        });

        test("rejects a single-element array carrying a valid policy — String() coercion would make it regex-match, the type guard must refuse it first", () => {
            expectRejection(
                { contentSecurityPolicy: { policy: ["default-src 'self'"] } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string",
                "but got [\"default-src 'self'\"]."
            );
        });
    });

    describe("rejection: hsts.maxAgeSeconds", () => {
        test("rejects 1e21 — Number.isInteger-true yet beyond safe-integer precision, the value would stringify as exponent noise", () => {
            // The safe-integer canary: bare Number.isInteger would wave this
            // through, and `max-age=1e+21` on the wire is a no-op browsers
            // silently ignore.
            expect(Number.isInteger(1e21)).toBe(true);
            expect(String(1e21)).toBe("1e+21");

            expectRejection(
                { hsts: { maxAgeSeconds: 1e21 } },
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                "but got 1e+21."
            );
        });

        test("rejects -1 — a negative max-age has no meaning", () => {
            expectRejection(
                { hsts: { maxAgeSeconds: -1 } },
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                "but got -1."
            );
        });

        test("rejects NaN", () => {
            expectRejection(
                { hsts: { maxAgeSeconds: Number.NaN } },
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                "but got NaN."
            );
        });

        test("rejects Infinity", () => {
            expectRejection(
                { hsts: { maxAgeSeconds: Number.POSITIVE_INFINITY } },
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                "but got Infinity."
            );
        });

        test("rejects the non-integer 1.5 — seconds are whole numbers", () => {
            expectRejection(
                { hsts: { maxAgeSeconds: 1.5 } },
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                "but got 1.5."
            );
        });

        test("rejects the string '31536000' — the quoted rendering pins the type mistake against the valid number form", () => {
            expectRejection(
                { hsts: { maxAgeSeconds: "31536000" } },
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                "but got '31536000'."
            );
        });
    });

    describe("rejection: hsts boolean options", () => {
        test("rejects includeSubDomains: 'yes' — truthy strings are not booleans", () => {
            expectRejection(
                { hsts: { includeSubDomains: "yes" } },
                "The 'http.securityHeaders.hsts.includeSubDomains' config value",
                "must be a boolean",
                "but got 'yes'."
            );
        });

        test("rejects preload: 1 — truthy numbers are not booleans", () => {
            expectRejection(
                { hsts: { preload: 1 } },
                "The 'http.securityHeaders.hsts.preload' config value",
                "must be a boolean",
                "but got 1."
            );
        });
    });

    describe("rejection: contentSecurityPolicy (the block itself)", () => {
        test("rejects the number 42 — only false or an options object with a 'policy' string", () => {
            expectRejection(
                { contentSecurityPolicy: 42 },
                "The 'http.securityHeaders.contentSecurityPolicy' config value",
                "must be false, null, or an options object with a 'policy' string",
                "but got 42."
            );
        });

        test("rejects true — the key has no on-switch; enabling means supplying a policy object", () => {
            expectRejection(
                { contentSecurityPolicy: true },
                "The 'http.securityHeaders.contentSecurityPolicy' config value",
                "must be false, null, or an options object with a 'policy' string",
                "but got true."
            );
        });
    });

    describe("rejection: contentSecurityPolicy.policy (the header-injection guard)", () => {
        test("rejects an options object with no policy key at all — an enabled CSP with nothing to enforce is a misconfiguration, not an empty policy", () => {
            // The rejection must come from the POLICY validator (which names
            // the nested `.policy` source key), not from the block's own
            // options-object check — `{}` passes that shape check, so only
            // the policy-string validator can be what fires here.
            expectRejection(
                { contentSecurityPolicy: {} },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string",
                "but got undefined."
            );
        });

        test("rejects a misspelled policy key ('policyy') — an unrecognised key leaves policy undefined rather than silently emitting the intended CSP", () => {
            // The realistic authoring slip: the value is present and valid,
            // but under a key nothing reads. The boot must fail rather than
            // ship responses with no CSP the author believed they configured.
            expectRejection(
                { contentSecurityPolicy: { policyy: "default-src 'self'" } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string",
                "but got undefined."
            );
        });

        test("rejects an empty policy string", () => {
            expectRejection(
                { contentSecurityPolicy: { policy: "" } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string",
                "but got ''."
            );
        });

        test("rejects a CRLF-carrying policy — the canonical response-header smuggle", () => {
            const carriageReturnLineFeed = "\r\n";
            expect(carriageReturnLineFeed.charCodeAt(0)).toBe(13);
            expect(carriageReturnLineFeed.charCodeAt(1)).toBe(10);

            expectRejection(
                { contentSecurityPolicy: { policy: `default-src 'self'${carriageReturnLineFeed}Set-Cookie: pwn=1` } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string"
            );
        });

        test("rejects a whitespace-only policy — OWS alone is not RFC 9110 field content, and the Headers layer would strip it to an empty value", () => {
            // Escape in source keeps the file plain-text; the charCodeAt pin
            // proves the fixture genuinely carries the HTAB byte.
            const whitespaceOnlyPolicy = " \t ";
            expect(whitespaceOnlyPolicy.charCodeAt(1)).toBe(9);

            expectRejection(
                { contentSecurityPolicy: { policy: whitespaceOnlyPolicy } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string"
            );
        });

        test("rejects a policy with leading or trailing whitespace — Headers.set() strips edge OWS, so a padded value could never be emitted verbatim", () => {
            // Both edges, same validator: the config shape documents the
            // policy as "emitted verbatim", and a padded string cannot be —
            // the Fetch Headers layer trims it on set(). Failing the boot
            // beats silently emitting something other than what was written.
            expectRejection(
                { contentSecurityPolicy: { policy: "default-src 'self' " } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string",
                "but got 'default-src 'self' '."
            );

            expectRejection(
                { contentSecurityPolicy: { policy: " default-src 'self'" } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string"
            );
        });

        test("rejects an embedded NUL — C0 controls never reach the wire", () => {
            const policyWithNul = "a\u0000b";
            expect(policyWithNul.charCodeAt(1)).toBe(0);

            expectRejection(
                { contentSecurityPolicy: { policy: policyWithNul } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string"
            );
        });

        test("rejects an embedded DEL — 0x7F sits just past the visible-ASCII ceiling", () => {
            const policyWithDel = "a\x7Fb";
            expect(policyWithDel.charCodeAt(1)).toBe(127);

            expectRejection(
                { contentSecurityPolicy: { policy: policyWithDel } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string"
            );
        });

        test("rejects obs-text bytes (0x80 and above) — the CSP grammar is ASCII-only", () => {
            const policyWithObsText = "pålicyé";
            expect(policyWithObsText.charCodeAt(1)).toBe(0xe5);
            expect(policyWithObsText.charCodeAt(6)).toBe(0xe9);

            expectRejection(
                { contentSecurityPolicy: { policy: policyWithObsText } },
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string"
            );
        });
    });

    describe("rejection: contentSecurityPolicy.reportOnly", () => {
        test("rejects 'yes' — truthy strings are not booleans", () => {
            expectRejection(
                { contentSecurityPolicy: { policy: "default-src 'self'", reportOnly: "yes" } },
                "The 'http.securityHeaders.contentSecurityPolicy.reportOnly' config value",
                "must be a boolean",
                "but got 'yes'."
            );
        });
    });

    describe("rejection: permissionsPolicy", () => {
        test("rejects an empty string", () => {
            expectRejection(
                { permissionsPolicy: "" },
                "The 'http.securityHeaders.permissionsPolicy' config value",
                "must be false, null, or a non-empty header-safe string",
                "but got ''."
            );
        });

        test("rejects a whitespace-only value — the Headers layer would strip it to an EMPTY Permissions-Policy on every response", () => {
            // The platform behaviour this guard defends against, pinned so
            // the rationale survives in the suite: the Fetch Headers class
            // strips leading/trailing OWS on set(), so a single space that
            // passed validation would reach the wire as an empty value.
            const headers = new Headers();
            headers.set("Permissions-Policy", " ");
            expect(headers.get("Permissions-Policy")).toBe("");

            expectRejection(
                { permissionsPolicy: " " },
                "The 'http.securityHeaders.permissionsPolicy' config value",
                "must be false, null, or a non-empty header-safe string",
                "but got ' '."
            );
        });

        test("rejects a CRLF-carrying value — the header-injection guard covers Permissions-Policy too", () => {
            const carriageReturnLineFeed = "\r\n";
            expect(carriageReturnLineFeed.charCodeAt(0)).toBe(13);
            expect(carriageReturnLineFeed.charCodeAt(1)).toBe(10);

            expectRejection(
                { permissionsPolicy: `camera=()${carriageReturnLineFeed}X-Evil: 1` },
                "The 'http.securityHeaders.permissionsPolicy' config value",
                "must be false, null, or a non-empty header-safe string"
            );
        });

        test("rejects an emoji directive — non-ASCII (surrogate-pair) content fails the ASCII-only grammar", () => {
            const emojiPolicy = "🎥=()";
            // U+1F3A5 encodes as a surrogate pair in UTF-16, so both halves
            // sit far outside the header-safe range.
            expect(emojiPolicy.charCodeAt(0)).toBe(0xd83c);
            expect(emojiPolicy.charCodeAt(1)).toBe(0xdfa5);

            expectRejection(
                { permissionsPolicy: emojiPolicy },
                "The 'http.securityHeaders.permissionsPolicy' config value",
                "must be false, null, or a non-empty header-safe string"
            );
        });
    });
});

describe("the {csp-nonce} placeholder in a content security policy", () => {
    const normaliser = new SecurityHeadersConfigurationNormaliser();

    test("written as a nonce source with its quotes, it is accepted and marks the policy as using a nonce", () => {
        const policy = normaliser.normalise({ contentSecurityPolicy: { policy: "script-src 'nonce-{csp-nonce}'; style-src 'nonce-{csp-nonce}'" } });

        expect(policy.contentSecurityPolicyUsesNonce).toBe(true);
    });

    test("a policy with no placeholder does not use a nonce, and neither does one switched off", () => {
        expect(normaliser.normalise({ contentSecurityPolicy: { policy: "default-src 'self'" } }).contentSecurityPolicyUsesNonce).toBe(false);
        expect(normaliser.normalise({ contentSecurityPolicy: false }).contentSecurityPolicyUsesNonce).toBe(false);
        expect(normaliser.normalise(undefined).contentSecurityPolicyUsesNonce).toBe(false);
    });

    test.each([
        ["bare, as a source of its own", "script-src {csp-nonce}"],
        ["inside a nonce source with no quotes", "script-src nonce-{csp-nonce}"],
        ["inside a nonce source in double quotes", "script-src \"nonce-{csp-nonce}\""],
        ["beside a correct nonce source", "script-src 'nonce-{csp-nonce}' {csp-nonce}"],
        ["inside another source", "script-src 'sha256-{csp-nonce}'"],
    ])("written %s, it fails the boot, since the browser would read the nonce as an unknown source", (_label, policy) => {
        const failure = (() => {
            try {
                normaliser.normalise({ contentSecurityPolicy: { policy: policy } });
            }
            catch (normaliseError) {
                return normaliseError;
            }

            return null;
        })();

        expect(failure).toBeInstanceOf(InvalidSecurityHeadersConfigError);
        expect((failure as Error).message).toContain("may hold the {csp-nonce} placeholder only as a nonce source");
    });
});
