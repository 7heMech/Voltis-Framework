import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { TagContent } from "@voltis/modules/View/Enums/TagContent";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import type { EndTagOutcome } from "@voltis/modules/View/Types/EndTagOutcome";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";
import type { OpenElement } from "@voltis/modules/View/Types/OpenElement";
import type { StartTagOutcome } from "@voltis/modules/View/Types/StartTagOutcome";
import type { TagAttributeRecord } from "@voltis/modules/View/Types/TagAttributeRecord";

/**
 * Follows the elements a template opens inside SVG and MathML, which a
 * browser reads by rules of their own, so the template compiler knows
 * how the text after each tag is read.
 *
 * In HTML, a `<style>`, a `<title>` or an `<xmp>` changes how the text
 * after it is read: as raw text, or as text with no tags. Inside `<svg>`
 * and `<math>` none of them does, and every tag is markup, until the
 * browser reads HTML again:
 *
 * - inside an integration point, where tags are read as HTML: an SVG
 *   `<foreignObject>`, `<desc>` or `<title>`, a MathML `<annotation-xml>`
 *   whose encoding is HTML, and MathML's `<mi>`, `<mo>`, `<mn>`, `<ms>`
 *   and `<mtext>`, as the HTML standard's tree construction rules say;
 * - at one of the HTML tags that a browser takes as leaving SVG and
 *   MathML, such as `<p>` or `<div>`, which closes every SVG and MathML
 *   element back to the nearest integration point or HTML element.
 *
 * At a page's own level, outside SVG and MathML, nothing is tracked: an
 * HTML end tag never changes how the text after it is read. Inside, each
 * element opened is kept until an end tag closes it. An end tag in SVG
 * or MathML closes the nearest open element of its name, with every SVG
 * or MathML element opened after it; one in HTML within them closes the
 * element opened last, or one below a run of elements whose end tags a
 * browser implies, such as `<li>` and `<p>`. Any other end tag is
 * refused, since a browser may close other elements for it, or ignore
 * it, and the walk could no longer tell how what follows is read.
 *
 * A template placed between tags inside SVG or MathML is compiled for
 * that place: the walk begins with the element it sits in, marked as the
 * enclosing one, which the template may not close or leave.
 */
export class OpenElementTracker
{
    public static readonly displayName: string = "OpenElementTracker";

    // The HTML tags a browser takes as leaving SVG and MathML when one
    // is met inside them, from the HTML standard's rules for foreign
    // content. A <font> leaves them too when it has one of the
    // attributes below.
    private static readonly TAGS_LEAVING_FOREIGN_CONTENT: ReadonlySet<string> = new Set<string>([
        "b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em", "embed",
        "h1", "h2", "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li", "listing", "menu", "meta", "nobr",
        "ol", "p", "pre", "ruby", "s", "small", "span", "strong", "strike", "sub", "sup", "table", "tt", "u",
        "ul", "var",
    ]);

    private static readonly FONT_ATTRIBUTES_LEAVING_FOREIGN_CONTENT: readonly string[] = ["color", "face", "size"];

    // HTML elements with no content and no end tag. They are never kept
    // open, whether or not their tag ends with "/>".
    private static readonly VOID_ELEMENTS: ReadonlySet<string> = new Set<string>([
        "area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "image", "img", "input",
        "keygen", "link", "meta", "param", "source", "track", "wbr",
    ]);

    // HTML elements whose end tag a browser implies when the end tag of
    // an element around them arrives.
    private static readonly IMPLIED_END_TAGS: ReadonlySet<string> = new Set<string>([
        "dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc",
    ]);

    // The HTML elements whose content is read as raw text, or as text
    // with no tags, up to their end tag.
    private static readonly RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set<string>([
        "script", "style", "xmp", "iframe", "noembed", "noframes",
    ]);

    private static readonly ESCAPABLE_TEXT_ELEMENTS: ReadonlySet<string> = new Set<string>(["title", "textarea"]);

    private static readonly SVG_HTML_INTEGRATION_POINTS: ReadonlySet<string> = new Set<string>([
        "foreignobject", "desc", "title",
    ]);

    private static readonly MATHML_TEXT_INTEGRATION_POINTS: ReadonlySet<string> = new Set<string>([
        "mi", "mo", "mn", "ms", "mtext",
    ]);

