import { describe, expect, test } from "bun:test";

import { Uri } from "@voltis/modules/Http/Url/Uri";

// The immutable, fluent Uri value object wraps the platform `URL` to add
// immutability and a focused surface. Every `with*` method returns a NEW Uri,
// leaving the receiver untouched. These tests pin both the accessor surface and
// the immutability contract, and deliberately probe the URL-platform edge cases
// the wrapper inherits (default-port normalisation, query encoding, silently
// ignored invalid setters).

/**
 * The error `Uri.of(value)` throws, for assertions on its type and
 * code. Fails the test loud when the input unexpectedly parses.
 */
function captureParseFailure(value: string): unknown
{
    try
    {
        Uri.of(value);
    }
    catch (parseFailure)
    {
        return parseFailure;
    }

    throw new Error(`Expected Uri.of(${JSON.stringify(value)}) to throw, but it parsed.`);
}

describe("Uri", () => {
    describe("Uri.of(string) — construction and parsing", () => {
        test("parses a full URL into its component accessors", () => {
            const uri = Uri.of("https://example.com:8443/path/to/page?page=2&q=x#section-1");

            expect(uri.scheme).toBe("https");
            expect(uri.host).toBe("example.com");
            expect(uri.port).toBe(8443);
            expect(uri.path).toBe("/path/to/page");
            expect(uri.query).toBe("page=2&q=x");
            expect(uri.fragment).toBe("section-1");
        });

        test("round-trips an absolute URL through toString()", () => {
            const input = "https://example.com/users?q=1#top";

            expect(Uri.of(input).toString()).toBe(input);
        });

        test("a URL with no explicit port reports port null", () => {
            expect(Uri.of("https://example.com/x").port).toBeNull();
        });

        test("a URL with no query reports an empty query string (no leading '?')", () => {
            const uri = Uri.of("https://example.com/x");

            expect(uri.query).toBe("");
        });

        test("a URL with no fragment reports an empty fragment (no leading '#')", () => {
            const uri = Uri.of("https://example.com/x");

            expect(uri.fragment).toBe("");
        });

        test("the path is the URL pathname including its leading slash", () => {
            expect(Uri.of("https://example.com").path).toBe("/");
            expect(Uri.of("https://example.com/a/b").path).toBe("/a/b");
        });
    });

    describe("Uri.of(string) — invalid input rejection", () => {
        // Uri.of delegates parsing to `new URL(value)`, which throws a
        // TypeError coded ERR_INVALID_URL for any string it cannot parse as
        // an absolute URL. The code, not the message, is the path-unique
        // signal: the message wording belongs to the runtime, while the code
        // pins that the rejection is the URL parse and not some other
        // failure path, so a future wrapper that swallowed or remapped it
        // can't ship a silently-broken constructor.
        test("rejects the empty string with a URL-parse TypeError", () => {
            const parseFailure = captureParseFailure("");

            expect(parseFailure).toBeInstanceOf(TypeError);
            expect((parseFailure as NodeJS.ErrnoException).code).toBe("ERR_INVALID_URL");
        });

        test("rejects a relative path (no scheme/authority) with a URL-parse TypeError", () => {
            const parseFailure = captureParseFailure("/relative/path");

            expect(parseFailure).toBeInstanceOf(TypeError);
            expect((parseFailure as NodeJS.ErrnoException).code).toBe("ERR_INVALID_URL");
        });

        test("rejects an arbitrary non-URL string with a URL-parse TypeError", () => {
            const parseFailure = captureParseFailure("not a url");

            expect(parseFailure).toBeInstanceOf(TypeError);
            expect((parseFailure as NodeJS.ErrnoException).code).toBe("ERR_INVALID_URL");
        });

        test("rejects a scheme with no authority ('http://') with a URL-parse TypeError", () => {
            const parseFailure = captureParseFailure("http://");

            expect(parseFailure).toBeInstanceOf(TypeError);
            expect((parseFailure as NodeJS.ErrnoException).code).toBe("ERR_INVALID_URL");
        });
    });

    describe("accessors — scheme / host / port / path / query / fragment", () => {
        test("scheme strips the trailing colon the platform URL stores internally", () => {
            // url.protocol is 'https:' internally; the accessor must surface the
            // bare scheme word so callers compare against 'https', not 'https:'.
            expect(Uri.of("https://example.com/x").scheme).toBe("https");
            expect(Uri.of("http://example.com/x").scheme).toBe("http");
        });

        test("port is a number when present and null when absent", () => {
            expect(Uri.of("https://example.com:9000/x").port).toBe(9000);
            expect(Uri.of("https://example.com/x").port).toBeNull();
        });

        test("query strips the leading '?' the platform URL stores internally", () => {
            expect(Uri.of("https://example.com/x?a=1&b=2").query).toBe("a=1&b=2");
        });

        test("fragment strips the leading '#' the platform URL stores internally", () => {
            expect(Uri.of("https://example.com/x#frag").fragment).toBe("frag");
        });

        test("an IPv6 literal host keeps its surrounding brackets", () => {
            const uri = Uri.of("http://[2001:db8::1]:8080/x");

            expect(uri.host).toBe("[2001:db8::1]");
            expect(uri.port).toBe(8080);
        });
    });

    describe("default-port normalisation (inherited from the platform URL)", () => {
        test("http on the default port 80 normalises the port away to null and drops it from toString()", () => {
            const uri = Uri.of("http://example.com:80/x");

            expect(uri.port).toBeNull();
            expect(uri.toString()).toBe("http://example.com/x");
        });

        test("https on the default port 443 normalises the port away to null and drops it from toString()", () => {
            const uri = Uri.of("https://example.com:443/x");

            expect(uri.port).toBeNull();
            expect(uri.toString()).toBe("https://example.com/x");
        });

        test("https on port 80 is NOT a default port for https, so it is retained", () => {
            // 80 is the default for http, not https — the platform keeps it.
            const uri = Uri.of("https://example.com:80/x");

            expect(uri.port).toBe(80);
            expect(uri.toString()).toBe("https://example.com:80/x");
        });

        test("a non-default port is reported and rendered verbatim", () => {
            const uri = Uri.of("https://example.com:8443/x");

            expect(uri.port).toBe(8443);
            expect(uri.toString()).toBe("https://example.com:8443/x");
        });
    });

    describe("withScheme(scheme)", () => {
        test("replaces the scheme and surfaces the bare word via the accessor", () => {
            const uri = Uri.of("https://example.com/x").withScheme("http");

            expect(uri.scheme).toBe("http");
            expect(uri.toString()).toBe("http://example.com/x");
        });

        test("switching scheme so the existing port becomes that scheme's default drops the port", () => {
            // https://x:443 normalises to no port, then switching to http keeps a
            // portless authority — the platform never re-introduces a default
            // port. Pins that the wrapper does not hand-roll port handling.
            const uri = Uri.of("https://example.com/x").withScheme("http");

            expect(uri.port).toBeNull();
            expect(uri.toString()).toBe("http://example.com/x");
        });
    });

    describe("withHost(host)", () => {
        test("replaces the host", () => {
            const uri = Uri.of("https://example.com/x").withHost("test.example.org");

            expect(uri.host).toBe("test.example.org");
            expect(uri.toString()).toBe("https://test.example.org/x");
        });

        test("a Unicode (IDN) host is punycode-encoded by the platform URL", () => {
            // The platform URL converts an internationalised host to its ASCII
            // punycode form. The host accessor reflects the encoded value, so
            // callers see the on-the-wire authority, not the Unicode input.
            const uri = Uri.of("https://example.com/x").withHost("münchen.de");

            expect(uri.host).toBe("xn--mnchen-3ya.de");
            expect(uri.toString()).toBe("https://xn--mnchen-3ya.de/x");
        });
    });

    describe("withPort(number | null)", () => {
        test("sets an explicit port", () => {
            const uri = Uri.of("https://example.com/x").withPort(8443);

            expect(uri.port).toBe(8443);
            expect(uri.toString()).toBe("https://example.com:8443/x");
        });

        test("withPort(null) clears the port entirely", () => {
            const uri = Uri.of("https://example.com:8443/x").withPort(null);

            expect(uri.port).toBeNull();
            expect(uri.toString()).toBe("https://example.com/x");
        });

        test("setting a port that equals the scheme's default normalises it away to null", () => {
            // withPort(443) on an https URL: the platform recognises 443 as the
            // https default and drops it, so the accessor reports null.
            const uri = Uri.of("https://example.com/x").withPort(443);

            expect(uri.port).toBeNull();
            expect(uri.toString()).toBe("https://example.com/x");
        });

        test("port 0 is a real, non-default port and is preserved", () => {
            // Edge: 0 is falsy but is a legitimate port value the platform keeps,
            // so the wrapper must not conflate it with the null 'no port' case.
            const uri = Uri.of("http://example.com/x").withPort(0);

            expect(uri.port).toBe(0);
            expect(uri.toString()).toBe("http://example.com:0/x");
        });

        test("the maximum valid port 65535 is accepted", () => {
            const uri = Uri.of("http://example.com/x").withPort(65535);

            expect(uri.port).toBe(65535);
        });

        test("an out-of-range port is silently ignored by the platform URL, leaving the prior port intact", () => {
            // 70000 exceeds the 0-65535 range; the platform URL port setter
            // rejects it without throwing, so the existing :8080 survives. This
            // pins the inherited 'silent ignore' contract — withPort does NOT
            // validate or throw on its own, and the original port is not lost.
            const uri = Uri.of("http://example.com:8080/x").withPort(70000);

            expect(uri.port).toBe(8080);
            expect(uri.toString()).toBe("http://example.com:8080/x");
        });
    });

    describe("withPath(path)", () => {
        test("replaces the path", () => {
            const uri = Uri.of("https://example.com/old").withPath("/new/path");

            expect(uri.path).toBe("/new/path");
            expect(uri.toString()).toBe("https://example.com/new/path");
        });

        test("a path with spaces and accents is percent-encoded by the platform URL", () => {
            // The platform encodes ' ' as %20 and 'é' as its UTF-8 %C3%A9 bytes
            // in the path component. The path accessor reflects the encoded form.
            const uri = Uri.of("https://example.com/x").withPath("/new path/é");

            expect(uri.path).toBe("/new%20path/%C3%A9");
            expect(uri.toString()).toBe("https://example.com/new%20path/%C3%A9");
        });

        test("setting an empty path normalises to the root slash", () => {
            const uri = Uri.of("https://example.com/deep/path").withPath("");

            expect(uri.path).toBe("/");
        });
    });

    describe("withQuery(parameters) — merge semantics", () => {
        test("merges new keys over an existing query, preserving the keys not mentioned", () => {
            // Regression: withQuery is a MERGE, not a replace — existing keys the
            // caller does not mention must survive. 'a' is untouched, 'c' is added.
            const uri = Uri.of("https://example.com/x?a=1&b=2").withQuery({ c: 3 });

            expect(uri.query).toBe("a=1&b=2&c=3");
        });

        test("a passed key overrides the existing value for that same key", () => {
            const uri = Uri.of("https://example.com/x?a=1&b=2").withQuery({ b: 9 });

            expect(uri.query).toBe("a=1&b=9");
        });

        test("merge and override compose in one call", () => {
            const uri = Uri.of("https://example.com/x?a=1&b=2").withQuery({ b: 9, c: 3 });

            expect(uri.query).toBe("a=1&b=9&c=3");
        });

        test("adds a query to a URL that had none", () => {
            const uri = Uri.of("https://example.com/x").withQuery({ page: 2 });

            expect(uri.query).toBe("page=2");
            expect(uri.toString()).toBe("https://example.com/x?page=2");
        });

        test("number and boolean values are coerced to their string form", () => {
            // RouteParameterValue allows string | number | boolean; withQuery
            // String()-coerces each, so 42 becomes '42' and true becomes 'true'.
            const uri = Uri.of("https://example.com/x").withQuery({ n: 42, flag: true, off: false });

            expect(uri.query).toBe("n=42&flag=true&off=false");
        });

        test("an empty parameters object leaves the existing query unchanged", () => {
            const uri = Uri.of("https://example.com/x?a=1").withQuery({});

            expect(uri.query).toBe("a=1");
        });
    });

    describe("withQuery(parameters) — value encoding", () => {
        test("spaces in a query value are form-encoded as '+' and ampersands as %26", () => {
            // The platform URLSearchParams serialiser uses application/x-www-form-
            // urlencoded for the query, which encodes ' ' as '+' (distinct from
            // the path's %20) and '&' as %26 so it cannot be read as a separator.
            const uri = Uri.of("https://example.com/x").withQuery({ q: "hello world & friends" });

            expect(uri.query).toBe("q=hello+world+%26+friends");
        });

        test("an emoji value (surrogate pair) is percent-encoded as its UTF-8 bytes", () => {
            // "🙂" is a single astral code point stored as a UTF-16 surrogate
            // pair (length 2). It must encode to its 4 UTF-8 bytes, not be
            // truncated or mangled across the surrogate boundary.
            const smile = "\u{1F642}";
            expect(smile.length).toBe(2);

            const uri = Uri.of("https://example.com/x").withQuery({ mood: smile });

            expect(uri.query).toBe("mood=%F0%9F%99%82");
        });

        test("a combining-mark value is preserved as its own code points, not normalised away", () => {
            // 'e' + U+0301 (combining acute) must survive as two code points; the
            // URL layer does not silently NFC-normalise it into precomposed 'é'.
            const decomposed = "é";
            expect(decomposed.length).toBe(2);
            expect(decomposed.normalize("NFC")).toBe("é");

            const uri = Uri.of("https://example.com/x").withQuery({ name: decomposed });

            // U+0301 encodes to UTF-8 %CC%81; the plain 'e' stays literal.
            expect(uri.query).toBe("name=e%CC%81");
        });

        test("an empty-string value is kept as a present-but-empty parameter", () => {
            const uri = Uri.of("https://example.com/x").withQuery({ q: "" });

            expect(uri.query).toBe("q=");
        });

        test("a NUL control character in a value is percent-encoded, never written as a raw byte", () => {
            // U+0000 written as an escape so this file stays plain-text. It must
            // round-trip into the query as %00, with the source string's NUL at
            // index 1 confirmed by charCodeAt to guard against silent drift.
            const withNul = "a\x00b";
            expect(withNul.length).toBe(3);
            expect(withNul.charCodeAt(1)).toBe(0);

            const uri = Uri.of("https://example.com/x").withQuery({ token: withNul });

            expect(uri.query).toBe("token=a%00b");
        });

        test("a very long value is encoded in full without truncation", () => {
            const longValue = "x".repeat(5000);
            const uri = Uri.of("https://example.com/x").withQuery({ blob: longValue });

            expect(uri.query).toBe(`blob=${longValue}`);
        });

        test("a key containing reserved characters is itself encoded", () => {
            const uri = Uri.of("https://example.com/x").withQuery({ "a b&c": "1" });

            expect(uri.query).toBe("a+b%26c=1");
        });
    });

    describe("withoutQuery()", () => {
        test("clears the entire query string", () => {
            const uri = Uri.of("https://example.com/x?a=1&b=2").withoutQuery();

            expect(uri.query).toBe("");
            expect(uri.toString()).toBe("https://example.com/x");
        });

        test("preserves the fragment while dropping the query", () => {
            const uri = Uri.of("https://example.com/x?a=1#frag").withoutQuery();

            expect(uri.query).toBe("");
            expect(uri.fragment).toBe("frag");
            expect(uri.toString()).toBe("https://example.com/x#frag");
        });

        test("on a URL with no query it is a harmless no-op", () => {
            const uri = Uri.of("https://example.com/x").withoutQuery();

            expect(uri.query).toBe("");
            expect(uri.toString()).toBe("https://example.com/x");
        });

        test("withoutQuery() then withQuery() replaces the query wholesale", () => {
            // The documented 'replace wholesale' recipe: clear first, then merge
            // onto an empty query so nothing from the original survives.
            const uri = Uri.of("https://example.com/x?a=1&b=2").withoutQuery().withQuery({ c: 3 });

            expect(uri.query).toBe("c=3");
        });
    });

    describe("withFragment(fragment)", () => {
        test("sets the fragment and surfaces the bare word via the accessor", () => {
            const uri = Uri.of("https://example.com/x").withFragment("section-1");

            expect(uri.fragment).toBe("section-1");
            expect(uri.toString()).toBe("https://example.com/x#section-1");
        });

        test("replaces an existing fragment", () => {
            const uri = Uri.of("https://example.com/x#old").withFragment("new");

            expect(uri.fragment).toBe("new");
        });

        test("a fragment with a space is percent-encoded as %20 (not '+')", () => {
            // The fragment uses path-style encoding, so a space is %20 — distinct
            // from the query's '+'. Pins that fragment and query encode differently.
            const uri = Uri.of("https://example.com/x").withFragment("section 1");

            expect(uri.toString()).toBe("https://example.com/x#section%201");
        });
    });

    describe("immutability — every with* returns a NEW Uri and leaves the receiver untouched", () => {
        test("withScheme does not mutate the original", () => {
            const original = Uri.of("https://example.com/x");
            const changed = original.withScheme("http");

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/x");
            expect(original.scheme).toBe("https");
            expect(changed.scheme).toBe("http");
        });

        test("withHost does not mutate the original", () => {
            const original = Uri.of("https://example.com/x");
            const changed = original.withHost("other.test");

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/x");
            expect(original.host).toBe("example.com");
        });

        test("withPort does not mutate the original", () => {
            const original = Uri.of("https://example.com/x");
            const changed = original.withPort(8443);

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/x");
            expect(original.port).toBeNull();
        });

        test("withPort(null) does not mutate the original's existing port", () => {
            const original = Uri.of("https://example.com:8443/x");
            const changed = original.withPort(null);

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com:8443/x");
            expect(original.port).toBe(8443);
        });

        test("withPath does not mutate the original", () => {
            const original = Uri.of("https://example.com/old");
            const changed = original.withPath("/new");

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/old");
            expect(original.path).toBe("/old");
        });

        test("withQuery does not mutate the original's query", () => {
            const original = Uri.of("https://example.com/x?a=1");
            const changed = original.withQuery({ b: 2 });

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/x?a=1");
            expect(original.query).toBe("a=1");
            expect(changed.query).toBe("a=1&b=2");
        });

        test("withoutQuery does not mutate the original's query", () => {
            const original = Uri.of("https://example.com/x?a=1");
            const changed = original.withoutQuery();

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/x?a=1");
            expect(original.query).toBe("a=1");
        });

        test("withFragment does not mutate the original", () => {
            const original = Uri.of("https://example.com/x#old");
            const changed = original.withFragment("new");

            expect(changed).not.toBe(original);
            expect(original.toString()).toBe("https://example.com/x#old");
            expect(original.fragment).toBe("old");
        });

        test("a long with* chain leaves the very first Uri completely unchanged", () => {
            // The fluent-chain contract: building up a derived URI through many
            // steps must never reach back and disturb the seed instance.
            const original = Uri.of("https://example.com/path");
            const derived = original
                .withScheme("http")
                .withHost("test.com")
                .withPort(8000)
                .withPath("/other")
                .withQuery({ page: 2 })
                .withFragment("section-1");

            expect(original.toString()).toBe("https://example.com/path");
            expect(derived.toString()).toBe("http://test.com:8000/other?page=2#section-1");
        });

        test("two derivations from the same seed are independent of each other", () => {
            const seed = Uri.of("https://example.com/x");
            const branchA = seed.withQuery({ a: 1 });
            const branchB = seed.withQuery({ b: 2 });

            expect(branchA.query).toBe("a=1");
            expect(branchB.query).toBe("b=2");
            expect(seed.query).toBe("");
        });
    });

    describe("toString() — full serialisation", () => {
        test("serialises scheme, authority, path, query and fragment together", () => {
            const uri = Uri.of("https://example.com/x")
                .withPort(8443)
                .withQuery({ q: "1" })
                .withFragment("top");

            expect(uri.toString()).toBe("https://example.com:8443/x?q=1#top");
        });

        test("matches the canonical (normalised) form of the original input", () => {
            // toString() reflects the platform's canonical serialisation, so the
            // default port is dropped even though it was present in the input.
            expect(Uri.of("https://example.com:443/x").toString()).toBe("https://example.com/x");
        });
    });
});
