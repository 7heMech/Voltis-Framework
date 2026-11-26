import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { InvalidStyleDeclarationError } from "@voltis/modules/View/Errors/InvalidStyleDeclarationError";
import { StyleDeclarations } from "@voltis/modules/View/StyleDeclarations";
import type { StyleMap } from "@voltis/modules/View/Types/StyleMap";

/**
 * What `styles()` makes: CSS declarations checked one by one, since
 * escaping does not make a value safe in a `style` attribute. A value
 * that could end its declaration, start another or hide what follows is
 * refused by name, and the refusal never repeats the value, which may be
 * a visitor's.
 */

/** The refusal `fromMap()` gives for `styleMap`, which a case states is refused. */
function refusalOf(styleMap: unknown): InvalidStyleDeclarationError
{
    return FailureCapture.thrown(() => StyleDeclarations.fromMap(styleMap as StyleMap), InvalidStyleDeclarationError);
}

describe("StyleDeclarations.fromMap() — what it writes", () =>
{
    test("each camelCase property is written in kebab-case with its value, in the map's order, each ended by a semicolon", () =>
    {
        const declarations = StyleDeclarations.fromMap({ backgroundColor: "#ffffff", borderTopLeftRadius: "4px", color: "red" });

        expect(declarations.cssText).toBe("background-color: #ffffff; border-top-left-radius: 4px; color: red;");
    });

    test("a number is written as it is: zero, a negative and a fraction", () =>
    {
        expect(StyleDeclarations.fromMap({ lineHeight: 1.5, zIndex: 0, marginTop: -4 }).cssText).toBe("line-height: 1.5; z-index: 0; margin-top: -4;");
    });

    test("null, undefined and false leave a declaration out, so a style can be there only some of the time", () =>
    {
        expect(StyleDeclarations.fromMap({ color: null, padding: undefined, margin: false, border: "0" }).cssText).toBe("border: 0;");
    });

    test("an empty map, and a map whose every value is left out, make an empty set", () =>
    {
        expect(StyleDeclarations.fromMap({}).cssText).toBe("");
        expect(StyleDeclarations.fromMap({ color: null, padding: false }).cssText).toBe("");
    });

    test("white space at a value's ends is removed before it is written", () =>
    {
        expect(StyleDeclarations.fromMap({ color: "  red\t" }).cssText).toBe("color: red;");
    });

    test.each([
        ["a pair of double quotes", "\"Helvetica Neue\", Arial"],
        ["a pair of single quotes", "'Helvetica Neue', Arial"],
        ["a quote of one kind inside a pair of the other", "\"it's\""],
        ["two pairs side by side", "\"a\" 'b'"],
        ["text outside the Latin alphabet and an emoji", "\"Noto Sans \u65E5\u672C\u8A9E \u{1F642}\""],
        ["a function that loads nothing", "rgb(10, 20, 30)"],
        ["!important", "red !important"],
    ])("a value holding %s is written as it is", (_label, value) =>
    {
        expect(StyleDeclarations.fromMap({ fontFamily: value }).cssText).toBe(`font-family: ${value};`);
    });
});

describe("StyleDeclarations.fromMap() — the property names it refuses", () =>
{
    test.each([
        ["kebab-case", "background-color"],
        ["a custom property", "--accent"],
        ["a vendor prefix", "-webkit-transition"],
        ["a capital first letter", "BackgroundColor"],
        ["a digit", "margin2"],
        ["a space", "background color"],
        ["a colon and a value smuggled into the name", "color:red;position"],
        ["an underscore", "background_color"],
        ["an empty name", ""],
    ])("a name written in %s is refused, since a property is named in camelCase with letters only", (_label, propertyName) =>
    {
        const refused = refusalOf({ [propertyName]: "red" });

        expect(refused.propertyName).toBe(propertyName);
        expect(refused.message).toContain("a property is named in camelCase, with letters only");
    });

    test("a key named __proto__, as parsed JSON can carry one, is refused as a name and reaches no prototype", () =>
    {
        const refused = refusalOf(JSON.parse("{\"__proto__\":\"red\"}"));

        expect(refused.propertyName).toBe("__proto__");
        expect(refused.message).toContain("a property is named in camelCase, with letters only");
    });

    test("a refused name is cut to 64 characters in the error, so an endless one does not fill a log line", () =>
    {
        const refused = refusalOf({ ["a-".repeat(100)]: "red" });

        expect(refused.propertyName).toBe("a-".repeat(32));
    });
});