    private static readonly ANNOTATION_HTML_ENCODINGS: ReadonlySet<string> = new Set<string>([
        "text/html", "application/xhtml+xml",
    ]);

    // The elements, open from the outermost <svg> or <math> in, or from
    // the enclosing element of the place the template is compiled for.
    private readonly openElements: OpenElement[] = [];

    // How many elements the walk began with: one when the template is
    // compiled for a place inside SVG or MathML, and none otherwise.
    private readonly startingDepth: number;

    public constructor(context: MarkupContext)
    {
        if (context.enclosingElement !== null)
        {
            this.openElements.push({ ...context.enclosingElement, isEnclosing: true });
        }

        this.startingDepth = this.openElements.length;
    }

    /**
     * What a start tag means for the text after it. `attributes` holds
     * the tag's attributes by their names in lower case, and
     * `isSelfClosing` is whether the tag ended with "/>", which closes
     * an SVG or MathML element at once and changes nothing for HTML.
     */
    public startTag(
        name: string,
        attributes: ReadonlyMap<string, TagAttributeRecord>,
        isSelfClosing: boolean
    ): StartTagOutcome
    {
        const currentElement = this.openElements.at(-1);

        if (currentElement === undefined || this.readsStartTagAsHtml(currentElement, name))
        {
            return this.readHtmlStartTag(name, isSelfClosing);
        }

        if (this.leavesForeignContent(name, attributes))
        {
            const refusal = this.closeToHtml();

            if (refusal !== null)
            {
                return { outcome: "refused", reason: refusal };
            }

            return this.readHtmlStartTag(name, isSelfClosing);
        }

        // Read by SVG's or MathML's rules, a <math> inside SVG is an SVG
        // element named "math", and an <svg> inside MathML a MathML one.
        // Such markup never makes the MathML or SVG it looks like, and
        // HTML parsers differ in how they read what is inside it.
        if ((name === "math" && currentElement.namespace === ElementNamespace.Svg)
            || (name === "svg" && currentElement.namespace === ElementNamespace.MathMl))
        {
            return { outcome: "refused", reason: TemplatePositionReason.MisnestedSvgOrMath };
        }

        if (isSelfClosing === false)
        {
            this.openElements.push({
                name: name,
                namespace: currentElement.namespace,
                integrationPoint: this.integrationPointOf(currentElement.namespace, name, attributes),
                isEnclosing: false,
            });
        }

        return { outcome: "read", content: TagContent.Markup, opensNoscript: false };
    }

    /** Whether the walk could follow an end tag, closing what it closes. */
    public endTag(name: string): EndTagOutcome
    {
        const currentElement = this.openElements.at(-1);

        // At a page's own level an end tag closes HTML elements only,
        // which changes how nothing after it is read.
        if (currentElement === undefined)
        {
            return { outcome: "followed" };
        }

        if (currentElement.namespace === ElementNamespace.Html)
        {
            return this.followHtmlEndTag(name);
        }

        if (name === "p" || name === "br")
        {
            return this.followEndTagLeavingForeignContent(name);
        }

        return this.closeForeignElement(name);
    }

    /**
     * Whether a `<![CDATA[` here opens a CDATA section: only inside an
     * SVG or MathML element. Anywhere else it is a comment.
     */
    public allowsCdata(): boolean
    {
        const currentElement = this.openElements.at(-1);

        return currentElement !== undefined && currentElement.namespace !== ElementNamespace.Html;
    }

    /**
     * Whether the text here is inside an SVG or MathML `<script>`, which
     * runs its text, or `<style>`, which applies its text as CSS. Inside
     * SVG and MathML neither element's content is raw text, so the walk
     * reads it as markup and this says where it is.
     */
    public foreignScriptOrStyleAround(): "script" | "style" | "neither"
    {
        for (const element of this.openElements)
        {
            if (element.namespace !== ElementNamespace.Html && (element.name === "script" || element.name === "style"))
            {
                return element.name;
            }
        }

        return "neither";
    }

    /**
     * Whether a set of attributes written into the tag being read could
     * change how the tag's content is read: inside SVG or MathML, a
     * `<font>` given a colour, a face or a size is taken as leaving them,
     * and an `<annotation-xml>` given an HTML encoding reads its content
     * as HTML.
     */
    public attributeSetDecidesReading(tagName: string): boolean
    {
        const currentElement = this.openElements.at(-1);

        if (currentElement === undefined || this.readsStartTagAsHtml(currentElement, tagName))
        {
            return false;
        }

        return tagName === "font" || tagName === "annotation-xml";
    }

