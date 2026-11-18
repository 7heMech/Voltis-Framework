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
    // URL, and tabs and line breaks anywhere inside it, so `java\tscript:`
    // is `javascript:` to it. They are removed before the scheme is read:
    // every control character, DEL, and the space written last in the class.
    private static readonly IGNORED_CHARACTERS: RegExp = /[\u0000-\u001F\u007F ]/g;

    private static readonly SCHEME: RegExp = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

    public static isUrlAttribute(lowerCaseAttributeName: string): boolean
    {
        return UrlSchemeGuard.URL_ATTRIBUTE_NAMES.has(lowerCaseAttributeName);
    }

    public static judge(url: string): UrlSchemeVerdict
    {
        const schemeMatch = UrlSchemeGuard.SCHEME.exec(url.replace(UrlSchemeGuard.IGNORED_CHARACTERS, ""));

        if (schemeMatch === null)
        {
            return { outcome: "allowed" };
        }

        const scheme = (schemeMatch[1] as string).toLowerCase();

        if (UrlSchemeGuard.ALLOWED_SCHEMES.has(scheme))
        {
            return { outcome: "allowed" };
        }

        return { outcome: "blocked", scheme: scheme };
    }
}
