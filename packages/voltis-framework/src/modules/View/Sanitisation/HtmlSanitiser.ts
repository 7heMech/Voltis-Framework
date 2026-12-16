import sanitizeHtml from "sanitize-html";
import { TrustedHtmlSource } from "#voltis/modules/View/Enums/TrustedHtmlSource";
import { InvalidSanitisationPolicyError } from "#voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { InvalidSanitiserInputError } from "#voltis/modules/View/Errors/InvalidSanitiserInputError";
import { UrlSchemeGuard } from "#voltis/modules/View/Escaping/UrlSchemeGuard";
import { SanitisationPolicy } from "#voltis/modules/View/Sanitisation/SanitisationPolicy";
import { TrustedHtml } from "#voltis/modules/View/TrustedHtml";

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
 * What it keeps is decided by a `SanitisationPolicy`. With none given it
 * uses the standard one: text formatting, paragraphs, headings, lists,
 * quotes, code, tables and links. Everything a policy does not keep is
 * removed: a tag is dropped and the text inside it kept, except a script
 * or a style block, whose content is dropped with it.
 *
 * Some rules hold under every policy, and are applied here: an address
 * in an attribute is kept only when it is `http`, `https`, `mailto`,
 * `tel` or a path within the site, and one that would leave the site
 * under the page's own scheme ("//other.example/") is removed. The two
 * things a policy can add to that are held to their own limits here
 * too: an inline image must be a PNG, JPEG, GIF, WebP or AVIF, and a
 * frame must load over `https` from a host the policy names, and is
 * given a `sandbox`. A policy that names image hosts has every image
 * from elsewhere lose its address.
 *
 * This is the one file that imports the sanitising library, and nothing
 * the library names appears in what this class takes or returns.
 */
export class HtmlSanitiser
{
    public static readonly displayName: string = "HtmlSanitiser";

    private static readonly ALLOWED_URL_SCHEMES: readonly string[] = ["http", "https", "mailto", "tel"];

    // What an image may load from when a policy keeps inline images: a
    // site, or the picture itself.
    private static readonly IMAGE_URL_SCHEMES: readonly string[] = ["http", "https", "data"];

