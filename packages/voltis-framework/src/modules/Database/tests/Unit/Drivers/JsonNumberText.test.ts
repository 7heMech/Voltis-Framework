import { describe, expect, test } from "bun:test";

import { JsonNumberText } from "@voltis/modules/Database/Drivers/JsonNumberText";

describe("JsonNumberText judges whether a JSON number survives decoding to a JavaScript number", () => {
    test.each([
        ["an integer a number holds", "12345678901234567000"],
        ["a trailing zero, which names the same value", "1.10"],
        ["a long integer jsonb writes out in full", "1000000000000000000000"],
        ["a decimal no binary number holds, but which writes back as itself", "0.1"],
        ["a negative zero", "-0"],
        ["fifteen significant digits", "123456789012345"],
    ])("%s is held exactly", (_reason, sourceText) => {
        expect(JsonNumberText.isHeldExactly(sourceText, JSON.parse(sourceText) as number)).toBe(true);
    });

    test.each([
        ["an integer past a double's precision", "12345678901234567890"],
        ["a decimal past a double's precision", "0.1000000000000000055511151231257827"],
        ["a number past a double's range, which decodes to Infinity", "1e400"],
        ["a number below a double's range, which decodes to 0", "1e-400"],
    ])("%s is not held exactly", (_reason, sourceText) => {
        expect(JsonNumberText.isHeldExactly(sourceText, JSON.parse(sourceText) as number)).toBe(false);
    });

    test("only a text with sixteen digits, a point allowed among them, may hold an inexact number", () => {
        expect(JsonNumberText.mayHoldInexactNumber("123456789012345")).toBe(false);
        expect(JsonNumberText.mayHoldInexactNumber("1234567890.123456")).toBe(true);
        expect(JsonNumberText.mayHoldInexactNumber("1234567890123456")).toBe(true);
    });

    test("holdsInexactNumber() finds one at any depth, and never in a string", () => {
        expect(JsonNumberText.holdsInexactNumber('{"a": [{"n": 12345678901234567890}]}')).toBe(true);
        expect(JsonNumberText.holdsInexactNumber('{"n": 12345678901234567000}')).toBe(false);
        expect(JsonNumberText.holdsInexactNumber('{"code": "12345678901234567890"}')).toBe(false);
        expect(JsonNumberText.holdsInexactNumber('{"n": 1}')).toBe(false);
    });

    test("parseExactly() keeps every key and each inexact number as its text, so the document writes out as stored", () => {
        const storedText = '{"n": 12345678901234567890, "m": 12345678901234567000, "__proto__": {"role": "admin"}}';
        const parsed = JsonNumberText.parseExactly(storedText) as Record<string, unknown>;

        expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
        expect(JsonNumberText.rawNumberTextOf(parsed["n"])).toBe("12345678901234567890");
        expect(JsonNumberText.rawNumberTextOf(parsed["m"])).toBe(null);
        expect(parsed["m"]).toBe(12345678901234567000);
        expect(JSON.stringify(parsed)).toBe('{"n":12345678901234567890,"m":12345678901234567000,"__proto__":{"role":"admin"}}');
    });

    test("a plain object holding the text under the same name is no raw number", () => {
        expect(JsonNumberText.rawNumberTextOf({ rawJSON: "12345678901234567890" })).toBe(null);
        expect(JsonNumberText.rawNumberTextOf("12345678901234567890")).toBe(null);
    });
});
