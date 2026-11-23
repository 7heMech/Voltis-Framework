import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { html } from "@voltis/modules/View/Helpers/html";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import type { TemplateOperation } from "@voltis/modules/View/Types/CompiledTemplate";
import { View } from "@voltis/modules/View/View";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The template compiler decides where each `${…}` sits in the HTML, and
 * so what a value can become there. Its promise is that a value is
 * placed only where the browser reads the same place, and that every
 * other place is refused when the template is compiled, naming why.
 * Each refusal is pinned by its `reason`, so a case passes only on the
 * guard it is about.
 */

/** A tag that hands back a template's text, for the compiler, with its values ignored. */
function text(strings: TemplateStringsArray, ..._values: unknown[]): TemplateStringsArray
{
    return strings;
}

function compile(strings: TemplateStringsArray): readonly TemplateOperation[]
{
    return TemplateCompiler.compile(strings, "ProbeView.render").operations;
}

function refusalOf(strings: TemplateStringsArray): TemplatePositionError
{
    const failure = FailureCapture.thrown(() => compile(strings));

    if ((failure instanceof TemplatePositionError) === false)
    {
        throw new Error(`Expected a TemplatePositionError, and the compiler gave ${String(failure)}.`);
    }

    return failure;
}

/** The step kinds a template compiles to, with each slot's position and each URL value's attribute. */
function shapeOf(strings: TemplateStringsArray): readonly string[]
{
    return compile(strings).map((operation) =>
    {
        switch (operation.kind)
        {
            case "slot":
                return `slot:${operation.position}`;
            case "url-value":
                return `url:${operation.attributeName}`;
            case "static":
            case "nonce":
                return operation.kind;
        }
    });
}

/** A template's text whose second piece is missing, as JavaScript gives a tagged template with an invalid escape. */
function stringsWithInvalidEscape(): TemplateStringsArray
{
    return Object.assign([undefined, "</p>"], { raw: ["<p>\\u", "</p>"] }) as unknown as TemplateStringsArray;
}

/**
 * Every refusal, by its reason. The record is keyed by the enum, so a
 * reason added without a case here is a type error, and the guard test
 * below fails at run time too.
 */
