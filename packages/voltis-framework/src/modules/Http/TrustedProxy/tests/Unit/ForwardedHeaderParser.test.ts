import { describe, expect, test } from "bun:test";

import { ForwardedHeaderParser } from "@voltis/modules/Http/TrustedProxy/Rfc7239/ForwardedHeaderParser";
import { ParsedForwarded } from "@voltis/modules/Http/TrustedProxy/Rfc7239/ParsedForwarded";

describe("ForwardedHeaderParser", () => {
    describe("single element extraction", () => {
        test("extracts for / proto / host from a single forwarded-element", () => {
            // Forwarded: for=192.0.2.60; proto=http; host=example.com
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60; proto=http; host=example.com");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBe("http");
            expect(parsed.host).toBe("example.com");
        });

        test("returns a ParsedForwarded instance, not a plain object", () => {
            expect(ForwardedHeaderParser.parse("for=192.0.2.60")).toBeInstanceOf(ParsedForwarded);
        });

        test("a for-only element leaves proto and host null", () => {
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBeNull();
            expect(parsed.host).toBeNull();
        });

        test("pair ordering within an element does not matter — proto before for is still read", () => {
            const parsed = ForwardedHeaderParser.parse("proto=https; for=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBe("https");
        });
    });

    describe("multiple elements — document order is client-first", () => {
        test("the first comma-separated element is the client-most for-node (forNodes[0])", () => {
            // Forwarded: for=192.0.2.60, for=198.51.100.17, for=203.0.113.9
            // Left = client, mirroring X-Forwarded-For orientation.
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60, for=198.51.100.17, for=203.0.113.9");

            expect(parsed.forNodes).toEqual(["192.0.2.60", "198.51.100.17", "203.0.113.9"]);
            expect(parsed.forNodes[0]).toBe("192.0.2.60");
        });

        test("proto / host come from the FIRST element that declares them, not the last", () => {
            // The client-most element declares neither proto nor host; the
            // SECOND element declares proto=https, the THIRD declares
            // host=internal. The first DECLARING element wins for each, so
            // the later host=external must be ignored.
            const parsed = ForwardedHeaderParser.parse(
                "for=192.0.2.60, for=198.51.100.17; proto=https; host=internal, for=203.0.113.9; host=external"
            );

            expect(parsed.forNodes).toEqual(["192.0.2.60", "198.51.100.17", "203.0.113.9"]);
            expect(parsed.proto).toBe("https");
            expect(parsed.host).toBe("internal");
        });

        test("proto declared on the client-most element wins over a later element's proto", () => {
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60; proto=http, for=198.51.100.17; proto=https");

            expect(parsed.proto).toBe("http");
        });
    });

    describe("quoted IPv6 node — brackets and port preserved verbatim", () => {
        test('for="[2001:db8::1]:443" is unquoted but keeps brackets and :port (parser must NOT strip them)', () => {
            // The resolver normalises [..]:port later; the parser returns the
            // raw inner token so that normalisation has the full string to work
            // with. Stripping here would silently corrupt the hop.
            const parsed = ForwardedHeaderParser.parse('for="[2001:db8::1]:443"');

            expect(parsed.forNodes).toEqual(["[2001:db8::1]:443"]);
        });

        test('a bracketed IPv6 node without a port is preserved as "[2001:db8::1]"', () => {
            const parsed = ForwardedHeaderParser.parse('for="[2001:db8::1]"');

            expect(parsed.forNodes).toEqual(["[2001:db8::1]"]);
        });

        test("quoted host with a port is returned with the port intact", () => {
            const parsed = ForwardedHeaderParser.parse('host="example.com:8443"; for=192.0.2.60');

            expect(parsed.host).toBe("example.com:8443");
        });
    });

    describe("quoted-pair (backslash) escaping inside a quoted-string", () => {
        test("a backslash-escaped double-quote is unescaped to a literal quote", () => {
            // RFC 7230 quoted-pair: \" inside a quoted-string is a literal ".
            const parsed = ForwardedHeaderParser.parse('host="a\\"b"');

            expect(parsed.host).toBe('a"b');
        });

        test("a backslash-escaped backslash collapses to a single backslash", () => {
            const parsed = ForwardedHeaderParser.parse('host="a\\\\b"');

            expect(parsed.host).toBe("a\\b");
        });

        test("an escaped delimiter character survives unescaping as a literal", () => {
            // The semicolon is escaped AND inside quotes, so it is neither a
            // pair separator nor stripped — it lands verbatim in the value.
            const parsed = ForwardedHeaderParser.parse('host="a\\;b"');

            expect(parsed.host).toBe("a;b");
        });
    });

    describe("case-insensitive parameter names", () => {
        test("For= / PROTO= / Host= are recognised regardless of case", () => {
            // RFC 7239 §4: parameter names are case-insensitive.
            const parsed = ForwardedHeaderParser.parse("For=192.0.2.60; PROTO=https; Host=example.com");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBe("https");
            expect(parsed.host).toBe("example.com");
        });

        test("a fully upper-cased element parses identically to lower-case", () => {
            const parsed = ForwardedHeaderParser.parse("FOR=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
        });

        test("parameter VALUES keep their original case — only NAMES are folded to lower-case", () => {
            // RFC 7239 §4 makes parameter NAMES case-insensitive, but the
            // VALUES are opaque tokens that must be preserved verbatim. The
            // parser lowercases the key only; proto=HTTPS, host=Example.COM and
            // for=UNKNOWN must come back exactly as written. This is the dual
            // invariant of the name-folding tests above: folding the name must
            // never bleed into the value.
            const parsed = ForwardedHeaderParser.parse("proto=HTTPS; for=UNKNOWN; host=Example.COM");

            expect(parsed.proto).toBe("HTTPS");
            expect(parsed.host).toBe("Example.COM");
            expect(parsed.forNodes).toEqual(["UNKNOWN"]);
        });
    });

    describe("quote-aware scan canaries — delimiters inside quotes must not split", () => {
        test("a COMMA inside a quoted-string does NOT split into two elements", () => {
            // A naive comma-split would see two elements and produce two
            // for-nodes; the quote-aware scanner must keep this as ONE node.
            // If element-splitting stops respecting quotes, this breaks.
            const parsed = ForwardedHeaderParser.parse('for="node,with,commas"');

            expect(parsed.forNodes).toEqual(["node,with,commas"]);
            expect(parsed.forNodes.length).toBe(1);
        });

        test("a SEMICOLON inside a quoted-string does NOT split into two pairs", () => {
            // A naive semicolon-split would treat 'b proto=evil' as a second
            // pair and pick up a bogus proto. The quote-aware pair scanner
            // must keep the whole quoted value as the single for= value, and
            // proto must remain null.
            const parsed = ForwardedHeaderParser.parse('for="a;proto=evil"');

            expect(parsed.forNodes).toEqual(["a;proto=evil"]);
            expect(parsed.proto).toBeNull();
        });

        test("a quoted value containing both a comma and a semicolon stays one node, one element", () => {
            const parsed = ForwardedHeaderParser.parse('for="a,b;c"; proto=https');

            expect(parsed.forNodes).toEqual(["a,b;c"]);
            expect(parsed.proto).toBe("https");
        });
    });

    describe("obfuscated and unknown identifiers returned verbatim", () => {
        test("for=unknown is returned as the literal 'unknown' (the parser does not drop it)", () => {
            // RFC 7239 §6.2 'unknown' and §6.3 obfuscated nodes are the
            // resolver's concern; the parser is a faithful tokeniser.
            const parsed = ForwardedHeaderParser.parse("for=unknown");

            expect(parsed.forNodes).toEqual(["unknown"]);
        });

        test("for=_hidden (obfuscated node) is returned verbatim, underscore and all", () => {
            const parsed = ForwardedHeaderParser.parse("for=_hidden");

            expect(parsed.forNodes).toEqual(["_hidden"]);
        });

        test("obfuscated and real nodes coexist in document order", () => {
            const parsed = ForwardedHeaderParser.parse("for=_secret, for=192.0.2.60, for=unknown");

            expect(parsed.forNodes).toEqual(["_secret", "192.0.2.60", "unknown"]);
        });
    });

    describe("field selection is an exact allowlist — only for / proto / host are surfaced", () => {
        test("a by= parameter is parsed but never surfaced — it cannot leak into any field", () => {
            // RFC 7239 also defines `by` (the interface the request was
            // received on), but the parser surfaces only for / proto / host.
            // by=203.0.113.43 must vanish entirely: it must not appear as a
            // for-node, and proto / host must stay null. This guards the exact
            // allowlist in parse() — a regression that started reading every
            // pair would let by= bleed into the result.
            const parsed = ForwardedHeaderParser.parse("by=203.0.113.43; for=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBeNull();
            expect(parsed.host).toBeNull();
        });
    });

    describe("duplicate parameter within one element — first wins", () => {
        test("a repeated for= within a single element keeps the first occurrence only", () => {
            // RFC 7239 does not permit repeated parameters in one element;
            // the parser ignores the second rather than overwriting.
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60; for=198.51.100.17");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
        });

        test("a repeated proto= within one element keeps the first value", () => {
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60; proto=http; proto=https");

            expect(parsed.proto).toBe("http");
        });
    });

    describe("malformed input handling — skip, never throw", () => {
        test("a segment with no '=' is skipped and the valid pairs still parse", () => {
            // 'garbage' has no '=', so it is dropped; for= survives.
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60; garbage; proto=https");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBe("https");
        });

        test("an element that is entirely malformed yields no for-node but does not abort the parse", () => {
            const parsed = ForwardedHeaderParser.parse("nonsense, for=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
        });

        test("an empty parameter name (a leading '=') is skipped", () => {
            // '=foo' has a zero-length key after the equals split; it is
            // dropped rather than registered under the empty string.
            const parsed = ForwardedHeaderParser.parse("=foo; for=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
        });

        test("an empty for= value contributes no node (length-0 values are not pushed)", () => {
            const parsed = ForwardedHeaderParser.parse("for=; proto=https");

            expect(parsed.forNodes).toEqual([]);
            expect(parsed.proto).toBe("https");
        });

        test('a quoted EMPTY value for="" contributes no node — unquote yields "" then the length guard drops it', () => {
            // Distinct branch from the bare for= case above: here unquote() runs
            // (the value has both quotes), strips them to an empty inner string,
            // and the resulting "" is then rejected by the length>0 push guard.
            // Both paths reach the same outcome but exercise different code.
            const parsed = ForwardedHeaderParser.parse('for=""; proto=https');

            expect(parsed.forNodes).toEqual([]);
            expect(parsed.proto).toBe("https");
        });
    });

    describe("empty and null headers", () => {
        test("an empty-string header yields an empty result", () => {
            const parsed = ForwardedHeaderParser.parse("");

            expect(parsed.forNodes).toEqual([]);
            expect(parsed.proto).toBeNull();
            expect(parsed.host).toBeNull();
        });

        test("a whitespace-only header yields an empty result", () => {
            const parsed = ForwardedHeaderParser.parse("   ");

            expect(parsed.forNodes).toEqual([]);
            expect(parsed.proto).toBeNull();
            expect(parsed.host).toBeNull();
        });

        test("a null header yields an empty result without throwing", () => {
            const parsed = ForwardedHeaderParser.parse(null);

            expect(parsed.forNodes).toEqual([]);
            expect(parsed.proto).toBeNull();
            expect(parsed.host).toBeNull();
        });
    });

    describe("whitespace handling", () => {
        test("whitespace around tokens, separators, and the '=' is trimmed", () => {
            const parsed = ForwardedHeaderParser.parse("  for = 192.0.2.60 ;  proto = https  ");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBe("https");
        });

        test("trailing comma / semicolon produce no empty trailing element", () => {
            // Empty segments are dropped by the top-level splitter, so a
            // dangling separator never yields a phantom node.
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60,");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
        });

        test("consecutive separators (',,' and ';;') collapse to nothing", () => {
            const parsed = ForwardedHeaderParser.parse("for=192.0.2.60;; , , for=198.51.100.17");

            expect(parsed.forNodes).toEqual(["192.0.2.60", "198.51.100.17"]);
        });
    });

    describe("adversarial input — never throws, always returns a ParsedForwarded", () => {
        test("a header of pure junk returns an empty result rather than throwing", () => {
            const parsed = ForwardedHeaderParser.parse("@@@###$$$%%%");

            expect(parsed).toBeInstanceOf(ParsedForwarded);
            expect(parsed.forNodes).toEqual([]);
        });

        test("an unterminated quoted-string retains its leading quote — unquote requires BOTH quotes", () => {
            // The scanner stays inside-quotes to the end, so the open quote and
            // everything after it become the for= value. unquote() only strips
            // when the value starts AND ends with a quote, so a value that opens
            // with " but never closes is returned verbatim — the leading " is
            // kept. Pinning the emitted value (not just "does not throw") makes
            // this a real behavioural contract rather than a tautology.
            const parsed = ForwardedHeaderParser.parse('for="unterminated');

            expect(parsed).toBeInstanceOf(ParsedForwarded);
            expect(parsed.forNodes).toEqual(['"unterminated']);
            expect(() => ForwardedHeaderParser.parse('for="unterminated')).not.toThrow();
        });

        test("a trailing backslash at end-of-input does not crash the quoted-pair scanner", () => {
            expect(() => ForwardedHeaderParser.parse('host="trailing\\')).not.toThrow();
            expect(ForwardedHeaderParser.parse('host="trailing\\')).toBeInstanceOf(ParsedForwarded);
        });

        test("a prototype-pollution-style parameter name is treated as an ordinary token, never assigned to the prototype", () => {
            // 'for' is the only key that contributes a node; '__proto__' and
            // 'constructor' as parameter names must not poison Object.prototype
            // and must not be mistaken for for/proto/host.
            const parsed = ForwardedHeaderParser.parse("__proto__=polluted; constructor=evil; for=192.0.2.60");

            expect(parsed.forNodes).toEqual(["192.0.2.60"]);
            expect(parsed.proto).toBeNull();
            expect(parsed.host).toBeNull();
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });

        test("a very long header with many elements parses without throwing and preserves order", () => {
            const elements = Array.from({ length: 500 }, (_, index) => `for=10.0.${index >> 8}.${index & 0xff}`);
            const parsed = ForwardedHeaderParser.parse(elements.join(", "));

            expect(parsed.forNodes.length).toBe(500);
            expect(parsed.forNodes[0]).toBe("10.0.0.0");
            expect(parsed.forNodes[499]).toBe("10.0.1.243");
        });

        test("unicode inside a quoted value is preserved byte-for-byte", () => {
            // Surrogate-pair emoji and combining marks must pass through the
            // character-by-character unquote loop unharmed.
            const parsed = ForwardedHeaderParser.parse('host="café-🙂.example"');

            expect(parsed.host).toBe("café-🙂.example");
        });
    });
});
