import { describe, expect, test } from "bun:test";

import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import type { TemplateOperation } from "@voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";

/**
 * Inside `<svg>` and `<math>` a browser reads every tag as markup: a
 * `<title>` or a `<style>` there does not turn its content into text, as
 * it does in HTML. HTML's rules come back inside an integration point,
 * and at an HTML tag that leaves SVG and MathML. The compiler follows
 * those rules, records for each value between tags the place it sits in,
 * and compiles a template placed there for that place, so the enclosing
 * template's reading cannot be changed by it.
 */

/** A tag that hands back a template's text, for the compiler, with its values ignored. */
function text(strings: TemplateStringsArray, ..._values: unknown[]): TemplateStringsArray
{
    return strings;
}

function compile(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): readonly TemplateOperation[]
{
    return TemplateCompiler.compile(strings, "ForeignView.render", context).operations;
}

function reasonRefused(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): TemplatePositionReason | "accepted"
{
    try
    {
        compile(strings, context);
    }
    catch (compileError)
    {
        if (compileError instanceof TemplatePositionError)
        {
            return compileError.reason;
        }

        throw compileError;
    }

    return "accepted";
}

/** The first slot's position and context, which is what a value there is written by. */
function firstSlotOf(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): { position: string; context: MarkupContext }
{
    const slot = compile(strings, context).find((operation) => operation.kind === "slot");

    if (slot === undefined || slot.kind !== "slot")
    {
        throw new Error("The template was expected to compile to a slot step.");
    }

    return { position: slot.position, context: slot.context };
}

function enclosedBy(name: string, namespace: ElementNamespace, integrationPoint: IntegrationPoint): MarkupContext
{
    return { enclosingElement: { name: name, namespace: namespace, integrationPoint: integrationPoint }, insideNoscript: false };
}

const IN_SVG_GROUP = enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None);
const IN_SVG_TITLE = enclosedBy("title", ElementNamespace.Svg, IntegrationPoint.Html);
const IN_HTML_PARAGRAPH_IN_FOREIGN_OBJECT = enclosedBy("p", ElementNamespace.Html, IntegrationPoint.None);

