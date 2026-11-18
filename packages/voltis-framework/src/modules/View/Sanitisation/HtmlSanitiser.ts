import sanitizeHtml from "sanitize-html";
import { InvalidSanitiserInputError } from "@voltis/modules/View/Errors/InvalidSanitiserInputError";
import { TrustedHtml } from "@voltis/modules/View/TrustedHtml";

/**
 * Cleans HTML that someone outside the application wrote, such as a
 * comment or a profile written in a rich text editor, so it can be shown
 * as HTML:
 *
 *   ```ts
 *   html`<article>${ this.sanitise(this.props.comment.body) }</article>`
 *   ```
 *
 * A view reaches it through `this.sanitise()`. A service can inject it
 * too, to clean HTML once, when it is stored.
 *
 * What it keeps is one fixed list, written below: text formatting,
 * paragraphs, headings, lists, quotes, code, tables and links. Everything
 * else is removed. A tag that is not on the list is dropped and the text
 * inside it kept, except a script or a style block, whose content is
 * dropped with it. No tag keeps a `style`, a `class` or an event
 * attribute, and a link keeps its address only when that is `http`,
 * `https`, `mailto`, `tel` or a path within the site.
 *
 * This is the one file that imports the sanitising library, and nothing
 * the library names appears in what this class takes or returns.
 */
export class HtmlSanitiser
{
    public static readonly displayName: string = "HtmlSanitiser";

    private static readonly ALLOWED_TAGS: readonly string[] = [
        // Blocks of text.
        "p", "br", "hr", "blockquote", "pre",
        "h1", "h2", "h3", "h4", "h5", "h6",
        // Lists.
        "ul", "ol", "li", "dl", "dt", "dd",
        // Formatting inside text.
        "a", "abbr", "b", "cite", "code", "del", "em", "i", "ins", "kbd", "mark", "q", "s",
        "samp", "small", "strong", "sub", "sup", "u", "var",
        // Tables.
        "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
    ];

    // Every attribute kept, by tag. A tag not named here keeps none.
    private static readonly ALLOWED_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
        a: ["href", "title"],
        abbr: ["title"],
        ol: ["start"],
        th: ["colspan", "rowspan", "scope"],
        td: ["colspan", "rowspan"],
    };

    private static readonly ALLOWED_URL_SCHEMES: readonly string[] = ["http", "https", "mailto", "tel"];

    public sanitise(untrustedHtml: string): TrustedHtml
    {
        if (typeof untrustedHtml !== "string")
        {
            throw new InvalidSanitiserInputError(untrustedHtml === null ? "null" : typeof untrustedHtml);
        }

        const cleanHtml = sanitizeHtml(untrustedHtml, {
            allowedTags: [...HtmlSanitiser.ALLOWED_TAGS],
            allowedAttributes: Object.fromEntries(
                Object.entries(HtmlSanitiser.ALLOWED_ATTRIBUTES).map(([tagName, attributeNames]) => [tagName, [...attributeNames]])
            ),
            allowedSchemes: [...HtmlSanitiser.ALLOWED_URL_SCHEMES],
            // The library's own default for these attributes is the same;
            // it is written out so an upgrade cannot widen it.
            allowedSchemesAppliedToAttributes: ["href", "src", "cite"],
            allowedSchemesByTag: {},
            // "//other.example/path" would leave the site under whatever
            // scheme the page was loaded with.
            allowProtocolRelative: false,
            // A tag off the list is dropped and its text kept; the content
            // of the tags below is dropped with them.
            disallowedTagsMode: "discard",
            nonTextTags: ["script", "style", "textarea", "option", "noscript"],
            // No style attribute is kept, so there is nothing to parse.
            parseStyleAttributes: false,
            allowedClasses: {},
            allowedStyles: {},
        });

        return new TrustedHtml(cleanHtml);
    }
}
