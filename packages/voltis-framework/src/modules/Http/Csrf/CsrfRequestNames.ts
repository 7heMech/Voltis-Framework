/**
 * The names a CSRF token travels under, as the Http module needs them:
 * the header no CORS list may expose, and the form field a refused
 * form's message is filed under. The Session module, which checks the
 * token, keeps its own copy, since Http imports none of that module's
 * code. A test holds the copies equal.
 */
export class CsrfRequestNames
{
    public static readonly displayName: string = "CsrfRequestNames";

    /** The header a page's scripts send the token in, and a response carries the current one in. */
    public static readonly HEADER_NAME: string = "X-CSRF-Token";

    /** The form field a submitted form carries the token in. */
    public static readonly FORM_FIELD_NAME: string = "_token";
}