describe("StyleDeclarations.fromMap() — the values it refuses", () =>
{
    test.each([
        ["a semicolon, which would start a second declaration", "red; position: fixed"],
        ["an opening brace", "red{"],
        ["a closing brace", "red}"],
        ["an opening angle bracket", "red<"],
        ["a closing angle bracket", "red>"],
        ["a backslash, which could spell a refused word by escapes", "\\75rl(https://evil.test/x)"],
    ])("a value holding %s is refused as able to end the declaration or start another", (_label, value) =>
    {
        const refused = refusalOf({ color: value });

        expect(refused.propertyName).toBe("color");
        expect(refused.message).toContain("its value holds one of ; { } < > or a backslash");
    });

    test.each([
        ["a line feed", "re\nd"],
        ["a carriage return", "re\rd"],
        ["a tab inside it", "re\td"],
        ["a NUL", "re\x00d"],
        ["a DEL", "re\x7Fd"],
        ["a next-line control (U+0085)", "re\u0085d"],
        ["a line separator (U+2028)", "re\u2028d"],
        ["a paragraph separator (U+2029)", "re\u2029d"],
        ["a lone surrogate", "re\uD83Dd"],
    ])("a value holding %s is refused as a control character, a line break or broken text", (_label, value) =>
    {
        const refused = refusalOf({ color: value });

        expect(refused.propertyName).toBe("color");
        expect(refused.message).toContain("its value holds a control character, a line break or broken text");
    });

    test.each([
        ["an opening comment", "red /* x", "/*"],
        ["a closing comment", "red */ x", "*/"],
        ["url( in lower case", "url(https://evil.test/x)", "url("],
        ["url( in upper case", "URL(https://evil.test/x)", "url("],
        ["url( in mixed case", "uRl(https://evil.test/x)", "url("],
        ["expression( in lower case", "expression(alert(1))", "expression("],
        ["expression( in upper case", "EXPRESSION(alert(1))", "expression("],
    ])("a value holding %s is refused, naming the sequence", (_label, value, sequence) =>
    {
        const refused = refusalOf({ background: value });

        expect(refused.propertyName).toBe("background");
        expect(refused.message).toContain(`its value holds '${sequence}'`);
    });

    test.each([
        ["one double quote", "\"Helvetica"],
        ["one single quote", "'Helvetica"],
        ["a pair followed by a third quote", "\"a\" \"b"],
        ["a double quote closed by a single one", "\"a'"],
    ])("a value holding %s is refused as a quote with no partner", (_label, value) =>
    {
        const refused = refusalOf({ fontFamily: value });

        expect(refused.propertyName).toBe("fontFamily");
        expect(refused.message).toContain("its value holds a quote with no partner");
    });

    test.each([
        ["an empty string", ""],
        ["spaces alone", "   "],
        ["a no-break space alone", "\u00A0"],
    ])("a value that is %s is refused as empty, with null named as the way to leave a declaration out", (_label, value) =>
    {
        const refused = refusalOf({ color: value });

        expect(refused.message).toContain("its value is empty. Pass null to leave a declaration out.");
    });

    test.each([
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
    ])("a number that is %s is refused as not finite", (_label, value) =>
    {
        const refused = refusalOf({ lineHeight: value });

        expect(refused.propertyName).toBe("lineHeight");
        expect(refused.message).toContain("a number must be finite.");
    });

    test.each([
        ["true", true],
        ["an object", { toString: () => "red" }],
        ["an array", ["red"]],
        ["a bigint", 4n],
        ["a function", () => "red"],
        ["a symbol", Symbol("red")],
    ])("a value that is %s is refused as neither text nor a number", (_label, value) =>
    {
        const refused = refusalOf({ color: value });

        expect(refused.propertyName).toBe("color");
        expect(refused.message).toContain("a value is text or a number, or null to leave it out.");
    });

    test("a refusal names the property and never repeats the value, which may be a visitor's", () =>
    {
        const refused = refusalOf({ color: "visitor-secret; position: fixed" });

        expect(refused.message).toStartWith("The style 'color' given to styles() cannot be written:");
        expect(refused.message).not.toContain("visitor-secret");
    });

    test("the first declaration that cannot be written refuses the whole set, so no part of it is written", () =>
    {
        const refused = refusalOf({ color: "red", padding: "0; margin: 0", border: "0" });

        expect(refused.propertyName).toBe("padding");
    });
});

describe("StyleDeclarations.fromMap() — what it takes as a map", () =>
{
    test.each([
        ["null", null],
        ["an array", [["color", "red"]]],
        ["text", "color: red"],
        ["a number", 7],
        ["undefined", undefined],
    ])("%s in place of a map is refused, naming no property and showing the call's form", (_label, styleMap) =>
    {
        const refused = refusalOf(styleMap);

        expect(refused.propertyName).toBe("");
        expect(refused.message).toStartWith("styles() could not be used: it takes an object of CSS property names and their values");
    });
});

describe("StyleDeclarations.isStyleDeclarations()", () =>
{
    test("a set fromMap() made is recognised, and cannot be changed afterwards", () =>
    {
        const declarations = StyleDeclarations.fromMap({ color: "red" });

        expect(StyleDeclarations.isStyleDeclarations(declarations)).toBe(true);
        expect(Object.isFrozen(declarations)).toBe(true);
        expect(() =>
        {
            (declarations as { cssText: string }).cssText = "position: fixed;";
        }).toThrow(TypeError);
        expect(declarations.cssText).toBe("color: red;");
    });

    test.each([
        ["an object shaped like a set, as request data could be", { cssText: "position: fixed;" }],
        ["CSS text", "color: red;"],
        ["null", null],
        ["undefined", undefined],
    ])("%s is not a set, since only the brand fromMap() gives makes one", (_label, candidate) =>
    {
        expect(StyleDeclarations.isStyleDeclarations(candidate)).toBe(false);
    });
});
