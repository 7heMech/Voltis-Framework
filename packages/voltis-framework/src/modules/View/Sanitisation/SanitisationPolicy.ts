import { TemplatePositionReason } from "#voltis/modules/View/Enums/TemplatePositionReason";
import { InvalidSanitisationPolicyError } from "#voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { UnsafeAttributeNames } from "#voltis/modules/View/Escaping/UnsafeAttributeNames";
import type { SanitisationPolicyParts } from "#voltis/modules/View/Types/SanitisationPolicyParts";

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
 * Some of what an editor produces has methods of its own, because each
 * is safe, or wanted, only within a limit the method sets:
 *
 * - {@link allowImagesFrom} keeps an image only when it loads over
 *   `https` from a host the policy names, such as the bucket the
 *   application uploads its images to.
 * - {@link allowInlineImages} keeps a pasted image that carries its own
 *   picture as its address, when the picture is a PNG, JPEG, GIF, WebP or
 *   AVIF.
 * - {@link allowFramesFrom} keeps an embedded player, such as a video,
 *   when it loads over `https` from a host the policy names.
 *
 * Some things no policy can keep, because they run code or change what
 * the page is: scripts and styles, embedded objects, forms, SVG and
 * MathML, a frame from any host the policy has not named,
 * event-handler attributes, and the `style`, `srcset` and `srcdoc`
 * attributes. Asking for one throws `InvalidSanitisationPolicyError`
 * where the policy is built. Whatever a policy keeps, an address in an
 * attribute is kept only when it is `http`, `https`, `mailto`, `tel` or
 * a path within the site.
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

    // A whole host name, such as "www.youtube.com": labels of letters,
    // digits and "-" joined by dots. No scheme, port, path or wildcard, so
    // a frame is kept only from exactly the hosts written.
    private static readonly HOST_NAME_PATTERN: RegExp = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

    private static readonly FRAME_TAG: string = "iframe";

    /**
     * The attributes kept on a frame. `sandbox` is among them because the
     * sanitiser writes its own value there, whatever the HTML carried.
     */
    public static readonly FRAME_ATTRIBUTES: readonly string[] = [
        "src", "width", "height", "title", "allowfullscreen", "loading", "sandbox",
    ];

    // Tags no policy may keep: they run code, load a document or an
    // object, take a visitor's input, change how the rest of the page is
    // read, or are parsed by rules the sanitiser does not follow exactly.
    private static readonly FORBIDDEN_TAGS: ReadonlySet<string> = new Set<string>([
        // Code and style.
        "script", "style", "link", "meta", "base",
        // Old-style frames and embedded objects. An <iframe> is refused by
        // name too, and kept only through allowFramesFrom().
        "frame", "frameset", "object", "embed", "applet", "portal",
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

    /** Whether an image may carry its own picture as its address. */
    public readonly keepsInlineImages: boolean;

    /** The hosts an image may load from. Empty when any host may serve one. */
    public readonly imageHosts: ReadonlySet<string>;

    /** The hosts a frame may load from. Empty when no frame is kept. */
    public readonly frameHosts: ReadonlySet<string>;

    private constructor(parts: SanitisationPolicyParts)
    {
        this.allowedTags = parts.allowedTags;
        this.allowedAttributes = parts.allowedAttributes;
        this.allowedClasses = parts.allowedClasses;
        this.keepsInlineImages = parts.keepsInlineImages;
        this.imageHosts = parts.imageHosts;
        this.frameHosts = parts.frameHosts;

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

            SanitisationPolicy.standardPolicy = new SanitisationPolicy({
                allowedTags: new Set(SanitisationPolicy.STANDARD_TAGS),
                allowedAttributes: attributes,
                allowedClasses: new Map(),
                keepsInlineImages: false,
                imageHosts: new Set(),
                frameHosts: new Set(),
            });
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

        return this.with({ allowedTags: allowedTags });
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

        // A policy that keeps no image keeps no inline image, and one that
        // keeps no frame names no host.
        return this.with({
            allowedTags: allowedTags,
            allowedAttributes: allowedAttributes,
            allowedClasses: allowedClasses,
            keepsInlineImages: this.keepsInlineImages && allowedTags.has("img"),
            imageHosts: allowedTags.has("img") ? this.imageHosts : new Set(),
            frameHosts: allowedTags.has(SanitisationPolicy.FRAME_TAG) ? this.frameHosts : new Set(),
        });
    }

    /**
     * A policy that also keeps these attributes on one tag the policy
     * already keeps. Classes are kept with {@link allowClasses}, which
     * names the classes themselves.
     */
    public allowAttributes(tagName: string, attributeNames: readonly string[]): SanitisationPolicy
    {
        const lowerCaseTagName = this.requireKeptTag(tagName, "allowAttributes()");

        if (lowerCaseTagName === SanitisationPolicy.FRAME_TAG)
        {
            throw new InvalidSanitisationPolicyError(
                "a frame keeps a fixed set of attributes: its address, size, title, allowfullscreen and loading. " +
                "An attribute such as allow would hand the framed page abilities of this one."
            );
        }

        const attributesOfTag = new Set(this.allowedAttributes.get(lowerCaseTagName));

        for (const attributeName of attributeNames)
        {
            attributesOfTag.add(SanitisationPolicy.requireAllowableAttribute(attributeName));
        }

        const allowedAttributes = new Map(this.allowedAttributes);

        allowedAttributes.set(lowerCaseTagName, attributesOfTag);

        return this.with({ allowedAttributes: allowedAttributes });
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

        return this.with({ allowedClasses: allowedClasses });
    }

    /**
     * A policy that keeps an image only when it loads over `https` from
     * one of these hosts, such as the bucket the application uploads its
     * images to:
     *
     *   ```ts
     *   SanitisationPolicy.standard()
     *       .allowTags("img")
     *       .allowAttributes("img", ["src", "alt"])
     *       .allowImagesFrom("my-bucket.s3.eu-west-2.amazonaws.com")
     *   ```
     *
     * Without it, an image may load from any host, which lets whoever
     * wrote the HTML show a picture from any site, or count who reads
     * the page through one. With it, an image from any other host, or
     * over `http`, loses its address. An address within the site itself
     * (`/images/a.png`) is still kept, and so is an inline picture when
     * {@link allowInlineImages} is also called. Each host is written
     * whole, with no scheme, port, path or wildcard. The policy must
     * already keep `<img>` with its `src`.
     *
     * It governs `<img>` alone: the address of a video or an audio
     * element a policy keeps is checked only for its scheme.
     *
     * A page that sends a content security policy needs `img-src` to
     * allow the same hosts.
     */
    public allowImagesFrom(...hostNames: readonly string[]): SanitisationPolicy
    {
        this.requireKeptImageAddress("allowImagesFrom()");

        if (hostNames.length === 0)
        {
            throw new InvalidSanitisationPolicyError(
                "allowImagesFrom() needs at least one host to keep images from, as in " +
                "allowImagesFrom(\"my-bucket.s3.eu-west-2.amazonaws.com\")."
            );
        }

        const imageHosts = new Set(this.imageHosts);

        for (const hostName of hostNames)
        {
            imageHosts.add(SanitisationPolicy.requireHostName(hostName));
        }

        return this.with({ imageHosts: imageHosts });
    }

    /**
     * A policy that also keeps an image whose address is the picture
     * itself, which is what most editors write when an image is pasted
     * in: `<img src="data:image/png;base64,…">`.
     *
     * Only a PNG, JPEG, GIF, WebP or AVIF picture is kept this way. Any
     * other inline address on an image is removed, an SVG's among them,
     * since an SVG can hold script. The policy must already keep `<img>`
     * with its `src`.
     *
     * An inline picture is stored in full inside the HTML, so it makes
     * the HTML large. A page that sends a content security policy needs
     * `img-src` to allow `data:` for these images to show.
     */
    public allowInlineImages(): SanitisationPolicy
    {
        this.requireKeptImageAddress("allowInlineImages()");

        return this.with({ keepsInlineImages: true });
    }

    /**
     * A policy that also keeps a frame, such as an embedded video player,
     * when it loads over `https` from one of these hosts and from nowhere
     * else:
     *
     *   ```ts
     *   SanitisationPolicy.standard().allowFramesFrom("www.youtube.com", "player.vimeo.com")
     *   ```
     *
     * Each host is written whole, with no scheme, port, path or wildcard.
     * A frame from any other host is removed entirely. A kept frame keeps
     * only its address, size, title, `allowfullscreen` and `loading`, and
     * the sanitiser writes its own `sandbox` on it, so the framed page can
     * run its player but cannot move this page to another address.
     *
     * A page that sends a content security policy needs `frame-src` to
     * allow the same hosts.
     */
    public allowFramesFrom(...hostNames: readonly string[]): SanitisationPolicy
    {
        if (hostNames.length === 0)
        {
            throw new InvalidSanitisationPolicyError(
                "allowFramesFrom() needs at least one host to keep frames from, as in allowFramesFrom(\"www.youtube.com\")."
            );
        }

        const frameHosts = new Set(this.frameHosts);

        for (const hostName of hostNames)
        {
            frameHosts.add(SanitisationPolicy.requireHostName(hostName));
        }

        const allowedTags = new Set(this.allowedTags);
        const allowedAttributes = new Map(this.allowedAttributes);

        allowedTags.add(SanitisationPolicy.FRAME_TAG);
        allowedAttributes.set(SanitisationPolicy.FRAME_TAG, new Set(SanitisationPolicy.FRAME_ATTRIBUTES));

        return this.with({ allowedTags: allowedTags, allowedAttributes: allowedAttributes, frameHosts: frameHosts });
    }

    /** A new policy: this one, with the parts given in place of its own. */
    private with(changedParts: Partial<SanitisationPolicyParts>): SanitisationPolicy
    {
        return new SanitisationPolicy({
            allowedTags: changedParts.allowedTags ?? this.allowedTags,
            allowedAttributes: changedParts.allowedAttributes ?? this.allowedAttributes,
            allowedClasses: changedParts.allowedClasses ?? this.allowedClasses,
            keepsInlineImages: changedParts.keepsInlineImages ?? this.keepsInlineImages,
            imageHosts: changedParts.imageHosts ?? this.imageHosts,
            frameHosts: changedParts.frameHosts ?? this.frameHosts,
        });
    }

    private requireKeptImageAddress(methodName: string): void
    {
        if (this.allowedTags.has("img") === false || this.allowedAttributes.get("img")?.has("src") !== true)
        {
            throw new InvalidSanitisationPolicyError(
                `${methodName} needs the policy to keep images and their address first: ` +
                "allowTags(\"img\") and allowAttributes(\"img\", [\"src\", \"alt\"])."
            );
        }
    }

    private static requireHostName(hostName: string): string
    {
        const lowerCaseHostName = typeof hostName === "string" ? hostName.toLowerCase() : "";

        if (SanitisationPolicy.HOST_NAME_PATTERN.test(lowerCaseHostName) === false)
        {
            throw new InvalidSanitisationPolicyError(
                `${JSON.stringify(hostName)} is not a host name. Write the whole host and nothing else, as in ` +
                "\"www.youtube.com\": no scheme, port, path or wildcard."
            );
        }

        return lowerCaseHostName;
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

        if (lowerCaseTagName === SanitisationPolicy.FRAME_TAG)
        {
            throw new InvalidSanitisationPolicyError(
                "a frame is kept only from hosts the policy names. Use allowFramesFrom(\"www.youtube.com\") in place of " +
                "allowTags(\"iframe\")."
            );
        }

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
