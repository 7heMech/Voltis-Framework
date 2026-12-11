import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { InvalidSanitisationPolicyError } from "#voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { SanitisationPolicy } from "#voltis/modules/View/Sanitisation/SanitisationPolicy";

/**
 * An application builds the policy its editor needs from the standard
 * one. Building can only add what is safe within limits: a floor of
 * tags and attributes no policy can keep is refused where the policy is
 * built, so a policy can never be configured into letting script in.
 * A policy never changes once built, so one can be shared.
 */
function refusalOf(build: () => unknown): InvalidSanitisationPolicyError
{
    const failure = FailureCapture.thrown(build);

    if ((failure instanceof InvalidSanitisationPolicyError) === false)
    {
        throw new Error(`Expected an InvalidSanitisationPolicyError, and building gave ${String(failure)}.`);
    }

    return failure;
}

const STANDARD = SanitisationPolicy.standard();
const IMAGES = STANDARD.allowTags("img").allowAttributes("img", ["src", "alt"]);

describe("SanitisationPolicy", () =>
{
    test("the standard policy keeps text, lists, quotes, code, tables and links, and attributes only on links, abbreviations, ordered lists and cells", () =>
    {
        expect([...STANDARD.allowedTags]).toContain("blockquote");
        expect(STANDARD.allowedTags.has("img")).toBe(false);
        expect(Object.fromEntries([...STANDARD.allowedAttributes].map(([tag, names]) => [tag, [...names]]))).toEqual({
            a: ["href", "title"],
            abbr: ["title"],
            ol: ["start"],
            th: ["colspan", "rowspan", "scope"],
            td: ["colspan", "rowspan"],
        });
        expect([STANDARD.keepsInlineImages, STANDARD.imageHosts.size, STANDARD.frameHosts.size]).toEqual([false, 0, 0]);
    });

    test("a policy never changes: each method returns a new one, and the standard one is the same each time", () =>
    {
        const built = STANDARD.allowTags("img");

        expect(built).not.toBe(STANDARD);
        expect(STANDARD.allowedTags.has("img")).toBe(false);
        expect(Object.isFrozen(built)).toBe(true);
        expect(SanitisationPolicy.standard()).toBe(STANDARD);
    });

    test("disallowTags() removes a tag with its attributes and classes, and the image and frame settings that needed it", () =>
    {
        const policy = IMAGES.allowInlineImages().allowImagesFrom("cdn.example.com").allowFramesFrom("www.youtube.com").disallowTags("img", "iframe", "a");

        expect(policy.allowedTags.has("img") || policy.allowedTags.has("iframe") || policy.allowedTags.has("a")).toBe(false);
        expect(policy.allowedAttributes.has("a")).toBe(false);
        expect([policy.keepsInlineImages, policy.imageHosts.size, policy.frameHosts.size]).toEqual([false, 0, 0]);
    });

    describe("the floor no policy can go below", () =>
    {
        test.each([
            "script", "style", "link", "meta", "base", "frame", "frameset", "object", "embed", "applet", "portal",
            "form", "input", "button", "select", "option", "optgroup", "textarea", "datalist", "output",
            "svg", "math", "html", "head", "body", "title", "template", "noscript", "xmp", "plaintext", "listing", "noembed", "noframes",
        ])("the tag <%s> cannot be kept", (tagName) =>
        {
            expect(refusalOf(() => STANDARD.allowTags(tagName)).message).toContain(`no policy may keep the tag <${tagName}>`);
        });

        test("a frame cannot be kept by name, only from the hosts allowFramesFrom() names", () =>
        {
            expect(refusalOf(() => STANDARD.allowTags("IFRAME")).message).toContain("Use allowFramesFrom(");
        });

        test.each(["onclick", "ONLOAD", "style", "srcset", "srcdoc"])("the attribute %s cannot be kept", (attributeName) =>
        {
            expect(refusalOf(() => STANDARD.allowAttributes("a", [attributeName])).message).toContain("no policy may keep the attribute");
        });

        test("a frame's attributes are fixed, so allow cannot be added to them", () =>
        {
            expect(refusalOf(() => STANDARD.allowFramesFrom("www.youtube.com").allowAttributes("iframe", ["allow"])).message)
                .toContain("a frame keeps a fixed set of attributes");
        });

        test("the class attribute is kept only by naming the classes", () =>
        {
            expect(refusalOf(() => STANDARD.allowAttributes("p", ["class"])).message).toContain("with allowClasses()");
        });
    });

    describe("what a builder method checks", () =>
    {
        test.each([
            ["a tag name with a bracket", () => STANDARD.allowTags("<img>"), "is not a tag name"],
            ["an empty tag name", () => STANDARD.allowTags(""), "is not a tag name"],
            ["attributes for a tag the policy does not keep", () => STANDARD.allowAttributes("img", ["src"]), "which this policy does not keep"],
            ["an attribute name with a space", () => STANDARD.allowAttributes("a", ["data x"]), "is not an attribute name"],
            ["a class with a dot", () => STANDARD.allowClasses("code", ["a.b"]), "is not a class name"],
            ["classes for a tag the policy does not keep", () => STANDARD.allowClasses("img", ["x"]), "which this policy does not keep"],
            ["image hosts before images are kept", () => STANDARD.allowImagesFrom("cdn.example.com"), "needs the policy to keep images and their address first"],
            ["inline images before an image's address is kept", () => STANDARD.allowTags("img").allowInlineImages(), "needs the policy to keep images and their address first"],
            ["no image host at all", () => IMAGES.allowImagesFrom(), "needs at least one host"],
            ["no frame host at all", () => STANDARD.allowFramesFrom(), "needs at least one host"],
            ["a host with a scheme", () => IMAGES.allowImagesFrom("https://cdn.example.com"), "is not a host name"],
            ["a host with a port", () => STANDARD.allowFramesFrom("www.youtube.com:443"), "is not a host name"],
            ["a host with a wildcard", () => STANDARD.allowFramesFrom("*.youtube.com"), "is not a host name"],
            ["a host with a path", () => IMAGES.allowImagesFrom("cdn.example.com/images"), "is not a host name"],
            ["a single-label host", () => IMAGES.allowImagesFrom("localhost"), "is not a host name"],
        ] as const)("%s is refused", (_label, build, phrase) =>
        {
            expect(refusalOf(build).message).toContain(phrase);
        });

        test("host names are kept in lower case, so a host is matched as a browser matches it", () =>
        {
            expect([...IMAGES.allowImagesFrom("CDN.Example.COM").imageHosts]).toEqual(["cdn.example.com"]);
        });
    });

    test("isSanitisationPolicy() knows a built policy, and not a plain object shaped like one", () =>
    {
        expect(SanitisationPolicy.isSanitisationPolicy(IMAGES)).toBe(true);
        expect(SanitisationPolicy.isSanitisationPolicy({ ...IMAGES })).toBe(false);
        expect(SanitisationPolicy.isSanitisationPolicy(null)).toBe(false);
    });
});
