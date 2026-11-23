import { describe, expect, test } from "bun:test";

import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { TagContent } from "@voltis/modules/View/Enums/TagContent";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { OpenElementTracker } from "@voltis/modules/View/Rendering/OpenElementTracker";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";
import type { TagAttributeRecord } from "@voltis/modules/View/Types/TagAttributeRecord";

/**
 * The tracker is the part of the template compiler that knows the HTML
 * standard's rules for SVG and MathML: which tags leave them, where tags
 * are read as HTML again, and which end tags it can follow. Each list it
 * holds is pinned here name by name, since a name missing from one is a
 * place the compiler would read differently from a browser.
 */

const NO_ATTRIBUTES: ReadonlyMap<string, TagAttributeRecord> = new Map();

function attributesOf(attributes: Record<string, string>): ReadonlyMap<string, TagAttributeRecord>
{
    return new Map(Object.entries(attributes).map(([name, value]) => [name, { valueText: value, holdsValue: false, nearbyText: "" }]));
}

/** A tracker inside an `<svg>` the walk has just read. */
function insideSvg(): OpenElementTracker
{
    const tracker = new OpenElementTracker(MarkupContexts.PAGE);

    tracker.startTag("svg", NO_ATTRIBUTES, false);

    return tracker;
}

function enclosedBy(name: string, namespace: ElementNamespace, integrationPoint: IntegrationPoint): MarkupContext
{
    return { enclosingElement: { name: name, namespace: namespace, integrationPoint: integrationPoint }, insideNoscript: false };
}

const HTML_TAGS_LEAVING_FOREIGN_CONTENT = [
    "b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em", "embed",
    "h1", "h2", "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li", "listing", "menu", "meta", "nobr",
    "ol", "p", "pre", "ruby", "s", "small", "span", "strong", "strike", "sub", "sup", "table", "tt", "u",
    "ul", "var",
];