    /** The place a value between tags here sits in, for a template placed there. */
    public contextHere(insideNoscript: boolean): MarkupContext
    {
        const currentElement = this.openElements.at(-1);

        if (currentElement === undefined)
        {
            return { enclosingElement: null, insideNoscript: insideNoscript };
        }

        return {
            enclosingElement: {
                name: currentElement.name,
                namespace: currentElement.namespace,
                integrationPoint: currentElement.integrationPoint,
            },
            insideNoscript: insideNoscript,
        };
    }

    /** Whether every element the template opened inside SVG or MathML has been closed. */
    public hasClosedEveryElementOpened(): boolean
    {
        return this.openElements.length === this.startingDepth;
    }

    /**
     * Whether a start tag read with `currentElement` open is read by
     * HTML's rules: inside an HTML element, inside an HTML integration
     * point, inside a MathML text integration point unless it is an
     * `<mglyph>` or a `<malignmark>`, and an `<svg>` directly inside an
     * `<annotation-xml>`.
     */
    private readsStartTagAsHtml(currentElement: OpenElement, name: string): boolean
    {
        if (currentElement.namespace === ElementNamespace.Html || currentElement.integrationPoint === IntegrationPoint.Html)
        {
            return true;
        }

        if (currentElement.integrationPoint === IntegrationPoint.MathMlText)
        {
            return name !== "mglyph" && name !== "malignmark";
        }

        return currentElement.namespace === ElementNamespace.MathMl
            && currentElement.name === "annotation-xml"
            && name === "svg";
    }

    private readHtmlStartTag(name: string, isSelfClosing: boolean): StartTagOutcome
    {
        if (name === "plaintext")
        {
            return { outcome: "refused", reason: TemplatePositionReason.PlaintextElement };
        }

        if (name === "svg" || name === "math")
        {
            if (isSelfClosing === false)
            {
                this.openElements.push({
                    name: name,
                    namespace: name === "svg" ? ElementNamespace.Svg : ElementNamespace.MathMl,
                    integrationPoint: IntegrationPoint.None,
                    isEnclosing: false,
                });
            }

            return { outcome: "read", content: TagContent.Markup, opensNoscript: false };
        }

        // HTML elements are kept only inside SVG and MathML, where the
        // end tag of the integration point around them must find them
        // closed. A "/>" does not close an HTML element.
        if (this.openElements.length > 0 && OpenElementTracker.VOID_ELEMENTS.has(name) === false)
        {
            this.openElements.push({
                name: name,
                namespace: ElementNamespace.Html,
                integrationPoint: IntegrationPoint.None,
                isEnclosing: false,
            });
        }

        return { outcome: "read", content: OpenElementTracker.contentOfHtmlElement(name), opensNoscript: name === "noscript" };
    }

    private static contentOfHtmlElement(name: string): TagContent
    {
        if (OpenElementTracker.RAW_TEXT_ELEMENTS.has(name))
        {
            return TagContent.RawText;
        }

        if (OpenElementTracker.ESCAPABLE_TEXT_ELEMENTS.has(name))
        {
            return TagContent.EscapableText;
        }

        return TagContent.Markup;
    }

    private leavesForeignContent(name: string, attributes: ReadonlyMap<string, TagAttributeRecord>): boolean
    {
        if (OpenElementTracker.TAGS_LEAVING_FOREIGN_CONTENT.has(name))
        {
            return true;
        }

        return name === "font"
            && OpenElementTracker.FONT_ATTRIBUTES_LEAVING_FOREIGN_CONTENT.some((attributeName) => attributes.has(attributeName));
    }

    private integrationPointOf(
        namespace: ElementNamespace,
        name: string,
        attributes: ReadonlyMap<string, TagAttributeRecord>
    ): IntegrationPoint
    {
        if (namespace === ElementNamespace.Svg)
        {
            return OpenElementTracker.SVG_HTML_INTEGRATION_POINTS.has(name) ? IntegrationPoint.Html : IntegrationPoint.None;
        }

        if (OpenElementTracker.MATHML_TEXT_INTEGRATION_POINTS.has(name))
        {
            return IntegrationPoint.MathMlText;
        }

        // The encoding is compared as a browser compares it: exactly,
        // apart from the letters' case.
        const encoding = attributes.get("encoding")?.valueText.toLowerCase();

        if (name === "annotation-xml" && encoding !== undefined && OpenElementTracker.ANNOTATION_HTML_ENCODINGS.has(encoding))
        {
            return IntegrationPoint.Html;
        }

        return IntegrationPoint.None;
    }

