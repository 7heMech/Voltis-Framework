import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { InvalidSanitisationPolicyError } from "@voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { UnsafeAttributeNames } from "@voltis/modules/View/Escaping/UnsafeAttributeNames";

/**
 * What the sanitiser keeps when it cleans HTML a visitor wrote: which
 * tags, which attributes on each, and which classes.
 *
 * `sanitise()` with no policy uses {@link SanitisationPolicy.standard}:
 * text formatting, paragraphs, headings, lists, quotes, code, tables and
 * links. An application whose editor produces more starts from that and
 * says what else to keep:
 *
 *   ```ts
 *   export const articlePolicy = SanitisationPolicy.standard()
 *       .allowTags("img", "figure", "figcaption")
 *       .allowAttributes("img", ["src", "alt", "width", "height"])
 *       .allowClasses("code", ["language-*"]);
 *   ```
 *
 * and hands it over where the HTML is cleaned: `this.sanitise(body,
 * articlePolicy)` in a view, or `sanitiser.sanitise(body, articlePolicy)`
 * on an injected `HtmlSanitiser`.
 *
 * A policy never changes: every method returns a new one, so a policy
 * built once at the top of a file is safe to share.
 *
 * Some things no policy can keep, because they run code or change what
 * the page is: scripts and styles, frames and embedded objects, forms,
 * SVG and MathML, event-handler attributes, and the `style`, `srcset`
 * and `srcdoc` attributes. Asking for one throws
 * `InvalidSanitisationPolicyError` where the policy is built. Whatever a
 * policy keeps, an address in an attribute is kept only when it is
 * `http`, `https`, `mailto`, `tel` or a path within the site.
 */
export class SanitisationPolicy
{
    public static readonly displayName: string = "SanitisationPolicy";

    // A registry symbol, so a policy made by one copy of this module is
    // recognised by another, where `instanceof` would not hold.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.sanitisationPolicy");

    private static readonly TAG_NAME_PATTERN: RegExp = /^[a-z][a-z0-9-]*$/;

    private static readonly ATTRIBUTE_NAME_PATTERN: RegExp = /^[a-z_][a-z0-9_.:-]*$/;

    // A class name, where "*" stands for any run of characters, so
    // "language-*" keeps every class an editor's code blocks use.
    private static readonly CLASS_NAME_PATTERN: RegExp = /^[a-zA-Z0-9_*-]+$/;

    // Tags no policy may keep: they run code, load a document or an
    // object, take a visitor's input, change how the rest of the page is
    // read, or are parsed by rules the sanitiser does not follow exactly.
    private static readonly FORBIDDEN_TAGS: ReadonlySet<string> = new Set<string>([
        // Code and style.
        "script", "style", "link", "meta", "base",
        // Frames and embedded objects.
        "iframe", "frame", "frameset", "object", "embed", "applet", "portal",
        // Forms and their controls.
        "form", "input", "button", "select", "option", "optgroup", "textarea", "datalist", "output",
        // SVG and MathML, which hold script and are read by other rules.
        "svg", "math",
        // The page's own frame, and tags whose content is read as raw text.
        "html", "head", "body", "title", "template", "noscript", "xmp", "plaintext", "listing", "noembed", "noframes",
    ]);

    private static readonly STANDARD_TAGS: readonly string[] = [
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

    // Every attribute the standard policy keeps, by tag. A tag not named
    // here keeps none.
    private static readonly STANDARD_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
        a: ["href", "title"],
        abbr: ["title"],
        ol: ["start"],
        th: ["colspan", "rowspan", "scope"],
        td: ["colspan", "rowspan"],
    };

    private static standardPolicy: SanitisationPolicy | null = null;

    /** The tags kept. */
    public readonly allowedTags: ReadonlySet<string>;

    /** The attributes kept on each tag. A tag with no entry keeps none. */
    public readonly allowedAttributes: ReadonlyMap<string, ReadonlySet<string>>;