    // The whole of an inline picture's address: one of the picture types
    // a browser only ever draws, in base64. An SVG is left out, since it
    // is a document that can hold script.
    private static readonly INLINE_PICTURE: RegExp = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/]+={0,2}$/i;

    // Written on every kept frame in place of whatever the HTML carried.
    // The framed page may run its own script and open a link in a new
    // tab, which a player needs. It is given no way to move this page to
    // another address or to submit a form.
    private static readonly FRAME_SANDBOX: string =
        "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation";

    // What the library is told for each policy, built the first time the
    // policy is used.
    private readonly libraryOptionsByPolicy: WeakMap<SanitisationPolicy, sanitizeHtml.IOptions> = new WeakMap();

    /**
     * Clean a string of HTML, keeping what `policy` keeps, or what the
     * standard policy keeps when none is given.
     */
    public sanitise(untrustedHtml: string, policy: SanitisationPolicy = SanitisationPolicy.standard()): TrustedHtml
    {
        if (typeof untrustedHtml !== "string")
        {
            throw new InvalidSanitiserInputError(untrustedHtml === null ? "null" : typeof untrustedHtml);
        }

        if (SanitisationPolicy.isSanitisationPolicy(policy) === false)
        {
            throw new InvalidSanitisationPolicyError(
                "sanitise() takes a policy built from SanitisationPolicy.standard(), and was given something else."
            );
        }

        return new TrustedHtml(sanitizeHtml(untrustedHtml, this.libraryOptionsFor(policy)), TrustedHtmlSource.Sanitised);
    }

    private libraryOptionsFor(policy: SanitisationPolicy): sanitizeHtml.IOptions
    {
        const knownOptions = this.libraryOptionsByPolicy.get(policy);

        if (knownOptions !== undefined)
        {
            return knownOptions;
        }

        const libraryOptions = HtmlSanitiser.translate(policy);

        this.libraryOptionsByPolicy.set(policy, libraryOptions);

        return libraryOptions;
    }

    /**
     * Put a policy into the library's own options. Every option that could
     * let more through than the policy says is set here, so a default the
     * library changes in a later version cannot widen what is kept.
     */
    private static translate(policy: SanitisationPolicy): sanitizeHtml.IOptions
    {
        const allowedAttributes: Record<string, string[]> = {};
        const allowedClasses: Record<string, string[]> = {};

        for (const [tagName, attributeNames] of policy.allowedAttributes)
        {
            allowedAttributes[tagName] = [...attributeNames];
        }

        for (const [tagName, classNames] of policy.allowedClasses)
        {
            allowedClasses[tagName] = [...classNames];
        }

        const schemesByTag: Record<string, string[]> = {};
        const transformTags: Record<string, sanitizeHtml.Transformer> = {};

        if (policy.keepsInlineImages)
        {
            schemesByTag["img"] = [...HtmlSanitiser.IMAGE_URL_SCHEMES];
        }

        if (policy.keepsInlineImages || policy.imageHosts.size > 0)
        {
            transformTags["img"] = HtmlSanitiser.imageAddressFilterFor(policy);
        }

        if (policy.frameHosts.size > 0)
        {
            schemesByTag["iframe"] = ["https"];
            transformTags["iframe"] = HtmlSanitiser.writeFrameSandbox;
        }

        return {
            allowedTags: [...policy.allowedTags],
            allowedAttributes: allowedAttributes,
            allowedClasses: allowedClasses,
            allowedSchemes: [...HtmlSanitiser.ALLOWED_URL_SCHEMES],
            allowedSchemesByTag: schemesByTag,
            // Every attribute a browser loads or follows, so whichever of
            // them a policy keeps has its address checked.
            allowedSchemesAppliedToAttributes: [...UrlSchemeGuard.urlAttributeNames()],
            allowProtocolRelative: false,
            // A tag the policy does not keep is dropped and its text kept;
            // the content of the tags below is dropped with them.
            disallowedTagsMode: "discard",
            nonTextTags: ["script", "style", "textarea", "option", "noscript"],
            // No policy can keep a style attribute, so there is nothing to
            // parse.
            parseStyleAttributes: false,
            allowedStyles: {},
            // A frame is kept only from the hosts the policy names, and
            // never from an address relative to this site. With no host
            // named, no policy keeps the frame tag at all.
            allowedIframeHostnames: [...policy.frameHosts],
            allowIframeRelativeUrls: false,
            transformTags: transformTags,
            exclusiveFilter: HtmlSanitiser.isFrameLeftWithNoAddress,
        };
    }

    /**
     * What happens to an image's address under this policy. The address
     * is read as a browser reads it, without the control characters and
     * spaces it ignores, so a scheme written with a tab inside it is still
     * seen, and a kept address that needed reading is stored in that
     * plain form. The sanitiser's own scheme check runs after this.
     */
    private static imageAddressFilterFor(policy: SanitisationPolicy): sanitizeHtml.Transformer
    {
        const filterImageAddress = (tagName: string, attributes: sanitizeHtml.Attributes): sanitizeHtml.Tag =>
        {
            const address = attributes["src"];

            if (address === undefined)
            {
                return { tagName: tagName, attribs: attributes };
            }

            const { src: removedAddress, ...attributesWithoutAddress } = attributes;
            const keptAddress = HtmlSanitiser.keptImageAddress(UrlSchemeGuard.withoutIgnoredCharacters(address), policy);

            return keptAddress === null
                ? { tagName: tagName, attribs: attributesWithoutAddress }
                : { tagName: tagName, attribs: { ...attributesWithoutAddress, src: keptAddress } };
        };

        return filterImageAddress;
    }

    /** The address an image keeps under this policy, or `null` when it keeps none. */
    private static keptImageAddress(readAddress: string, policy: SanitisationPolicy): string | null
    {
        const verdict = UrlSchemeGuard.judge(readAddress);

        if (verdict.outcome === "blocked" && verdict.scheme === "data")
        {
            const isKeptPicture = policy.keepsInlineImages && HtmlSanitiser.INLINE_PICTURE.test(readAddress);

            return isKeptPicture ? readAddress : null;
        }

        if (policy.imageHosts.size === 0 || URL.canParse(readAddress) === false)
        {
            // Any host may serve an image under this policy, or the
            // address is within the site. The scheme check that follows
            // still applies.
            return readAddress;
        }

        // The address is parsed as a browser parses it, so a host written
        // after credentials, with a backslash, or in another case is the
        // host the browser would load from.
        const parsedAddress = new URL(readAddress);
        const isNamedHostOverHttps = parsedAddress.protocol === "https:" && policy.imageHosts.has(parsedAddress.hostname);

        return isNamedHostOverHttps ? readAddress : null;
    }

    private static writeFrameSandbox(tagName: string, attributes: sanitizeHtml.Attributes): sanitizeHtml.Tag
    {
        return { tagName: tagName, attribs: { ...attributes, sandbox: HtmlSanitiser.FRAME_SANDBOX } };
    }

    /**
     * Whether a tag is a frame whose address was removed: one from a host
     * the policy does not name, or over a scheme other than `https`. Such
     * a frame would show nothing, so it is dropped whole.
     */
    private static isFrameLeftWithNoAddress(frame: sanitizeHtml.IFrame): boolean
    {
        return frame.tag === "iframe" && (frame.attribs["src"] === undefined || frame.attribs["src"] === "");
    }
}