    /**
     * Close SVG and MathML elements back to the nearest integration point
     * or HTML element, as a browser does at a tag that leaves them, or to
     * the page's own level when there is neither. Returns the reason for
     * a refusal when that would close the enclosing template's elements,
     * or `null` when it was followed.
     */
    private closeToHtml(): TemplatePositionReason | null
    {
        for (let currentElement = this.openElements.at(-1); currentElement !== undefined; currentElement = this.openElements.at(-1))
        {
            if (currentElement.namespace === ElementNamespace.Html || currentElement.integrationPoint !== IntegrationPoint.None)
            {
                return null;
            }

            if (currentElement.isEnclosing)
            {
                return TemplatePositionReason.LeavesEnclosingForeignContent;
            }

            this.openElements.pop();
        }

        return null;
    }

    /**
     * An HTML end tag inside SVG or MathML closes the element opened
     * last, or the first one below a run of elements whose end tags a
     * browser implies. Any other is refused: a browser would ignore it,
     * or close elements the walk cannot account for.
     */
    private closeHtmlElement(name: string): EndTagOutcome
    {
        for (let index = this.openElements.length - 1; index >= 0; index -= 1)
        {
            const element = this.openElements[index] as OpenElement;

            if (element.isEnclosing || element.namespace !== ElementNamespace.Html)
            {
                break;
            }

            if (element.name === name)
            {
                this.openElements.length = index;
                return { outcome: "followed" };
            }

            // Only an element whose end tag a browser implies may be
            // passed over on the way to the one the tag closes.
            if (OpenElementTracker.IMPLIED_END_TAGS.has(element.name) === false)
            {
                break;
            }
        }

        return { outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag };
    }

    /**
     * Whether an HTML element of this name is open inside the SVG or
     * MathML being read, the enclosing template's element included, so
     * that closing it there is refused rather than taken as closing
     * nothing.
     */
    private hasOpenHtmlElement(name: string): boolean
    {
        for (let index = this.openElements.length - 1; index >= 0; index -= 1)
        {
            const element = this.openElements[index] as OpenElement;

            if (element.namespace !== ElementNamespace.Html)
            {
                return false;
            }

            if (element.name === name)
            {
                return true;
            }

            if (element.isEnclosing)
            {
                return false;
            }
        }

        return false;
    }

    /**
     * A `</p>` or a `</br>` inside SVG or MathML is taken as leaving
     * them, as the HTML tags that do are, and is then read as HTML.
     */
    private followEndTagLeavingForeignContent(name: string): EndTagOutcome
    {
        const refusal = this.closeToHtml();

        if (refusal !== null)
        {
            return { outcome: "refused", reason: refusal };
        }

        return this.followHtmlEndTag(name);
    }

    /**
     * An end tag read by HTML's rules inside SVG or MathML. A `</br>` is
     * read as a `<br>`, and a `</p>` with no paragraph open as an empty
     * paragraph, so neither closes anything; every other end tag must
     * close an element the walk can account for.
     */
    private followHtmlEndTag(name: string): EndTagOutcome
    {
        if (name === "br" || (name === "p" && this.hasOpenHtmlElement("p") === false))
        {
            return { outcome: "followed" };
        }

        return this.closeHtmlElement(name);
    }

    /**
     * An end tag inside an SVG or MathML element closes the nearest open
     * element of its name, and every element opened after it, provided
     * that only SVG and MathML elements lie between. One that reaches an
     * HTML element first, or the enclosing template's element, or no
     * element of its name, is refused.
     */
    private closeForeignElement(name: string): EndTagOutcome
    {
        for (let index = this.openElements.length - 1; index >= 0; index -= 1)
        {
            const element = this.openElements[index] as OpenElement;

            if (element.isEnclosing || element.namespace === ElementNamespace.Html)
            {
                break;
            }

            if (element.name === name)
            {
                this.openElements.length = index;
                return { outcome: "followed" };
            }
        }

        return { outcome: "refused", reason: TemplatePositionReason.UnfollowableEndTag };
    }
}