describe("OpenElementTracker", () =>
{
    describe("a start tag at a page's own level", () =>
    {
        test.each([
            ["script", TagContent.RawText],
            ["style", TagContent.RawText],
            ["xmp", TagContent.RawText],
            ["iframe", TagContent.RawText],
            ["noembed", TagContent.RawText],
            ["noframes", TagContent.RawText],
            ["title", TagContent.EscapableText],
            ["textarea", TagContent.EscapableText],
            ["p", TagContent.Markup],
            ["listing", TagContent.Markup],
            ["noscript", TagContent.Markup],
        ])("<%s> has its content read as %s", (name, content) =>
        {
            const outcome = new OpenElementTracker(MarkupContexts.PAGE).startTag(name, NO_ATTRIBUTES, false);

            expect(outcome).toEqual({ outcome: "read", content: content, opensNoscript: name === "noscript" });
        });

        test("a <plaintext> is refused, since everything after it is text", () =>
        {
            expect(new OpenElementTracker(MarkupContexts.PAGE).startTag("plaintext", NO_ATTRIBUTES, false))
                .toEqual({ outcome: "refused", reason: TemplatePositionReason.PlaintextElement });
        });

        test("nothing is kept open outside SVG and MathML, and an HTML end tag there is always followed", () =>
        {
            const tracker = new OpenElementTracker(MarkupContexts.PAGE);

            tracker.startTag("div", NO_ATTRIBUTES, false);

            expect(tracker.hasClosedEveryElementOpened()).toBe(true);
            expect(tracker.endTag("span")).toEqual({ outcome: "followed" });
            expect(tracker.allowsCdata()).toBe(false);
        });

        test("an <svg> or a <math> ended with /> opens nothing", () =>
        {
            const tracker = new OpenElementTracker(MarkupContexts.PAGE);

            tracker.startTag("svg", NO_ATTRIBUTES, true);
            tracker.startTag("math", NO_ATTRIBUTES, true);

            expect(tracker.hasClosedEveryElementOpened()).toBe(true);
        });
    });

    describe("inside SVG", () =>
    {
        test.each(["script", "style", "title", "textarea", "xmp", "iframe", "noscript", "plaintext"])(
            "a <%s> is an SVG element whose content is markup",
            (name) =>
            {
                expect(insideSvg().startTag(name, NO_ATTRIBUTES, false)).toEqual({ outcome: "read", content: TagContent.Markup, opensNoscript: false });
            }
        );

        test.each(HTML_TAGS_LEAVING_FOREIGN_CONTENT)("a <%s> leaves SVG, back to a page's own level", (name) =>
        {
            const tracker = insideSvg();

            tracker.startTag("g", NO_ATTRIBUTES, false);
            tracker.startTag(name, NO_ATTRIBUTES, false);

            expect(tracker.contextHere(false)).toEqual(MarkupContexts.PAGE);
            expect(tracker.hasClosedEveryElementOpened()).toBe(true);
        });

        test.each(["color", "face", "size"])("a <font> with a %s attribute leaves SVG", (attributeName) =>
        {
            const tracker = insideSvg();

            tracker.startTag("font", attributesOf({ [attributeName]: "x" }), false);

            expect(tracker.contextHere(false)).toEqual(MarkupContexts.PAGE);
        });

        test("a <font> with only other attributes stays SVG", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("font", attributesOf({ class: "x" }), false);

            expect(tracker.contextHere(false)).toEqual(enclosedBy("font", ElementNamespace.Svg, IntegrationPoint.None));
        });

        test.each([
            ["foreignobject", IntegrationPoint.Html],
            ["desc", IntegrationPoint.Html],
            ["title", IntegrationPoint.Html],
            ["text", IntegrationPoint.None],
            ["mi", IntegrationPoint.None],
        ])("a <%s> is an integration point of the kind %s", (name, integrationPoint) =>
        {
            const tracker = insideSvg();

            tracker.startTag(name, NO_ATTRIBUTES, false);

            expect(tracker.contextHere(false)).toEqual(enclosedBy(name, ElementNamespace.Svg, integrationPoint));
        });

        test("a CDATA section opens here, and in an HTML integration point, which is itself SVG", () =>
        {
            const tracker = insideSvg();

            expect(tracker.allowsCdata()).toBe(true);
            tracker.startTag("title", NO_ATTRIBUTES, false);
            expect(tracker.allowsCdata()).toBe(true);
            tracker.startTag("p", NO_ATTRIBUTES, false);
            expect(tracker.allowsCdata()).toBe(false);
        });

        test("a value inside an SVG script or style, at any depth, is reported as inside it", () =>
        {
            const tracker = insideSvg();

            expect(tracker.foreignScriptOrStyleAround()).toBe("neither");
            tracker.startTag("style", NO_ATTRIBUTES, false);
            tracker.startTag("g", NO_ATTRIBUTES, false);
            expect(tracker.foreignScriptOrStyleAround()).toBe("style");
            tracker.endTag("style");
            tracker.startTag("script", NO_ATTRIBUTES, false);
            expect(tracker.foreignScriptOrStyleAround()).toBe("script");
        });

        test("an HTML style inside an integration point is not one the tracker reports, since its content is raw text the compiler refuses", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("foreignobject", NO_ATTRIBUTES, false);

            expect(tracker.startTag("style", NO_ATTRIBUTES, false)).toEqual({ outcome: "read", content: TagContent.RawText, opensNoscript: false });
            expect(tracker.foreignScriptOrStyleAround()).toBe("neither");
        });

        test.each([
            ["a font", "font", true],
            ["an annotation-xml", "annotation-xml", true],
            ["a group", "g", false],
        ])("a set of attributes on %s decides how its content is read: %s", (_label, tagName, decides) =>
        {
            expect(insideSvg().attributeSetDecidesReading(tagName)).toBe(decides);
        });

        test("a set of attributes on a font in HTML, or in an integration point, decides nothing", () =>
        {
            const tracker = insideSvg();

            expect(new OpenElementTracker(MarkupContexts.PAGE).attributeSetDecidesReading("font")).toBe(false);
            tracker.startTag("desc", NO_ATTRIBUTES, false);
            expect(tracker.attributeSetDecidesReading("font")).toBe(false);
        });
    });

    describe("inside MathML", () =>
    {
        function insideMath(): OpenElementTracker
        {
            const tracker = new OpenElementTracker(MarkupContexts.PAGE);

            tracker.startTag("math", NO_ATTRIBUTES, false);

            return tracker;
        }

        test.each(["mi", "mo", "mn", "ms", "mtext"])("a <%s> is a text integration point, inside which tags are HTML", (name) =>
        {
            const tracker = insideMath();

            tracker.startTag(name, NO_ATTRIBUTES, false);

            expect(tracker.contextHere(false)).toEqual(enclosedBy(name, ElementNamespace.MathMl, IntegrationPoint.MathMlText));
            expect(tracker.startTag("style", NO_ATTRIBUTES, false)).toEqual({ outcome: "read", content: TagContent.RawText, opensNoscript: false });
        });

        test.each(["mglyph", "malignmark"])("a <%s> inside an mi stays MathML", (name) =>
        {
            const tracker = insideMath();

            tracker.startTag("mi", NO_ATTRIBUTES, false);
            tracker.startTag(name, NO_ATTRIBUTES, false);

            expect(tracker.contextHere(false)).toEqual(enclosedBy(name, ElementNamespace.MathMl, IntegrationPoint.None));
        });

        test.each([
            ["text/html", IntegrationPoint.Html],
            ["Application/XHTML+XML", IntegrationPoint.Html],
            ["text/html;charset=utf-8", IntegrationPoint.None],
            ["image/svg+xml", IntegrationPoint.None],
        ])("an annotation-xml with the encoding %j is an integration point of the kind %s", (encoding, integrationPoint) =>
        {
            const tracker = insideMath();

            tracker.startTag("annotation-xml", attributesOf({ encoding: encoding }), false);

            expect(tracker.contextHere(false)).toEqual(enclosedBy("annotation-xml", ElementNamespace.MathMl, integrationPoint));
        });

        test("an svg directly inside an annotation-xml is SVG, and any other tag there is MathML", () =>
        {
            const tracker = insideMath();

            tracker.startTag("annotation-xml", NO_ATTRIBUTES, false);
            tracker.startTag("svg", NO_ATTRIBUTES, false);
            expect(tracker.contextHere(false)).toEqual(enclosedBy("svg", ElementNamespace.Svg, IntegrationPoint.None));
            tracker.endTag("svg");
            tracker.startTag("g", NO_ATTRIBUTES, false);
            expect(tracker.contextHere(false)).toEqual(enclosedBy("g", ElementNamespace.MathMl, IntegrationPoint.None));
        });
    });

    describe("end tags", () =>
    {
        test("close the nearest SVG element of their name, and everything opened after it", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("g", NO_ATTRIBUTES, false);
            tracker.startTag("circle", NO_ATTRIBUTES, false);

            expect(tracker.endTag("g")).toEqual({ outcome: "followed" });
            expect(tracker.contextHere(false)).toEqual(enclosedBy("svg", ElementNamespace.Svg, IntegrationPoint.None));
        });

        test.each(["area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "image", "img", "input", "keygen", "link", "meta", "param", "source", "track", "wbr"])(
            "a <%s> inside a foreignObject is never kept open",
            (name) =>
            {
                const tracker = insideSvg();

                tracker.startTag("foreignobject", NO_ATTRIBUTES, false);
                tracker.startTag(name, NO_ATTRIBUTES, false);

                expect(tracker.endTag("foreignobject")).toEqual({ outcome: "followed" });
            }
        );

        test.each(["dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc"])(
            "a <%s> left open is closed by the end tag of the element around it",
            (name) =>
            {
                const tracker = insideSvg();

                tracker.startTag("foreignobject", NO_ATTRIBUTES, false);
                tracker.startTag("div", NO_ATTRIBUTES, false);
                tracker.startTag(name, NO_ATTRIBUTES, false);

                expect(tracker.endTag("div")).toEqual({ outcome: "followed" });
                expect(tracker.endTag("foreignobject")).toEqual({ outcome: "followed" });
            }
        );

        test("a <span> left open is not, so the div's end tag is refused", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("foreignobject", NO_ATTRIBUTES, false);
            tracker.startTag("div", NO_ATTRIBUTES, false);
            tracker.startTag("span", NO_ATTRIBUTES, false);

            expect(tracker.endTag("div")).toEqual({ outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag });
        });

        test("a </p> with no paragraph open, inside HTML in SVG, is an empty paragraph and closes nothing", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("foreignobject", NO_ATTRIBUTES, false);
            tracker.startTag("div", NO_ATTRIBUTES, false);

            expect(tracker.endTag("p")).toEqual({ outcome: "followed" });
            expect(tracker.contextHere(false)).toEqual(enclosedBy("div", ElementNamespace.Html, IntegrationPoint.None));
        });

        test("a </br> inside HTML in SVG is a <br>, and closes nothing", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("foreignobject", NO_ATTRIBUTES, false);
            tracker.startTag("div", NO_ATTRIBUTES, false);

            expect(tracker.endTag("br")).toEqual({ outcome: "followed" });
            expect(tracker.contextHere(false)).toEqual(enclosedBy("div", ElementNamespace.Html, IntegrationPoint.None));
        });

        test("one whose element lies below HTML inside a foreignObject is refused, since a browser's walk stops at the HTML", () =>
        {
            const tracker = insideSvg();

            tracker.startTag("g", NO_ATTRIBUTES, false);
            tracker.startTag("foreignobject", NO_ATTRIBUTES, false);
            tracker.startTag("div", NO_ATTRIBUTES, false);
            tracker.startTag("svg", NO_ATTRIBUTES, false);
            tracker.startTag("circle", NO_ATTRIBUTES, false);

            expect(tracker.endTag("g")).toEqual({ outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag });
        });

        test("one that reaches past the outermost svg is refused, since it would close the page's own elements", () =>
        {
            expect(insideSvg().endTag("div")).toEqual({ outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag });
        });
    });

    describe("compiled for a place inside SVG", () =>
    {
        const IN_SVG_GROUP = enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None);

        test("begins with the enclosing element open and counts it as nothing the template opened", () =>
        {
            const tracker = new OpenElementTracker(IN_SVG_GROUP);

            expect(tracker.hasClosedEveryElementOpened()).toBe(true);
            expect(tracker.contextHere(false)).toEqual(IN_SVG_GROUP);
            tracker.startTag("text", NO_ATTRIBUTES, false);
            expect(tracker.hasClosedEveryElementOpened()).toBe(false);
        });

        test("refuses to close the enclosing element, or to leave SVG through it", () =>
        {
            expect(new OpenElementTracker(IN_SVG_GROUP).endTag("g")).toEqual({ outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag });
            expect(new OpenElementTracker(IN_SVG_GROUP).startTag("p", NO_ATTRIBUTES, false))
                .toEqual({ outcome: "refused", reason: TemplatePositionReason.LeavesEnclosingForeignContent });
            expect(new OpenElementTracker(IN_SVG_GROUP).endTag("p"))
                .toEqual({ outcome: "refused", reason: TemplatePositionReason.LeavesEnclosingForeignContent });
        });

        test("may leave SVG back to an enclosing integration point, which is where a browser stops", () =>
        {
            const tracker = new OpenElementTracker(enclosedBy("desc", ElementNamespace.Svg, IntegrationPoint.Html));

            tracker.startTag("svg", NO_ATTRIBUTES, false);
            tracker.startTag("g", NO_ATTRIBUTES, false);

            expect(tracker.startTag("p", NO_ATTRIBUTES, false)).toEqual({ outcome: "read", content: TagContent.Markup, opensNoscript: false });
            expect(tracker.endTag("p")).toEqual({ outcome: "followed" });
            expect(tracker.hasClosedEveryElementOpened()).toBe(true);
        });

        test("refuses a </p> that would close an enclosing HTML paragraph", () =>
        {
            const tracker = new OpenElementTracker(enclosedBy("p", ElementNamespace.Html, IntegrationPoint.None));

            expect(tracker.endTag("p")).toEqual({ outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag });
        });
    });
});
