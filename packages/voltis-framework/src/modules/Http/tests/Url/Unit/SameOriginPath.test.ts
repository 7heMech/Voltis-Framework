import { describe, expect, test } from "bun:test";
import { SameOriginPath } from "@voltis/modules/Http/Url/SameOriginPath";

/**
 * Unit tests for {@link SameOriginPath} — the security guard that coerces any
 * caller-supplied path into a path-absolute, SAME-ORIGIN reference, closing the
 * open-redirect vector (OWASP A01 / A10) in outbound URL generation.
 *
 * The class is the single owner of the coercion ALGORITHM; these tests exercise
 * its full input domain (safe pass-through, slash-less inputs, protocol-relative
 * and backslash network-path references, and the TAB/LF/CR characters browsers
 * strip before parsing). The fact that the guard is actually WIRED into every
 * UrlGenerator exit is proved separately in the UrlGenerator integration suite —
 * not re-tested here.
 *
 * Control characters are written as escapes (\t, \n, \r) so the file stays
 * plain-text; every such case pins the intended byte with charCodeAt so a silent
 * drift cannot pass.
 */

// The browser-resolution invariant the guard must ALWAYS satisfy: the result
// begins with exactly one "/" (either it is just "/", or its second character is
// neither "/" nor "\"). That is precisely a path-absolute, same-origin reference
// — it can carry neither a scheme nor an authority, so a browser can only resolve
// it against the application's own origin. coerce() has already removed TAB/LF/CR,
// so the emitted string is byte-identical to what the browser will parse.
function assertSameOriginInvariant(result: string): void
{
    expect(result.startsWith("/")).toBe(true);
    expect(result.startsWith("//")).toBe(false);
    expect(result.startsWith("/\\")).toBe(false);
}