    /** The classes kept on each tag, each a name or a pattern with "*". */
    public readonly allowedClasses: ReadonlyMap<string, ReadonlySet<string>>;

    private constructor(
        allowedTags: ReadonlySet<string>,
        allowedAttributes: ReadonlyMap<string, ReadonlySet<string>>,
        allowedClasses: ReadonlyMap<string, ReadonlySet<string>>
    )
    {
        this.allowedTags = allowedTags;
        this.allowedAttributes = allowedAttributes;
        this.allowedClasses = allowedClasses;

        Object.defineProperty(this, SanitisationPolicy.BRAND, { value: true });
        Object.freeze(this);
    }

    /**
     * The policy `sanitise()` uses when it is given none: text formatting,
     * paragraphs, headings, lists, quotes, code, tables and links, with a
     * link's address and title and a table cell's span as the only
     * attributes.
     */
    public static standard(): SanitisationPolicy
    {
        if (SanitisationPolicy.standardPolicy === null)
        {
            const attributes = new Map<string, ReadonlySet<string>>();

            for (const [tagName, attributeNames] of Object.entries(SanitisationPolicy.STANDARD_ATTRIBUTES))
            {
                attributes.set(tagName, new Set(attributeNames));
            }

            SanitisationPolicy.standardPolicy = new SanitisationPolicy(
                new Set(SanitisationPolicy.STANDARD_TAGS),
                attributes,
                new Map()
            );
        }

        return SanitisationPolicy.standardPolicy;
    }

