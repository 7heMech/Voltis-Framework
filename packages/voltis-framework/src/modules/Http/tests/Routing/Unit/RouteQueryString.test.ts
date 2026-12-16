import { describe, expect, test } from "bun:test";

import { RouteQueryString } from "#voltis/modules/Http/Routing/RouteQueryString";

/**
 * RouteQueryString.fromEntries is the single canonical query-string serialiser
 * shared by URL generation and signed-URL verification. Its whole reason to
 * exist is determinism: the same set of pairs must serialise to a byte-identical
 * string regardless of input order, so the HMAC computed at sign time matches
 * the HMAC recomputed at verify time. These tests pin that contract — sorted by
 * key, both sides percent-encoded, spaces as %20 (never "+").
 */
describe("RouteQueryString.fromEntries", () => {
    describe("empty and single-entry serialisation", () => {
        test("an empty iterable serialises to the empty string", () => {
            expect(RouteQueryString.fromEntries([])).toBe("");
        });

        test("an empty iterable from a generator (not just an empty array) also yields the empty string", () => {
            function* noEntries(): Generator<readonly [string, string]> {}
            expect(RouteQueryString.fromEntries(noEntries())).toBe("");
        });

        test("a single entry serialises to 'key=value' with no separator", () => {
            expect(RouteQueryString.fromEntries([["page", "2"]])).toBe("page=2");
        });

        test("a single entry with an empty value keeps the '=' and trailing empty value", () => {
            expect(RouteQueryString.fromEntries([["q", ""]])).toBe("q=");
        });

        test("a single entry with an empty key keeps the leading '=' (empty key is encoded, not dropped)", () => {
            expect(RouteQueryString.fromEntries([["", "value"]])).toBe("=value");
        });
    });

    describe("multiple entries are sorted by key regardless of input order", () => {
        test("entries supplied in reverse-key order come out sorted ascending and joined with '&'", () => {
            const result = RouteQueryString.fromEntries([
                ["zebra", "1"],
                ["apple", "2"],
                ["mango", "3"],
            ]);

            expect(result).toBe("apple=2&mango=3&zebra=1");
        });

        test("the same set of pairs in three different input orders produces one identical output (the determinism guarantee)", () => {
            const orderA = RouteQueryString.fromEntries([
                ["b", "2"],
                ["a", "1"],
                ["c", "3"],
            ]);
            const orderB = RouteQueryString.fromEntries([
                ["c", "3"],
                ["b", "2"],
                ["a", "1"],
            ]);
            const orderC = RouteQueryString.fromEntries([
                ["a", "1"],
                ["c", "3"],
                ["b", "2"],
            ]);

            expect(orderA).toBe("a=1&b=2&c=3");
            expect(orderB).toBe(orderA);
            expect(orderC).toBe(orderA);
        });

        test("sorting is on the key only — values do not influence ordering", () => {
            // Keys already ascending; values descending. Output must follow keys.
            const result = RouteQueryString.fromEntries([
                ["a", "zzz"],
                ["b", "aaa"],
            ]);

            expect(result).toBe("a=zzz&b=aaa");
        });

        test("sorting is lexicographic by UTF-16 code unit: uppercase sorts before lowercase", () => {
            // 'Z' is U+005A, 'a' is U+0061, so 'Z' < 'a' — uppercase comes first.
            const result = RouteQueryString.fromEntries([
                ["a", "1"],
                ["Z", "2"],
            ]);

            expect(result).toBe("Z=2&a=1");
        });

        test("sorting is lexicographic, not numeric: '10' sorts before '2'", () => {
            // String comparison: '1' (U+0031) < '2' (U+0032) at the first
            // character, so "10" precedes "2" despite being numerically larger.
            const result = RouteQueryString.fromEntries([
                ["2", "two"],
                ["10", "ten"],
            ]);

            expect(result).toBe("10=ten&2=two");
        });

        test("sorting compares the raw key (pre-encoding), so a digit key precedes a space key", () => {
            // Raw keys: " " (U+0020) vs "a" (U+0061). Space sorts first by raw
            // comparison. Were the sort run on the ENCODED keys instead, "%20"
            // ('%' is U+0025) would still precede "a" — this case alone cannot
            // distinguish the two. The unicode-key case below pins pre-encoding
            // ordering unambiguously.
            const result = RouteQueryString.fromEntries([
                ["a", "1"],
                [" ", "2"],
            ]);

            expect(result).toBe("%20=2&a=1");
        });

        test("ordering is decided on the raw key, not its percent-encoded form", () => {
            // Raw keys: "é" (U+00E9) and "z" (U+007A). Raw comparison: "z" < "é"
            // (0x7A < 0xE9), so "z" sorts FIRST.
            //
            // If the sort ran on the ENCODED keys it would compare "z" against
            // "%C3%A9" — and "%" is U+0025 < "z" U+007A, flipping the order so
            // the é-key would come first. The two strategies disagree here, so
            // this case pins that sorting happens BEFORE encoding.
            const result = RouteQueryString.fromEntries([
                ["é", "accented"],
                ["z", "plain"],
            ]);

            expect(result).toBe("z=plain&%C3%A9=accented");
        });
    });

    describe("percent-encoding is applied to both key and value", () => {
        test("a space in the VALUE encodes to %20, never '+'", () => {
            // This is the entire reason RouteQueryString exists instead of
            // URLSearchParams.toString(): URLSearchParams encodes a space as
            // '+', which would break sign/verify byte-symmetry. Spaces MUST be
            // %20 on both directions.
            const result = RouteQueryString.fromEntries([["search", "hello world"]]);

            expect(result).toBe("search=hello%20world");
            expect(result.includes("+")).toBe(false);
        });

        test("a space in the KEY encodes to %20, never '+'", () => {
            const result = RouteQueryString.fromEntries([["the key", "v"]]);

            expect(result).toBe("the%20key=v");
            expect(result.includes("+")).toBe(false);
        });

        test("multiple spaces each encode to %20 with no '+' substitution anywhere", () => {
            const result = RouteQueryString.fromEntries([["k", "a  b   c"]]);

            expect(result).toBe("k=a%20%20b%20%20%20c");
            expect(result.includes("+")).toBe(false);
        });

        test("a literal '+' in the value is itself encoded to %2B (so it round-trips back to '+', not a space)", () => {
            // The flip side of the %20 rule: a real plus sign must survive as a
            // plus, which requires encoding it. encodeURIComponent gives %2B.
            const result = RouteQueryString.fromEntries([["k", "a+b"]]);

            expect(result).toBe("k=a%2Bb");
        });

        test("query-significant characters (&, =, ?, #, /) are percent-encoded in the value so they cannot be misread as structure", () => {
            // '&' separates pairs, '=' separates key/value, '?' and '#' delimit
            // the query/fragment, '/' is a path char. All must be escaped inside
            // a value or the canonical string becomes ambiguous.
            expect(RouteQueryString.fromEntries([["k", "a&b"]])).toBe("k=a%26b");
            expect(RouteQueryString.fromEntries([["k", "a=b"]])).toBe("k=a%3Db");
            expect(RouteQueryString.fromEntries([["k", "a?b"]])).toBe("k=a%3Fb");
            expect(RouteQueryString.fromEntries([["k", "a#b"]])).toBe("k=a%23b");
            expect(RouteQueryString.fromEntries([["k", "a/b"]])).toBe("k=a%2Fb");
        });

        test("query-significant characters are equally encoded in the key", () => {
            expect(RouteQueryString.fromEntries([["a&b", "v"]])).toBe("a%26b=v");
            expect(RouteQueryString.fromEntries([["a=b", "v"]])).toBe("a%3Db=v");
        });

        test("encodeURIComponent's unreserved set (- _ . ! ~ * ' ( )) is preserved literally", () => {
            // Documents which characters are intentionally NOT escaped, so a
            // future swap to a stricter encoder would be caught here.
            const result = RouteQueryString.fromEntries([["k", "-_.!~*'()"]]);

            expect(result).toBe("k=-_.!~*'()");
        });
    });

    describe("unicode, emoji, and surrogate pairs encode correctly", () => {
        test("a non-ASCII character in the value encodes to its UTF-8 percent-octets", () => {
            // "é" (U+00E9) is two UTF-8 bytes: 0xC3 0xA9.
            const result = RouteQueryString.fromEntries([["name", "café"]]);

            expect(result).toBe("name=caf%C3%A9");
        });

        test("an emoji (a surrogate pair, '🙂'.length === 2) encodes as a single four-octet UTF-8 sequence", () => {
            // '🙂' is U+1F642, stored as two UTF-16 code units but one code
            // point — encodeURIComponent must emit four UTF-8 octets, not two
            // mangled three-byte sequences from the lone surrogates.
            expect("🙂".length).toBe(2);

            const result = RouteQueryString.fromEntries([["mood", "🙂"]]);

            expect(result).toBe("mood=%F0%9F%99%82");
        });

        test("an emoji in the KEY also encodes to its four-octet UTF-8 sequence", () => {
            const result = RouteQueryString.fromEntries([["🙂", "happy"]]);

            expect(result).toBe("%F0%9F%99%82=happy");
        });

        test("a combining mark is encoded code-point by code-point (decomposed 'é' = 'e' + U+0301)", () => {
            // Decomposed form: base 'e' (U+0065) + combining acute (U+0301).
            // The base 'e' is unreserved (literal); the combining mark is two
            // UTF-8 octets 0xCC 0x81. This differs from the precomposed "é"
            // above, proving no silent normalisation happens.
            const decomposed = "é";
            expect(decomposed.length).toBe(2);

            const result = RouteQueryString.fromEntries([["k", decomposed]]);

            expect(result).toBe("k=e%CC%81");
        });

        test("precomposed and decomposed accents serialise DIFFERENTLY (no normalisation is applied)", () => {
            const precomposed = RouteQueryString.fromEntries([["k", "é"]]);
            const decomposed = RouteQueryString.fromEntries([["k", "é"]]);

            expect(precomposed).toBe("k=%C3%A9");
            expect(decomposed).toBe("k=e%CC%81");
            expect(precomposed).not.toBe(decomposed);
        });
    });

    describe("control and boundary characters", () => {
        test("a NUL byte (U+0000) in a value encodes to %00 rather than truncating the string", () => {
            const valueWithNul = "a\x00b";
            expect(valueWithNul.length).toBe(3);
            expect(valueWithNul.charCodeAt(1)).toBe(0);

            expect(RouteQueryString.fromEntries([["k", valueWithNul]])).toBe("k=a%00b");
        });

        test("a DEL byte (U+007F) in a value encodes to %7F", () => {
            const valueWithDel = "a\x7Fb";
            expect(valueWithDel.length).toBe(3);
            expect(valueWithDel.charCodeAt(1)).toBe(0x7F);

            expect(RouteQueryString.fromEntries([["k", valueWithDel]])).toBe("k=a%7Fb");
        });

        test("a very long value is encoded in full with no truncation", () => {
            const longValue = "x".repeat(10_000);
            const result = RouteQueryString.fromEntries([["k", longValue]]);

            expect(result).toBe(`k=${longValue}`);
            expect(result.length).toBe("k=".length + 10_000);
        });
    });

    describe("duplicate keys are preserved (no de-duplication)", () => {
        test("two entries sharing a key both appear in the output", () => {
            const result = RouteQueryString.fromEntries([
                ["tag", "a"],
                ["tag", "b"],
            ]);

            expect(result).toBe("tag=a&tag=b");
        });

        test("duplicate keys retain their relative input order (stable sort), distinguishing them by value", () => {
            // The comparator returns 0 for equal keys, so equal-key pairs must
            // keep their input order. Bun/V8 Array.prototype.sort is stable, so
            // "b" stays before "a" here.
            const result = RouteQueryString.fromEntries([
                ["tag", "b"],
                ["tag", "a"],
            ]);

            expect(result).toBe("tag=b&tag=a");
        });

        test("duplicate keys are positioned together within the overall sorted order", () => {
            const result = RouteQueryString.fromEntries([
                ["z", "1"],
                ["a", "x"],
                ["a", "y"],
            ]);

            expect(result).toBe("a=x&a=y&z=1");
        });
    });

    describe("input source flexibility (any Iterable, not just arrays)", () => {
        test("a Map's entries iterator is accepted and serialised sorted by key", () => {
            const params = new Map<string, string>([
                ["page", "3"],
                ["filter", "active"],
            ]);

            // Map.entries() yields [string, string] tuples — a valid Iterable.
            expect(RouteQueryString.fromEntries(params)).toBe("filter=active&page=3");
        });

        test("a generator yielding pairs out of order is consumed and sorted", () => {
            function* pairs(): Generator<readonly [string, string]>
            {
                yield ["beta", "2"];
                yield ["alpha", "1"];
            }

            expect(RouteQueryString.fromEntries(pairs())).toBe("alpha=1&beta=2");
        });
    });
});
