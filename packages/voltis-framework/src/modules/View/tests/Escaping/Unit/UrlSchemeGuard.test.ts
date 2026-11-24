import { describe, expect, test } from "bun:test";

import { UrlSchemeGuard } from "@voltis/modules/View/Escaping/UrlSchemeGuard";

/**
 * Every URL a view writes into a URL attribute is judged by this guard
 * as the browser will read it: references decoded, control characters
 * and spaces removed, the scheme compared in any case. A scheme that
 * can run script or load anything other than a page or a contact is
 * blocked, and one hidden behind a reference the decoder does not know
 * is blocked as unreadable.
 */
describe("UrlSchemeGuard", () =>
{
    test.each([
        ["a relative path", "/users/1"],
        ["a path relative to the page", "users/1?tab=a:b"],
        ["a fragment", "#section"],
        ["a query whose value holds a colon", "?next=javascript:alert(1)"],
        ["https", "https://example.com"],
        ["http in capitals", "HTTP://example.com"],
        ["mailto", "mailto:a@example.com"],
        ["tel", "tel:+441234"],
        ["a protocol-relative address", "//example.com/a"],
        ["text before a colon that is not a scheme", "1abc:def"],
        ["an empty URL", ""],
    ])("%s is allowed", (_label, url) =>
    {
        expect(UrlSchemeGuard.judge(url)).toEqual({ outcome: "allowed" });
    });

    test.each([
        ["javascript", "javascript:alert(1)", "javascript"],
        ["javascript in mixed case", "JaVaScRiPt:alert(1)", "javascript"],
        ["javascript with a tab and a newline inside it", "java\tscr\nipt:alert(1)", "javascript"],
        ["javascript after leading spaces and control characters", " \x01\x1Fjavascript:x", "javascript"],
        ["javascript with a DEL inside it", "java\x7Fscript:x", "javascript"],
        ["vbscript", "vbscript:msgbox", "vbscript"],
        ["data", "data:text/html;base64,PHNjcmlwdD4=", "data"],
        ["file", "file:///etc/passwd", "file"],
        ["a made-up scheme", "custom+app.x-1:open", "custom+app.x-1"],
    ])("%s is blocked, naming the scheme", (_label, url, scheme) =>
    {
        expect(UrlSchemeGuard.judge(url)).toEqual({ outcome: "blocked", scheme: scheme });
    });

    describe("a value as it is written into an attribute, character references and all", () =>
    {
        test.each([
            ["a decimal reference", "&#106;avascript:alert(1)"],
            ["a hexadecimal reference with no ;", "&#x6A;avascript:alert(1)"],
            ["a named colon", "javascript&colon;alert(1)"],
            ["a named tab inside the scheme", "java&Tab;script:alert(1)"],
            ["a newline reference inside the scheme", "java&#10;script:alert(1)"],
        ])("%s spelling javascript is blocked", (_label, written) =>
        {
            expect(UrlSchemeGuard.judgeWrittenValue(written)).toEqual({ outcome: "blocked", scheme: "javascript" });
        });

        test("a would-be scheme holding a reference the decoder does not know is unreadable", () =>
        {
            expect(UrlSchemeGuard.judgeWrittenValue("java&scriptlet;:alert(1)")).toEqual({ outcome: "unreadable" });
        });

        test("an escaped ampersand is read as the browser reads it, so a reference a value tried to complete stays text", () =>
        {
            expect(UrlSchemeGuard.judgeWrittenValue("javascript&amp;colon;alert(1)")).toEqual({ outcome: "allowed" });
        });
    });

    test("the URL attributes are named in lower case, and a non-URL attribute is not one", () =>
    {
        expect(UrlSchemeGuard.urlAttributeNames()).toEqual([
            "href", "src", "action", "formaction", "poster", "cite", "data", "ping", "manifest", "background", "xlink:href",
        ]);
        expect(UrlSchemeGuard.isUrlAttribute("href")).toBe(true);
        expect(UrlSchemeGuard.isUrlAttribute("title")).toBe(false);
        expect(UrlSchemeGuard.isUrlAttribute("HREF")).toBe(false);
    });
});
