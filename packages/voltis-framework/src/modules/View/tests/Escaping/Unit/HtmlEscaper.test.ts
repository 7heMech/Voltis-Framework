import { describe, expect, test } from "bun:test";

import { HtmlEscaper } from "@voltis/modules/View/Escaping/HtmlEscaper";

/**
 * Every value a view writes between tags or into a quoted attribute goes
 * through this escaper, so each character that could end the place a
 * value is written in, or begin markup, must come out as a reference,
 * and nothing else may change.
 */
describe("HtmlEscaper", () =>
{
    test("the five characters markup is made of are written as references, the apostrophe as &#x27;", () =>
    {
        expect(HtmlEscaper.escape("<a href=\"x\" title='y'>&</a>")).toBe("&lt;a href=&quot;x&quot; title=&#x27;y&#x27;&gt;&amp;&lt;/a&gt;");
    });

    test("text with nothing to escape comes back the same, and an empty string stays empty", () =>
    {
        expect(HtmlEscaper.escape("plain text 123")).toBe("plain text 123");
        expect(HtmlEscaper.escape("")).toBe("");
    });

    test("an ampersand already written as a reference is escaped again, so a value can never complete a reference", () =>
    {
        expect(HtmlEscaper.escape("&amp; &#106; &colon;")).toBe("&amp;amp; &amp;#106; &amp;colon;");
    });

    test("an emoji, a lone surrogate, a NUL and the line separators pass through unchanged", () =>
    {
        const hazards = "\u{1F642}|\uD800|\x00|\u2028|\u2029|e\u0301";
        const escaped = HtmlEscaper.escape(hazards);

        expect(escaped).toBe(hazards);
        expect(escaped.charCodeAt(5)).toBe(0);
    });

    test("a long value is escaped whole", () =>
    {
        expect(HtmlEscaper.escape("<".repeat(50_000))).toBe("&lt;".repeat(50_000));
    });
});