describe("TemplateCompiler inside SVG and MathML", () =>
{
    describe("the place a value between tags is recorded as sitting in", () =>
    {
        test.each([
            ["an SVG group", text`<svg><g>${0}</g></svg>`, IN_SVG_GROUP],
            ["an SVG title, an HTML integration point", text`<svg><title>${0}</title></svg>`, IN_SVG_TITLE],
            ["a paragraph inside an SVG foreignObject, which is HTML", text`<svg><foreignObject><p>${0}</p></foreignObject></svg>`, IN_HTML_PARAGRAPH_IN_FOREIGN_OBJECT],
            ["a MathML mi, a text integration point", text`<math><mi>${0}</mi></math>`, enclosedBy("mi", ElementNamespace.MathMl, IntegrationPoint.MathMlText)],
            ["an annotation-xml whose encoding is HTML, compared without case", text`<math><annotation-xml encoding="TEXT/HTML">${0}</annotation-xml></math>`, enclosedBy("annotation-xml", ElementNamespace.MathMl, IntegrationPoint.Html)],
            ["an annotation-xml whose encoding is XHTML", text`<math><annotation-xml encoding="application/xhtml+xml">${0}</annotation-xml></math>`, enclosedBy("annotation-xml", ElementNamespace.MathMl, IntegrationPoint.Html)],
            ["an annotation-xml whose encoding has a space after it, which is not HTML", text`<math><annotation-xml encoding="text/html ">${0}</annotation-xml></math>`, enclosedBy("annotation-xml", ElementNamespace.MathMl, IntegrationPoint.None)],
            ["an annotation-xml with no encoding", text`<math><annotation-xml>${0}</annotation-xml></math>`, enclosedBy("annotation-xml", ElementNamespace.MathMl, IntegrationPoint.None)],
            ["an mglyph inside an mi, which stays MathML", text`<math><mi><mglyph>${0}</mglyph></mi></math>`, enclosedBy("mglyph", ElementNamespace.MathMl, IntegrationPoint.None)],
            ["an svg inside an annotation-xml, which is read by HTML's rules", text`<math><annotation-xml><svg>${0}</svg></annotation-xml></math>`, enclosedBy("svg", ElementNamespace.Svg, IntegrationPoint.None)],
            ["a font with no attributes, which stays SVG", text`<svg><font>${0}</font></svg>`, enclosedBy("font", ElementNamespace.Svg, IntegrationPoint.None)],
            ["an svg after a self-closed path, which was never opened", text`<svg><path d="M0"/>${0}</svg>`, enclosedBy("svg", ElementNamespace.Svg, IntegrationPoint.None)],
            ["an svg after its style has closed", text`<svg><style></style>${0}</svg>`, enclosedBy("svg", ElementNamespace.Svg, IntegrationPoint.None)],
        ])("%s", (_label, strings, context) =>
        {
            expect(firstSlotOf(strings)).toEqual({ position: "text", context: context });
        });

        test.each([
            ["after the svg has closed", text`<svg><g><circle></svg>${0}`],
            ["after a self-closed svg, which opens nothing", text`<svg/>${0}`],
            ["after a paragraph, which leaves SVG", text`<svg><p>${0}</p>`],
            ["after a font with a colour, which leaves SVG", text`<svg><font color="red">${0}</font>`],
            ["after a </p>, which leaves SVG", text`<svg><g></p>${0}</svg>`],
            ["after a </br> directly inside math, which leaves MathML", text`<math></br>${0}`],
        ])("a page's own level %s", (_label, strings) =>
        {
            expect(firstSlotOf(strings).context).toEqual(MarkupContexts.PAGE);
        });

        test("a value in an attribute inside an SVG style is an attribute's value, since the style's content is markup", () =>
        {
            expect(firstSlotOf(text`<svg><style><g title="${0}"></g></style></svg>`).position).toBe("attribute-value");
        });

        test("a </br> inside an mi is read as a <br> there, and the walk stays inside the mi", () =>
        {
            expect(firstSlotOf(text`<math><mi></br>${0}</mi></math>`).context).toEqual(enclosedBy("mi", ElementNamespace.MathMl, IntegrationPoint.MathMlText));
        });

        test.each([
            ["a title inside a MathML mi, which is HTML", text`<math><mi><title>${0}</title></mi></math>`],
            ["a textarea inside an SVG desc", text`<svg><desc><textarea>${0}</textarea></desc></svg>`],
        ])("text with no tags inside %s, as in HTML", (_label, strings) =>
        {
            expect(firstSlotOf(strings).position).toBe("plain-text");
        });
    });

    describe("what a browser reads as HTML inside them is refused as it is in HTML", () =>
    {
        test.each([
            ["a style inside an SVG title", text`<svg><title><style>${0}</style></title></svg>`, TemplatePositionReason.InsideStyle],
            ["a script inside a foreignObject", text`<svg><foreignObject><script>${0}</script></foreignObject></svg>`, TemplatePositionReason.InsideScript],
            ["a style after a paragraph leaves SVG", text`<svg><p><style>${0}</style></p>`, TemplatePositionReason.InsideStyle],
            ["an xmp inside a MathML mtext", text`<math><mtext><xmp>${0}</xmp></mtext></math>`, TemplatePositionReason.InsideRawTextElement],
            ["a style after the svg has closed", text`<svg><g></g></svg><style>${0}</style>`, TemplatePositionReason.InsideStyle],
        ])("%s", (_label, strings, reason) =>
        {
            expect(reasonRefused(strings)).toBe(reason);
        });

        test("an SVG script gets a nonce, as an HTML one does", () =>
        {
            expect(compile(text`<svg><script>1</script></svg>`).map((operation) => operation.kind)).toContain("nonce");
        });
    });

    describe("end tags inside them", () =>
    {
        test.each([
            ["an svg closing the elements left open inside it", text`<svg><g><circle></svg><p>${0}</p>`],
            ["list items whose end tags the browser implies", text`<svg><foreignObject><ul><li>a<li>b</ul></foreignObject></svg><p>${0}</p>`],
            ["a paragraph and a void element closed in order", text`<svg><foreignObject><p>a</p><br><img src="/a.png"></foreignObject></svg><p>${0}</p>`],
            ["a self-closed element, which is never kept open", text`<svg><g/><circle/></svg><p>${0}</p>`],
            ["an svg nested inside a foreignObject", text`<svg><foreignObject><svg><g></g></svg></foreignObject></svg><p>${0}</p>`],
            ["a math inside a foreignObject, which is HTML", text`<svg><foreignObject><math><mi>a</mi></math></foreignObject></svg><p>${0}</p>`],
            ["an svg inside a MathML mi, which is HTML", text`<math><mi><svg></svg></mi></math><p>${0}</p>`],
        ])("are followed: %s", (_label, strings) =>
        {
            expect(reasonRefused(strings)).toBe("accepted");
        });

        test.each([
            ["an end tag for an element never opened", text`<svg><g></x></g></svg>`],
            ["an HTML end tag that would close the svg", text`<div><svg></div>`],
            ["a foreignObject's end tag while a div inside it is open, which a browser ignores", text`<svg><foreignObject><div></foreignObject></svg>`],
            ["an end tag past an element whose end tag is not implied", text`<svg><foreignObject><div><span></div></foreignObject></svg>`],
            ["a </p> that would close a paragraph past a span", text`<svg><foreignObject><p><span></p></foreignObject></svg>`],
            ["an svg's end tag while HTML inside its foreignObject is open, which a browser ignores", text`<svg><foreignObject><p><span></svg>`],
            // A browser's walk for the group stops at the div, and the tag is
            // ignored; walking on to the outer group would close the SVG.
            ["an end tag for an SVG element below HTML inside a foreignObject", text`<svg><g><foreignObject><div><svg><circle></g>`],
        ])("are refused when the walk cannot tell what they close: %s", (_label, strings) =>
        {
            expect(reasonRefused(strings)).toBe(TemplatePositionReason.UnfollowableEndTag);
        });
    });

    describe("a template compiled for a place inside them", () =>
    {
        test.each([
            ["a shape with a value in an attribute, in an SVG group", text`<circle r="${0}"/>`, IN_SVG_GROUP],
            ["an SVG title, in an SVG group", text`<title>${0}</title>`, IN_SVG_GROUP],
            ["a paragraph, in an SVG title, which reads HTML", text`<p>${0}</p>`, IN_SVG_TITLE],
            ["a bold run, in an HTML paragraph inside a foreignObject", text`<b>${0}</b>`, IN_HTML_PARAGRAPH_IN_FOREIGN_OBJECT],
            ["an svg of its own, in an SVG title", text`<svg><g>${0}</g></svg>`, IN_SVG_TITLE],
        ])("accepts %s", (_label, strings, context) =>
        {
            expect(reasonRefused(strings, context)).toBe("accepted");
        });

        test("records the place of its own values from the place it was compiled for", () =>
        {
            expect(firstSlotOf(text`<text>${0}</text>`, IN_SVG_GROUP).context).toEqual(enclosedBy("text", ElementNamespace.Svg, IntegrationPoint.None));
            expect(firstSlotOf(text`${0}`, IN_SVG_GROUP).context).toEqual(IN_SVG_GROUP);
        });

        test.each([
            ["a paragraph in an SVG group, which would close the group", text`<p>${0}</p>`, IN_SVG_GROUP, TemplatePositionReason.LeavesEnclosingForeignContent],
            ["the group's own end tag", text`</g>`, IN_SVG_GROUP, TemplatePositionReason.UnfollowableEndTag],
            ["the title's own end tag, in an SVG title", text`</title>`, IN_SVG_TITLE, TemplatePositionReason.UnfollowableEndTag],
            ["the paragraph's own end tag, in an HTML paragraph", text`</p>`, IN_HTML_PARAGRAPH_IN_FOREIGN_OBJECT, TemplatePositionReason.UnfollowableEndTag],
            ["a div's end tag it never opened, in an HTML paragraph", text`</div>`, IN_HTML_PARAGRAPH_IN_FOREIGN_OBJECT, TemplatePositionReason.UnfollowableEndTag],
            ["a group left open, in an SVG group", text`<g>${0}`, IN_SVG_GROUP, TemplatePositionReason.UnclosedElement],
            ["a style, which is SVG's and applies as CSS, in an SVG group", text`<style>${0}</style>`, IN_SVG_GROUP, TemplatePositionReason.InsideStyle],
            ["a style, which is HTML's, in an SVG title", text`<style>${0}</style>`, IN_SVG_TITLE, TemplatePositionReason.InsideStyle],
            ["a CDATA section, which SVG reads, in an SVG group", text`<![CDATA[ ${0} ]]>`, IN_SVG_GROUP, TemplatePositionReason.InsideCdata],
        ])("refuses %s", (_label, strings, context, reason) =>
        {
            expect(reasonRefused(strings, context)).toBe(reason);
        });

        test("reads a CDATA section's text as a comment in HTML inside a foreignObject, where a browser does", () =>
        {
            expect(firstSlotOf(text`<![CDATA[ > ${0} ]]>`, IN_HTML_PARAGRAPH_IN_FOREIGN_OBJECT).position).toBe("text");
        });
    });
});
