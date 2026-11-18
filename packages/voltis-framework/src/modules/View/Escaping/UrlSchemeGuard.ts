import { CharacterReferenceDecoder } from "@voltis/modules/View/Escaping/CharacterReferenceDecoder";
import type { UrlSchemeVerdict } from "@voltis/modules/View/Types/UrlSchemeVerdict";

/**
 * Decides whether a URL a view is about to write may be linked to.
 *
 * A URL with no scheme is relative to the page and is allowed. A URL with
 * a scheme is allowed only when the scheme is one a page links to:
 * `http`, `https`, `mailto` or `tel`. Everything else is blocked, which
 * covers `javascript:` and `data:`, the two a browser can run as script.
 *
 * Escaping cannot do this job: `javascript:alert(1)` holds no character
 * HTML escaping changes.
 *
 * It decides which scheme a URL has, and nothing about where an allowed
 * one leads: an `https` address on another site passes.
 */
export class UrlSchemeGuard
{
    private static readonly ALLOWED_SCHEMES: ReadonlySet<string> = new Set<string>([
        "http",
        "https",
        "mailto",
        "tel",
    ]);

    // The attributes whose value a browser loads or navigates to.
    private static readonly URL_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set<string>([
        "href",
        "src",
        "action",
        "formaction",
        "poster",
        "cite",
        "data",
        "ping",
        "manifest",
        "background",
        "xlink:href",
    ]);

    // A browser ignores ASCII whitespace and control characters around a
    // URL, and tabs and line breaks anywhere inside it, so a scheme with a
    // tab in it is still that scheme. They are removed before the scheme
    // is read: every control character, DEL, and the space written last
    // in the class.
    private static readonly IGNORED_CHARACTERS: RegExp = /[\u0000-\u001F\u007F ]/g;

    // The first character that settles whether a URL has a scheme: a ":"
    // ends one, and "/", "?" or "#" before any ":" means there is none.
    private static readonly SCHEME_SETTLING_CHARACTER: RegExp = /[:/?#]/;

    private static readonly SCHEME_NAME: RegExp = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

    /** The names of the attributes whose value a browser loads or navigates to. */
    public static urlAttributeNames(): readonly string[]
    {
        return [...UrlSchemeGuard.URL_ATTRIBUTE_NAMES];
    }

    public static isUrlAttribute(lowerCaseAttributeName: string): boolean
    {
        return UrlSchemeGuard.URL_ATTRIBUTE_NAMES.has(lowerCaseAttributeName);
    }

    /**
     * A URL without the characters a browser ignores in one: the control
     * characters and spaces it drops before it reads the scheme.
     */
    public static withoutIgnoredCharacters(url: string): string
    {
        return url.replace(UrlSchemeGuard.IGNORED_CHARACTERS, "");
    }

    /**
     * Judge a URL attribute's value as it is written into the page, with
     * its character references still in it. The browser decodes those
     * before it reads the URL, so they are decoded here first.
     */
    public static judgeWrittenValue(writtenAttributeValue: string): UrlSchemeVerdict
    {
        return UrlSchemeGuard.judge(CharacterReferenceDecoder.decode(writtenAttributeValue));
    }

    /** Judge a URL as the browser will read it, after any decoding. */
    public static judge(url: string): UrlSchemeVerdict
    {
        const readUrl = UrlSchemeGuard.withoutIgnoredCharacters(url);
        const settlingIndex = readUrl.search(UrlSchemeGuard.SCHEME_SETTLING_CHARACTER);

        if (settlingIndex === -1 || readUrl[settlingIndex] !== ":")
        {
            return { outcome: "allowed" };
        }

        const possibleScheme = readUrl.slice(0, settlingIndex);

        if (possibleScheme.includes(CharacterReferenceDecoder.UNKNOWN_REFERENCE))
        {
            return { outcome: "unreadable" };
        }

        // Text before a ":" that is not shaped like a scheme is not one:
        // the browser reads such a URL as relative to the page.
        if (UrlSchemeGuard.SCHEME_NAME.test(possibleScheme) === false)
        {
            return { outcome: "allowed" };
        }

        const scheme = possibleScheme.toLowerCase();

        if (UrlSchemeGuard.ALLOWED_SCHEMES.has(scheme))
        {
            return { outcome: "allowed" };
        }

        return { outcome: "blocked", scheme: scheme };
    }
}
