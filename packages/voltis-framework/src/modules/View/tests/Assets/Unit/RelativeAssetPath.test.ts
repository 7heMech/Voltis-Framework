import { describe, expect, test } from "bun:test";

import { RelativeAssetPath } from "#voltis/modules/View/Assets/RelativeAssetPath";

/**
 * A front-end path from the manifest or from `assets()` is joined to a
 * folder's URL and written into a page, so it is refused whenever a
 * browser could read it as anything but a file inside that folder: an
 * absolute path, the folder above (plain or percent-encoded), an empty
 * segment, a backslash a browser reads as `/`, a query, a fragment, or
 * a control character.
 */

describe("RelativeAssetPath.isValid", () =>
{
    test.each([
        ["a file in a folder", "assets/main-4f2a9c.js"],
        ["an entry from the application's root", "shared/resources/main.ts"],
        ["a file with no folder", "main.css"],
        ["a name with dots inside it", "assets/main.4f2a9c.min.js"],
        ["a segment of three dots, which is a name", "assets/.../main.js"],
        ["a name starting with a dot", "assets/.hidden.js"],
        ["a name holding a space and other text", "assets/my file (1).js"],
        ["a name holding a percent sign that is not an encoded dot", "assets/100%25.js"],
        ["a name holding characters beyond ASCII", "assets/caf\u00e9-\u{1F600}.js"],
    ])("%s is valid", (_label, candidate) =>
    {
        expect(RelativeAssetPath.isValid(candidate)).toBe(true);
    });

    test.each([
        ["an empty path", ""],
        ["an absolute path", "/assets/main.js"],
        ["a scheme-relative URL", "//attacker.example/main.js"],
        ["a closing slash", "assets/"],
        ["an empty segment", "assets//main.js"],
        ["this folder", "./main.js"],
        ["this folder, inside", "assets/./main.js"],
        ["the folder above", "../main.js"],
        ["the folder above, inside", "assets/../../main.js"],
        ["the folder above as the whole path", ".."],
        ["the folder above, percent-encoded", "assets/%2e%2e/main.js"],
        ["the folder above, percent-encoded in capitals", "assets/%2E%2E/main.js"],
        ["the folder above, half encoded", "assets/.%2e/main.js"],
        ["this folder, percent-encoded", "%2e/main.js"],
        ["a backslash", "assets\\main.js"],
        ["the folder above through a backslash", "..\\main.js"],
        ["a query", "assets/main.js?v=2"],
        ["a fragment", "assets/main.js#x"],
        ["NUL", "assets/main\u0000.js"],
        ["a newline", "assets/main\n.js"],
        ["an escape", "assets/\u001b[2Jmain.js"],
        ["DEL", "assets/main\u007f.js"],
        ["a C1 control character", "assets/main\u009b.js"],
    ])("%s is refused", (_label, candidate) =>
    {
        expect(RelativeAssetPath.isValid(candidate)).toBe(false);
    });

    test.each([
        ["a number", 5],
        ["null", null],
        ["undefined", undefined],
        ["a list", ["assets/main.js"]],
        ["an object", { path: "assets/main.js" }],
    ])("a value that is %s and not text is refused", (_label, candidate) =>
    {
        expect(RelativeAssetPath.isValid(candidate)).toBe(false);
    });
});

describe("RelativeAssetPath.holdsControlCharacter", () =>
{
    test.each([
        ["NUL, the first C0 character", "\u0000", true],
        ["unit separator, the last C0 character", "\u001f", true],
        ["DEL", "\u007f", true],
        ["the first C1 character", "\u0080", true],
        ["the last C1 character", "\u009f", true],
        ["a space, the first character after C0", " ", false],
        ["a tilde, the last character before DEL", "~", false],
        ["a no-break space, the first character after C1", "\u00a0", false],
        ["a line separator, which is not a control character", "\u2028", false],
        ["plain text", "assets/main.js", false],
    ])("%s: %p", (_label, text, holdsOne) =>
    {
        expect(RelativeAssetPath.holdsControlCharacter(`a${text}b`)).toBe(holdsOne);
    });
});
