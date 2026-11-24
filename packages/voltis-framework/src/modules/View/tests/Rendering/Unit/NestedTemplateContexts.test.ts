import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { UnrenderableValueError } from "@voltis/modules/View/Errors/UnrenderableValueError";
import { html } from "@voltis/modules/View/Helpers/html";
import { raw } from "@voltis/modules/View/Helpers/raw";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * A template or a view placed between the tags of another is compiled
 * for the place it sits in. Inside SVG or MathML its tags are read by
 * their rules, so it is refused where it would close the enclosing
 * template's elements or leave SVG through them; inside a `<noscript>`
 * its text is held to the noscript's rules. HTML from `sanitise()`, which
 * was cleaned as HTML at a page's own level, is refused inside SVG and
 * MathML.
 */

function renderer(): ViewRenderer
{
    return new ViewRenderer(new HtmlSanitiser());
}

function positionRefusalOf(work: () => unknown): TemplatePositionError
{
    return FailureCapture.thrown(work, TemplatePositionError);
}

/** A view whose template is a paragraph, placed wherever a test puts it. */
class ParagraphView extends View<{ readonly text: string }>
{
    public static readonly displayName: string = "ParagraphView";

    public render(): Template
    {
        return html`<p>${ this.props.text }</p>`;
    }
}

/** A view that writes a visitor's HTML, cleaned, wherever it is given to place it. */
class SanitisedCommentView extends View<{ readonly place: "page" | "svg" | "foreignObject" | "noscript"; readonly comment: string }>
{
    public static readonly displayName: string = "SanitisedCommentView";

    public render(): Template
    {
        const cleaned = this.sanitise(this.props.comment);

        switch (this.props.place)
        {
            case "svg":
                return html`<svg><g>${ cleaned }</g></svg>`;
            case "foreignObject":
                return html`<svg><foreignObject><div>${ cleaned }</div></foreignObject></svg>`;
            case "noscript":
                return html`<noscript>${ cleaned }</noscript>`;
            default:
                return html`<div>${ cleaned }</div>`;
        }
    }
}

