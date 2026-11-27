import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { html } from "@voltis/modules/View/Helpers/html";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import type { TemplateOperation } from "@voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";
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

/** The place inside an SVG `<g>`, where a template placed between its tags is compiled for. */
const INSIDE_SVG_GROUP: MarkupContext = {
    enclosingElement: { name: "g", namespace: ElementNamespace.Svg, integrationPoint: IntegrationPoint.None },
    insideNoscript: false,
};

function compile(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): readonly TemplateOperation[]
{
    return TemplateCompiler.compile(strings, "ProbeView.render", context).operations;
}

function refusalOf(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): TemplatePositionError
{
    const failure = FailureCapture.thrown(() => compile(strings, context));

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
type RefusalCase = {
    readonly label: string;
    readonly strings: TemplateStringsArray;
    // The place the template is compiled for: a page's own level, unless
    // the case is about a template placed inside another.
    readonly context: MarkupContext;
};

/**
 * The one reason the compiler never gives. A value in a quoted `style`
 * attribute is placed, and judged by the renderer, which sees the value:
 * it writes what `styles()` checked and refuses everything else with this
 * reason. A set of attributes naming `style` is refused with it too.
 */
type ReasonJudgedAtRender = typeof TemplatePositionReason.StyleAttribute;

const REFUSALS: Record<Exclude<TemplatePositionReason, ReasonJudgedAtRender>, readonly Omit<RefusalCase, "context">[] | readonly RefusalCase[]> = {
    [TemplatePositionReason.UnquotedAttribute]: [
        { label: "an unquoted attribute value", strings: text`<p class=${0}>x</p>` },
        { label: "an unquoted value after other text", strings: text`<p class=a${0}>x</p>` },
    ],
    [TemplatePositionReason.InsideScript]: [
        { label: "a script block", strings: text`<script>${0}</script>` },
        { label: "a script block in another case", strings: text`<SCRIPT>${0}</SCRIPT>` },
        { label: "a script after <!-- <script> </script>, which is still the script's text", strings: text`<script><!-- <script></script> ${0}</script>` },
        { label: "an SVG script, whose content is markup that the browser runs", strings: text`<svg><script>${0}</script></svg>` },
        { label: "an element inside an SVG script", strings: text`<svg><script><g>${0}</g></script></svg>` },
        { label: "a script after an <xmp> that ended inside an attribute", strings: text`<xmp><p title="</xmp><script>">${0}</script>` },
    ],
    [TemplatePositionReason.InsideStyle]: [
        { label: "a style block", strings: text`<style>p { color: ${0}; }</style>` },
        { label: "an SVG style, whose content is markup that the browser applies as CSS", strings: text`<svg><style>${0}</style></svg>` },
        { label: "a MathML style", strings: text`<math><style>${0}</style></math>` },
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
    [TemplatePositionReason.InsideRawTextElement]: [
        { label: "an xmp", strings: text`<xmp>${0}</xmp>` },
        { label: "an iframe's content", strings: text`<iframe src="/frame">${0}</iframe>` },
        { label: "a noembed", strings: text`<noembed>${0}</noembed>` },
        { label: "a noframes", strings: text`<NOFRAMES>${0}</NOFRAMES>` },
        { label: "what looks like an attribute inside an xmp", strings: text`<xmp><a href="${0}">x</a></xmp>` },
        { label: "an xmp inside an SVG foreignObject, which is HTML", strings: text`<svg><foreignObject><xmp>${0}</xmp></foreignObject></svg>` },
    ],
    [TemplatePositionReason.PlaintextElement]: [
        { label: "a plaintext element", strings: text`<plaintext>` },
        { label: "a plaintext element in capitals, before a value", strings: text`<PLAINTEXT>${0}` },
    ],
    [TemplatePositionReason.InsideCdata]: [
        { label: "a CDATA section inside SVG", strings: text`<svg><![CDATA[${0}]]></svg>` },
        { label: "a CDATA section inside an SVG title, which is not HTML itself", strings: text`<svg><title><![CDATA[ a ${0} ]]></title></svg>` },
    ],
    [TemplatePositionReason.InsideEndTag]: [
        { label: "between an end tag's attributes", strings: text`<p>x</p ${0}>` },
        { label: "an end tag's quoted attribute", strings: text`<p>x</p title="${0}">` },
        { label: "after a quoted value holding > in an end tag", strings: text`<p>x</p title=">" ${0}>` },
    ],
    [TemplatePositionReason.NoscriptEndInMarkup]: [
        { label: "a </noscript> inside an attribute", strings: text`<noscript><p title="</noscript><script>">${0}</script>` },
        { label: "a </noscript> inside a comment", strings: text`<noscript><!-- </noscript> --></noscript>` },
        { label: "a </noscript> inside a style", strings: text`<noscript><style></NoScript ></style></noscript>` },
        { label: "a </noscript at the end of an attribute's text, where the value could add a space", strings: text`<noscript><p title="</noscript${0}">x</p></noscript>` },
    ],
    [TemplatePositionReason.UnfollowableEndTag]: [
        { label: "an end tag inside SVG for an element it never opened", strings: text`<svg><g></x></g></svg>` },
        { label: "an HTML end tag inside SVG, which may close the SVG", strings: text`<div><svg></div>` },
        { label: "an end tag that is not the last element opened inside a foreignObject", strings: text`<svg><foreignObject><div><span></div></foreignObject></svg>` },
        { label: "a foreignObject's end tag while a div inside it is open", strings: text`<svg><foreignObject><div></foreignObject></svg>` },
        { label: "a foreignObject's end tag while a paragraph inside it is open", strings: text`<svg><foreignObject><p>a</foreignObject></svg>` },
    ],
    [TemplatePositionReason.MisnestedSvgOrMath]: [
        { label: "a math inside SVG", strings: text`<svg><math><mi>${0}</mi></math></svg>` },
        { label: "an svg inside MathML, outside an annotation-xml or an integration point", strings: text`<math><svg></svg></math>` },
        { label: "a self-closed math inside SVG", strings: text`<svg><g><math/></g></svg>` },
    ],
    [TemplatePositionReason.LeavesEnclosingForeignContent]: [
        { label: "a paragraph in a template placed inside an SVG group", strings: text`<p>${0}</p>`, context: INSIDE_SVG_GROUP },
        { label: "a </p> in a template placed inside an SVG group", strings: text`</p>`, context: INSIDE_SVG_GROUP },
        { label: "a font with a colour in a template placed inside an SVG group", strings: text`<font color="red">${0}</font>`, context: INSIDE_SVG_GROUP },
    ],
    [TemplatePositionReason.AttributeDecidesHowContentIsRead]: [
        { label: "an annotation-xml's encoding", strings: text`<math><annotation-xml encoding="${0}"></annotation-xml></math>` },
        { label: "a set of attributes on an annotation-xml inside MathML", strings: text`<math><annotation-xml ${0}></annotation-xml></math>` },
        { label: "a set of attributes on a font inside SVG", strings: text`<svg><font ${0}></font></svg>` },
    ],
    [TemplatePositionReason.UnclosedElement]: [
        { label: "an svg left open", strings: text`<svg><g></g>` },
        { label: "a math left open", strings: text`<math><mi>${0}</mi>` },
        { label: "an element inside an svg left open", strings: text`<div><svg><g>${0}</svg></div><svg><text>` },
        { label: "a noscript left open", strings: text`<noscript><p>${0}</p>` },
    ],
    [TemplatePositionReason.TagSlotNotSeparated]: [
        { label: "a set of attributes followed straight by an attribute", strings: text`<p ${0}class="a">x</p>` },
        { label: "a set of attributes used as an attribute's name", strings: text`<p ${0}="1">x</p>` },
    ],
    [TemplatePositionReason.UnterminatedTemplate]: [
        { label: "text that ends inside an attribute value", strings: text`<p class="a` },
        { label: "text that ends inside a tag after a value", strings: text`<p ${0}` },
        { label: "text that ends inside an xmp", strings: text`<xmp>a` },
        { label: "text that ends inside a CDATA section", strings: text`<svg><![CDATA[ a` },
        { label: "text that ends inside an end tag's attribute", strings: text`<p></p title="a` },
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
            // Inside SVG a title is an element like any other, whose content
            // is read as markup.
            ["inside an SVG title, read as markup between tags", text`<svg><title>${0}</title></svg>`, ["static", "slot:text", "static"]],
            ["inside a title in a foreignObject, read as an HTML title's text", text`<svg><foreignObject><title>${0}</title></foreignObject></svg>`, ["static", "slot:plain-text", "static"]],
            ["in a title after an svg has closed", text`<svg><g></g></svg><title>${0}</title>`, ["static", "slot:plain-text", "static"]],
            ["between tags inside a noscript", text`<noscript><p>${0}</p></noscript>`, ["static", "slot:text", "static"]],
            ["in an image's src inside a noscript", text`<noscript><img src="/pixel?id=${0}"></noscript>`, ["static", "url:src", "static"]],
            ["after an xmp has ended", text`<xmp><b></xmp><p>${0}</p>`, ["static", "slot:text", "static"]],
            ["after a CDATA section inside SVG", text`<svg><![CDATA[ <p title=" ]]><text>${0}</text></svg>`, ["static", "slot:text", "static"]],
            // Outside SVG and MathML, "<![CDATA[" opens a comment that ends
            // at the first ">".
            ["after a CDATA-looking comment in HTML", text`<p><![CDATA[ > ${0} ]]></p>`, ["static", "slot:text", "static"]],
            // An end tag's attributes are read and dropped, and a ">" inside
            // a quoted one does not end the tag.
            ["after an end tag whose quoted attribute holds >", text`<p>x</p title=">"><p>${0}</p>`, ["static", "slot:text", "static"]],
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
                { kind: "slot", slotIndex: 0, position: SlotPosition.Text, context: MarkupContexts.PAGE, nearbyText: "<p>" },
                { kind: "static", text: "</p><p class=\"" },
                { kind: "slot", slotIndex: 1, position: SlotPosition.AttributeValue, context: MarkupContexts.PAGE, nearbyText: "<p>${…}</p><p class=\"" },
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
        test("every refusal reason the compiler gives has at least one case below", () =>
        {
            for (const reason of Object.values(TemplatePositionReason))
            {
                if (reason === TemplatePositionReason.StyleAttribute)
                {
                    continue;
                }

                expect(REFUSALS[reason].length).toBeGreaterThan(0);
            }
        });

        test("a value in a quoted style attribute is placed as a style value, for the renderer to judge when it sees the value", () =>
        {
            const operations = compile(text`<p style="margin: 0; ${0}">x</p>`);

            expect(operations).toEqual([
                { kind: "static", text: "<p style=\"margin: 0; " },
                { kind: "slot", slotIndex: 0, position: SlotPosition.StyleAttributeValue, context: MarkupContexts.PAGE, nearbyText: "<p style=\"margin: 0; " },
                { kind: "static", text: "\">x</p>" },
            ]);
        });

        test("an unquoted style attribute is still refused when the template is compiled, as every unquoted value is", () =>
        {
            expect(refusalOf(text`<p style=${0}>x</p>`).reason).toBe(TemplatePositionReason.UnquotedAttribute);
        });

        for (const [reason, cases] of Object.entries(REFUSALS))
        {
            test.each(cases.map((refusalCase) => [
                refusalCase.label,
                refusalCase.strings,
                "context" in refusalCase ? refusalCase.context : MarkupContexts.PAGE,
            ] as const))(
                `${reason}: %s`,
                (_label, strings, context) =>
                {
                    const refusal = refusalOf(strings, context);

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