    public static isSanitisationPolicy(candidate: unknown): candidate is SanitisationPolicy
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[SanitisationPolicy.BRAND] === true;
    }

    /** A policy that also keeps these tags, with no attributes on them yet. */
    public allowTags(...tagNames: readonly string[]): SanitisationPolicy
    {
        const allowedTags = new Set(this.allowedTags);

        for (const tagName of tagNames)
        {
            allowedTags.add(SanitisationPolicy.requireAllowableTag(tagName));
        }

        return new SanitisationPolicy(allowedTags, this.allowedAttributes, this.allowedClasses);
    }

    /**
     * A policy that no longer keeps these tags, nor any attribute or class
     * kept on them. The text inside such a tag is still kept.
     */
    public disallowTags(...tagNames: readonly string[]): SanitisationPolicy
    {
        const allowedTags = new Set(this.allowedTags);
        const allowedAttributes = new Map(this.allowedAttributes);
        const allowedClasses = new Map(this.allowedClasses);

        for (const tagName of tagNames)
        {
            const lowerCaseTagName = SanitisationPolicy.requireTagName(tagName);

            allowedTags.delete(lowerCaseTagName);
            allowedAttributes.delete(lowerCaseTagName);
            allowedClasses.delete(lowerCaseTagName);
        }

        return new SanitisationPolicy(allowedTags, allowedAttributes, allowedClasses);
    }

    /**
     * A policy that also keeps these attributes on one tag the policy
     * already keeps. Classes are kept with {@link allowClasses}, which
     * names the classes themselves.
     */
    public allowAttributes(tagName: string, attributeNames: readonly string[]): SanitisationPolicy
    {
        const lowerCaseTagName = this.requireKeptTag(tagName, "allowAttributes()");
        const attributesOfTag = new Set(this.allowedAttributes.get(lowerCaseTagName));

        for (const attributeName of attributeNames)
        {
            attributesOfTag.add(SanitisationPolicy.requireAllowableAttribute(attributeName));
        }

        const allowedAttributes = new Map(this.allowedAttributes);

        allowedAttributes.set(lowerCaseTagName, attributesOfTag);

        return new SanitisationPolicy(this.allowedTags, allowedAttributes, this.allowedClasses);
    }

    /**
     * A policy that also keeps these classes on one tag the policy already
     * keeps. A name may hold "*" for any run of characters: `"language-*"`
     * keeps `language-ts`, `language-sql` and the rest. Every other class
     * on the tag is removed.
     */
    public allowClasses(tagName: string, classNames: readonly string[]): SanitisationPolicy
    {
        const lowerCaseTagName = this.requireKeptTag(tagName, "allowClasses()");
        const classesOfTag = new Set(this.allowedClasses.get(lowerCaseTagName));

        for (const className of classNames)
        {
            if (typeof className !== "string" || SanitisationPolicy.CLASS_NAME_PATTERN.test(className) === false)
            {
                throw new InvalidSanitisationPolicyError(
                    `${JSON.stringify(className)} is not a class name. A class name holds letters, digits, "-" and "_", ` +
                    "and \"*\" for any run of characters."
                );
            }

            classesOfTag.add(className);
        }

        const allowedClasses = new Map(this.allowedClasses);

        allowedClasses.set(lowerCaseTagName, classesOfTag);

        return new SanitisationPolicy(this.allowedTags, this.allowedAttributes, allowedClasses);
    }

    private requireKeptTag(tagName: string, methodName: string): string
    {
        const lowerCaseTagName = SanitisationPolicy.requireTagName(tagName);

        if (this.allowedTags.has(lowerCaseTagName) === false)
        {
            throw new InvalidSanitisationPolicyError(
                `${methodName} names the tag <${lowerCaseTagName}>, which this policy does not keep. ` +
                `Keep the tag first, with allowTags("${lowerCaseTagName}").`
            );
        }

        return lowerCaseTagName;
    }

    private static requireAllowableTag(tagName: string): string
    {
        const lowerCaseTagName = SanitisationPolicy.requireTagName(tagName);

        if (SanitisationPolicy.FORBIDDEN_TAGS.has(lowerCaseTagName))
        {
            throw new InvalidSanitisationPolicyError(
                `no policy may keep the tag <${lowerCaseTagName}>: it runs code, loads something into the page, takes a ` +
                "visitor's input, or changes how the rest of the page is read."
            );
        }

        return lowerCaseTagName;
    }

    private static requireTagName(tagName: string): string
    {
        const lowerCaseTagName = typeof tagName === "string" ? tagName.toLowerCase() : "";

        if (SanitisationPolicy.TAG_NAME_PATTERN.test(lowerCaseTagName) === false)
        {
            throw new InvalidSanitisationPolicyError(
                `${JSON.stringify(tagName)} is not a tag name. Write the name alone, as in "img".`
            );
        }

        return lowerCaseTagName;
    }

    private static requireAllowableAttribute(attributeName: string): string
    {
        const lowerCaseAttributeName = typeof attributeName === "string" ? attributeName.toLowerCase() : "";

        if (SanitisationPolicy.ATTRIBUTE_NAME_PATTERN.test(lowerCaseAttributeName) === false)
        {
            throw new InvalidSanitisationPolicyError(
                `${JSON.stringify(attributeName)} is not an attribute name. Write the name alone, as in "alt".`
            );
        }

        if (lowerCaseAttributeName === "class")
        {
            throw new InvalidSanitisationPolicyError(
                "the class attribute is kept by naming the classes to keep, with allowClasses()."
            );
        }

        const unsafeReason = UnsafeAttributeNames.reasonFor(lowerCaseAttributeName);

        if (unsafeReason !== null)
        {
            throw new InvalidSanitisationPolicyError(
                `no policy may keep the attribute ${JSON.stringify(lowerCaseAttributeName)}: ` +
                SanitisationPolicy.explain(unsafeReason)
            );
        }

        return lowerCaseAttributeName;
    }

    private static explain(reason: TemplatePositionReason): string
    {
        if (reason === TemplatePositionReason.EventHandlerAttribute)
        {
            return "the browser runs an event-handler attribute as script.";
        }
        else if (reason === TemplatePositionReason.StyleAttribute)
        {
            return "the browser reads it as CSS, which can hide, cover or restyle the page. Keep named classes instead.";
        }
        else if (reason === TemplatePositionReason.SrcsetAttribute)
        {
            return "it holds several addresses, which are not checked one by one. Keep src instead.";
        }

        return "the browser reads its value as a page of HTML.";
    }
}