describe("a template placed between the tags of another", () =>
{
    let compileSpy: ReturnType<typeof spyOn> | null = null;

    afterEach(() =>
    {
        compileSpy?.mockRestore();
        compileSpy = null;
    });

    describe("inside SVG or MathML", () =>
    {
        test("is read by SVG's rules there: a title in it is SVG's, holding markup", () =>
        {
            const label = (text: string): Template => html`<title>${ text }</title>`;

            expect(renderer().render(html`<svg role="img">${ label("Ada <3") }<use href="#icon"/></svg>`))
                .toBe("<svg role=\"img\"><title>Ada &lt;3</title><use href=\"#icon\"/></svg>");
        });

        test("may hold shapes, each compiled for the place, in a list", () =>
        {
            const bars = [1, 2].map((height) => html`<rect height="${ height }"/>`);

            expect(renderer().render(html`<svg><g>${ bars }</g></svg>`)).toBe("<svg><g><rect height=\"1\"/><rect height=\"2\"/></g></svg>");
        });

        test("is refused, naming the view, when it holds an HTML tag that would close the enclosing SVG", () =>
        {
            const refusal = positionRefusalOf(() => renderer().render(html`<svg><g>${ new ParagraphView({ text: "x" }) }</g></svg>`));

            expect(refusal.reason).toBe(TemplatePositionReason.LeavesEnclosingForeignContent);
            expect(refusal.origin).toBe("ParagraphView.render");
        });

        test("is refused when it closes an element of the enclosing template", () =>
        {
            const refusal = positionRefusalOf(() => renderer().render(html`<svg><g>${ html`</g><g>` }</g></svg>`));

            expect(refusal.reason).toBe(TemplatePositionReason.UnfollowableEndTag);
        });

        test("is refused when an item of a list placed there would close the enclosing SVG", () =>
        {
            const items = [html`<circle/>`, html`<span>x</span>`];
            const refusal = positionRefusalOf(() => renderer().render(html`<svg>${ items }</svg>`));

            expect(refusal.reason).toBe(TemplatePositionReason.LeavesEnclosingForeignContent);
        });

        test("is read as HTML inside a foreignObject, so a paragraph is accepted there", () =>
        {
            expect(renderer().render(html`<svg><foreignObject>${ new ParagraphView({ text: "<b>" }) }</foreignObject></svg>`))
                .toBe("<svg><foreignObject><p>&lt;b&gt;</p></foreignObject></svg>");
        });

        test("the same view is accepted at a page's own level and refused inside SVG, compiled once for each", () =>
        {
            const pages = renderer();
            const view = new ParagraphView({ text: "x" });

            expect(pages.render(html`<div>${ view }</div>`)).toBe("<div><p>x</p></div>");
            expect(positionRefusalOf(() => pages.render(html`<svg>${ view }</svg>`)).reason).toBe(TemplatePositionReason.LeavesEnclosingForeignContent);
            expect(pages.render(html`<div>${ view }</div>`)).toBe("<div><p>x</p></div>");
        });
    });

    describe("inside a noscript", () =>
    {
        test("is accepted with its values escaped, which no reading can end the noscript at", () =>
        {
            const pixel = (id: string): Template => html`<img src="/pixel?id=${ id }">`;

            expect(renderer().render(html`<noscript>${ pixel("</noscript>") }</noscript>`))
                .toBe("<noscript><img src=\"/pixel?id=&lt;/noscript&gt;\"></noscript>");
        });

        test("is refused when its own text writes a </noscript that the two readings would part at", () =>
        {
            const refusal = positionRefusalOf(() => renderer().render(html`<noscript>${ html`<p title="</noscript>">x</p>` }</noscript>`));

            expect(refusal.reason).toBe(TemplatePositionReason.NoscriptEndInMarkup);
        });
    });

    describe("its compiled form", () =>
    {
        test("is kept for each kind of place it is rendered in, and reused at every later render there", () =>
        {
            const pages = renderer();
            const shape = (radius: number): Template => html`<circle r="${ radius }"/>`;

            compileSpy = spyOn(TemplateCompiler, "compile");

            pages.render(html`${ shape(1) }`);
            pages.render(html`<svg>${ shape(2) }</svg>`);
            pages.render(html`<svg><g>${ shape(3) }</g></svg>`);
            pages.render(html`${ shape(4) }`);
            pages.render(html`<svg>${ shape(5) }</svg>`);

            const shapeCompiles = compileSpy.mock.calls.filter((call: readonly unknown[]) => (call[0] as TemplateStringsArray)[0] === "<circle r=\"");

            // Once at a page's own level, and once inside SVG: an svg and a
            // group in it are the same kind of place.
            expect(shapeCompiles.length).toBe(2);
        });
    });

    describe("HTML from sanitise()", () =>
    {
        test.each([
            ["at a page's own level", "page", "<div><p>hi</p></div>"],
            ["inside a noscript, which it can never end, since it keeps no noscript", "noscript", "<noscript><p>hi</p></noscript>"],
        ] as const)("is written %s", (_label, place, expected) =>
        {
            expect(renderer().render(new SanitisedCommentView({ place: place, comment: "<p>hi</p><script>x</script>" }))).toBe(expected);
        });

        test.each([
            ["inside SVG, where a <p> in it would close the SVG", "svg"],
            ["inside HTML within SVG, which it was not cleaned for", "foreignObject"],
        ] as const)("is refused %s", (_label, place) =>
        {
            const refusal = FailureCapture.thrown(
                () => renderer().render(new SanitisedCommentView({ place: place, comment: "<p>hi</p>" })),
                UnrenderableValueError
            );

            expect(refusal.message).toStartWith("Can't write HTML from sanitise() inside SVG or MathML in SanitisedCommentView.render");
        });

        test("raw() HTML, which the application vouches for, is written inside SVG", () =>
        {
            expect(renderer().render(html`<svg>${ raw("<path d=\"M0 0\"/>") }</svg>`)).toBe("<svg><path d=\"M0 0\"/></svg>");
        });
    });
});
