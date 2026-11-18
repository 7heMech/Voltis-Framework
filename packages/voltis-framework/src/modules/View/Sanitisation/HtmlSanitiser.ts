import sanitizeHtml from "sanitize-html";
import { InvalidSanitisationPolicyError } from "@voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { InvalidSanitiserInputError } from "@voltis/modules/View/Errors/InvalidSanitiserInputError";
import { UrlSchemeGuard } from "@voltis/modules/View/Escaping/UrlSchemeGuard";
import { SanitisationPolicy } from "@voltis/modules/View/Sanitisation/SanitisationPolicy";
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
 * What it keeps is decided by a `SanitisationPolicy`. With none given it
 * uses the standard one: text formatting, paragraphs, headings, lists,
 * quotes, code, tables and links. Everything a policy does not keep is
 * removed: a tag is dropped and the text inside it kept, except a script
 * or a style block, whose content is dropped with it.
 *
 * Some rules hold under every policy, and are applied here: an address
 * in an attribute is kept only when it is `http`, `https`, `mailto`,
 * `tel` or a path within the site, and one that would leave the site
 * under the page's own scheme ("//other.example/") is removed.
 *
 * This is the one file that imports the sanitising library, and nothing
 * the library names appears in what this class takes or returns.
 */
export class HtmlSanitiser
{
    public static readonly displayName: string = "HtmlSanitiser";

    private static readonly ALLOWED_URL_SCHEMES: readonly string[] = ["http", "https", "mailto", "tel"];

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

        return new TrustedHtml(sanitizeHtml(untrustedHtml, this.libraryOptionsFor(policy)));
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

        return {
            allowedTags: [...policy.allowedTags],
            allowedAttributes: allowedAttributes,
            allowedClasses: allowedClasses,
            allowedSchemes: [...HtmlSanitiser.ALLOWED_URL_SCHEMES],
            allowedSchemesByTag: {},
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
        };
    }
}
