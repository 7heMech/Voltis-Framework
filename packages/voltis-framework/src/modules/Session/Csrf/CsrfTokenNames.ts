/**
 * The names a CSRF token travels under, as the server reads and writes
 * them. The View module writes the form field and the meta tag, the
 * browser client reads the meta tag and sends the header, and the Http
 * module refuses the header in a CORS list, each from names of its own,
 * since none of them may import this module. A test holds every copy
 * equal to these.
 */
export class CsrfTokenNames
{
    public static readonly displayName: string = "CsrfTokenNames";

    /** The header a page's scripts send the token in, and a response carries the current one in. */
    public static readonly HEADER_NAME: string = "X-CSRF-Token";

    /** The form field a submitted form carries the token in. */
    public static readonly FORM_FIELD_NAME: string = "_token";

    /** The meta tag a page's scripts read the token from. */
    public static readonly META_TAG_NAME: string = "csrf-token";
}