const REFUSALS: Record<TemplatePositionReason, readonly { readonly label: string; readonly strings: TemplateStringsArray }[]> = {
    [TemplatePositionReason.UnquotedAttribute]: [
        { label: "an unquoted attribute value", strings: text`<p class=${0}>x</p>` },
        { label: "an unquoted value after other text", strings: text`<p class=a${0}>x</p>` },
    ],
    [TemplatePositionReason.InsideScript]: [
        { label: "a script block", strings: text`<script>${0}</script>` },
        { label: "a script block in another case", strings: text`<SCRIPT>${0}</SCRIPT>` },
        { label: "a script after <!-- <script> </script>, which is still the script's text", strings: text`<script><!-- <script></script> ${0}</script>` },
    ],
    [TemplatePositionReason.InsideStyle]: [
        { label: "a style block", strings: text`<style>p { color: ${0}; }</style>` },
    ],
    [TemplatePositionReason.InsideComment]: [
        { label: "a comment", strings: text`<!-- ${0} -->` },
        { label: "a comment after --! that no > closed", strings: text`<!-- a --! ${0} -->` },
        { label: "a comment whose -- !> has a space, which does not close it", strings: text`<!-- a -- !>${0} -->` },
        { label: "a comment after a lone -> inside it", strings: text`<!-- a ->${0} -->` },
        { label: "a declaration", strings: text`<!DOCTYPE ${0}>` },
        { label: "a bogus comment", strings: text`<!x ${0}>` },
    ],
    [TemplatePositionReason.TagName]: [
        { label: "a tag's name", strings: text`<${0}>` },
        { label: "an end tag's name", strings: text`</${0}>` },
        { label: "the end of a tag's name", strings: text`<p${0}>` },
    ],
    [TemplatePositionReason.AttributeName]: [
        { label: "part of an attribute's name", strings: text`<p data-${0}="1">x</p>` },
    ],
    [TemplatePositionReason.EventHandlerAttribute]: [
        { label: "an event handler", strings: text`<p onclick="${0}">x</p>` },
        { label: "an event handler in capitals", strings: text`<p ONMOUSEOVER="${0}">x</p>` },
    ],
    [TemplatePositionReason.StyleAttribute]: [
        { label: "a style attribute", strings: text`<p style="${0}">x</p>` },
    ],
    [TemplatePositionReason.SrcsetAttribute]: [
        { label: "srcset", strings: text`<img srcset="${0}">` },
        { label: "imagesrcset", strings: text`<link rel="preload" imagesrcset="${0}">` },
    ],
    [TemplatePositionReason.SrcdocAttribute]: [
        { label: "srcdoc", strings: text`<iframe srcdoc="${0}"></iframe>` },
    ],
    [TemplatePositionReason.AnimationAttribute]: [
        { label: "an SVG set element's attribute", strings: text`<svg><set attributeName="href" to="${0}"></set></svg>` },
        { label: "an SVG animate element's attribute", strings: text`<svg><animate values="${0}"></animate></svg>` },
        { label: "an SVG animateMotion element's attribute", strings: text`<svg><animateMotion path="${0}"></animateMotion></svg>` },
    ],
    [TemplatePositionReason.ScriptAddress]: [
        { label: "a script's src", strings: text`<script src="${0}"></script>` },
        { label: "an SVG script's href", strings: text`<svg><script href="${0}"></script></svg>` },
        { label: "an SVG script's xlink:href", strings: text`<svg><script xlink:href="${0}"></script></svg>` },
    ],
    [TemplatePositionReason.LinkAddress]: [
        { label: "a stylesheet link's href", strings: text`<link rel="stylesheet" href="${0}">` },
        { label: "a stylesheet link's href written before its rel", strings: text`<link href="${0}" rel="stylesheet">` },
        { label: "a module preload's href", strings: text`<link rel="modulepreload" href="${0}">` },
        { label: "a link's href when stylesheet is one of the tokens in its rel", strings: text`<link rel="alternate stylesheet" href="${0}">` },
        { label: "a link's href when its rel names a stylesheet in capitals, between spaces", strings: text`<link rel=" StyleSheet " href="${0}">` },
        { label: "a link's href when its rel is a value too", strings: text`<link rel="${0}" href="${1}">` },
    ],
    [TemplatePositionReason.BaseAddress]: [
        { label: "a base element's href", strings: text`<base href="${0}">` },
    ],
    [TemplatePositionReason.MetaDirective]: [
        { label: "a refresh meta's content", strings: text`<meta http-equiv="refresh" content="${0}">` },
        { label: "a refresh meta's content written before its http-equiv", strings: text`<meta content="${0}" http-equiv="refresh">` },
        { label: "a meta's http-equiv", strings: text`<meta http-equiv="${0}">` },
    ],
    [TemplatePositionReason.AttributeSetOnRestrictedTag]: [
        { label: "a set of attributes on a script", strings: text`<script ${0}></script>` },
        { label: "a set of attributes on a style", strings: text`<style ${0}></style>` },
        { label: "a set of attributes on a link", strings: text`<link ${0}>` },
        { label: "a set of attributes on a base", strings: text`<base ${0}>` },
        { label: "a set of attributes on a meta", strings: text`<meta ${0}>` },
        { label: "a set of attributes on an SVG animation element", strings: text`<svg><set ${0}></set></svg>` },
    ],
    [TemplatePositionReason.AfterLessThanInTextElement]: [
        { label: "a value after a < in a title", strings: text`<title>a < ${0}</title>` },
        { label: "a value after a < in a textarea", strings: text`<textarea><${0}</textarea>` },
    ],
    [TemplatePositionReason.TagSlotNotSeparated]: [
        { label: "a set of attributes followed straight by an attribute", strings: text`<p ${0}class="a">x</p>` },
        { label: "a set of attributes used as an attribute's name", strings: text`<p ${0}="1">x</p>` },
    ],
    [TemplatePositionReason.UnterminatedTemplate]: [
        { label: "text that ends inside an attribute value", strings: text`<p class="a` },
        { label: "text that ends inside a tag after a value", strings: text`<p ${0}` },
    ],
    [TemplatePositionReason.InvalidEscapeSequence]: [
        { label: "a piece of text JavaScript could not read", strings: stringsWithInvalidEscape() },
    ],
};

