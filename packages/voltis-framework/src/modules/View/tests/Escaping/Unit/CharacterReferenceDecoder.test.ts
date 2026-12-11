import { describe, expect, test } from "bun:test";

import { CharacterReferenceDecoder } from "#voltis/modules/View/Escaping/CharacterReferenceDecoder";

/**
 * A URL in an attribute is judged as the browser reads it, after its
 * character references are decoded, so `&#106;avascript:` is caught as
 * `javascript:`. The decoder must read every reference that could spell
 * a scheme exactly as a browser does, and mark any name it does not
 * know, so the guard can refuse what it cannot read.
 */
const UNKNOWN = CharacterReferenceDecoder.UNKNOWN_REFERENCE;

describe("CharacterReferenceDecoder", () =>
{
    test.each([
        ["a decimal reference with ;", "&#106;", "j"],
        ["a decimal reference with no ;", "&#106avascript", "javascript"],
        ["a hexadecimal reference with ;", "&#x6A;", "j"],
        ["a hexadecimal reference in capitals with no ;", "&#X6A;ava", "java"],
        ["a hexadecimal reference whose digits run on, as a browser reads them", "&#x6Aavascript", "\u06AAvascript"],
        ["zero, which a browser reads as the replacement character", "&#0;", "\uFFFD"],
        ["a surrogate, read as the replacement character", "&#xD800;", "\uFFFD"],
        ["a number past the last code point, read as the replacement character", "&#x110000;", "\uFFFD"],
        ["a tab as a number", "java&#9;script", "java\tscript"],
    ])("%s", (_label, written, decoded) =>
    {
        expect(CharacterReferenceDecoder.decode(written)).toBe(decoded);
    });

    test.each([
        ["&colon;", ":"],
        ["&Tab;", "\t"],
        ["&NewLine;", "\n"],
        ["&amp;", "&"],
        ["&AMP;", "&"],
        ["&quot;", "\""],
        ["&apos;", "'"],
        ["&sol;", "/"],
        ["&fjlig;", "fj"],
        ["&nbsp;", "\u00A0"],
    ])("the named reference %s is decoded", (written, decoded) =>
    {
        expect(CharacterReferenceDecoder.decode(written)).toBe(decoded);
    });

    test("a named reference it does not know becomes the unknown marker, so a scheme holding one is unreadable", () =>
    {
        expect(CharacterReferenceDecoder.decode("java&scriptx;:")).toBe(`java${UNKNOWN}:`);
        expect(CharacterReferenceDecoder.decode("&Colon;")).toBe(UNKNOWN);
    });

    test("a name with no ; after it is left as written", () =>
    {
        expect(CharacterReferenceDecoder.decode("&colon x &amp")).toBe("&colon x &amp");
    });

    test("a reference a value completes is decoded with the template's text, as the browser reads the two together", () =>
    {
        const templateText = "java&#";
        const valueText = "115;cript:";

        expect(CharacterReferenceDecoder.decode(`${templateText}${valueText}`)).toBe("javascript:");
    });

    test("text with no reference comes back the same", () =>
    {
        expect(CharacterReferenceDecoder.decode("https://example.com/a?b=c")).toBe("https://example.com/a?b=c");
    });
});
