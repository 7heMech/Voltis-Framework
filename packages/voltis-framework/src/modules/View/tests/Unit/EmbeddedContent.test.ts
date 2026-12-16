import { describe, expect, test } from "bun:test";

import { EmbeddedContent } from "#voltis/modules/View/EmbeddedContent";

/**
 * What a mail view's `embed()` returns: a file carried inside an email,
 * named by a content id. The id is written into the email's HTML and
 * into a header, so the only ids the renderer may write are the ones
 * `create()` makes, which hold nothing that could end an attribute or a
 * header.
 */

const BRAND: symbol = Symbol.for("voltis.view.embeddedContent");

/** A value carrying the brand and `contentId`, made some other way than `create()`, as a cast or another copy of the module could. */
function brandedWith(contentId: unknown): EmbeddedContent
{
    const branded = Object.create(EmbeddedContent.prototype) as EmbeddedContent;

    Object.defineProperty(branded, BRAND, { value: true });
    Object.defineProperty(branded, "contentId", { value: contentId });

    return branded;
}

describe("EmbeddedContent.create()", () =>
{
    test("each one is carried under an id of its own: a UUID, an @ and the word embedded", () =>
    {
        const contentIds = [EmbeddedContent.create(), EmbeddedContent.create(), EmbeddedContent.create()].map((embedded) => embedded.contentId);

        expect(new Set(contentIds).size).toBe(3);
        expect(contentIds.every((contentId) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@embedded$/.test(contentId))).toBe(true);
    });

    test("one is recognised, its id can be written, and it cannot be changed afterwards", () =>
    {
        const embedded = EmbeddedContent.create();
        const contentIdAsMade = embedded.contentId;

        expect(EmbeddedContent.isEmbeddedContent(embedded)).toBe(true);
        expect(embedded.hasWritableContentId()).toBe(true);
        expect(Object.isFrozen(embedded)).toBe(true);
        expect(() =>
        {
            (embedded as { contentId: string }).contentId = "changed@embedded";
        }).toThrow(TypeError);
        expect(embedded.contentId).toBe(contentIdAsMade);
    });
});

describe("EmbeddedContent.isEmbeddedContent()", () =>
{
    test.each([
        ["an object shaped like one, as request data could be", { contentId: "0b0e8f2e-1111-4222-8333-444455556666@embedded" }],
        ["a cid: address as text", "cid:0b0e8f2e-1111-4222-8333-444455556666@embedded"],
        ["null", null],
        ["undefined", undefined],
    ])("%s is not embedded content, since only the brand makes one", (_label, candidate) =>
    {
        expect(EmbeddedContent.isEmbeddedContent(candidate)).toBe(false);
    });
});

describe("EmbeddedContent.hasWritableContentId() — a value that only carries the brand", () =>
{
    test.each([
        ["a double quote, which would end the attribute", "logo\" onerror=\"alert(1)@embedded"],
        ["a line break, which would end the Content-ID header", "logo@embedded\r\nBcc: someone@evil.test"],
        ["a space", "logo one@embedded"],
        ["an angle bracket", "<logo@embedded>"],
        ["no @", "logo-embedded"],
        ["two @", "logo@embedded@embedded"],
        ["nothing before the @", "@embedded"],
        ["nothing after the @", "logo@"],
        ["an empty id", ""],
        ["a NUL", "logo\x00@embedded"],
        ["a letter outside ASCII", "logö@embedded"],
    ])("an id holding %s cannot be written", (_label, contentId) =>
    {
        const branded = brandedWith(contentId);

        expect(EmbeddedContent.isEmbeddedContent(branded)).toBe(true);
        expect(branded.hasWritableContentId()).toBe(false);
    });

    test.each([
        ["a number", 7],
        ["null", null],
        ["an object", { toString: () => "logo@embedded" }],
    ])("an id that is %s, not text, cannot be written", (_label, contentId) =>
    {
        expect(brandedWith(contentId).hasWritableContentId()).toBe(false);
    });

    test("an id of letters, digits, hyphens and dots around one @ can be written", () =>
    {
        expect(brandedWith("Logo-1@mail.example-app").hasWritableContentId()).toBe(true);
    });
});

describe("EmbeddedContent.holdsWritableContentId() — the check for a value known only by its brand", () =>
{
    test("a plain object with a well-shaped id passes, and one with an unsafe id or no id does not, with no method called on it", () =>
    {
        const brand = Symbol.for("voltis.view.embeddedContent");

        expect(EmbeddedContent.holdsWritableContentId({ contentId: "logo@embedded", [brand]: true } as unknown as EmbeddedContent)).toBe(true);
        expect(EmbeddedContent.holdsWritableContentId({ contentId: "logo\" x=\"@embedded", [brand]: true } as unknown as EmbeddedContent)).toBe(false);
        expect(EmbeddedContent.holdsWritableContentId({ [brand]: true } as unknown as EmbeddedContent)).toBe(false);
    });

    test("it agrees with the instance's own check for a value create() made", () =>
    {
        const embedded = EmbeddedContent.create();

        expect(EmbeddedContent.holdsWritableContentId(embedded)).toBe(embedded.hasWritableContentId());
        expect(EmbeddedContent.holdsWritableContentId(embedded)).toBe(true);
    });
});