describe("TemplateCompiler", () =>
{
    describe("where a value is accepted, and what step it becomes", () =>
    {
        test.each([
            ["between tags", text`<p>${0}</p>`, ["static", "slot:text", "static"]],
            ["at the very start and end of a template", text`${0}`, ["slot:text"]],
            ["in a title", text`<title>${0}</title>`, ["static", "slot:plain-text", "static"]],
            ["in a textarea", text`<textarea>${0}</textarea>`, ["static", "slot:plain-text", "static"]],
            ["in a double-quoted attribute value", text`<p class="a ${0}">x</p>`, ["static", "slot:attribute-value", "static"]],
            ["in a single-quoted attribute value", text`<p class='${0}'>x</p>`, ["static", "slot:attribute-value", "static"]],
            ["between a tag's attributes", text`<p ${0}>x</p>`, ["static", "slot:tag-attributes", "static"]],
            ["between attributes, straight after a quoted value", text`<p class="a"${0}>x</p>`, ["static", "slot:tag-attributes", "static"]],
            ["in a link's href", text`<a href="${0}">x</a>`, ["static", "url:href", "static"]],
            ["in an image's src", text`<img src="${0}">`, ["static", "url:src", "static"]],
            ["in an icon link's href, which loads no code", text`<link rel="icon" href="${0}">`, ["static", "static", "url:href", "static"]],
            ["in a meta's content when it has no http-equiv", text`<meta name="description" content="${0}">`, ["static", "slot:attribute-value", "static"]],
            ["between tags after a script block has ended", text`<script>var a = 1;</script><p>${0}</p>`, ["static", "nonce", "static", "slot:text", "static"]],
            // A browser reads an SVG title's content as markup; the compiler
            // reads it as a title's text, which takes less and refuses more.
            ["inside an SVG title, read as a title's text", text`<svg><title>${0}</title></svg>`, ["static", "slot:plain-text", "static"]],
            // A browser closes an empty comment at once, and a comment at
            // "--!>" as at "-->", so the markup after them is read.
            ["after an empty comment written <!-->", text`<!--><p>${0}</p>`, ["static", "slot:text", "static"]],
            ["after an empty comment written <!--->", text`<!---><p>${0}</p>`, ["static", "slot:text", "static"]],
            ["after a comment closed with --!>", text`<!-- a --!><p>${0}</p>`, ["static", "slot:text", "static"]],
            ["after a comment closed with --!-->", text`<!-- a --!--><p>${0}</p>`, ["static", "slot:text", "static"]],
        ] as const)("a value %s", (_label, strings, expectedShape) =>
        {
            expect(shapeOf(strings)).toEqual([...expectedShape]);
        });

        test("a URL attribute's whole value is one step, its text and its values in order, so it is checked as one URL", () =>
        {
            const operations = compile(text`<a href="/users/${0}?tab=${1}">x</a>`);

            expect(operations[1]).toEqual({
                kind: "url-value",
                attributeName: "href",
                parts: [
                    { kind: "static", text: "/users/" },
                    { kind: "slot", slotIndex: 0 },
                    { kind: "static", text: "?tab=" },
                    { kind: "slot", slotIndex: 1 },
                ],
                nearbyText: "<a href=\"/users/",
            });
        });

        test("a slot step names its index, its position and the template text before it, an earlier value shown as ${…}", () =>
        {
            const operations = compile(text`<p>${0}</p><p class="${1}">x</p>`);

            expect(operations).toEqual([
                { kind: "static", text: "<p>" },
                { kind: "slot", slotIndex: 0, position: SlotPosition.Text, nearbyText: "<p>" },
                { kind: "static", text: "</p><p class=\"" },
                { kind: "slot", slotIndex: 1, position: SlotPosition.AttributeValue, nearbyText: "<p>${…}</p><p class=\"" },
                { kind: "static", text: "\">x</p>" },
            ]);
        });
    });

    describe("where a nonce is placed", () =>
    {
        test.each([
            ["a script", text`<script>1</script>`, "<script", ["static", "nonce", "static"]],
            ["a style", text`<style>p{}</style>`, "<style", ["static", "nonce", "static"]],
            ["a stylesheet link", text`<link rel="stylesheet" href="/a.css">`, "<link", ["static", "nonce", "static", "static"]],
            ["a module preload", text`<link rel="modulepreload" href="/a.js">`, "<link", ["static", "nonce", "static", "static"]],
        ] as const)("just after the name of %s", (_label, strings, tagOpening, expectedShape) =>
        {
            expect(shapeOf(strings)).toEqual([...expectedShape]);
            expect(compile(strings)[0]).toEqual({ kind: "static", text: tagOpening });
        });

        test.each([
            ["a script that already carries one", text`<script nonce="x">1</script>`],
            ["an icon link", text`<link rel="icon" href="/favicon.ico">`],
            ["a paragraph", text`<p>1</p>`],
            ["a link whose rel is a value, which cannot be known", text`<link rel="${0}" href="/a.css">`],
        ] as const)("not on %s", (_label, strings) =>
        {
            expect(shapeOf(strings)).not.toContain("nonce");
        });
    });

    describe("where a value is refused", () =>
    {
        test("every refusal reason has at least one case below", () =>
        {
            for (const reason of Object.values(TemplatePositionReason))
            {
                expect(REFUSALS[reason].length).toBeGreaterThan(0);
            }
        });

        for (const [reason, cases] of Object.entries(REFUSALS))
        {
            test.each(cases.map((refusalCase) => [refusalCase.label, refusalCase.strings] as const))(
                `${reason}: %s`,
                (_label, strings) =>
                {
                    const refusal = refusalOf(strings);

                    expect(refusal.reason).toBe(reason as TemplatePositionReason);
                    expect(refusal.code).toBe("view-template-position");
                }
            );
        }

        test("the message names the view and quotes the text before the value, so the template can be found", () =>
        {
            const refusal = refusalOf(text`<p class=${0}>x</p>`);

            expect(refusal.origin).toBe("ProbeView.render");
            expect(refusal.nearbyText).toBe("<p class=");
            expect(refusal.message).toBe("Unquoted attribute in ProbeView.render near \"<p class=\". Put the value in quotes: name=\"${…}\".");
        });

        test("the text quoted is at most the last forty characters before the value", () =>
        {
            const refusal = refusalOf(text`<p>${"a".repeat(0)}${0}</p><script>${"x".repeat(60)} ${0}</script>`);

            expect(refusal.reason).toBe(TemplatePositionReason.InsideScript);
            expect(refusal.nearbyText.length).toBeLessThanOrEqual(40);
        });
    });

    describe("an attribute's first appearance is the one that counts, as the browser reads a tag", () =>
    {
        test.each([
            ["a link whose first rel is icon keeps its href a URL value", text`<link rel="icon" rel="stylesheet" href="${0}">`, "accepted"],
            ["a link whose first rel is stylesheet refuses its href", text`<link rel="stylesheet" rel="icon" href="${0}">`, TemplatePositionReason.LinkAddress],
            ["a meta whose first http-equiv is refresh refuses its content", text`<meta http-equiv="refresh" http-equiv="x" content="${0}">`, TemplatePositionReason.MetaDirective],
            ["a meta with a second content after a refresh refuses the value in the first", text`<meta http-equiv="refresh" content="${0}" content="5">`, TemplatePositionReason.MetaDirective],
            ["a stylesheet link whose first href is fixed writes a value in the second as a URL the browser ignores", text`<link rel="stylesheet" href="/a.css" href="${0}">`, "accepted"],
        ] as const)("%s", (_label, strings, expected) =>
        {
            if (expected === "accepted")
            {
                expect(shapeOf(strings)).toContain("url:href");
            }
            else
            {
                expect(refusalOf(strings).reason).toBe(expected);
            }
        });
    });

    describe("its cache, through the renderer", () =>
    {
        class CountedView extends View<{ readonly name: string }>
        {
            public render(): Template
            {
                return html`<p>${ this.props.name }</p>`;
            }
        }

        afterEach(() =>
        {
            compileSpy?.mockRestore();
        });

        let compileSpy: ReturnType<typeof spyOn> | null = null;

        test("a template is compiled at its first render only, and a refused one is refused again with the same error", () =>
        {
            const renderer = new ViewRenderer(new HtmlSanitiser());

            compileSpy = spyOn(TemplateCompiler, "compile");
            renderer.render(new CountedView({ name: "a" }));
            renderer.render(new CountedView({ name: "b" }));

            expect(compileSpy).toHaveBeenCalledTimes(1);

            const refused = (): string => renderer.render(html`<p class=${ "x" }>y</p>`);
            const first = FailureCapture.thrown(refused) as TemplatePositionError;
            const second = FailureCapture.thrown(refused) as TemplatePositionError;

            expect(first.reason).toBe(TemplatePositionReason.UnquotedAttribute);
            expect(second.message).toBe(first.message);
            expect(compileSpy).toHaveBeenCalledTimes(3);
        });

        test("a refusal in a view's template names the view's render method", () =>
        {
            class BrokenView extends View
            {
                public static readonly displayName: string = "BrokenView";

                public render(): Template
                {
                    return html`<script>${ "x" }</script>`;
                }
            }

            const refusal = FailureCapture.thrown(() => new ViewRenderer(new HtmlSanitiser()).render(new BrokenView())) as TemplatePositionError;

            expect(refusal.origin).toBe("BrokenView.render");
        });
    });
});
