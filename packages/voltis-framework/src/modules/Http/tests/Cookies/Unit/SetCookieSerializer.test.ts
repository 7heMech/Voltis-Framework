import { describe, expect, test } from "bun:test";
import { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { SetCookieSerializer } from "#voltis/modules/Http/Cookies/SetCookieSerializer";
import type { ResolvedSetCookieAttributes } from "#voltis/modules/Http/Cookies/SetCookieSerializer";
import { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * Unit tests for `SetCookieSerializer.serialize`, which wraps Bun's `Cookie`
 * to turn a (name, value, resolved-attributes) triple into a single
 * `Set-Cookie` header value.
 *
 * The serializer owns none of the RFC rules itself — it delegates value
 * encoding and `Expires` formatting to `Bun.Cookie`. These tests therefore
 * pin the *contract the serializer establishes on top of Bun*: which
 * attributes appear, how booleans map to flag presence/absence, that the
 * lower-casing of `SameSite` round-trips back to the canonical capitalised
 * spelling, and that optional attributes are omitted when absent. The exact
 * Bun outputs asserted below were captured by running the real serializer
 * before the assertions were written.
 */

/**
 * A neutral baseline of fully-resolved attributes: host-only (no domain),
 * session cookie (no expires / max-age), every flag off, `SameSite=Lax`.
 * Each test overrides only the field it exercises so the assertion reads as
 * the delta from this baseline.
 */
function baselineAttributes(overrides: Partial<ResolvedSetCookieAttributes> = {}): ResolvedSetCookieAttributes
{
    return {
        domain:      undefined,
        path:        "/",
        expires:     undefined,
        maxAge:      undefined,
        secure:      false,
        httpOnly:    false,
        sameSite:    CookieSameSite.Lax,
        partitioned: false,
        ...overrides,
    };
}

describe("SetCookieSerializer", () =>
{
    describe("name, value and path", () =>
    {
        test("serialises name=value followed by the Path attribute", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ path: "/" }));

            expect(header).toBe("session=abc123; Path=/; SameSite=Lax");
        });

        test("carries a non-root path verbatim into the Path attribute", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ path: "/account" }));

            expect(header).toContain("Path=/account");
        });

        test("an empty value still produces a well-formed name= pair", () =>
        {
            // A cookie deletion / clearing writes an empty value; the header
            // must remain `name=` rather than collapsing to just the name.
            const header = SetCookieSerializer.serialize("session", "", baselineAttributes());

            expect(header).toBe("session=; Path=/; SameSite=Lax");
        });

        test("an empty path produces no Path attribute at all", () =>
        {
            // An empty-string path is not a valid Path value; Bun omits the
            // attribute entirely rather than emitting "Path=". The cookie then
            // defaults to the request path at the browser. Pinned so a future
            // change that started emitting "Path=" would be caught.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ path: "" }));

            expect(header).toBe("session=abc123; SameSite=Lax");
            expect(header).not.toContain("Path=");
        });
    });

    describe("cookie name handling (delegated to Bun's name validation)", () =>
    {
        test("a prototype-polluting name like __proto__ is treated as an ordinary cookie name, not a special key", () =>
        {
            // The name is a plain string token in the header grammar — Bun must
            // not interpret "__proto__" as an object key or let it poison any
            // prototype. It serialises verbatim as the name segment.
            const header = SetCookieSerializer.serialize("__proto__", "abc123", baselineAttributes());

            expect(header).toBe("__proto__=abc123; Path=/; SameSite=Lax");
        });

        test("a name of \"constructor\" is likewise emitted verbatim with no special handling", () =>
        {
            const header = SetCookieSerializer.serialize("constructor", "abc123", baselineAttributes());

            expect(header).toBe("constructor=abc123; Path=/; SameSite=Lax");
        });

        test("an empty name is rejected — a cookie has no meaning without a name", () =>
        {
            // Pin the specific rejection: an empty name trips Bun's
            // "name is required" guard, not its invalid-characters guard.
            expect(() => SetCookieSerializer.serialize("", "abc123", baselineAttributes()))
                .toThrow(TypeError);
            expect(() => SetCookieSerializer.serialize("", "abc123", baselineAttributes()))
                .toThrow("name is required");
        });

        test("a name containing a separator character (semicolon) is rejected as an invalid cookie name", () =>
        {
            // A ";" in the name would corrupt the header grammar (it separates
            // attributes), so it must be rejected at serialisation rather than
            // smuggled through. Pin the invalid-characters path specifically —
            // distinct from the empty-name "name is required" path above.
            expect(() => SetCookieSerializer.serialize("a;b", "abc123", baselineAttributes()))
                .toThrow(TypeError);
            expect(() => SetCookieSerializer.serialize("a;b", "abc123", baselineAttributes()))
                .toThrow("Invalid cookie name");
        });

        test("a name containing an equals sign is rejected as an invalid cookie name", () =>
        {
            // "=" separates name from value; a name carrying one is ambiguous
            // and is rejected via the same invalid-characters path.
            expect(() => SetCookieSerializer.serialize("a=b", "abc123", baselineAttributes()))
                .toThrow("Invalid cookie name");
        });

        test("a name containing a space is rejected as an invalid cookie name", () =>
        {
            // Whitespace is outside the cookie-name token set (RFC 6265 token),
            // so a space in the name is rejected rather than escaped.
            expect(() => SetCookieSerializer.serialize("a b", "abc123", baselineAttributes()))
                .toThrow("Invalid cookie name");
        });

        test("a non-ASCII name is rejected as an invalid cookie name", () =>
        {
            // Cookie names are restricted to the RFC 6265 token set (ASCII only);
            // a multi-byte character cannot be a name and is rejected rather than
            // percent-encoded the way a value would be.
            expect(() => SetCookieSerializer.serialize("sessïon", "abc123", baselineAttributes()))
                .toThrow("Invalid cookie name");
        });
    });

    describe("boolean flag attributes (present only when true)", () =>
    {
        test("Secure, HttpOnly and Partitioned all appear when their flags are true", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({
                secure:      true,
                httpOnly:    true,
                partitioned: true,
            }));

            expect(header).toBe("session=abc123; Path=/; Secure; HttpOnly; Partitioned; SameSite=Lax");
        });

        test("Secure, HttpOnly and Partitioned are all absent when their flags are false", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({
                secure:      false,
                httpOnly:    false,
                partitioned: false,
            }));

            expect(header).not.toContain("Secure");
            expect(header).not.toContain("HttpOnly");
            expect(header).not.toContain("Partitioned");
        });

        test("each flag is emitted independently of the others", () =>
        {
            const secureOnly = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ secure: true }));
            expect(secureOnly).toContain("Secure");
            expect(secureOnly).not.toContain("HttpOnly");
            expect(secureOnly).not.toContain("Partitioned");

            const httpOnlyOnly = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ httpOnly: true }));
            expect(httpOnlyOnly).toContain("HttpOnly");
            expect(httpOnlyOnly).not.toContain("Secure");
            expect(httpOnlyOnly).not.toContain("Partitioned");

            const partitionedOnly = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ partitioned: true }));
            expect(partitionedOnly).toContain("Partitioned");
            expect(partitionedOnly).not.toContain("Secure");
            expect(partitionedOnly).not.toContain("HttpOnly");
        });
    });

    describe("SameSite attribute (lower-cased for Bun, re-emitted capitalised)", () =>
    {
        // The serializer lower-cases the canonical capitalised enum value
        // before handing it to Bun; Bun re-emits the capitalised header
        // spelling. These tests pin that round-trip for all three values.
        test("Lax serialises to SameSite=Lax", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ sameSite: CookieSameSite.Lax }));

            expect(header).toContain("SameSite=Lax");
        });

        test("Strict serialises to SameSite=Strict", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ sameSite: CookieSameSite.Strict }));

            expect(header).toContain("SameSite=Strict");
        });

        test("None serialises to SameSite=None", () =>
        {
            // `None` requires `Secure` at the browser level; the serializer
            // emits whatever it is given, so set Secure here to mirror a
            // realistic policy-resolved attribute set.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({
                sameSite: CookieSameSite.None,
                secure:   true,
            }));

            expect(header).toContain("SameSite=None");
            expect(header).toBe("session=abc123; Path=/; Secure; SameSite=None");
        });
    });

    describe("Domain attribute (present only when set)", () =>
    {
        test("includes Domain=<host> when a domain is supplied", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ domain: "example.com" }));

            expect(header).toContain("Domain=example.com");
            expect(header).toBe("session=abc123; Domain=example.com; Path=/; SameSite=Lax");
        });

        test("omits the Domain attribute entirely for a host-only cookie", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ domain: undefined }));

            expect(header).not.toContain("Domain");
        });

        test("carries a leading-dot domain verbatim (the legacy subdomain-wildcard form)", () =>
        {
            // A leading "." is the historical "this domain and all subdomains"
            // spelling; modern browsers treat ".example.com" and "example.com"
            // alike, but the serializer must pass whatever it is given through
            // untouched rather than normalising it.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ domain: ".example.com" }));

            expect(header).toContain("Domain=.example.com");
        });

        test("a non-ASCII domain is rejected as an invalid cookie domain", () =>
        {
            // Domains must be ASCII (IDNs are punycode-encoded before reaching
            // here); a raw multi-byte host trips Bun's domain validation. Pin the
            // domain-specific path so this is not confused with name validation.
            expect(() => SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ domain: "exämple.com" })))
                .toThrow(TypeError);
            expect(() => SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ domain: "exämple.com" })))
                .toThrow("Invalid cookie domain");
        });
    });

    describe("Max-Age attribute (present only when set, including zero)", () =>
    {
        test("includes Max-Age=<seconds> for a positive value", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: 3600 }));

            expect(header).toContain("Max-Age=3600");
        });

        test("includes Max-Age=0 — zero is a meaningful expire-now directive, not an absence", () =>
        {
            // Zero is falsy, so a naive `if (maxAge)` guard would silently drop
            // it. `Max-Age=0` is exactly how a cookie is cleared, so it must
            // survive. This pins the present-because-defined contract.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: 0 }));

            expect(header).toContain("Max-Age=0");
        });

        test("omits the Max-Age attribute entirely for a session cookie", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: undefined }));

            expect(header).not.toContain("Max-Age");
        });
    });

    describe("Max-Age numeric hazards (the serializer does not police the value)", () =>
    {
        // The serializer is a thin pass-through over Bun — it performs no
        // delta-seconds validation of its own (that is the CookieManager's job
        // upstream). These tests pin what actually reaches the wire for hostile
        // numeric inputs so any future move of validation into this layer is a
        // deliberate, test-visible change rather than a silent one.
        test("a negative Max-Age is emitted verbatim rather than rejected or clamped", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: -1 }));

            expect(header).toContain("Max-Age=-1");
        });

        test("a fractional Max-Age is emitted verbatim rather than floored to an integer", () =>
        {
            // 1.5 is not a legal delta-seconds value, but the serializer does not
            // floor or reject it — it reaches the wire as written. Documenting
            // this guards against an assumption that this layer sanitises.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: 1.5 }));

            expect(header).toContain("Max-Age=1.5");
        });

        test("a positive-Infinity Max-Age is emitted as the literal token Infinity", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: Number.POSITIVE_INFINITY }));

            expect(header).toContain("Max-Age=Infinity");
        });

        test("a NaN Max-Age is silently dropped — the attribute vanishes rather than emitting Max-Age=NaN", () =>
        {
            // Bun discards a NaN Max-Age entirely, so the cookie degrades to a
            // session cookie. Pinning this distinguishes the drop from the two
            // legitimate omission cases (undefined maxAge, session cookie): here
            // a value WAS supplied and was thrown away.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: Number.NaN }));

            expect(header).not.toContain("Max-Age");
            expect(header).toBe("session=abc123; Path=/; SameSite=Lax");
        });

        test("negative-zero Max-Age normalises to Max-Age=0, matching the expire-now directive", () =>
        {
            // -0 and 0 are the same delta-seconds instruction; the wire form must
            // be the canonical "0", never "-0".
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ maxAge: -0 }));

            expect(header).toContain("Max-Age=0");
            expect(header).not.toContain("Max-Age=-0");
        });
    });

    describe("Expires attribute (derived from an Instant)", () =>
    {
        test("includes an Expires attribute when an expiry Instant is supplied", () =>
        {
            // Bun renders the date; this case pins only that an Expires=
            // attribute carrying the Unix-epoch moment is present. The exact
            // spelling is pinned by the IMF-fixdate case below.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({
                expires: Instant.fromEpochMilliseconds(0),
            }));

            expect(header).toContain("Expires=");
            // The epoch-0 instant is 1 Jan 1970; assert the year survives so a
            // regression that dropped or mis-derived the date is caught.
            expect(header).toContain("1970");
        });

        test("renders Expires as an RFC 6265 IMF-fixdate — the right weekday, zero-padded fields, and GMT", () =>
        {
            // Regression: on Bun 1.3.14 the rendered date carried the wrong
            // weekday and a "-0000" zone, which RFC 6265's sane-cookie-date
            // (an IMF-fixdate) does not allow — a browser may then misread
            // the expiry. The dates span different weekdays, a leap day and
            // a pre-epoch instant, so neither a mis-derived weekday nor an
            // unpadded field can pass.
            function renderedExpires(expires: Instant): string | undefined
            {
                const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ expires: expires }));

                return header.match(/Expires=([^;]+)/)?.[1];
            }

            expect(renderedExpires(Instant.fromEpochMilliseconds(0))).toBe("Thu, 01 Jan 1970 00:00:00 GMT");
            expect(renderedExpires(Instant.fromIso("2026-10-01T12:00:00Z"))).toBe("Thu, 01 Oct 2026 12:00:00 GMT");
            expect(renderedExpires(Instant.fromIso("2028-02-29T08:05:09Z"))).toBe("Tue, 29 Feb 2028 08:05:09 GMT");
            expect(renderedExpires(Instant.fromEpochMilliseconds(-1000))).toBe("Wed, 31 Dec 1969 23:59:59 GMT");
        });

        test("derives the Expires moment from the Instant's epoch, not a fixed constant", () =>
        {
            // A later instant must produce a different Expires value — proving
            // the date is genuinely read off the supplied Instant rather than
            // hardcoded. 1700000000000 ms is 14 Nov 2023.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({
                expires: Instant.fromEpochMilliseconds(1_700_000_000_000),
            }));

            expect(header).toContain("Expires=");
            expect(header).toContain("2023");
        });

        test("a pre-epoch (negative-millisecond) Instant still yields an Expires in the past", () =>
        {
            // An instant before 1 Jan 1970 has a negative epoch; the serializer
            // must still render it (cookies set to a past Expires are how the
            // browser is told to delete them). 1969 proves a negative epoch is
            // handled rather than clamped to zero or dropped.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({
                expires: Instant.fromEpochMilliseconds(-1000),
            }));

            expect(header).toContain("Expires=");
            expect(header).toContain("1969");
        });

        test("omits the Expires attribute entirely for a session cookie", () =>
        {
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes({ expires: undefined }));

            expect(header).not.toContain("Expires");
        });
    });

    describe("value encoding (delegated to Bun's cookie-octet rules)", () =>
    {
        test("a base64url value passes through unescaped — its alphabet is all cookie-octet safe", () =>
        {
            // base64url uses A-Z a-z 0-9 plus `-` and `_`, every one of which
            // is a legal cookie-octet. Encrypted / signed tokens are base64url,
            // so they must survive untouched or every read would re-decode
            // wrongly.
            const header = SetCookieSerializer.serialize("session", "abc-_123", baselineAttributes());

            expect(header).toContain("session=abc-_123");
            expect(header).not.toContain("%");
        });

        test("base64 padding '=' is percent-encoded because '=' is not a cookie-octet", () =>
        {
            // base64url is normally unpadded, but a standard-base64 `=` pad is
            // outside the cookie-octet set and must be escaped. This pins the
            // boundary: the alphabet passes through, the pad does not.
            const header = SetCookieSerializer.serialize("session", "YWJj=", baselineAttributes());

            expect(header).toContain("session=YWJj%3D");
        });

        test("a value containing space, semicolon, equals, plus and slash is fully percent-encoded", () =>
        {
            // Each of these characters would otherwise corrupt the header
            // grammar (`;` separates attributes, `=` separates name/value) or
            // collide with base64 alphabets, so all five are escaped.
            const header = SetCookieSerializer.serialize("session", "a b;c=d+e/f", baselineAttributes());

            expect(header).toContain("session=a%20b%3Bc%3Dd%2Be%2Ff");
            // The raw specials must not leak into the value segment.
            const valueSegment = header.split(";")[0];
            expect(valueSegment).toBe("session=a%20b%3Bc%3Dd%2Be%2Ff");
        });

        test("each individual special character is percent-encoded to its expected octet", () =>
        {
            expect(SetCookieSerializer.serialize("session", "a b", baselineAttributes())).toContain("session=a%20b");
            expect(SetCookieSerializer.serialize("session", "a;b", baselineAttributes())).toContain("session=a%3Bb");
            expect(SetCookieSerializer.serialize("session", "a=b", baselineAttributes())).toContain("session=a%3Db");
            expect(SetCookieSerializer.serialize("session", "a+b", baselineAttributes())).toContain("session=a%2Bb");
            expect(SetCookieSerializer.serialize("session", "a/b", baselineAttributes())).toContain("session=a%2Fb");
        });

        test("multi-byte unicode and an emoji surrogate pair are UTF-8 percent-encoded", () =>
        {
            // "é" is a two-byte UTF-8 sequence and "🙂" is a four-byte
            // astral-plane code point (a surrogate pair in UTF-16). Both must
            // survive as their percent-encoded UTF-8 octets rather than being
            // dropped or mangled.
            const header = SetCookieSerializer.serialize("session", "café🙂", baselineAttributes());

            expect(header).toContain("session=caf%C3%A9%F0%9F%99%82");
        });

        test("a tab and a newline in the value are percent-encoded, never injected raw into the header", () =>
        {
            // Control characters in a value are a header-injection vector — a raw
            // newline could split or smuggle a second header. They must be
            // escaped to their octets (TAB -> %09, LF -> %0A) and never appear
            // literally in the output.
            const header = SetCookieSerializer.serialize("session", "a\tb\nc", baselineAttributes());

            expect(header).toContain("session=a%09b%0Ac");
            expect(header).not.toContain("\t");
            expect(header).not.toContain("\n");
        });

        test("a multi-kilobyte value is encoded in full without truncation", () =>
        {
            // A 5000-character value (the scale of an encrypted session payload)
            // must serialise whole — the serializer imposes no length cap of its
            // own, so every octet of the value segment survives.
            const longValue = "x".repeat(5000);

            const header = SetCookieSerializer.serialize("session", longValue, baselineAttributes());

            expect(header).toContain(`session=${longValue}`);
            const valueSegment = header.split(";")[0];
            expect(valueSegment).toBe(`session=${longValue}`);
        });
    });

    describe("attribute composition and omission together", () =>
    {
        test("a fully-populated attribute set renders every attribute in Bun's canonical order", () =>
        {
            const header = SetCookieSerializer.serialize("auth", "abc-_123", baselineAttributes({
                domain:      "example.com",
                path:        "/app",
                maxAge:      3600,
                secure:      true,
                httpOnly:    true,
                partitioned: true,
                sameSite:    CookieSameSite.Strict,
            }));

            expect(header).toBe(
                "auth=abc-_123; Domain=example.com; Path=/app; Max-Age=3600; Secure; HttpOnly; Partitioned; SameSite=Strict"
            );
        });

        test("the minimal host-only session cookie omits domain, expires and max-age all at once", () =>
        {
            // The all-absent case: no Domain, no Expires, no Max-Age, only the
            // always-present Path and SameSite plus name=value.
            const header = SetCookieSerializer.serialize("session", "abc123", baselineAttributes());

            expect(header).toBe("session=abc123; Path=/; SameSite=Lax");
            expect(header).not.toContain("Domain");
            expect(header).not.toContain("Expires");
            expect(header).not.toContain("Max-Age");
        });
    });
});
