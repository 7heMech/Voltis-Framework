import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { InvalidSanitisationPolicyError } from "#voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { TrustedHtmlSource } from "#voltis/modules/View/Enums/TrustedHtmlSource";
import { InvalidSanitiserInputError } from "#voltis/modules/View/Errors/InvalidSanitiserInputError";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import { SanitisationPolicy } from "#voltis/modules/View/Sanitisation/SanitisationPolicy";
import { TrustedHtml } from "#voltis/modules/View/TrustedHtml";

/**
 * The sanitiser cleans HTML a visitor wrote, a comment or a post from a
 * rich-text editor, down to what a policy keeps, and hands it back as
 * trusted HTML a view writes as it is. What it hands back must hold no
 * script, style, frame, form, image or event handler unless a policy
 * kept it within the limits the sanitiser enforces, and no address on a
 * scheme a page may not link to.
 */
const sanitiser = new HtmlSanitiser();

function clean(untrustedHtml: string, policy?: SanitisationPolicy): string
{
    return sanitiser.sanitise(untrustedHtml, policy).html;
}

const IMAGE_POLICY = SanitisationPolicy.standard().allowTags("img").allowAttributes("img", ["src", "alt"]);

describe("HtmlSanitiser", () =>
{
    test("what it returns is marked as sanitised, so the renderer keeps it out of SVG and MathML, which it was not cleaned for", () =>
    {
        expect(sanitiser.sanitise("<p>x</p>").source).toBe(TrustedHtmlSource.Sanitised);
    });

    test("it never keeps a <noscript>, so what it returns cannot end one early when written inside one", () =>
    {
        const cleaned = clean("<p title=\"</noscript><img src=x onerror=alert(1)>\">a</p></noscript><noscript>b</noscript>");

        expect(cleaned.toLowerCase()).not.toContain("</noscript");
        expect(cleaned.toLowerCase()).not.toContain("<noscript");
    });

    describe("the standard policy", () =>
    {
        test("text formatting, headings, lists, quotes, code, tables and links are kept", () =>
        {
            const kept = "<h2>T</h2><p><b>b</b> <em>e</em> <code>c</code></p><ul><li>a</li></ul><blockquote>q</blockquote>"
                + "<table><tbody><tr><td colspan=\"2\">x</td></tr></tbody></table><a href=\"https://example.com\" title=\"t\">l</a>";

            expect(clean(kept)).toBe(kept);
        });

        test.each([
            ["a script, with its content", "<p>a</p><script>alert(1)</script>", "<p>a</p>"],
            ["a style, with its content", "<style>body{display:none}</style><p>a</p>", "<p>a</p>"],
            ["a frame", "<iframe src=\"https://example.com\"></iframe><p>a</p>", "<p>a</p>"],
            ["a form and its controls, their text kept", "<form action=\"/x\"><input name=\"a\"><button>Go</button></form>", "Go"],
            ["an image", "<img src=\"https://example.com/a.png\"><p>a</p>", "<p>a</p>"],
            ["SVG and its script, keeping a link inside it as an ordinary link", "<svg><script>alert(1)</script><a href=\"x\">l</a></svg>", "<a href=\"x\">l</a>"],
            ["an event handler", "<p onclick=\"alert(1)\" onmouseover=\"x\">a</p>", "<p>a</p>"],
            ["a style attribute", "<p style=\"position:fixed\">a</p>", "<p>a</p>"],
            ["a class, which the standard policy keeps on no tag", "<p class=\"evil\">a</p>", "<p>a</p>"],
        ])("removes %s", (_label, untrusted, cleaned) =>
        {
            expect(clean(untrusted)).toBe(cleaned);
        });

        test.each([
            ["javascript", "javascript:alert(1)"],
            ["javascript in mixed case", "JaVaScRiPt:alert(1)"],
            ["javascript with a tab in it", "java\tscript:alert(1)"],
            ["javascript spelt with a character reference", "&#106;avascript:alert(1)"],
            ["javascript after a space", " javascript:alert(1)"],
            ["data", "data:text/html;base64,PHNjcmlwdD4="],
            ["vbscript", "vbscript:x"],
            ["a protocol-relative address", "//evil.test/"],
            ["an address a browser reads as protocol-relative", "\\\\evil.test/"],
        ])("removes a link's address on %s", (_label, address) =>
        {
            expect(clean(`<a href="${address}">x</a>`)).toBe("<a>x</a>");
        });

        test("hostile markup is cleaned: tags in mixed case, nested and broken tags, and a comment", () =>
        {
            expect(clean("<ScRiPt>alert(1)</sCrIpT><P><B>x</B>")).toBe("<p><b>x</b></p>");
            expect(clean("<p><scr<script>ipt>alert(1)</scr</script>ipt></p>")).not.toContain("<script");
            expect(clean("<!-- <script>alert(1)</script> --><p>a</p>")).toBe("<p>a</p>");
        });

        test("a very long input is cleaned whole", () =>
        {
            const longInput = "<p>a</p><script>x</script>".repeat(5_000);

            expect(clean(longInput)).toBe("<p>a</p>".repeat(5_000));
        });
    });

    describe("what a built policy keeps, within the sanitiser's limits", () =>
    {
        test("images named by allowTags() load from any host, on an allowed scheme only", () =>
        {
            expect(clean("<img src=\"https://any.test/a.png\" alt=\"a\">", IMAGE_POLICY)).toBe("<img src=\"https://any.test/a.png\" alt=\"a\" />");
            expect(clean("<img src=\"javascript:alert(1)\" alt=\"a\">", IMAGE_POLICY)).toBe("<img alt=\"a\" />");
        });

        test.each([
            ["the named host over https", "https://cdn.example.com/a.png", true],
            ["the named host in capitals", "HTTPS://CDN.EXAMPLE.COM/a.png", true],
            ["a path within the site", "/a.png", true],
            ["another host", "https://evil.test/a.png", false],
            ["the named host over http", "http://cdn.example.com/a.png", false],
            ["the named host as credentials before another host", "https://cdn.example.com@evil.test/a.png", false],
            ["the named host as the start of another host", "https://cdn.example.com.evil.test/a.png", false],
            ["a protocol-relative address", "//evil.test/a.png", false],
            ["backslashes a browser reads as protocol-relative", "\\\\evil.test/a.png", false],
            ["a slash and a backslash", "/\\evil.test/a.png", false],
            ["a scheme with no slashes", "https:evil.test/a.png", false],
        ])("allowImagesFrom() keeps an image from %s: %p", (_label, address, isKept) =>
        {
            const policy = IMAGE_POLICY.allowImagesFrom("cdn.example.com");
            const cleaned = clean(`<img src="${address}" alt="a">`, policy);

            expect(cleaned.includes(" src=")).toBe(isKept);
        });

        test.each([
            ["a PNG", "data:image/png;base64,iVBORw0KGgo=", true],
            ["a JPEG", "data:image/jpeg;base64,/9j/4AAQ", true],
            ["a WebP", "data:image/webp;base64,UklGRg==", true],
            ["an SVG, which can hold script", "data:image/svg+xml;base64,PHN2Zz4=", false],
            ["HTML", "data:text/html;base64,PHNjcmlwdD4=", false],
            ["a PNG whose data holds a character base64 has no place for", "data:image/png;base64,iVBORw0KGgo=;x", false],
        ])("allowInlineImages() keeps a pasted %s: %p", (_label, address, isKept) =>
        {
            const cleaned = clean(`<img src="${address}" alt="a" onerror="alert(1)">`, IMAGE_POLICY.allowInlineImages());

            expect(cleaned.includes(" src=")).toBe(isKept);
            expect(cleaned).not.toContain("onerror");
        });

        test("a pasted picture is not kept by a policy that did not ask for inline images", () =>
        {
            expect(clean("<img src=\"data:image/png;base64,iVBORw0KGgo=\" alt=\"a\">", IMAGE_POLICY)).toBe("<img alt=\"a\" />");
        });

        test.each([
            ["the named host over https", "https://www.youtube.com/embed/x", true],
            ["another host", "https://evil.test/x", false],
            ["the named host over http", "http://www.youtube.com/embed/x", false],
            ["a protocol-relative address", "//www.youtube.com/embed/x", false],
            ["credentials before another host", "https://www.youtube.com@evil.test/x", false],
        ])("allowFramesFrom() keeps a frame from %s: %p", (_label, address, isKept) =>
        {
            const cleaned = clean(`<iframe src="${address}" allow="camera" sandbox="allow-top-navigation"></iframe>`, SanitisationPolicy.standard().allowFramesFrom("www.youtube.com"));

            expect(cleaned.includes("<iframe")).toBe(isKept);
        });

        test("a kept frame carries the sanitiser's own sandbox, whatever the HTML wrote, and loses attributes like allow", () =>
        {
            const cleaned = clean(
                "<iframe src=\"https://www.youtube.com/embed/x\" allow=\"camera\" sandbox=\"allow-top-navigation\" width=\"560\"></iframe>",
                SanitisationPolicy.standard().allowFramesFrom("www.youtube.com")
            );

            expect(cleaned).toBe("<iframe src=\"https://www.youtube.com/embed/x\" sandbox=\"allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation\" width=\"560\"></iframe>");
        });

        test("classes are kept by name and by pattern, and every other class is removed", () =>
        {
            const policy = SanitisationPolicy.standard().allowClasses("code", ["language-*", "plain"]);

            expect(clean("<code class=\"language-ts plain evil\">x</code>", policy)).toBe("<code class=\"language-ts plain\">x</code>");
        });
    });

    describe("what it refuses to take", () =>
    {
        test.each([
            ["null", null, "null"],
            ["a number", 5, "number"],
            ["trusted HTML", new TrustedHtml("<p>x</p>"), "object"],
            ["undefined", undefined, "undefined"],
        ])("%s in place of the HTML to clean", (_label, input, kind) =>
        {
            const refusal = FailureCapture.thrown(() => sanitiser.sanitise(input as unknown as string));

            expect(refusal).toBeInstanceOf(InvalidSanitiserInputError);
            expect((refusal as Error).message).toContain(kind);
        });

        test("something that is not a policy built from the standard one, a plain object shaped like one among them", () =>
        {
            const forged = { allowedTags: new Set(["script"]), allowedAttributes: new Map(), allowedClasses: new Map(), keepsInlineImages: false, imageHosts: new Set(), frameHosts: new Set() };
            const refusal = FailureCapture.thrown(() => sanitiser.sanitise("<script>x</script>", forged as unknown as SanitisationPolicy));

            expect(refusal).toBeInstanceOf(InvalidSanitisationPolicyError);
            expect((refusal as Error).message).toContain("takes a policy built from SanitisationPolicy.standard()");
        });
    });
});
