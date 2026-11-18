import { HtmlEscaper } from "@voltis/modules/View/Escaping/HtmlEscaper";
import { TrustedHtml } from "@voltis/modules/View/TrustedHtml";

/**
 * Writes the two tags a page carries the session's CSRF token in: a
 * hidden field for a form, and a meta tag for a page's scripts. The
 * names are fixed, so whatever checks a submitted token knows where to
 * find it.
 */
export class CsrfTokenTags
{
    public static readonly displayName: string = "CsrfTokenTags";

    /** The name of the form field a submitted token is sent in. */
    public static readonly FIELD_NAME: string = "_token";

    /** The name of the meta tag a page's scripts read the token from. */
    public static readonly META_NAME: string = "csrf-token";

    public static hiddenInputField(token: string): TrustedHtml
    {
        return new TrustedHtml(
            `<input type="hidden" name="${CsrfTokenTags.FIELD_NAME}" value="${HtmlEscaper.escape(token)}">`
        );
    }

    public static metaTag(token: string): TrustedHtml
    {
        return new TrustedHtml(
            `<meta name="${CsrfTokenTags.META_NAME}" content="${HtmlEscaper.escape(token)}">`
        );
    }
}
