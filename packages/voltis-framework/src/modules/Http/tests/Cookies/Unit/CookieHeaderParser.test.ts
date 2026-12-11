import { describe, expect, test } from "bun:test";
import { CookieHeaderParser } from "#voltis/modules/Http/Cookies/CookieHeaderParser";
import { SetCookieSerializer } from "#voltis/modules/Http/Cookies/SetCookieSerializer";
import { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";

/**
 * CookieHeaderParser.parse turns the inbound request `Cookie` header — a
 * single `name=value; name2=value2` string — into a name → value map. It
 * wraps Bun's `CookieMap`, which URL-decodes values, keeps names verbatim
 * and silently tolerates malformed pairs. The contract under test:
 *
 *  - a null or empty header yields an empty map;
 *  - values are URL-decoded; names are kept exactly as sent;
 *  - duplicate names resolve first-wins;
 *  - a malformed header drops the bad pairs and never throws;
 *  - keys like "__proto__" are ordinary map entries, never prototype pollution.
 */
describe("CookieHeaderParser", () =>
{
    describe("empty and absent headers", () =>
    {
        test("a null header (no Cookie header on the request) yields an empty map", () =>
        {
            const cookies = CookieHeaderParser.parse(null);

            expect(cookies.size).toBe(0);
        });

        test("an empty-string header yields an empty map", () =>
        {
            const cookies = CookieHeaderParser.parse("");

            expect(cookies.size).toBe(0);
        });
    });

    describe("well-formed headers", () =>
    {
        test("a single name=value pair is parsed into one entry", () =>
        {
            const cookies = CookieHeaderParser.parse("session=abc123");

            expect(cookies.size).toBe(1);
            expect(cookies.get("session")).toBe("abc123");
        });

        test("multiple semicolon-separated pairs are each parsed into their own entry", () =>
        {
            const cookies = CookieHeaderParser.parse("session=abc123; theme=dark; locale=en-GB");

            expect(cookies.size).toBe(3);
            expect(cookies.get("session")).toBe("abc123");
            expect(cookies.get("theme")).toBe("dark");
            expect(cookies.get("locale")).toBe("en-GB");
        });

        test("surrounding whitespace around pairs and separators is trimmed away", () =>
        {
            // Browsers separate pairs with "; " but a hand-written or proxied
            // header may carry stray spaces; the names and values must still
            // come back clean.
            const cookies = CookieHeaderParser.parse("  session=abc123 ;   theme=dark  ");

            expect(cookies.size).toBe(2);
            expect(cookies.get("session")).toBe("abc123");
            expect(cookies.get("theme")).toBe("dark");
        });
    });

    describe("value decoding", () =>
    {
        test("percent-encoded values are URL-decoded (a=hello%20world becomes \"hello world\")", () =>
        {
            const cookies = CookieHeaderParser.parse("a=hello%20world");

            expect(cookies.get("a")).toBe("hello world");
        });

        test("a percent-encoded multi-byte emoji is decoded back to the original character", () =>
        {
            // %F0%9F%99%82 is the UTF-8 encoding of "🙂" (a surrogate pair in
            // JavaScript, .length === 2) — decoding must round-trip it intact.
            const cookies = CookieHeaderParser.parse("mood=%F0%9F%99%82");

            const mood = cookies.get("mood");
            expect(mood).toBe("🙂");
            expect(mood?.length).toBe(2);
        });

        test("a base64url value passes through unchanged because it contains no percent-escapes", () =>
        {
            // base64url uses the URL-safe alphabet (- and _) plus = padding,
            // none of which is percent-encoding, so URL-decoding is a no-op and
            // the token must survive byte-for-byte.
            const token = "YWJjMTIz_-=";
            const cookies = CookieHeaderParser.parse(`token=${token}`);

            expect(cookies.get("token")).toBe(token);
        });

        test("a percent-escape in a cookie NAME is kept verbatim — only the value side is decoded", () =>
        {
            // Names are RFC 7230 tokens and "%" is a legal token character,
            // so "a%20b" is a complete name in its own right, not an encoding
            // of "a b". The entry must be retrievable under the name exactly
            // as sent, the decoded form must NOT be a key, and the value in
            // the same pair is still decoded — the asymmetry is the contract.
            const cookies = CookieHeaderParser.parse("a%20b=val%20ue");

            expect(cookies.get("a%20b")).toBe("val ue");
            expect(cookies.has("a b")).toBe(false);
            expect(cookies.size).toBe(1);
        });

        test("a name the serializer writes reads back under the same key — names round-trip because neither side transforms them", () =>
        {
            // The outbound serializer writes names verbatim, so a parser that
            // decoded names would file a cookie set as "a%20b" under a
            // different key than the one the application set it with.
            const setCookieHeader = SetCookieSerializer.serialize("a%20b", "v", {
                domain: undefined,
                path: "/",
                expires: undefined,
                maxAge: undefined,
                secure: false,
                httpOnly: false,
                sameSite: CookieSameSite.Lax,
                partitioned: false,
            });

            // A browser echoes back only the name=value pair of a Set-Cookie.
            const echoedPair = setCookieHeader.split(";")[0] ?? "";
            const cookies = CookieHeaderParser.parse(echoedPair);

            expect(echoedPair).toBe("a%20b=v");
            expect(cookies.get("a%20b")).toBe("v");
        });

        test("only the FIRST '=' splits name from value, so further '=' stay inside the value", () =>
        {
            // "a=b=c" is one cookie named "a" whose value is "b=c". A regression
            // that split on every '=' would drop or mangle the tail; pinning the
            // exact value guards the single-split contract.
            const cookies = CookieHeaderParser.parse("a=b=c");

            expect(cookies.size).toBe(1);
            expect(cookies.get("a")).toBe("b=c");
        });

        test("a value containing literal spaces is preserved verbatim when it carries no percent-escapes", () =>
        {
            // Distinct from the %20 case above: an unencoded space inside the
            // value is kept as-is rather than treated as a separator.
            const cookies = CookieHeaderParser.parse("greeting=hello world");

            expect(cookies.get("greeting")).toBe("hello world");
        });

        test("a double-quoted value keeps its surrounding quotes as part of the value", () =>
        {
            // RFC 6265 permits a quoted cookie-value; the quotes are not stripped
            // here — they are returned as ordinary characters of the value.
            const cookies = CookieHeaderParser.parse("a=\"quoted\"");

            expect(cookies.get("a")).toBe("\"quoted\"");
        });
    });

    describe("duplicate names", () =>
    {
        test("when a name appears twice, the FIRST occurrence wins and the second is ignored", () =>
        {
            // first-wins is the documented contract, matching CookieMap.get.
            // Pin the value to the first pair so a regression that flips to
            // last-wins is caught, not merely that *some* value came back.
            const cookies = CookieHeaderParser.parse("a=first; a=second");

            expect(cookies.size).toBe(1);
            expect(cookies.get("a")).toBe("first");
            expect(cookies.get("a")).not.toBe("second");
        });

        test("first-wins holds even when later duplicates are interleaved with other names", () =>
        {
            const cookies = CookieHeaderParser.parse("a=first; b=middle; a=second");

            expect(cookies.get("a")).toBe("first");
            expect(cookies.get("b")).toBe("middle");
            expect(cookies.size).toBe(2);
        });

        test("with three occurrences of one name, the first still wins over both later copies", () =>
        {
            // Pin the surviving value AND rule out either later copy, so a
            // regression to last-wins (or any "later overwrites") is caught
            // rather than merely confirming one of the three came back.
            const cookies = CookieHeaderParser.parse("a=1; a=2; a=3");

            expect(cookies.size).toBe(1);
            expect(cookies.get("a")).toBe("1");
            expect(cookies.get("a")).not.toBe("2");
            expect(cookies.get("a")).not.toBe("3");
        });
    });

    describe("malformed headers are tolerated, never thrown", () =>
    {
        test("a mixed header drops the bad pairs and keeps only the valid ones, without throwing", () =>
        {
            // "garbage" and "noequals" have no '=' and are dropped; "=novalue"
            // has an empty name and is dropped; "a=" is a valid pair with an
            // empty value; "ok=yes" is a normal pair. A broken Cookie header
            // must degrade to "fewer cookies", never a 500.
            let cookies: ReadonlyMap<string, string> | undefined;

            expect(() =>
            {
                cookies = CookieHeaderParser.parse("garbage; noequals; =novalue; a=; ok=yes");
            }).not.toThrow();

            expect(cookies?.size).toBe(2);
            expect(cookies?.get("a")).toBe("");
            expect(cookies?.get("ok")).toBe("yes");
            expect(cookies?.has("garbage")).toBe(false);
            expect(cookies?.has("noequals")).toBe(false);
            expect(cookies?.has("")).toBe(false);
        });

        test("a header consisting only of junk with no valid pairs yields an empty map without throwing", () =>
        {
            let cookies: ReadonlyMap<string, string> | undefined;

            expect(() =>
            {
                cookies = CookieHeaderParser.parse("garbage; noequals; =novalue");
            }).not.toThrow();

            expect(cookies?.size).toBe(0);
        });

        test("a malformed percent-escape in a value decodes to the replacement character rather than throwing", () =>
        {
            // "%ZZ" is not a valid percent-escape. The parser must not throw on
            // it — the pair survives with the undecodable bytes collapsed to the
            // Unicode replacement character, keeping a broken value out of a 500.
            let cookies: ReadonlyMap<string, string> | undefined;

            expect(() =>
            {
                cookies = CookieHeaderParser.parse("a=%ZZ; ok=yes");
            }).not.toThrow();

            expect(cookies?.get("a")).toBe("�");
            expect(cookies?.get("ok")).toBe("yes");
        });

        test("an incomplete multi-byte percent-escape sequence is tolerated, not thrown", () =>
        {
            // "%E0%A4" is the first two bytes of a three-byte UTF-8 sequence; the
            // truncation is undecodable. The pair must still come back (collapsed
            // to the replacement character) rather than failing the request.
            let cookies: ReadonlyMap<string, string> | undefined;

            expect(() =>
            {
                cookies = CookieHeaderParser.parse("a=%E0%A4");
            }).not.toThrow();

            expect(cookies?.get("a")).toBe("�");
            expect(cookies?.size).toBe(1);
        });

        test("a leading separator before the first pair is ignored", () =>
        {
            const cookies = CookieHeaderParser.parse("; a=1");

            expect(cookies.size).toBe(1);
            expect(cookies.get("a")).toBe("1");
        });

        test("a trailing separator after the last pair is ignored", () =>
        {
            const cookies = CookieHeaderParser.parse("a=1;");

            expect(cookies.size).toBe(1);
            expect(cookies.get("a")).toBe("1");
        });

        test("repeated separators between pairs collapse to a single boundary", () =>
        {
            const cookies = CookieHeaderParser.parse("a=1;; b=2");

            expect(cookies.size).toBe(2);
            expect(cookies.get("a")).toBe("1");
            expect(cookies.get("b")).toBe("2");
        });

        test("a header of nothing but whitespace yields an empty map without throwing", () =>
        {
            let cookies: ReadonlyMap<string, string> | undefined;

            expect(() =>
            {
                cookies = CookieHeaderParser.parse("   ");
            }).not.toThrow();

            expect(cookies?.size).toBe(0);
        });
    });

    describe("prototype-pollution resistance", () =>
    {
        test("a cookie named \"__proto__\" becomes an ordinary map entry, not a prototype mutation", () =>
        {
            const cookies = CookieHeaderParser.parse("__proto__=evil; safe=1");

            // "__proto__" is a legitimate value retrievable via Map.get …
            expect(cookies.get("__proto__")).toBe("evil");
            expect(cookies.get("safe")).toBe("1");

            // … and it must NOT have walked the prototype chain: a fresh plain
            // object's "evil" property stays undefined, proving no global
            // Object.prototype pollution occurred.
            expect(({} as Record<string, unknown>).evil).toBeUndefined();
        });

        test("a cookie named \"constructor\" is stored as data and does not corrupt the map's prototype", () =>
        {
            const cookies = CookieHeaderParser.parse("constructor=evil; safe=1");

            expect(cookies.get("constructor")).toBe("evil");
            // The returned object is a genuine Map, so its prototype chain is
            // untouched by the attacker-controlled key.
            expect(Object.getPrototypeOf(cookies)).toBe(Map.prototype);
        });

        test("looking up a name that was never set returns undefined, even with a polluting key present", () =>
        {
            const cookies = CookieHeaderParser.parse("__proto__=evil");

            // A Map.get for an absent key must be undefined — a polluted plain
            // object would instead resolve inherited keys like "toString".
            expect(cookies.get("neverSet")).toBeUndefined();
            expect(cookies.get("toString")).toBeUndefined();
            expect(cookies.has("neverSet")).toBe(false);
        });
    });

    describe("read-only contract of the returned map", () =>
    {
        test("the returned map exposes only read operations on its declared type, with no shared mutable state across calls", () =>
        {
            // parse() returns a fresh ReadonlyMap on every call; two parses of
            // the same header are independent values, so the contract is "read
            // a per-request snapshot", never "share and mutate one instance".
            const first = CookieHeaderParser.parse("a=1");
            const second = CookieHeaderParser.parse("a=1");

            expect(first).not.toBe(second);
            expect([...first.entries()]).toEqual([...second.entries()]);
        });

        test("iterating the map exposes the parsed name/value pairs in insertion order", () =>
        {
            const cookies = CookieHeaderParser.parse("first=1; second=2; third=3");

            expect([...cookies.entries()]).toEqual([
                ["first", "1"],
                ["second", "2"],
                ["third", "3"],
            ]);
        });
    });

    describe("large inputs", () =>
    {
        test("a header with several hundred pairs is parsed in full without truncation", () =>
        {
            const pairCount = 500;
            const header = Array.from(
                { length: pairCount },
                (_, index) => `key${index}=value${index}`,
            ).join("; ");

            const cookies = CookieHeaderParser.parse(header);

            expect(cookies.size).toBe(pairCount);
            expect(cookies.get("key0")).toBe("value0");
            expect(cookies.get(`key${pairCount - 1}`)).toBe(`value${pairCount - 1}`);
        });

        test("a single cookie carrying a very long value is preserved intact", () =>
        {
            const longValue = "x".repeat(10_000);
            const cookies = CookieHeaderParser.parse(`big=${longValue}`);

            expect(cookies.get("big")).toBe(longValue);
            expect(cookies.get("big")?.length).toBe(10_000);
        });
    });
});

describe("CookieHeaderParser.countNamed()", () =>
{
    // The session refuses a request that carries two cookies of its name,
    // since another host on the site can plant one beside the app's own.
    // That only holds while countNamed() counts every pair parse() would
    // read under the name, so each spelling is put through both.
    const NAME = "user_session";

    const SPELLINGS: readonly (readonly [string, string, number])[] = [
        ["one cookie", "user_session=a", 1],
        ["two of the name, the planted case", "user_session=a; user_session=b", 2],
        ["two with no space between", "user_session=a;user_session=b", 2],
        ["two among others", "other=1; user_session=a; theme=dark; user_session=b", 2],
        ["a leading space", " user_session=a", 1],
        ["a space before the =", "user_session =a", 1],
        ["a leading tab", "\tuser_session=a", 1],
        ["an empty value", "user_session=", 1],
        ["an = inside the value", "user_session=a=b", 1],
        ["empty pairs around it", ";;user_session=a;;", 1],
        ["a pair with no = beside it", "user_session=a; user_session", 1],
        ["the name in another case", "USER_SESSION=a", 0],
        ["the name percent-encoded", "user%5Fsession=a", 0],
        ["the name in quotes", "\"user_session\"=a", 0],
        ["the name followed by NUL", "user_session\x00=a", 0],
        ["the name with no =", "user_session", 0],
        ["an empty name holding the text", "=user_session=a", 0],
    ];

    for (const [label, header, expectedCount] of SPELLINGS)
    {
        test(`${label}: counted ${expectedCount}, and read by parse() exactly when counted`, () =>
        {
            const count = CookieHeaderParser.countNamed(header, NAME);

            expect(count).toBe(expectedCount);
            expect(CookieHeaderParser.parse(header).has(NAME)).toBe(count >= 1);
        });
    }

    test("no header, or an empty one, counts none", () =>
    {
        expect(CookieHeaderParser.countNamed(null, NAME)).toBe(0);
        expect(CookieHeaderParser.countNamed("", NAME)).toBe(0);
    });

    test("a name that is only a prefix or a suffix of another cookie's name is not counted", () =>
    {
        expect(CookieHeaderParser.countNamed("user_session_old=a; old_user_session=b", NAME)).toBe(0);
    });
});
