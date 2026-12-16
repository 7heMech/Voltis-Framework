import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { JsonDataBlockError } from "#voltis/modules/View/Errors/JsonDataBlockError";
import { JsonDataBlockEncoder } from "#voltis/modules/View/Escaping/JsonDataBlockEncoder";

/**
 * Data handed to a page's scripts is written inside a
 * `<script type="application/json">` block. Nothing in it may end the
 * block or begin a comment the parser would honour, and what a script
 * parses back must be the data that was given.
 */
describe("JsonDataBlockEncoder", () =>
{
    test("data round-trips through JSON.parse, the characters it escapes included", () =>
    {
        const data = { title: "</script><!-- <script> & more", lines: "a\u2028b\u2029c", list: [1, null, true], nested: { "<": ">" } };

        expect(JSON.parse(JsonDataBlockEncoder.encode(data))).toEqual(data);
    });

    test("no <, > or & is left in the output, so </script> and <!-- cannot be written", () =>
    {
        const encoded = JsonDataBlockEncoder.encode({ a: "</script><!--<script>&amp;" });

        expect(encoded).not.toMatch(/[<>&]/);
        expect(encoded).toBe("{\"a\":\"\\u003c/script\\u003e\\u003c!--\\u003cscript\\u003e\\u0026amp;\"}");
    });

    test("the line and paragraph separators are escaped, as older script parsers end a line at them", () =>
    {
        const encoded = JsonDataBlockEncoder.encode("a\u2028b\u2029c");

        expect(encoded).toBe("\"a\\u2028b\\u2029c\"");
        expect(encoded.includes("\u2028")).toBe(false);
    });

    test.each([
        ["a bigint", 1n, "A bigint, or an object that holds itself"],
        ["an object that holds itself", (() => { const self: Record<string, unknown> = {}; self["self"] = self; return self; })(), "A bigint, or an object that holds itself"],
        ["undefined", undefined, "pass null for an empty value"],
        ["a function", () => 1, "pass null for an empty value"],
        ["a symbol", Symbol("s"), "pass null for an empty value"],
    ])("%s has no JSON form and is refused", (_label, data, phrase) =>
    {
        const refusal = FailureCapture.thrown(() => JsonDataBlockEncoder.encode(data));

        expect(refusal).toBeInstanceOf(JsonDataBlockError);
        expect((refusal as JsonDataBlockError).message).toContain(phrase);
    });

    test("null, numbers and the odd numbers JSON writes as null are written as JSON writes them", () =>
    {
        expect(JsonDataBlockEncoder.encode(null)).toBe("null");
        expect(JsonDataBlockEncoder.encode([Number.NaN, Number.POSITIVE_INFINITY, -0])).toBe("[null,null,0]");
    });
});
