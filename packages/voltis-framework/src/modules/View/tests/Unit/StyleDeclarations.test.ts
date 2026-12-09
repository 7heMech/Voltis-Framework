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
    ])("a value holding %s is refused, naming the mark", (_label, value, commentMark) =>
    {
        const refused = refusalOf({ background: value });

        expect(refused.propertyName).toBe("background");
        expect(refused.message).toContain(`its value holds '${commentMark}'`);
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

describe("StyleDeclarations.fromMap() — the CSS functions a value may call", () =>
{
    // One call of every function on the allowed list, each in a property it
    // belongs to, so removing a name from the list fails a case.
    test.each([
        ["rgb", "color", "rgb(255 0 0)"],
        ["rgba", "color", "rgba(255, 0, 0, 0.5)"],
        ["hsl", "color", "hsl(120deg 50% 50%)"],
        ["hsla", "color", "hsla(120, 50%, 50%, 0.5)"],
        ["hwb", "color", "hwb(120 10% 10%)"],
        ["lab", "color", "lab(50% 40 59.5)"],
        ["lch", "color", "lch(52% 72 56)"],
        ["oklab", "color", "oklab(59% 0.1 0.1)"],
        ["oklch", "color", "oklch(60% 0.15 50)"],
        ["color", "color", "color(display-p3 1 0.5 0)"],
        ["color-mix", "color", "color-mix(in srgb, red 40%, blue)"],
        ["light-dark", "color", "light-dark(#000, #fff)"],
        ["calc", "width", "calc(100% - 2 * 12px)"],
        ["min", "width", "min(600px, 100%)"],
        ["max", "width", "max(320px, 50%)"],
        ["clamp", "fontSize", "clamp(14px, 2vw, 18px)"],
        ["round", "width", "round(up, 101px, 10px)"],
        ["mod", "width", "mod(18px, 5px)"],
        ["rem", "width", "rem(18px, 5px)"],
        ["abs", "width", "abs(-12px)"],
        ["sign", "width", "calc(sign(-3) * 10px)"],
        ["sin", "width", "calc(sin(30deg) * 100px)"],
        ["cos", "width", "calc(cos(60deg) * 100px)"],
        ["tan", "width", "calc(tan(45deg) * 100px)"],
        ["asin", "rotate", "asin(0.5)"],
        ["acos", "rotate", "acos(0.5)"],
        ["atan", "rotate", "atan(1)"],
        ["atan2", "rotate", "atan2(1, 1)"],
        ["pow", "width", "calc(pow(2, 3) * 1px)"],
        ["sqrt", "width", "calc(sqrt(16) * 1px)"],
        ["hypot", "width", "hypot(3px, 4px)"],
        ["log", "width", "calc(log(8) * 1px)"],
        ["exp", "width", "calc(exp(1) * 1px)"],
        ["var", "color", "var(--brand-colour, #3b82f6)"],
        ["env", "paddingTop", "env(safe-area-inset-top, 12px)"],
        ["linear-gradient", "backgroundImage", "linear-gradient(to right, #fff, #000)"],
        ["radial-gradient", "backgroundImage", "radial-gradient(circle, red, blue)"],
        ["conic-gradient", "backgroundImage", "conic-gradient(red, blue)"],
        ["repeating-linear-gradient", "backgroundImage", "repeating-linear-gradient(45deg, red 0 10px, blue 10px 20px)"],
        ["repeating-radial-gradient", "backgroundImage", "repeating-radial-gradient(red 0 5px, blue 5px 10px)"],
        ["repeating-conic-gradient", "backgroundImage", "repeating-conic-gradient(red 0 10%, blue 10% 20%)"],
        ["translate", "transform", "translate(10px, 20px)"],
        ["translateX", "transform", "translateX(10px)"],
        ["translateY", "transform", "translateY(10px)"],
        ["translateZ", "transform", "translateZ(10px)"],
        ["translate3d", "transform", "translate3d(1px, 2px, 3px)"],
        ["scale", "transform", "scale(1.5)"],
        ["scaleX", "transform", "scaleX(2)"],
        ["scaleY", "transform", "scaleY(2)"],
        ["scaleZ", "transform", "scaleZ(2)"],
        ["scale3d", "transform", "scale3d(1, 2, 3)"],
        ["rotate", "transform", "rotate(45deg)"],
        ["rotateX", "transform", "rotateX(45deg)"],
        ["rotateY", "transform", "rotateY(45deg)"],
        ["rotateZ", "transform", "rotateZ(45deg)"],
        ["rotate3d", "transform", "rotate3d(1, 1, 0, 45deg)"],
        ["skew", "transform", "skew(10deg, 5deg)"],
        ["skewX", "transform", "skewX(10deg)"],
        ["skewY", "transform", "skewY(10deg)"],
        ["matrix", "transform", "matrix(1, 0, 0, 1, 0, 0)"],
        ["matrix3d", "transform", "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)"],
        ["perspective", "transform", "perspective(500px)"],
        ["blur", "filter", "blur(2px)"],
        ["brightness", "filter", "brightness(1.2)"],
        ["contrast", "filter", "contrast(1.2)"],
        ["drop-shadow", "filter", "drop-shadow(0 1px 2px rgb(0 0 0 / 0.2))"],
        ["grayscale", "filter", "grayscale(1)"],
        ["hue-rotate", "filter", "hue-rotate(90deg)"],
        ["invert", "filter", "invert(1)"],
        ["opacity", "filter", "opacity(0.5)"],
        ["saturate", "filter", "saturate(2)"],
        ["sepia", "filter", "sepia(1)"],
        ["inset", "clipPath", "inset(10px round 4px)"],
        ["circle", "clipPath", "circle(50% at center)"],
        ["ellipse", "clipPath", "ellipse(40% 50%)"],
        ["polygon", "clipPath", "polygon(0 0, 100% 0, 50% 100%)"],
        ["path", "clipPath", "path('M 0 0 L 10 10')"],
        ["rect", "clipPath", "rect(0 10px 10px 0)"],
        ["xywh", "clipPath", "xywh(0 0 10px 10px)"],
        ["repeat", "gridTemplateColumns", "repeat(3, 1fr)"],
        ["minmax", "gridTemplateColumns", "minmax(100px, 1fr)"],
        ["fit-content", "width", "fit-content(300px)"],
        ["cubic-bezier", "transitionTimingFunction", "cubic-bezier(0.4, 0, 0.2, 1)"],
        ["steps", "transitionTimingFunction", "steps(4, end)"],
        ["linear", "transitionTimingFunction", "linear(0, 0.25, 1)"],
        ["counter", "content", "counter(section)"],
        ["counters", "content", "counters(section, '.')"],
    ])("%s() is allowed", (_functionName, propertyName, value) =>
    {
        expect(StyleDeclarations.fromMap({ [propertyName]: value }).cssText).toContain(value);
    });

    test("calls nested in one another, and plain parentheses inside calc(), are allowed", () =>
    {
        const nested = "calc((100% - var(--gutter, 12px)) / 2)";

        expect(StyleDeclarations.fromMap({ width: nested }).cssText).toBe(`width: ${nested};`);
    });

    test("a function's name is read without regard to case, as CSS reads it", () =>
    {
        expect(StyleDeclarations.fromMap({ color: "RGB(0, 0, 0)" }).cssText).toBe("color: RGB(0, 0, 0);");
        expect(StyleDeclarations.fromMap({ backgroundImage: "Linear-Gradient(red, blue)" }).cssText).toContain("Linear-Gradient(");
    });

    test("a vendor prefix on an allowed function is allowed, as older mail clients still need it", () =>
    {
        for (const prefixed of ["-webkit-linear-gradient(top, #fff, #000)", "-moz-linear-gradient(top, #fff, #000)"])
        {
            expect(StyleDeclarations.fromMap({ backgroundImage: prefixed }).cssText).toContain(prefixed);
        }
    });

    test("a prefix that is not one a browser used, on an allowed function, is refused, since only the known prefixes name the same function", () =>
    {
        expect(refusalOf({ backgroundImage: "-khtml-linear-gradient(red, blue)" }).message)
            .toContain("its value calls -khtml-linear-gradient()");
    });

    test("a function's name inside a quoted string is text, not a call, so a font named like one is allowed", () =>
    {
        expect(StyleDeclarations.fromMap({ fontFamily: "\"url(not a call)\", sans-serif" }).cssText)
            .toBe("font-family: \"url(not a call)\", sans-serif;");
    });

    // Regression: only url( and expression( were refused, so a value that
    // loads an address through another function, such as image-set(),
    // was written into the style.
    test.each([
        ["url", "background", "url(https://evil.test/x.png)"],
        ["image-set", "backgroundImage", "image-set(\"https://evil.test/x.png\" 1x)"],
        ["-webkit-image-set", "backgroundImage", "-webkit-image-set('https://evil.test/x.png' 1x)"],
        ["image", "backgroundImage", "image('https://evil.test/x.png')"],
        ["cross-fade", "backgroundImage", "cross-fade(50%, red, blue)"],
        ["element", "backgroundImage", "element(#secret)"],
        ["paint", "backgroundImage", "paint(worklet)"],
        ["attr", "content", "attr(data-secret)"],
        ["expression", "width", "expression(alert(1))"],
        ["src", "background", "src('https://evil.test/x.png')"],
        ["local", "fontFamily", "local(Helvetica)"],
    ])("%s() is refused, naming it, since it loads an address, reads from the document or runs script", (functionName, propertyName, value) =>
    {
        const refused = refusalOf({ [propertyName]: value });

        expect(refused.propertyName).toBe(propertyName);
        expect(refused.message).toContain(`its value calls ${functionName}(), which is not one of the CSS functions`);
    });

    test.each([
        ["in upper case", "URL(https://evil.test/x)", "URL"],
        ["in mixed case", "uRl(https://evil.test/x)", "uRl"],
        ["inside an allowed function", "linear-gradient(red, url(https://evil.test/x))", "url"],
        ["after an allowed function", "rgb(0 0 0) url(https://evil.test/x)", "url"],
        ["after a quoted string", "\"Helvetica\" url(https://evil.test/x)", "url"],
        ["written in full-width letters", "\uFF55\uFF52\uFF4C(https://evil.test/x)", "\uFF55\uFF52\uFF4C"],
    ])("url() written %s is refused all the same", (_label, value, writtenName) =>
    {
        expect(refusalOf({ background: value }).message).toContain(`its value calls ${writtenName}()`);
    });

    test("a function no list names, such as one a future version of CSS adds, is refused until it is added", () =>
    {
        expect(refusalOf({ width: "anchor-size(width)" }).message).toContain("its value calls anchor-size()");
    });

    test("a refused function's name is repeated cut to 64 characters", () =>
    {
        const message = refusalOf({ width: `${"f".repeat(300)}(1)` }).message;

        expect(message).toContain(`its value calls ${"f".repeat(64)}()`);
        expect(message).not.toContain("f".repeat(65));
    });

    /**
     * Regression: the pattern that finds a call read a long run of name
     * characters again from each of its characters when no parenthesis
     * followed, so its time grew with the square of the run's length,
     * and a value a visitor chose could hold the event loop. At this
     * length that pattern took over two seconds; the check now takes
     * well under a millisecond, so the budget leaves room for a loaded
     * machine.
     */
    test.each([
        ["a long run of letters", "a".repeat(50_000)],
        ["a long run of characters a name may hold, not letters only", "=\u00E9".repeat(25_000)],
        ["a long run of hyphens", "-".repeat(50_000)],
    ])("a value of %s and no call is accepted within 100ms", (_label, value) =>
    {
        const startedAt = performance.now();
        const declarations = StyleDeclarations.fromMap({ fontFamily: value });
        const elapsedMs = performance.now() - startedAt;

        expect(elapsedMs).toBeLessThan(100);
        expect(declarations.cssText).toBe(`font-family: ${value};`);
    });

    test("a call after a long run of name characters is still found and refused within 100ms", () =>
    {
        const startedAt = performance.now();
        const message = refusalOf({ background: `${"a".repeat(50_000)} url(https://evil.test/x)` }).message;
        const elapsedMs = performance.now() - startedAt;

        expect(elapsedMs).toBeLessThan(100);
        expect(message).toContain("its value calls url()");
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