describe("SameOriginPath.coerce", () => {

    describe("safe inputs pass through unchanged", () => {

        test("a normal absolute path is returned verbatim", () => {
            expect(SameOriginPath.coerce("/users/1")).toBe("/users/1");
        });

        test("the root path '/' is returned unchanged", () => {
            expect(SameOriginPath.coerce("/")).toBe("/");
        });

        test("an INTERNAL double slash is preserved — only the LEADING run is a same-origin hazard", () => {
            // "/foo//bar" starts with a single "/", so it is already same-origin;
            // the interior "//" is a legitimate empty path segment, not an authority,
            // and must not be mangled.
            expect(SameOriginPath.coerce("/foo//bar")).toBe("/foo//bar");
        });

        test("a double slash inside the QUERY is preserved", () => {
            expect(SameOriginPath.coerce("/redirect?next=//ok")).toBe("/redirect?next=//ok");
        });
    });

    describe("slash-less inputs become path-absolute (and any scheme is neutralised)", () => {

        test("a bare path gains its leading slash", () => {
            expect(SameOriginPath.coerce("users/1")).toBe("/users/1");
        });

        test("the empty string becomes the root path", () => {
            expect(SameOriginPath.coerce("")).toBe("/");
        });

        test("an absolute http(s) URL is neutralised into a path segment, never left as a foreign origin", () => {
            // Prefixing "/" forces path context, so "https://evil.com" can no longer
            // be parsed as scheme + authority.
            const coerced = SameOriginPath.coerce("https://evil.com");

            expect(coerced).toBe("/https://evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a javascript: pseudo-scheme is neutralised into a path segment", () => {
            expect(SameOriginPath.coerce("javascript:alert(1)")).toBe("/javascript:alert(1)");
        });
    });

    describe("protocol-relative / network-path references are collapsed to a single leading slash", () => {

        test("the headline vector //evil.com collapses to /evil.com", () => {
            const coerced = SameOriginPath.coerce("//evil.com");

            expect(coerced).toBe("/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("three or more leading slashes collapse to one", () => {
            expect(SameOriginPath.coerce("///evil.com")).toBe("/evil.com");
        });

        test("a bare '//' collapses to the root path", () => {
            expect(SameOriginPath.coerce("//")).toBe("/");
        });

        test("the collapse keeps the rest of the path and query intact", () => {
            expect(SameOriginPath.coerce("//evil.com/path?q=1")).toBe("/evil.com/path?q=1");
        });
    });

    describe("backslash variants are collapsed (browsers read '\\' as '/')", () => {

        test("a leading slash + backslash /\\evil.com collapses to /evil.com", () => {
            // Source "/\\evil.com" is the two characters '/', '\' then "evil.com".
            const coerced = SameOriginPath.coerce("/\\evil.com");

            expect(coerced).toBe("/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("two leading backslashes \\\\evil.com collapse to /evil.com", () => {
            // Source "\\\\evil.com" is two backslashes then "evil.com"; a browser
            // normalises them to "//evil.com", a protocol-relative URL.
            const coerced = SameOriginPath.coerce("\\\\evil.com");

            expect(coerced).toBe("/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a mixed backslash/forward-slash run \\/\\evil.com collapses to /evil.com", () => {
            expect(SameOriginPath.coerce("\\/\\evil.com")).toBe("/evil.com");
        });

        test("an internal backslash is left for the browser to normalise — only the leading run matters", () => {
            // "/a\\b" starts with a single "/", so it is same-origin; the interior
            // backslash becomes "/a/b" in the browser, still on-origin.
            expect(SameOriginPath.coerce("/a\\b")).toBe("/a\\b");
        });
    });

    describe("TAB / LF / CR are removed first, so they cannot smuggle a protocol-relative URL past the collapse", () => {

        test("a TAB between two slashes /<TAB>/evil.com would re-form // after browser stripping — coercion removes it and collapses to /evil.com", () => {
            // Without removing the TAB first, the leading-run collapse sees only a
            // single leading "/", emits "/<TAB>/evil.com", and the browser then
            // strips the TAB back into the dangerous "//evil.com".
            const input = "/\t/evil.com";
            expect(input.charCodeAt(1)).toBe(9); // U+0009 TAB

            const coerced = SameOriginPath.coerce(input);

            expect(coerced).toBe("/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a LF between two slashes is removed and the result collapses to /evil.com", () => {
            const input = "/\n/evil.com";
            expect(input.charCodeAt(1)).toBe(10); // U+000A LF

            expect(SameOriginPath.coerce(input)).toBe("/evil.com");
        });

        test("a CRLF run is removed before collapsing", () => {
            const input = "/\r\n//evil.com";
            expect(input.charCodeAt(1)).toBe(13); // U+000D CR
            expect(input.charCodeAt(2)).toBe(10); // U+000A LF

            expect(SameOriginPath.coerce(input)).toBe("/evil.com");
        });

        test("a LEADING TAB before // is removed, exposing the // for collapse", () => {
            const input = "\t//evil.com";
            expect(input.charCodeAt(0)).toBe(9); // U+0009 TAB

            const coerced = SameOriginPath.coerce(input);

            expect(coerced).toBe("/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a TAB in the middle of an otherwise-normal path is removed too (matching browser URL parsing)", () => {
            // Browsers strip TAB/LF/CR wherever they appear; the guard mirrors that
            // so its output is byte-identical to what the browser parses.
            const input = "/fo\to";
            expect(input.charCodeAt(3)).toBe(9);

            expect(SameOriginPath.coerce(input)).toBe("/foo");
        });
    });

    describe("characters browsers do NOT strip (space, form feed, vertical tab) are preserved but stay same-origin", () => {
        // The WHATWG URL Standard removes ONLY tab / LF / CR before parsing — not
        // space, form feed (U+000C) or vertical tab (U+000B). coerce leaves those
        // in place; the prepended (or collapsed-to-single) leading "/" still makes
        // the result path-absolute, because the surviving character is not itself a
        // slash and so cannot re-form a "//" authority.

        test("a LEADING space is not stripped, but the prepended slash turns it into a harmless interior space", () => {
            // The shape this guards: " //evil.com" used raw would have its leading
            // space trimmed as HTTP OWS, re-exposing "//evil.com". Prepending "/"
            // makes the space interior, so it can never lead the emitted value.
            const coerced = SameOriginPath.coerce(" //evil.com");

            expect(coerced).toBe("/ //evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a form feed between slashes is preserved (NOT stripped like a tab) and the result stays same-origin", () => {
            // Contrast the tab case, which collapses "/<TAB>/evil.com" to
            // "/evil.com": a form feed is not in the browser strip set, so it stays
            // — and because it is not a slash it breaks the "//", keeping it safe.
            const input = "/\f/evil.com";
            expect(input.charCodeAt(1)).toBe(0x0C); // U+000C FORM FEED

            const coerced = SameOriginPath.coerce(input);

            expect(coerced).toBe("/\f/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a vertical tab between slashes is likewise preserved and stays same-origin", () => {
            const input = "/\v/evil.com";
            expect(input.charCodeAt(1)).toBe(0x0B); // U+000B VERTICAL TAB

            const coerced = SameOriginPath.coerce(input);

            expect(coerced).toBe("/\v/evil.com");
            assertSameOriginInvariant(coerced);
        });

        test("a LEADING form feed before // does not let the // escape — the prepended slash keeps it path-absolute", () => {
            const input = "\f//evil.com";
            expect(input.charCodeAt(0)).toBe(0x0C);

            const coerced = SameOriginPath.coerce(input);

            expect(coerced).toBe("/\f//evil.com");
            assertSameOriginInvariant(coerced);
        });
    });

    describe("the same-origin invariant holds across an adversarial input sweep", () => {

        // A property-style catch-all: whatever hostile shape goes in, the output
        // must satisfy the same-origin invariant. If any future change to the
        // algorithm regresses a case, the matching assertion fails loud here.
        const hostileInputs: readonly string[] = [
            "//evil.com",
            "///evil.com",
            "////evil.com",
            "/\\evil.com",
            "\\\\evil.com",
            "\\/evil.com",
            "/\\/\\/evil.com",
            "\t//evil.com",
            "/\t/evil.com",
            "/\r\n/evil.com",
            "\n\n//evil.com",
            " //evil.com",
            "/\f/evil.com",
            "\f//evil.com",
            "/\v/evil.com",
            "\v//evil.com",
            "https://evil.com",
            "//evil.com/@victim",
            "//evil.com\\@victim",
            "//",
            "\\",
            "",
        ];

        for (const hostileInput of hostileInputs)
        {
            test(`coerces ${JSON.stringify(hostileInput)} to a same-origin reference`, () => {
                assertSameOriginInvariant(SameOriginPath.coerce(hostileInput));
            });
        }
    });
});
