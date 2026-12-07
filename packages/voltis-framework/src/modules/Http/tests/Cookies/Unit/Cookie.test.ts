import { describe, expect, test } from "bun:test";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieProtection } from "@voltis/modules/Http/Cookies/Enums/CookieProtection";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { CookieError } from "@voltis/modules/Http/Cookies/Errors/CookieError";
import { InvalidCookieAttributesError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieAttributesError";
import { InvalidCookieNameError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieNameError";
import { Instant } from "@voltis/modules/DateTime/Instant";

describe("Cookie", () =>
{
    describe("create() — construction and defaults", () =>
    {
        test("a freshly created cookie carries the supplied name and value verbatim", () =>
        {
            const cookie = Cookie.create("session", "token-abc");

            expect(cookie.name).toBe("session");
            expect(cookie.value).toBe("token-abc");
        });

        test("the default protection mode is Auto so the manager resolves the policy at flush", () =>
        {
            const cookie = Cookie.create("session", "token");

            expect(cookie.protection).toBe(CookieProtection.Auto);
            expect(cookie.protection).toBe("auto");
        });

        test("attributes start empty so every field falls back to the secure-by-default policy", () =>
        {
            const cookie = Cookie.create("session", "token");

            // Present-only storage: an absent field means "resolve the default at
            // flush", so the attribute bag must have no keys on a fresh cookie.
            expect(Object.keys(cookie.attributes)).toHaveLength(0);
            expect(cookie.attributes.domain).toBeUndefined();
            expect(cookie.attributes.path).toBeUndefined();
            expect(cookie.attributes.expires).toBeUndefined();
            expect(cookie.attributes.maxAge).toBeUndefined();
            expect(cookie.attributes.secure).toBeUndefined();
            expect(cookie.attributes.httpOnly).toBeUndefined();
            expect(cookie.attributes.sameSite).toBeUndefined();
            expect(cookie.attributes.partitioned).toBeUndefined();
        });

        test("an empty-string value is accepted — only the name is validated, never the value", () =>
        {
            const cookie = Cookie.create("flag", "");

            expect(cookie.value).toBe("");
            expect(cookie.name).toBe("flag");
        });
    });

    describe("name validation (RFC 6265 token grammar)", () =>
    {
        test("a valid RFC token name is accepted, including the full token punctuation set", () =>
        {
            // The RFC 7230 token charset permits these separators-that-are-not-
            // separators: ! # $ % & ' * + - . ^ _ ` | ~ alongside alphanumerics.
            const tokenName = "!#$%&'*+-.^_`|~AZ09";

            expect(() => Cookie.create(tokenName, "v")).not.toThrow();
            expect(Cookie.create(tokenName, "v").name).toBe(tokenName);
        });

        test("a name with capitals and a hyphen, such as Cookie-Consent, is accepted", () =>
        {
            expect(() => Cookie.create("Cookie-Consent", "accepted")).not.toThrow();
        });

        test("an empty name is rejected as InvalidCookieNameError naming the RFC token requirement", () =>
        {
            // Pin the path: the name validator (NAME_TOKEN_PATTERN) is the only
            // thing that can reject here, and its message names the RFC 6265 token.
            expect(() => Cookie.create("", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("", "v")).toThrow("RFC 6265 token");
        });

        test("a name that is purely whitespace is rejected", () =>
        {
            expect(() => Cookie.create("   ", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("   ", "v")).toThrow("RFC 6265 token");
        });

        test("a name containing a single embedded space is rejected", () =>
        {
            expect(() => Cookie.create("a b", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("a b", "v")).toThrow("RFC 6265 token");
        });

        test("a name containing a semicolon — the Set-Cookie attribute separator — is rejected", () =>
        {
            expect(() => Cookie.create("a;b", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("a;b", "v")).toThrow("RFC 6265 token");
        });

        test("a name containing an equals sign — the name/value separator — is rejected", () =>
        {
            expect(() => Cookie.create("a=b", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("a=b", "v")).toThrow("RFC 6265 token");
        });

        test("a name containing a comma is rejected", () =>
        {
            expect(() => Cookie.create("a,b", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("a,b", "v")).toThrow("RFC 6265 token");
        });

        test("a name containing a horizontal tab is rejected", () =>
        {
            expect(() => Cookie.create("a\tb", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("a\tb", "v")).toThrow("RFC 6265 token");
        });

        test("a name carrying one of the RFC separator characters such as a colon or slash is rejected", () =>
        {
            // The error message enumerates the forbidden separators ()<>@,;:\\"/[]?={};
            // a representative sampling confirms the token grammar excludes them.
            for (const separator of [":", "/", "@", "(", ")", "<", ">", "[", "]", "?", "{", "}", "\\", "\""])
            {
                expect(() => Cookie.create(`a${separator}b`, "v")).toThrow(InvalidCookieNameError);
                expect(() => Cookie.create(`a${separator}b`, "v")).toThrow("RFC 6265 token");
            }
        });

        test("a name that is a prototype-pollution key such as __proto__ is treated as an ordinary token", () =>
        {
            // "__proto__" and "constructor" are valid RFC tokens (only underscores
            // and letters); the value object must accept them as plain names and
            // never let them reach Object.prototype.
            const protoCookie = Cookie.create("__proto__", "v");
            const ctorCookie = Cookie.create("constructor", "v");

            expect(protoCookie.name).toBe("__proto__");
            expect(ctorCookie.name).toBe("constructor");
            expect(Object.getPrototypeOf(protoCookie.attributes)).toBe(Object.prototype);
            expect(Object.keys(protoCookie.attributes)).toHaveLength(0);
        });

        test("a very long all-token name is accepted without truncation", () =>
        {
            const longName = "a".repeat(8192);
            const cookie = Cookie.create(longName, "v");

            expect(cookie.name).toBe(longName);
            expect(cookie.name).toHaveLength(8192);
        });

        test("a name containing a NUL control character is rejected", () =>
        {
            // `\x00` is a real NUL (charCode 0) written as an escape, never a raw
            // control byte: the escape keeps this file plain-text so git does not
            // treat it as binary (raw control bytes hide the file from GitHub diffs
            // and review tooling). Not a space either — a space trips the same
            // validator for a different reason, leaving the control-character branch
            // untested. The assertions below pin the byte so the fixture cannot drift.
            const nameWithNul = "a\x00b";

            expect(nameWithNul).toHaveLength(3);
            expect(nameWithNul.charCodeAt(1)).toBe(0);
            expect(() => Cookie.create(nameWithNul, "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create(nameWithNul, "v")).toThrow("RFC 6265 token");
        });

        test("a name containing a DEL (0x7f) control character is rejected", () =>
        {
            // DEL (`\x7F`, escaped to keep this file plain-text — see the NUL case
            // above) sits just above the printable ASCII the token grammar permits;
            // it is a control character and must be rejected.
            const nameWithDel = "a\x7Fb";

            expect(nameWithDel.charCodeAt(1)).toBe(0x7f);
            expect(() => Cookie.create(nameWithDel, "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create(nameWithDel, "v")).toThrow("RFC 6265 token");
        });

        test("a name containing a newline control character is rejected", () =>
        {
            // A bare newline in a header-bound name would enable header injection;
            // the token grammar excludes it, so it must be rejected eagerly.
            expect(() => Cookie.create("a\nb", "v")).toThrow(InvalidCookieNameError);
        });

        test("a unicode emoji name is rejected — the token grammar is ASCII-only", () =>
        {
            // "🍪".length === 2 (surrogate pair); neither code unit is a legal token
            // character, so the name must be rejected rather than reaching the wire.
            expect(() => Cookie.create("🍪", "v")).toThrow(InvalidCookieNameError);
            expect(() => Cookie.create("🍪", "v")).toThrow("RFC 6265 token");
        });

        test("an accented unicode name (combining-mark range) is rejected", () =>
        {
            expect(() => Cookie.create("café", "v")).toThrow(InvalidCookieNameError);
        });

        test("the thrown name error belongs to the CookieError family for catch-all dispatch", () =>
        {
            // A { exceptions: [CookieError] } handler must match this subclass via
            // prototype-chain dispatch.
            expect(() => Cookie.create("", "v")).toThrow(CookieError);
        });

        test("the thrown name error exposes the offending name and a stable machine code", () =>
        {
            try
            {
                Cookie.create("bad name", "v");
                throw new Error("expected Cookie.create to throw");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(InvalidCookieNameError);
                if (error instanceof InvalidCookieNameError)
                {
                    expect(error.cookieName).toBe("bad name");
                    expect(error.code).toBe("invalid-cookie-name");
                    expect(error.name).toBe("InvalidCookieNameError");
                }
            }
        });

        test("the name error message embeds the rejected name so diagnostics name the culprit", () =>
        {
            try
            {
                Cookie.create("bad name", "v");
                throw new Error("expected Cookie.create to throw");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(InvalidCookieNameError);
                if (error instanceof InvalidCookieNameError)
                {
                    expect(error.message).toContain("Invalid cookie name 'bad name'");
                    expect(error.message).toContain("RFC 6265 token");
                }
            }
        });
    });

    describe("immutability — every builder returns a new instance", () =>
    {
        test("domain() returns a new instance and leaves the source's domain unset", () =>
        {
            const base = Cookie.create("c", "v");
            const scoped = base.domain("example.com");

            expect(scoped).not.toBe(base);
            expect(scoped.attributes.domain).toBe("example.com");
            expect(base.attributes.domain).toBeUndefined();
        });

        test("path() returns a new instance and leaves the source's path unset", () =>
        {
            const base = Cookie.create("c", "v");
            const scoped = base.path("/admin");

            expect(scoped).not.toBe(base);
            expect(scoped.attributes.path).toBe("/admin");
            expect(base.attributes.path).toBeUndefined();
        });

        test("expires() returns a new instance and leaves the source's expiry unset", () =>
        {
            const base = Cookie.create("c", "v");
            const instant = Instant.fromEpochMilliseconds(1_000_000);
            const dated = base.expires(instant);

            expect(dated).not.toBe(base);
            expect(dated.attributes.expires).toBe(instant);
            expect(base.attributes.expires).toBeUndefined();
        });

        test("maxAge() returns a new instance and leaves the source's max-age unset", () =>
        {
            const base = Cookie.create("c", "v");
            const aged = base.maxAge(3600);

            expect(aged).not.toBe(base);
            expect(aged.attributes.maxAge).toBe(3600);
            expect(base.attributes.maxAge).toBeUndefined();
        });

        test("secure() returns a new instance and leaves the source's secure flag unset", () =>
        {
            const base = Cookie.create("c", "v");
            const secured = base.secure();

            expect(secured).not.toBe(base);
            expect(secured.attributes.secure).toBe(true);
            expect(base.attributes.secure).toBeUndefined();
        });

        test("httpOnly() returns a new instance and leaves the source's httpOnly flag unset", () =>
        {
            const base = Cookie.create("c", "v");
            const guarded = base.httpOnly();

            expect(guarded).not.toBe(base);
            expect(guarded.attributes.httpOnly).toBe(true);
            expect(base.attributes.httpOnly).toBeUndefined();
        });

        test("sameSite() returns a new instance and leaves the source's sameSite unset", () =>
        {
            const base = Cookie.create("c", "v");
            const restricted = base.sameSite(CookieSameSite.Strict);

            expect(restricted).not.toBe(base);
            expect(restricted.attributes.sameSite).toBe(CookieSameSite.Strict);
            expect(base.attributes.sameSite).toBeUndefined();
        });

        test("partitioned() returns a new instance and leaves the source's partitioned flag unset", () =>
        {
            const base = Cookie.create("c", "v");
            const partitioned = base.partitioned();

            expect(partitioned).not.toBe(base);
            expect(partitioned.attributes.partitioned).toBe(true);
            expect(base.attributes.partitioned).toBeUndefined();
        });

        test("encrypted() returns a new instance and leaves the source at the Auto default", () =>
        {
            const base = Cookie.create("c", "v");
            const encrypted = base.encrypted();

            expect(encrypted).not.toBe(base);
            expect(encrypted.protection).toBe(CookieProtection.Encrypted);
            expect(base.protection).toBe(CookieProtection.Auto);
        });

        test("signed() returns a new instance and leaves the source at the Auto default", () =>
        {
            const base = Cookie.create("c", "v");
            const signed = base.signed();

            expect(signed).not.toBe(base);
            expect(signed.protection).toBe(CookieProtection.Signed);
            expect(base.protection).toBe(CookieProtection.Auto);
        });

        test("plain() returns a new instance and leaves the source at the Auto default", () =>
        {
            const base = Cookie.create("c", "v");
            const plain = base.plain();

            expect(plain).not.toBe(base);
            expect(plain.protection).toBe(CookieProtection.Plain);
            expect(base.protection).toBe(CookieProtection.Auto);
        });

        test("a long fluent chain never mutates the original, which still reads as freshly created", () =>
        {
            const base = Cookie.create("session", "token");

            base
                .domain("example.com")
                .path("/app")
                .maxAge(86_400)
                .secure()
                .httpOnly()
                .sameSite(CookieSameSite.Strict)
                .partitioned()
                .signed();

            // None of the chained calls touched `base` — it is still the pristine
            // Auto-protected, attribute-free cookie it started as.
            expect(base.protection).toBe(CookieProtection.Auto);
            expect(Object.keys(base.attributes)).toHaveLength(0);
        });
    });

    describe("getters reflect set values", () =>
    {
        test("each attribute builder is reflected by its corresponding getter", () =>
        {
            const cookie = Cookie.create("session", "token")
                .domain("example.com")
                .path("/dashboard")
                .maxAge(7200)
                .sameSite(CookieSameSite.None);

            expect(cookie.attributes.domain).toBe("example.com");
            expect(cookie.attributes.path).toBe("/dashboard");
            expect(cookie.attributes.maxAge).toBe(7200);
            expect(cookie.attributes.sameSite).toBe(CookieSameSite.None);
        });

        test("a later builder for the same attribute overwrites the earlier value (last write wins)", () =>
        {
            const cookie = Cookie.create("c", "v").path("/first").path("/second");

            expect(cookie.attributes.path).toBe("/second");
        });

        test("setting one attribute preserves previously set attributes", () =>
        {
            const cookie = Cookie.create("c", "v").domain("example.com").path("/x");

            // The spread-merge in withAttributes must not drop the earlier domain.
            expect(cookie.attributes.domain).toBe("example.com");
            expect(cookie.attributes.path).toBe("/x");
        });

        test("sameSite() stores each of the three canonical values faithfully", () =>
        {
            expect(Cookie.create("c", "v").sameSite(CookieSameSite.Lax).attributes.sameSite)
                .toBe(CookieSameSite.Lax);
            expect(Cookie.create("c", "v").sameSite(CookieSameSite.Strict).attributes.sameSite)
                .toBe(CookieSameSite.Strict);
            expect(Cookie.create("c", "v").sameSite(CookieSameSite.None).attributes.sameSite)
                .toBe(CookieSameSite.None);
        });

        test("expires and maxAge coexist independently — setting one does not clear the other", () =>
        {
            const instant = Instant.fromEpochMilliseconds(1_700_000_000_000);
            const cookie = Cookie.create("c", "v").expires(instant).maxAge(3600);

            // The value object is a dumb bag; reconciling Expires vs Max-Age is the
            // serializer's job, so both must survive on the object untouched.
            expect(cookie.attributes.expires).toBe(instant);
            expect(cookie.attributes.maxAge).toBe(3600);
        });
    });

    describe("domain() and path() store their argument verbatim (value-object, no validation)", () =>
    {
        test("domain() stores an empty string verbatim — only the name is validated", () =>
        {
            // The value object deliberately does not police domain/path; that is the
            // serializer / __Host- prefix layer's concern at flush time.
            const cookie = Cookie.create("c", "v").domain("");

            expect(cookie.attributes.domain).toBe("");
            expect("domain" in cookie.attributes).toBe(true);
        });

        test("path() stores an empty string verbatim", () =>
        {
            const cookie = Cookie.create("c", "v").path("");

            expect(cookie.attributes.path).toBe("");
            expect("path" in cookie.attributes).toBe(true);
        });

        test("domain() stores a unicode/IDN host verbatim without rejection", () =>
        {
            const cookie = Cookie.create("c", "v").domain("xn--caf-dma.example");

            expect(cookie.attributes.domain).toBe("xn--caf-dma.example");
        });

        test("path() stores a deep multi-segment path verbatim", () =>
        {
            const deepPath = "/" + "segment/".repeat(64);
            const cookie = Cookie.create("c", "v").path(deepPath);

            expect(cookie.attributes.path).toBe(deepPath);
        });
    });

    describe("secure() and httpOnly() boolean defaults", () =>
    {
        test("secure() with no argument defaults to true", () =>
        {
            expect(Cookie.create("c", "v").secure().attributes.secure).toBe(true);
        });

        test("secure(true) records an explicit present-true, distinct from the unset default", () =>
        {
            const cookie = Cookie.create("c", "v").secure(true);

            expect(cookie.attributes.secure).toBe(true);
            expect("secure" in cookie.attributes).toBe(true);
        });

        test("secure(false) records an explicit opt-out rather than leaving it unset", () =>
        {
            // false is a deliberate "force off" — it must be stored as a present
            // false, not collapse to undefined, so the policy default is overridden.
            const cookie = Cookie.create("c", "v").secure(false);

            expect(cookie.attributes.secure).toBe(false);
            expect("secure" in cookie.attributes).toBe(true);
        });

        test("httpOnly() with no argument defaults to true", () =>
        {
            expect(Cookie.create("c", "v").httpOnly().attributes.httpOnly).toBe(true);
        });

        test("httpOnly(false) records an explicit opt-out to expose the cookie to client JS", () =>
        {
            const cookie = Cookie.create("c", "v").httpOnly(false);

            expect(cookie.attributes.httpOnly).toBe(false);
            expect("httpOnly" in cookie.attributes).toBe(true);
        });

        test("partitioned() with no argument defaults to true and partitioned(false) opts out", () =>
        {
            expect(Cookie.create("c", "v").partitioned().attributes.partitioned).toBe(true);
            expect(Cookie.create("c", "v").partitioned(false).attributes.partitioned).toBe(false);
        });
    });

    describe("maxAge() delta-seconds validation", () =>
    {
        test("zero is accepted — an immediate-expiry max-age is a legal value", () =>
        {
            expect(Cookie.create("c", "v").maxAge(0).attributes.maxAge).toBe(0);
        });

        test("a positive integer number of seconds is accepted", () =>
        {
            expect(Cookie.create("c", "v").maxAge(31_536_000).attributes.maxAge).toBe(31_536_000);
        });

        test("Number.MAX_SAFE_INTEGER is accepted at the integer boundary", () =>
        {
            // The guard only rejects non-integers and negatives; the largest safe
            // integer is a legal (if absurd) lifetime and must pass.
            expect(Cookie.create("c", "v").maxAge(Number.MAX_SAFE_INTEGER).attributes.maxAge)
                .toBe(Number.MAX_SAFE_INTEGER);
        });

        test("negative zero is accepted and behaves as zero — it is an integer and not less than zero", () =>
        {
            // -0 passes Number.isInteger and `-0 < 0` is false, so the guard admits
            // it; it compares equal to 0, an immediate-expiry max-age.
            const stored = Cookie.create("c", "v").maxAge(-0).attributes.maxAge;

            expect(stored === 0).toBe(true);
        });

        test("a negative value is rejected by the non-negative-integer guard, naming the value", () =>
        {
            // Pin the path: the only rejection here is the maxAge guard, whose
            // message names the "non-negative integer" rule and echoes the value.
            expect(() => Cookie.create("c", "v").maxAge(-1)).toThrow(InvalidCookieAttributesError);
            expect(() => Cookie.create("c", "v").maxAge(-1)).toThrow("non-negative integer");
            expect(() => Cookie.create("c", "v").maxAge(-1)).toThrow("-1");
        });

        test("a fractional value is rejected rather than silently floored", () =>
        {
            // Flooring 1.5 -> 1 would ship a lifetime the caller never wrote. The
            // Number.isInteger guard fails loud instead.
            expect(() => Cookie.create("c", "v").maxAge(1.5)).toThrow(InvalidCookieAttributesError);
            expect(() => Cookie.create("c", "v").maxAge(1.5)).toThrow("non-negative integer");
            expect(() => Cookie.create("c", "v").maxAge(1.5)).toThrow("1.5");
        });

        test("NaN is rejected by the integer guard", () =>
        {
            expect(() => Cookie.create("c", "v").maxAge(Number.NaN)).toThrow(InvalidCookieAttributesError);
            expect(() => Cookie.create("c", "v").maxAge(Number.NaN)).toThrow("non-negative integer");
        });

        test("positive Infinity is rejected by the integer guard", () =>
        {
            expect(() => Cookie.create("c", "v").maxAge(Number.POSITIVE_INFINITY))
                .toThrow(InvalidCookieAttributesError);
            expect(() => Cookie.create("c", "v").maxAge(Number.POSITIVE_INFINITY))
                .toThrow("non-negative integer");
        });

        test("negative Infinity is rejected by the integer guard", () =>
        {
            expect(() => Cookie.create("c", "v").maxAge(Number.NEGATIVE_INFINITY))
                .toThrow(InvalidCookieAttributesError);
        });

        test("the rejected max-age error belongs to the CookieError family and names the cookie", () =>
        {
            try
            {
                Cookie.create("session", "v").maxAge(-5);
                throw new Error("expected maxAge to throw");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(CookieError);
                expect(error).toBeInstanceOf(InvalidCookieAttributesError);
                if (error instanceof InvalidCookieAttributesError)
                {
                    expect(error.cookieName).toBe("session");
                    expect(error.code).toBe("invalid-cookie-attributes");
                    expect(error.name).toBe("InvalidCookieAttributesError");
                }
            }
        });

        test("the max-age error message wraps the cookie name and the reason in the standard envelope", () =>
        {
            try
            {
                Cookie.create("session", "v").maxAge(-5);
                throw new Error("expected maxAge to throw");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(InvalidCookieAttributesError);
                if (error instanceof InvalidCookieAttributesError)
                {
                    // The envelope is `Invalid attributes for cookie '<name>': <reason>`,
                    // and the reason echoes the offending value verbatim.
                    expect(error.message).toContain("Invalid attributes for cookie 'session'");
                    expect(error.message).toContain("non-negative integer number of seconds");
                    expect(error.message).toContain("received -5");
                }
            }
        });
    });

    describe("protection mode — last write wins (deterministic resolution)", () =>
    {
        test("encrypted().signed().plain() resolves to Plain — the final call decides", () =>
        {
            const cookie = Cookie.create("c", "v").encrypted().signed().plain();

            expect(cookie.protection).toBe(CookieProtection.Plain);
        });

        test("plain().signed() resolves to Signed — the final call decides", () =>
        {
            const cookie = Cookie.create("c", "v").plain().signed();

            expect(cookie.protection).toBe(CookieProtection.Signed);
        });

        test("the same protection chain resolves identically on repeated builds (determinism)", () =>
        {
            const first = Cookie.create("c", "v").signed().encrypted().plain().encrypted();
            const second = Cookie.create("c", "v").signed().encrypted().plain().encrypted();

            expect(first.protection).toBe(CookieProtection.Encrypted);
            expect(second.protection).toBe(first.protection);
        });

        test("a protection switch does not disturb attributes set before it", () =>
        {
            const cookie = Cookie.create("c", "v").maxAge(60).plain();

            expect(cookie.protection).toBe(CookieProtection.Plain);
            expect(cookie.attributes.maxAge).toBe(60);
        });
    });

    describe("expires() stores the Instant", () =>
    {
        test("the exact Instant reference is stored and round-trips to the same epoch", () =>
        {
            const instant = Instant.fromEpochMilliseconds(1_700_000_000_000);
            const cookie = Cookie.create("c", "v").expires(instant);

            expect(cookie.attributes.expires).toBe(instant);
            expect(cookie.attributes.expires?.toEpochMilliseconds()).toBe(1_700_000_000_000);
        });

        test("the Unix epoch instant is stored faithfully rather than treated as falsy/absent", () =>
        {
            const cookie = Cookie.create("c", "v").expires(Instant.EPOCH);

            expect(cookie.attributes.expires).toBe(Instant.EPOCH);
            expect(cookie.attributes.expires?.toEpochMilliseconds()).toBe(0);
        });
    });
});

describe("CookieProtection enum", () =>
{
    test("the as-const map exposes exactly the four protection modes with their wire values", () =>
    {
        expect(CookieProtection).toEqual({
            Auto: "auto",
            Encrypted: "encrypted",
            Signed: "signed",
            Plain: "plain",
        });
    });
});

describe("CookieSameSite enum", () =>
{
    test("the as-const map exposes the canonical capitalised SameSite header spellings", () =>
    {
        // External standard: the rfc6265bis SameSite tokens are emitted capitalised,
        // so British-English lowercasing does not apply to these literal values.
        expect(CookieSameSite).toEqual({
            Lax: "Lax",
            Strict: "Strict",
            None: "None",
        });
    });
});

describe("Cookie.hostOnly()", () =>
{
    test("it marks the cookie host-only and drops a domain set earlier, without changing the cookie it was called on", () =>
    {
        const scoped = Cookie.create("visit", "1").domain("example.test");
        const hostOnly = scoped.hostOnly();

        expect(hostOnly.attributes.hostOnly).toBe(true);
        expect(hostOnly.attributes.domain).toBeUndefined();
        expect(scoped.attributes.domain).toBe("example.test");
        expect(scoped.attributes.hostOnly).toBe(false);
    });

    test("domain() after hostOnly() makes the cookie scoped to that domain again", () =>
    {
        const rescoped = Cookie.create("visit", "1").hostOnly().domain("example.test");

        expect(rescoped.attributes.domain).toBe("example.test");
        expect(rescoped.attributes.hostOnly).toBe(false);
    });

    test("every other attribute, the protection and the value survive it", () =>
    {
        const cookie = Cookie.create("visit", "1").encrypted().path("/app").httpOnly(true).secure(true).maxAge(60).domain("example.test").hostOnly();

        expect(cookie.value).toBe("1");
        expect(cookie.attributes).toMatchObject({ path: "/app", httpOnly: true, secure: true, maxAge: 60, hostOnly: true });
        expect(cookie.protection).toBe(Cookie.create("x", "y").encrypted().protection);
    });

    test("a __Host- cookie may be host-only, which is what its prefix requires", () =>
    {
        expect(() => Cookie.create("__Host-visit", "1").hostOnly()).not.toThrow();
    });
});
